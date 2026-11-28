-- Requer homologação da regra e autorização da aplicação.
-- A coorte registra ressalvas de CRS em pares GEO utilizáveis. Os registros físicos,
-- o CRS de origem, as coordenadas e a publicação dos mapas permanecem independentes.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtextextended('sentinela-pcdf-local-v1',0));

DO $pre$
BEGIN
  IF NOT sentinela_ambiente.vinculado()
     OR NOT EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0019')
     OR EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao IN ('0022','0023'))
     OR NOT EXISTS (SELECT FROM pg_policies WHERE schemaname='sentinela' AND tablename='pendencias_revisao'
          AND policyname='pendencias_pcdf_utm_ausente_leitura' AND permissive='RESTRICTIVE')
     OR to_regprocedure('sentinela_pcdf_historico.tratar_lote_utm_v1(uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'A 0023 exige a 0019 ativa e a ausencia da projecao alternativa 0022 no ambiente vinculado.';
  END IF;
END $pre$;

GRANT CREATE ON SCHEMA sentinela_pcdf_historico TO sentinela_pcdf_historico_owner;
GRANT USAGE ON SCHEMA extensions, sentinela_ocorrencias_manual TO sentinela_pcdf_historico_owner;
GRANT SELECT (id, limite, referencia_cartografica) ON sentinela.regioes_administrativas TO sentinela_pcdf_historico_owner;
CREATE POLICY tratamento_geo_cartografia ON sentinela.regioes_administrativas
  FOR SELECT TO sentinela_pcdf_historico_owner USING (referencia_cartografica->>'approvalStatus'='approved');
CREATE POLICY tratamento_geo_origem ON sentinela.linhas_origem
  FOR SELECT TO sentinela_pcdf_historico_owner USING (
    EXISTS (SELECT FROM sentinela.linhas_staging s WHERE s.linha_origem_id=linhas_origem.id AND s.campos_csv->>'fonte'='PCDF')
  );
GRANT SELECT (associacao_id) ON sentinela_ocorrencias_manual.naturezas_retiradas TO sentinela_pcdf_historico_owner;
CREATE POLICY tratamento_geo_retiradas ON sentinela_ocorrencias_manual.naturezas_retiradas
  FOR SELECT TO sentinela_pcdf_historico_owner USING (
    EXISTS (SELECT FROM sentinela.ocorrencia_naturezas n WHERE n.id=naturezas_retiradas.associacao_id)
  );
GRANT EXECUTE ON FUNCTION sentinela_pcdf_revisao.estado_geo(text,text), sentinela_pcdf_revisao.informado(text),
  sentinela_pcdf_revisao.decimal_geo(text,integer) TO sentinela_pcdf_historico_owner;

SET LOCAL ROLE sentinela_pcdf_historico_owner;
ALTER TABLE sentinela_pcdf_historico.tratamento_pendencias
  DROP CONSTRAINT tratamento_pendencias_regra_check,
  ADD CONSTRAINT tratamento_pendencias_regra_check
    CHECK (regra IN ('pcdf-utm-ausente-informativo-v1','pcdf-geo-crs-documental-v1'));

CREATE FUNCTION sentinela_pcdf_historico.classificar_geo_documental(p_lote uuid)
RETURNS TABLE (pendencia_id uuid, competencia date, ocorrencia_id uuid, condicao text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog
SET enable_nestloop = off AS $geo$
WITH referencias AS MATERIALIZED (
 SELECT p.id, p.regra, p.linha_origem_id, p.valor_original, s.lote_id, l.competencia,
   s.campos_csv, count(a.id) AS vinculos, min(a.ocorrencia_id::text)::uuid AS ocorrencia_id
 FROM sentinela.pendencias_revisao p
 JOIN sentinela.linhas_staging s USING (linha_origem_id)
 JOIN sentinela.lotes_importacao l ON l.id=s.lote_id
 LEFT JOIN sentinela.ocorrencia_naturezas a ON a.linha_origem_id=p.linha_origem_id
   AND NOT EXISTS (SELECT FROM sentinela_ocorrencias_manual.naturezas_retiradas r WHERE r.associacao_id=a.id)
 WHERE p.tipo='coordenadas' AND p.campo='coordenada_status'
   AND p.regra IN ('referencia_pendente','geo_referencia_pendente') AND p.versao_regra='pcdf-csv-avulso-v2'
   AND p.status='aberta' AND p.responsavel_id IS NULL AND p.efeito='bloqueia_dimensao'
   AND p.dimensao_afetada='coordenadas' AND p.ocorrencia_id IS NULL AND p.associacao_id IS NULL
   AND (p_lote IS NULL OR l.id=p_lote)
   AND l.versao_contrato='2.0' AND l.versao_tratamento='pcdf-csv-avulso-v2'
 GROUP BY p.id,s.id,l.id
), alvo AS MATERIALIZED (
 SELECT DISTINCT o.id FROM referencias r JOIN sentinela.ocorrencias o ON o.id=r.ocorrencia_id
 WHERE o.ativo AND o.consolidacao_status='consolidada' AND o.fonte='PCDF' AND o.origem='importacao' AND r.vinculos=1
), pares AS MATERIALIZED (
 SELECT t.id, count(*) AS origens, count(*) FILTER (WHERE v.lat IS NOT NULL AND v.lon IS NOT NULL) AS validas,
   count(DISTINCT (v.lat,v.lon)) FILTER (WHERE v.lat IS NOT NULL AND v.lon IS NOT NULL) AS distintos,
   min(v.lat) AS lat,min(v.lon) AS lon
 FROM alvo t
 JOIN sentinela.ocorrencia_naturezas a ON a.ocorrencia_id=t.id
 JOIN sentinela.linhas_origem l ON l.id=a.linha_origem_id
 CROSS JOIN LATERAL (SELECT
   CASE WHEN btrim(l.latitude_geo_original) ~ '^-?[0-9]{1,3}(\.[0-9]{1,15})?$' THEN btrim(l.latitude_geo_original)::numeric END AS lat,
   CASE WHEN btrim(l.longitude_geo_original) ~ '^-?[0-9]{1,3}(\.[0-9]{1,15})?$' THEN btrim(l.longitude_geo_original)::numeric END AS lon) v
 WHERE NOT EXISTS (SELECT FROM sentinela_ocorrencias_manual.naturezas_retiradas r WHERE r.associacao_id=a.id)
 GROUP BY t.id
), candidatos AS MATERIALIZED (
 SELECT p.id,extensions.ST_SetSRID(extensions.ST_MakePoint(p.lon::float8,p.lat::float8),4326) AS ponto
 FROM pares p
 WHERE p.origens=p.validas AND p.distintos=1 AND p.lat BETWEEN -90 AND 90 AND p.lon BETWEEN -180 AND 180
), cobertura AS MATERIALIZED (
 SELECT c.id,count(*) AS ras
 FROM sentinela.regioes_administrativas r
  CROSS JOIN LATERAL (
    SELECT c.id FROM candidatos c
    WHERE r.limite OPERATOR(extensions.&&) c.ponto AND extensions.ST_Covers(r.limite,c.ponto)
    OFFSET 0
  ) c
 GROUP BY c.id
), classificadas AS MATERIALIZED (
 SELECT r.id,r.competencia,r.lote_id,r.linha_origem_id,r.ocorrencia_id,
   CASE WHEN r.valor_original IS DISTINCT FROM (r.campos_csv->'coordenada_status') THEN 'snapshot_divergente'
        WHEN sentinela_pcdf_revisao.estado_geo(r.campos_csv->>'latitude_geo_original',r.campos_csv->>'longitude_geo_original')<>'referencia_pendente'
          THEN sentinela_pcdf_revisao.estado_geo(r.campos_csv->>'latitude_geo_original',r.campos_csv->>'longitude_geo_original')
        WHEN r.vinculos<>1 OR t.id IS NULL THEN 'sem_vinculo_ativo_unico'
        WHEN p.origens<>p.validas THEN 'par_ausente_ou_invalido_na_ocorrencia'
        WHEN p.distintos<>1 THEN 'pares_divergentes_na_ocorrencia'
        WHEN c.id IS NULL THEN 'fora_do_dominio'
        WHEN v.ras IS NULL THEN 'fora_da_cartografia'
        WHEN v.ras>1 THEN 'cobertura_ambigua'
        ELSE 'geo_utilizavel' END AS condicao
 FROM referencias r LEFT JOIN alvo t ON t.id=r.ocorrencia_id
 LEFT JOIN pares p ON p.id=t.id LEFT JOIN candidatos c ON c.id=p.id LEFT JOIN cobertura v ON v.id=c.id
)
SELECT c.id,c.competencia,c.ocorrencia_id,c.condicao FROM classificadas c
$geo$;
REVOKE ALL ON FUNCTION sentinela_pcdf_historico.classificar_geo_documental(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION sentinela_pcdf_historico.tratar_geo_documental(p_lote uuid, p_processo text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $geo$
DECLARE
  v1 sentinela_pcdf_historico.tratamentos;
  v2 sentinela_pcdf_historico.tratamentos;
  ids uuid[];
  assinatura text;
  evidencias jsonb;
  restantes integer;
  estado text;
  tratamento uuid;
  n integer;
BEGIN
  IF NOT sentinela_ambiente.vinculado() OR NOT sentinela_pcdf_historico.executor_valido() THEN
    RAISE EXCEPTION 'Tratamento GEO indisponivel' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sentinela-pcdf-tratamento:'||p_lote::text,0));
  SELECT * INTO v1 FROM sentinela_pcdf_historico.tratamentos t
    WHERE t.lote_id=p_lote AND t.versao_regra='pcdf-tratamento-v1' AND t.estado IN ('concluido','concluido_com_pendencias');
  IF NOT FOUND THEN RAISE EXCEPTION 'Lote sem tratamento 0019 concluido.'; END IF;
  SELECT * INTO v2 FROM sentinela_pcdf_historico.tratamentos t
    WHERE t.lote_id=p_lote AND t.versao_regra='pcdf-tratamento-v2';
  IF FOUND THEN
    RETURN jsonb_build_object('estado',v2.estado,'tratadas',v1.tratadas+v2.tratadas,'restantes',v2.restantes,'replay',true);
  END IF;
  IF (SELECT count(*) FROM sentinela.regioes_administrativas WHERE limite IS NOT NULL AND extensions.ST_SRID(limite)=4326)<>37 THEN
    RAISE EXCEPTION 'Cartografia oficial incompleta para tratamento GEO.';
  END IF;

  WITH c AS MATERIALIZED (SELECT * FROM sentinela_pcdf_historico.classificar_geo_documental(p_lote))
  SELECT coalesce(array_agg(pendencia_id ORDER BY pendencia_id) FILTER (WHERE condicao='geo_utilizavel'),'{}'),
    (SELECT coalesce(jsonb_object_agg(condicao,total),'{}') FROM (SELECT condicao,count(*) total FROM c GROUP BY condicao) q)
  INTO ids,evidencias FROM c;
  n := cardinality(ids);
  restantes := v1.restantes-n;
  IF restantes<0 THEN RAISE EXCEPTION 'Coorte GEO ultrapassa o saldo funcional do lote.'; END IF;
  assinatura := encode(sha256(convert_to(coalesce(array_to_string(ids,','),''),'UTF8')),'hex');
  estado := CASE WHEN restantes=0 THEN 'concluido' ELSE 'concluido_com_pendencias' END;
  evidencias := jsonb_build_object('regra','pcdf-geo-crs-documental-v1','condicoes',evidencias,
    'criterios','Par original consistente em todos os vínculos ativos e coberto por exatamente uma RA oficial',
    'interpretacao','Graus decimais, EPSG:4326 para uso provisório','crsOrigemConfirmado',false,
    'sha256Pendencias',assinatura,'historicoPreservado',true,'statusAlterado',false);
  INSERT INTO sentinela_pcdf_historico.tratamentos
    (lote_id,competencia,versao_regra,estado,processo,executor,usuario_id,pendencias_fisicas,pendencias_antes,
     tratadas,restantes,sha256_tratadas,evidencia,concluido_em)
  VALUES (p_lote,v1.competencia,'pcdf-tratamento-v2',estado,p_processo,session_user,sentinela_ambiente.ator_importacao(),
    v1.pendencias_fisicas,v1.restantes,n,restantes,assinatura,evidencias,clock_timestamp()) RETURNING id INTO tratamento;
  INSERT INTO sentinela_pcdf_historico.tratamento_pendencias(pendencia_id,tratamento_id,regra)
    SELECT id,tratamento,'pcdf-geo-crs-documental-v1' FROM unnest(ids) id;
  INSERT INTO sentinela.eventos_auditoria(ator_tipo,servico,acao,antes,depois,justificativa)
  VALUES ('servico','sentinela-pcdf-tratamento','pcdf.tratamento.concluido',
    jsonb_build_object('pendenciasFuncionais',v1.restantes),
    jsonb_build_object('lote',p_lote,'competencia',to_char(v1.competencia,'YYYY-MM'),'versao','pcdf-tratamento-v2',
      'processo',p_processo,'executor',session_user,'tratadas',n,'restantes',restantes,'evidencia',evidencias,
      'pendencias',to_jsonb(ids),'sha256Pendencias',assinatura),
    'Par GEO utilizável. A confirmação do CRS de origem permanece como ressalva documental.');
  RETURN jsonb_build_object('estado',estado,'tratadas',v1.tratadas+n,'restantes',restantes,'replay',false);
END
$geo$;
REVOKE ALL ON FUNCTION sentinela_pcdf_historico.tratar_geo_documental(uuid,text)
  FROM PUBLIC, anon, authenticated, service_role;

-- As duas etapas futuras usam a mesma transação e lock da 0019. Se GEO falhar,
-- o importador mantém a importação e pode retomar o tratamento da competência.
ALTER FUNCTION sentinela_pcdf_historico.tratar_lote(uuid,text) RENAME TO tratar_lote_utm_v1;
REVOKE EXECUTE ON FUNCTION sentinela_pcdf_historico.tratar_lote_utm_v1(uuid,text) FROM sentinela_local_admin;
CREATE FUNCTION sentinela_pcdf_historico.tratar_lote(p_lote uuid,p_processo text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $wrapper$
DECLARE
  anterior jsonb;
BEGIN
  anterior := sentinela_pcdf_historico.tratar_lote_utm_v1(p_lote,p_processo);
  RETURN anterior || sentinela_pcdf_historico.tratar_geo_documental(p_lote,p_processo);
END
$wrapper$;
REVOKE ALL ON FUNCTION sentinela_pcdf_historico.tratar_lote(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_pcdf_historico.tratar_lote(uuid,text) TO sentinela_local_admin,postgres;

ALTER FUNCTION sentinela_pcdf_historico.situacao_tratamento() RENAME TO situacao_tratamento_utm_v1;
REVOKE EXECUTE ON FUNCTION sentinela_pcdf_historico.situacao_tratamento_utm_v1() FROM sentinela_local_admin,sentinela_local_operator;
CREATE FUNCTION sentinela_pcdf_historico.situacao_tratamento()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $status$
  SELECT coalesce(jsonb_agg(CASE WHEN t.id IS NULL THEN s ELSE s||jsonb_build_object(
    'state',t.estado,'version',t.versao_regra,'treated',(s->>'treated')::integer+t.tratadas,
    'remaining',t.restantes,'updatedAt',t.atualizado_em) END ORDER BY s->>'month'),'[]')
  FROM jsonb_array_elements(sentinela_pcdf_historico.situacao_tratamento_utm_v1()) s
  LEFT JOIN sentinela_pcdf_historico.tratamentos t ON t.lote_id=(s->>'lot')::uuid AND t.versao_regra='pcdf-tratamento-v2'
$status$;
REVOKE ALL ON FUNCTION sentinela_pcdf_historico.situacao_tratamento() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_pcdf_historico.situacao_tratamento() TO sentinela_local_admin,sentinela_local_operator,postgres;

-- Retroativo na mesma transação da instalação, sem reescrever o histórico da 0019.
DO $retro$
DECLARE
  esperado constant jsonb := '{
    "2021-01":[5751,"8c4fe35a0d398030d72b313989e9bf19179f24698ca525db7e4126c29885dffd"],
    "2021-02":[4881,"3b9cb8bc316513df4df50139a71c25e834a6a58b8e153633a58470986d43251e"],
    "2021-03":[4851,"d49eca5f26afbf2aeac8477740d5069faf5e1ca4596140bc8157bda2ac9641a4"],
    "2021-04":[4941,"dc62e035affb70c8980e1a70c5ef38ca3a86fdf02d9cdc7c0b915d391e238ddf"],
    "2021-05":[5041,"a727f72d66de1666442640e9140e2054402cf37336760a07cc01e450b2dda32a"],
    "2021-06":[4853,"740c7a859ba079d0efff8200a5aadb8334d2a0afb42af3a0264e262b605cdb29"],
    "2021-07":[4924,"48b14b59ae1f4fbeeafe7624355c3b429b101d2d97ea382aae041c8f41a2b53a"],
    "2021-08":[4960,"b04fa5036c5a2d051333fdee8fea7997923a04e3278a4f528f6052b05775bfb2"],
    "2021-09":[5108,"13970b57381cdd5c940473abb0e24d70ab23fc2a3ca5e4c2d875f316f1e11b4d"],
    "2021-10":[5539,"d3ad71d062de03b3b9580db9a8a01ae918a2ce5f862e9a67ea364c1de8fb0e73"],
    "2021-11":[5231,"4ca2ace422cc78eba14d96d7a23a151012765509f629683b31e887359e22f43b"]
  }';
  lote uuid;
  tratamento sentinela_pcdf_historico.tratamentos;
BEGIN
  IF (SELECT count(*) FROM jsonb_array_elements(sentinela_pcdf_historico.status()) m WHERE m->>'state'='done')<>11 THEN
    RAISE EXCEPTION 'Competencias consolidadas divergem do pre-voo da 0023.';
  END IF;
  FOR lote IN SELECT (m->>'lot')::uuid FROM jsonb_array_elements(sentinela_pcdf_historico.status()) m
    WHERE m->>'state'='done' ORDER BY m->>'month'
  LOOP
    PERFORM sentinela_pcdf_historico.tratar_geo_documental(lote,'reprocessamento');
    SELECT * INTO STRICT tratamento FROM sentinela_pcdf_historico.tratamentos
      WHERE lote_id=lote AND versao_regra='pcdf-tratamento-v2';
    IF (esperado->to_char(tratamento.competencia,'YYYY-MM')->>0)::int IS DISTINCT FROM tratamento.tratadas
       OR esperado->to_char(tratamento.competencia,'YYYY-MM')->>1 IS DISTINCT FROM tratamento.sha256_tratadas THEN
      RAISE EXCEPTION 'Coorte retroativa GEO de % diverge do pre-voo da 0023.', tratamento.competencia;
    END IF;
  END LOOP;
END
$retro$;

GRANT SELECT (pendencia_id,regra) ON sentinela_pcdf_historico.tratamento_pendencias TO sentinela_revisao_owner;
CREATE POLICY coorte_geo_revisao ON sentinela_pcdf_historico.tratamento_pendencias
  FOR SELECT TO sentinela_revisao_owner USING (regra='pcdf-geo-crs-documental-v1');
RESET ROLE;
GRANT USAGE ON SCHEMA sentinela_pcdf_historico TO sentinela_revisao_owner;
REVOKE CREATE ON SCHEMA sentinela_pcdf_historico FROM sentinela_pcdf_historico_owner;

-- Somente a fila funcional, inclusive as contagens do resumo, lista e detalhes.
-- Estados já encaminhados para análise humana ou atribuídos continuam visíveis.
CREATE POLICY pendencias_pcdf_geo_documental_leitura ON sentinela.pendencias_revisao
  AS RESTRICTIVE FOR SELECT TO sentinela_ocorrencias_reader,sentinela_revisao_owner USING (NOT (
    tipo='coordenadas' AND campo='coordenada_status' AND status='aberta' AND responsavel_id IS NULL
    AND regra IN ('referencia_pendente','geo_referencia_pendente')
    AND EXISTS (SELECT FROM sentinela_pcdf_historico.tratamento_pendencias c
      WHERE c.pendencia_id=pendencias_revisao.id AND c.regra='pcdf-geo-crs-documental-v1')
  ));
INSERT INTO sentinela.schema_migrations VALUES ('0023','Tratamento auditado de ressalvas documentais GEO da PCDF',DEFAULT);
COMMIT;
