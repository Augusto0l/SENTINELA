-- Gestão de ocorrências únicas. Retenção e correções operacionais com preservação da origem.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, pg_temp;

DO $$
BEGIN
  IF NOT sentinela_ambiente.vinculado()
    OR (SELECT count(*) FROM sentinela.schema_migrations WHERE versao IN ('0019','0023','0024','0025','0026')) <> 5
    OR EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0027') THEN
    RAISE EXCEPTION 'Ambiente incompatível com a Lixeira.';
  END IF;
END $$;

CREATE ROLE sentinela_lixeira_owner NOLOGIN NOINHERIT;
GRANT sentinela_lixeira_owner TO postgres WITH INHERIT FALSE, SET TRUE;
CREATE SCHEMA sentinela_lixeira AUTHORIZATION sentinela_lixeira_owner;
REVOKE ALL ON SCHEMA sentinela_lixeira FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA sentinela_lixeira TO sentinela_local_admin, sentinela_ocorrencias_reader,
  sentinela_revisao_owner, sentinela_gestao_owner, sentinela_manual_writer, sentinela_manual_reader,
  sentinela_local_operator, sentinela_local_analyst;

GRANT USAGE ON SCHEMA sentinela, sentinela_ambiente, extensions, sentinela_ocorrencias_manual TO sentinela_lixeira_owner;
GRANT EXECUTE ON FUNCTION sentinela_ambiente.ator_operacional(), sentinela.descricao_pcdf(text) TO sentinela_lixeira_owner;
GRANT EXECUTE ON FUNCTION sentinela_ocorrencias_manual.referencias_validas(jsonb) TO sentinela_lixeira_owner;
GRANT SELECT ON sentinela.ocorrencias, sentinela.ocorrencia_naturezas, sentinela.regioes_administrativas,
  sentinela.naturezas_criminais, sentinela.usuarios, sentinela_ocorrencias_manual.cadastros,
  sentinela_ocorrencias_manual.naturezas_retiradas, sentinela_ocorrencias_manual.naturezas_uso_local,
  sentinela.pendencias_revisao TO sentinela_lixeira_owner;
GRANT UPDATE (ativo,data_fato,horario_fato,ra_id,local,unidade_apuracao,flagrante,latitude,longitude,
  localizacao_status,referencia_espacial_confirmada,regra_transformacao,geometria) ON sentinela.ocorrencias TO sentinela_lixeira_owner;
GRANT UPDATE (status,responsavel_id,justificativa,encerrada_em) ON sentinela.pendencias_revisao TO sentinela_lixeira_owner;
GRANT SELECT, INSERT ON sentinela.eventos_auditoria TO sentinela_lixeira_owner;

CREATE POLICY lixeira_ocorrencia_leitura ON sentinela.ocorrencias FOR SELECT TO sentinela_lixeira_owner
  USING ((fonte='PCDF' AND origem='importacao') OR (fonte='SENTINELA_MANUAL' AND origem='manual'));
CREATE POLICY lixeira_ocorrencia_atualizacao ON sentinela.ocorrencias FOR UPDATE TO sentinela_lixeira_owner
  USING (session_user='sentinela_local_admin' AND (SELECT sentinela_ambiente.ator_operacional()) IS NOT NULL)
  WITH CHECK ((fonte='PCDF' AND origem='importacao') OR (fonte='SENTINELA_MANUAL' AND origem='manual'));
CREATE POLICY lixeira_vinculos ON sentinela.ocorrencia_naturezas FOR SELECT TO sentinela_lixeira_owner
  USING (EXISTS (SELECT FROM sentinela.ocorrencias o WHERE o.id=ocorrencia_id));
CREATE POLICY lixeira_regioes ON sentinela.regioes_administrativas FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_naturezas ON sentinela.naturezas_criminais FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_usuario ON sentinela.usuarios FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_cadastros ON sentinela_ocorrencias_manual.cadastros FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_retiradas ON sentinela_ocorrencias_manual.naturezas_retiradas FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_catalogo_manual ON sentinela_ocorrencias_manual.naturezas_uso_local FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_pendencias ON sentinela.pendencias_revisao FOR SELECT TO sentinela_lixeira_owner USING (true);
CREATE POLICY lixeira_reavaliacao ON sentinela.pendencias_revisao FOR UPDATE TO sentinela_lixeira_owner
  USING (status IN ('aberta','em_analise') AND session_user='sentinela_local_admin' AND (SELECT sentinela_ambiente.ator_operacional()) IS NOT NULL)
  WITH CHECK (status='resolvida' AND responsavel_id=(SELECT sentinela_ambiente.ator_operacional()));
CREATE POLICY lixeira_auditoria_leitura ON sentinela.eventos_auditoria FOR SELECT TO sentinela_lixeira_owner
  USING (acao IN ('ocorrencia.editada','ocorrencia.lixeira.excluida','ocorrencia.lixeira.restaurada','pendencia.reavaliada'));
CREATE POLICY lixeira_auditoria_escrita ON sentinela.eventos_auditoria FOR INSERT TO sentinela_lixeira_owner
  WITH CHECK (ator_tipo='usuario' AND usuario_id=sentinela_ambiente.ator_operacional()
    AND session_user='sentinela_local_admin'
    AND acao IN ('ocorrencia.editada','ocorrencia.lixeira.excluida','ocorrencia.lixeira.restaurada','pendencia.reavaliada'));

SET LOCAL ROLE sentinela_lixeira_owner;
CREATE TABLE sentinela_lixeira.ciclos (
  id uuid PRIMARY KEY,
  ocorrencia_id uuid NOT NULL,
  administrador uuid NOT NULL,
  nome_administrador text NOT NULL,
  motivo text NOT NULL CHECK (length(motivo) BETWEEN 1 AND 500 AND motivo !~ '^[[:space:]]*$'),
  excluida_em timestamptz NOT NULL,
  expira_em timestamptz NOT NULL CHECK (expira_em > excluida_em),
  restaurada_em timestamptz,
  restaurada_por uuid,
  expurgada_em timestamptz,
  CHECK ((restaurada_em IS NULL) = (restaurada_por IS NULL)),
  CHECK (num_nonnulls(restaurada_em,expurgada_em) <= 1)
);
CREATE UNIQUE INDEX lixeira_ciclo_aberto ON sentinela_lixeira.ciclos (ocorrencia_id)
  WHERE restaurada_em IS NULL AND expurgada_em IS NULL;
CREATE INDEX lixeira_vencimentos ON sentinela_lixeira.ciclos(expira_em,id)
  WHERE restaurada_em IS NULL AND expurgada_em IS NULL;
ALTER TABLE sentinela_lixeira.ciclos ENABLE ROW LEVEL SECURITY;
ALTER TABLE sentinela_lixeira.ciclos FORCE ROW LEVEL SECURITY;
CREATE POLICY ciclos_internos ON sentinela_lixeira.ciclos TO sentinela_lixeira_owner USING (true) WITH CHECK (true);

CREATE TABLE sentinela_lixeira.correcoes (
  ocorrencia_id uuid PRIMARY KEY,
  naturezas jsonb CHECK (jsonb_typeof(naturezas)='array'),
  complementos jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(complementos)='object')
);
ALTER TABLE sentinela_lixeira.correcoes ENABLE ROW LEVEL SECURITY;
ALTER TABLE sentinela_lixeira.correcoes FORCE ROW LEVEL SECURITY;
CREATE POLICY correcoes_internas ON sentinela_lixeira.correcoes TO sentinela_lixeira_owner USING (true) WITH CHECK (true);
CREATE POLICY correcoes_leitura ON sentinela_lixeira.correcoes FOR SELECT TO sentinela_ocorrencias_reader,sentinela_manual_writer USING (true);
GRANT SELECT (ocorrencia_id,naturezas) ON sentinela_lixeira.correcoes TO sentinela_ocorrencias_reader,sentinela_manual_writer;
GRANT SELECT (complementos) ON sentinela_lixeira.correcoes TO sentinela_manual_writer;

CREATE FUNCTION sentinela_lixeira.administrador() RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE ator uuid;
BEGIN
  IF session_user='sentinela_local_admin' THEN ator := sentinela_ambiente.ator_operacional(); END IF;
  IF ator IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  RETURN ator;
END $$;

CREATE FUNCTION sentinela_lixeira.identificacao(o sentinela.ocorrencias) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT coalesce(nullif(concat_ws(' / ',nullif(o.ano_registro,''),nullif(o.unidade_registro,''),nullif(o.numero_registro,'')),''),o.id::text)
$$;

CREATE FUNCTION sentinela_lixeira.naturezas(alvo uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH links AS (
    SELECT DISTINCT ON (a.natureza_id) a.natureza_id,a.crime_tentado
    FROM sentinela.ocorrencia_naturezas a
    WHERE a.ocorrencia_id=alvo AND NOT EXISTS (
      SELECT FROM sentinela_ocorrencias_manual.naturezas_retiradas r WHERE r.associacao_id=a.id)
      AND NOT EXISTS (SELECT FROM sentinela_lixeira.correcoes c WHERE c.ocorrencia_id=alvo AND c.naturezas IS NOT NULL)
    ORDER BY a.natureza_id,a.id
  ), operacionais AS (
    SELECT natureza_id,crime_tentado FROM links
    UNION ALL
    SELECT item."naturezaId",item."crimeTentado"
    FROM sentinela_lixeira.correcoes c
    CROSS JOIN LATERAL jsonb_to_recordset(c.naturezas) item("naturezaId" uuid,"crimeTentado" boolean)
    WHERE c.ocorrencia_id=alvo
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('naturezaId',n.id,'descricao',n.descricao_original,
    'crimeTentado',o.crime_tentado) ORDER BY n.descricao_original,n.id),'[]')
  FROM operacionais o JOIN sentinela.naturezas_criminais n ON n.id=o.natureza_id
$$;

CREATE FUNCTION sentinela_lixeira.retencao(c sentinela_lixeira.ciclos) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('ciclo',c.id,'excluidaEm',c.excluida_em,'expiraEm',c.expira_em,
    'administrador',c.nome_administrador,'motivo',c.motivo,
    'diasRestantes',greatest(0,ceil(extract(epoch FROM (c.expira_em-statement_timestamp()))/86400))::int,
    'proxima',c.expira_em>statement_timestamp() AND c.expira_em<=statement_timestamp()+interval '30 days',
    'podeRestaurar',c.expira_em>statement_timestamp())
$$;

CREATE FUNCTION sentinela_lixeira.catalogo(alvo sentinela.ocorrencias) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT jsonb_build_object('naturezas',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'descricao',descricao_original)
    ORDER BY descricao_original,id) FROM sentinela.naturezas_criminais n
    WHERE (alvo.fonte='PCDF' AND n.fonte='PCDF' AND n.categoria_pcdf_original IS NULL AND sentinela.descricao_pcdf(n.descricao_original))
      OR (alvo.fonte='SENTINELA_MANUAL' AND EXISTS (SELECT FROM sentinela_ocorrencias_manual.naturezas_uso_local c WHERE c.natureza_id=n.id))
      OR EXISTS (SELECT FROM jsonb_array_elements(sentinela_lixeira.naturezas(alvo.id)) atual WHERE atual->>'naturezaId'=n.id::text)),'[]'),
    'regioes',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'nome',nome) ORDER BY nome,id)
    FROM sentinela.regioes_administrativas r WHERE r.referencia_cartografica->>'approvalStatus'='approved' OR r.id=alvo.ra_id),'[]'))
$$;

CREATE FUNCTION sentinela_lixeira.contexto(alvo uuid, com_catalogo boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sentinela_lixeira.administrador();
  RETURN (SELECT jsonb_build_object(
    'id',o.id,'identificacao',sentinela_lixeira.identificacao(o),'versao',o.versao::text,'origem',o.fonte,
    'naturezas',coalesce((SELECT jsonb_agg(DISTINCT item->>'descricao') FROM jsonb_array_elements(n.vinculos) item),'[]'),
    'vinculos',n.vinculos,'situacao',o.consolidacao_status,
    'lixeira',CASE WHEN l.id IS NOT NULL THEN sentinela_lixeira.retencao(l) END,
    'catalogo',CASE WHEN com_catalogo AND o.ativo THEN sentinela_lixeira.catalogo(o) END,
    'dados',jsonb_build_object('data',o.data_fato,'horario',o.horario_fato::text,'local',o.local,'raId',o.ra_id,
      'coordenadas',CASE WHEN o.latitude IS NOT NULL AND o.longitude IS NOT NULL THEN
        jsonb_build_object('latitude',o.latitude,'longitude',o.longitude) END,
      'unidadeApuracao',o.unidade_apuracao,'flagrante',o.flagrante,
      'bairroOuSetor',e.dados->>'bairroOuSetor','cep',e.dados->>'cep','numero',e.dados->>'numero',
      'complemento',e.dados->>'complemento','referencia',e.dados->>'referencia',
      'dadosCrime',coalesce(c.complementos->'dadosCrime',m.dados_crime,'{}')))
    FROM sentinela.ocorrencias o
    CROSS JOIN LATERAL (SELECT sentinela_lixeira.naturezas(o.id) AS vinculos OFFSET 0) n
    LEFT JOIN sentinela_ocorrencias_manual.cadastros m ON m.ocorrencia_id=o.id
    LEFT JOIN sentinela_lixeira.correcoes c ON c.ocorrencia_id=o.id
    CROSS JOIN LATERAL (SELECT coalesce(m.endereco,'{}') || coalesce(c.complementos,'{}') AS dados) e
    LEFT JOIN sentinela_lixeira.ciclos l ON l.ocorrencia_id=o.id AND l.restaurada_em IS NULL AND l.expurgada_em IS NULL
    WHERE o.id=alvo AND (o.ativo OR l.id IS NOT NULL));
END $$;

CREATE FUNCTION sentinela_lixeira.listar(pagina integer, busca text, origem text, prazo text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sentinela_lixeira.administrador();
  IF pagina IS NULL OR pagina NOT BETWEEN 1 AND 1000000 OR length(busca)>200
    OR origem NOT IN ('PCDF','SENTINELA_MANUAL') OR prazo NOT IN ('proximas','vencidas') THEN
    RAISE EXCEPTION USING ERRCODE='22023';
  END IF;
  RETURN (WITH abertas AS MATERIALIZED (
    SELECT c.id AS ciclo,c.expira_em,c.excluida_em,o.id,o.versao,o.fonte,sentinela_lixeira.identificacao(o) AS identificacao
    FROM sentinela_lixeira.ciclos c JOIN sentinela.ocorrencias o ON o.id=c.ocorrencia_id
    WHERE c.restaurada_em IS NULL AND c.expurgada_em IS NULL AND NOT o.ativo
  ), filtradas AS MATERIALIZED (
    SELECT * FROM abertas a
    WHERE (origem IS NULL OR a.fonte=origem)
      AND (busca IS NULL OR strpos(lower(a.identificacao || ' ' || a.id::text),lower(busca))>0)
      AND (prazo IS NULL OR prazo='proximas' AND a.expira_em>statement_timestamp() AND a.expira_em<=statement_timestamp()+interval '30 days'
        OR prazo='vencidas' AND a.expira_em<=statement_timestamp())
  ), tela AS (
    SELECT f.*,c AS retencao FROM filtradas f JOIN sentinela_lixeira.ciclos c ON c.id=f.ciclo
    ORDER BY f.expira_em,f.ciclo LIMIT 25 OFFSET ((pagina::bigint-1)*25)
  )
  SELECT jsonb_build_object('pagina',pagina,'total',(SELECT count(*) FROM filtradas),'naLixeira',(SELECT count(*) FROM abertas),
    'proximas',(SELECT count(*) FROM abertas WHERE expira_em>statement_timestamp() AND expira_em<=statement_timestamp()+interval '30 days'),
    'itens',coalesce(jsonb_agg(sentinela_lixeira.retencao(t.retencao) || jsonb_build_object('id',t.id,'versao',t.versao::text,
      'identificacao',t.identificacao,'origem',t.fonte,'naturezas',coalesce((
        SELECT jsonb_agg(DISTINCT item->>'descricao') FROM jsonb_array_elements(sentinela_lixeira.naturezas(t.id)) item),'[]'))
      ORDER BY t.expira_em,t.ciclo),'[]')) FROM tela t);
END $$;

CREATE FUNCTION sentinela_lixeira.permitidas(ids uuid[]) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  PERFORM sentinela_lixeira.administrador();
  IF cardinality(ids)>25 THEN RAISE EXCEPTION USING ERRCODE='22023'; END IF;
  RETURN ARRAY(SELECT o.id FROM sentinela.ocorrencias o WHERE o.id=ANY(ids) AND o.ativo);
END $$;

-- As listas auxiliares são preparadas uma vez por consulta de pendências.
CREATE FUNCTION sentinela_lixeira.ocultos(tipo text) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE tipo WHEN 'ocorrencias' THEN
    ARRAY(SELECT c.ocorrencia_id FROM sentinela_lixeira.ciclos c WHERE c.restaurada_em IS NULL AND c.expurgada_em IS NULL)
  ELSE ARRAY(
    SELECT CASE WHEN tipo='origens' THEN a.linha_origem_id ELSE a.id END
    FROM sentinela_lixeira.ciclos c JOIN sentinela.ocorrencia_naturezas a ON a.ocorrencia_id=c.ocorrencia_id
    WHERE c.restaurada_em IS NULL AND c.expurgada_em IS NULL AND (tipo<>'origens' OR a.linha_origem_id IS NOT NULL)
  ) END
$$;

CREATE FUNCTION sentinela_lixeira.auditoria_correspondente(anterior sentinela.ocorrencias, posterior sentinela.ocorrencias) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT EXISTS (SELECT FROM sentinela.eventos_auditoria e WHERE e.transacao_id=pg_current_xact_id_if_assigned()
    AND e.acao IN ('ocorrencia.editada','ocorrencia.lixeira.excluida','ocorrencia.lixeira.restaurada')
    AND e.antes->'registro'=to_jsonb(anterior) AND e.depois->'registro'=to_jsonb(posterior)
    AND e.usuario_id=sentinela_ambiente.ator_operacional())
$$;

REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA sentinela_lixeira FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.permitidas(uuid[]),sentinela_lixeira.contexto(uuid,boolean),
  sentinela_lixeira.listar(integer,text,text,text) TO sentinela_local_admin;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.ocultos(text)
  TO sentinela_ocorrencias_reader,sentinela_revisao_owner,sentinela_gestao_owner,sentinela_manual_writer;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.auditoria_correspondente(sentinela.ocorrencias,sentinela.ocorrencias)
  TO sentinela_local_admin,sentinela_manual_writer;
RESET ROLE;

CREATE POLICY lixeira_fila_operacional ON sentinela.pendencias_revisao AS RESTRICTIVE
  FOR SELECT TO sentinela_ocorrencias_reader,sentinela_revisao_owner,sentinela_gestao_owner,sentinela_manual_writer
  USING (NOT (
    coalesce(ocorrencia_id=ANY((SELECT sentinela_lixeira.ocultos('ocorrencias'))::uuid[]),false)
    OR coalesce(associacao_id=ANY((SELECT sentinela_lixeira.ocultos('associacoes'))::uuid[]),false)
    OR coalesce(linha_origem_id=ANY((SELECT sentinela_lixeira.ocultos('origens'))::uuid[]),false)
  ));

-- Conserva os bloqueios dos demais fluxos e exige a prova do evento na mesma transação.
DO $$
DECLARE
  bloqueio text := pg_get_functiondef('sentinela.bloquear_correcao_sem_backend()'::regprocedure);
  historico text := pg_get_functiondef('sentinela.exigir_historico_correcao()'::regprocedure);
  adicao text := $pl$
    IF current_user='sentinela_lixeira_owner' AND session_user='sentinela_local_admin'
       AND sentinela_ambiente.ator_operacional() IS NOT NULL AND TG_TABLE_SCHEMA='sentinela'
       AND TG_OP='UPDATE' AND TG_TABLE_NAME IN ('ocorrencias','pendencias_revisao') THEN RETURN NULL; END IF;
$pl$;
  prova text := $pl$
    IF TG_TABLE_SCHEMA='sentinela' AND TG_TABLE_NAME='ocorrencias' AND session_user='sentinela_local_admin' THEN
      IF sentinela_lixeira.auditoria_correspondente(OLD,NEW) THEN RETURN NULL; END IF;
    END IF;
$pl$;
BEGIN
  IF strpos(bloqueio,'BEGIN')=0 OR strpos(historico,'BEGIN')=0 THEN RAISE EXCEPTION 'Guardas de correção incompatíveis'; END IF;
  EXECUTE overlay(bloqueio PLACING 'BEGIN' || adicao FROM strpos(bloqueio,'BEGIN') FOR 5);
  EXECUTE overlay(historico PLACING 'BEGIN' || prova FROM strpos(historico,'BEGIN') FOR 5);
END $$;



DO $autoria$
DECLARE ddl text := pg_get_functiondef('sentinela.bloquear_autoria_manual_sem_auth()'::regprocedure);
BEGIN
  EXECUTE overlay(ddl PLACING $pl$BEGIN
    IF current_user='sentinela_lixeira_owner' AND TG_TABLE_SCHEMA='sentinela' AND TG_TABLE_NAME='eventos_auditoria' THEN
      IF NEW.ator_tipo='usuario' AND NEW.usuario_id=sentinela_ambiente.ator_operacional() AND session_user='sentinela_local_admin'
        AND NEW.acao IN ('ocorrencia.editada','ocorrencia.lixeira.excluida','ocorrencia.lixeira.restaurada','pendencia.reavaliada')
      THEN RETURN NEW; END IF;
      RAISE EXCEPTION USING ERRCODE='42501';
    END IF;
$pl$ FROM strpos(ddl,'BEGIN') FOR 5);
END $autoria$;


DO $vinculos$
DECLARE ddl text := pg_get_functiondef('sentinela.validar_vinculos_evento()'::regprocedure);
BEGIN
  EXECUTE overlay(ddl PLACING $pl$BEGIN
    IF current_user='sentinela_lixeira_owner'
      AND NEW.execucao_id IS NULL AND NEW.linha_origem_id IS NULL AND NEW.correcao_id IS NULL
      AND num_nonnulls(NEW.ocorrencia_id,NEW.pendencia_id)=1 THEN RETURN NEW; END IF;
    IF current_user='sentinela_pontos_owner' AND NEW.acao='pcdf.publicacao_pontos' AND NEW.ator_tipo='servico'
      AND num_nonnulls(NEW.execucao_id,NEW.linha_origem_id,NEW.correcao_id,NEW.ocorrencia_id,NEW.pendencia_id)=0
    THEN RETURN NEW; END IF;
$pl$ FROM strpos(ddl,'BEGIN') FOR 5);
END $vinculos$;

SET LOCAL ROLE sentinela_lixeira_owner;
CREATE FUNCTION sentinela_lixeira.mutar(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  ator uuid := sentinela_lixeira.administrador();
  alvo uuid := (p->>'id')::uuid;
  acao text := p->>'acao';
  justificativa_operacao text := regexp_replace(p->>'motivo','^[[:space:]]+|[[:space:]]+$','','g');
  dados jsonb := p->'dados';
  antes sentinela.ocorrencias;
  depois sentinela.ocorrencias;
  ciclo sentinela_lixeira.ciclos;
  agora timestamptz;
  evento uuid := gen_random_uuid();
  ano_local timestamp;
  ponto extensions.geometry;
  regiao uuid;
  regioes integer;
  nova_latitude double precision;
  nova_longitude double precision;
  ocorreu_em date;
  ocorreu_as time;
  endereco text;
  novos_complementos jsonb;
  anteriores jsonb;
  reavaliadas jsonb := '[]';
  associacoes_alvo uuid[];
  origens_alvo uuid[];
  naturezas_permitidas jsonb;
  tipo_evento text;
BEGIN
  IF acao IS NULL OR acao NOT IN ('editar','excluir','restaurar') OR alvo IS NULL
    OR (p->>'versao') !~ '^[1-9][0-9]{0,17}$'
    OR (p->>'versao') IS NULL
    OR (acao IN ('editar','excluir') AND NOT coalesce(length(justificativa_operacao) BETWEEN 1 AND 500
      AND justificativa_operacao !~ '^[[:space:]\u00a0]*$',false))
    OR (acao='excluir' AND p->'confirmado' IS DISTINCT FROM 'true'::jsonb) THEN
    RAISE EXCEPTION USING ERRCODE='22023';
  END IF;
  SELECT * INTO antes FROM sentinela.ocorrencias o WHERE o.id=alvo FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0002'; END IF;
  IF antes.versao<>(p->>'versao')::bigint THEN RAISE EXCEPTION USING ERRCODE='40001'; END IF;

  agora := clock_timestamp();
  anteriores := sentinela_lixeira.contexto(alvo,false);
  IF acao='restaurar' THEN
    SELECT * INTO ciclo FROM sentinela_lixeira.ciclos c WHERE c.ocorrencia_id=alvo
      AND c.id=(p->>'ciclo')::uuid AND c.restaurada_em IS NULL AND c.expurgada_em IS NULL FOR UPDATE;
    IF antes.ativo OR NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001'; END IF;
    IF ciclo.expira_em<=agora THEN RAISE EXCEPTION USING ERRCODE='P0027'; END IF;
    UPDATE sentinela.ocorrencias SET ativo=true WHERE id=alvo RETURNING * INTO depois;
    UPDATE sentinela_lixeira.ciclos SET restaurada_em=agora,restaurada_por=ator WHERE id=ciclo.id RETURNING * INTO ciclo;
    justificativa_operacao := 'Restauração de ocorrência durante o prazo de retenção';
    tipo_evento := 'ocorrencia.lixeira.restaurada';
  ELSIF NOT antes.ativo THEN
    RAISE EXCEPTION USING ERRCODE='40001';
  ELSIF acao='excluir' THEN
    ano_local := (agora AT TIME ZONE 'America/Sao_Paulo') + interval '1 year';
    INSERT INTO sentinela_lixeira.ciclos (id,ocorrencia_id,administrador,nome_administrador,motivo,excluida_em,expira_em)
    VALUES (gen_random_uuid(),alvo,ator,(SELECT nome_exibicao FROM sentinela.usuarios WHERE id=ator),justificativa_operacao,
      agora,ano_local AT TIME ZONE 'America/Sao_Paulo') RETURNING * INTO ciclo;
    UPDATE sentinela.ocorrencias SET ativo=false WHERE id=alvo RETURNING * INTO depois;
    tipo_evento := 'ocorrencia.lixeira.excluida';
  ELSE
    IF jsonb_typeof(dados) IS DISTINCT FROM 'object' OR dados='{}'
      OR dados - ARRAY['data','horario','local','raId','coordenadas','unidadeApuracao','flagrante','naturezas',
        'bairroOuSetor','cep','numero','complemento','referencia','dadosCrime'] <> '{}' THEN
      RAISE EXCEPTION USING ERRCODE='22023';
    END IF;
    ocorreu_em := CASE WHEN dados ? 'data' THEN (dados->>'data')::date ELSE antes.data_fato END;
    ocorreu_as := CASE WHEN dados ? 'horario' THEN (dados->>'horario')::time ELSE antes.horario_fato END;
    endereco := CASE WHEN dados ? 'local' THEN nullif(btrim(dados->>'local'),'') ELSE antes.local END;
    IF ((dados ? 'data' OR dados ? 'horario') AND ocorreu_em + coalesce(ocorreu_as,'00:00:00') > agora AT TIME ZONE 'America/Sao_Paulo')
      OR length(endereco)>400 OR length(dados->>'unidadeApuracao')>160
      OR (dados->>'cep') !~ '^[0-9]{8}$' OR length(dados->>'bairroOuSetor')>100
      OR length(dados->>'numero')>24 OR length(dados->>'complemento')>120 OR length(dados->>'referencia')>240
      OR (dados ? 'dadosCrime' AND (jsonb_typeof(dados->'dadosCrime')<>'object'
        OR (dados->'dadosCrime')-ARRAY['descricao','meio','vitimas','autores','observacoes']<>'{}'
        OR length(dados->'dadosCrime'->>'descricao')>3000 OR length(dados->'dadosCrime'->>'observacoes')>1500))
      OR (antes.origem='manual' AND (ocorreu_em IS NULL OR ocorreu_as IS NULL OR endereco IS NULL
        OR dados ? 'bairroOuSetor' AND nullif(btrim(dados->>'bairroOuSetor'),'') IS NULL)) THEN
      RAISE EXCEPTION USING ERRCODE='22023';
    END IF;
    regiao := CASE WHEN dados ? 'raId' THEN (dados->>'raId')::uuid ELSE antes.ra_id END;
    IF dados ? 'raId' AND regiao IS NOT NULL AND NOT EXISTS (
      SELECT FROM sentinela.regioes_administrativas r WHERE r.id=regiao AND r.referencia_cartografica->>'approvalStatus'='approved') THEN
      RAISE EXCEPTION USING ERRCODE='22023';
    END IF;
    ponto := antes.geometria;
    nova_latitude := antes.latitude;
    nova_longitude := antes.longitude;
    IF dados ? 'coordenadas' THEN
      IF dados->'coordenadas'='null'::jsonb THEN
        IF antes.origem='manual' THEN RAISE EXCEPTION USING ERRCODE='22023'; END IF;
        ponto := NULL; nova_latitude := NULL; nova_longitude := NULL;
      ELSE
        IF jsonb_typeof(dados->'coordenadas')<>'object'
          OR (dados->'coordenadas')-ARRAY['latitude','longitude']<>'{}'
          OR NOT coalesce(jsonb_typeof(dados->'coordenadas'->'latitude')='number'
            AND jsonb_typeof(dados->'coordenadas'->'longitude')='number',false) THEN
          RAISE EXCEPTION USING ERRCODE='22023';
        END IF;
        nova_latitude := (dados->'coordenadas'->>'latitude')::float8;
        nova_longitude := (dados->'coordenadas'->>'longitude')::float8;
        IF NOT (nova_latitude BETWEEN -90 AND 90 AND nova_longitude BETWEEN -180 AND 180) THEN
          RAISE EXCEPTION USING ERRCODE='22023';
        END IF;
        ponto := extensions.ST_SetSRID(extensions.ST_MakePoint(nova_longitude,nova_latitude),4326);
      END IF;
    END IF;
    IF ponto IS NOT NULL AND (dados ? 'coordenadas' OR dados ? 'raId') THEN
      SELECT count(*),min(r.id::text)::uuid INTO regioes,regiao
      FROM sentinela.regioes_administrativas r
      WHERE r.referencia_cartografica->>'approvalStatus'='approved' AND extensions.ST_Covers(r.limite,ponto);
      IF regioes<>1 OR (dados->>'raId' IS NOT NULL AND regiao<>(dados->>'raId')::uuid)
        OR (NOT dados ? 'coordenadas' AND dados->>'raId' IS NULL) THEN
        RAISE EXCEPTION USING ERRCODE='22023';
      END IF;
    END IF;
    IF dados ? 'naturezas' THEN
      IF jsonb_typeof(dados->'naturezas') IS DISTINCT FROM 'array'
        OR jsonb_array_length(dados->'naturezas') NOT BETWEEN 1 AND 40 THEN
        RAISE EXCEPTION USING ERRCODE='22023';
      END IF;
      naturezas_permitidas := sentinela_lixeira.catalogo(antes)->'naturezas';
      IF (SELECT count(DISTINCT item->>'naturezaId') FROM jsonb_array_elements(dados->'naturezas') item) <> jsonb_array_length(dados->'naturezas')
        OR EXISTS (SELECT FROM jsonb_array_elements(dados->'naturezas') item
          WHERE jsonb_typeof(item) IS DISTINCT FROM 'object' OR item-ARRAY['naturezaId','crimeTentado']<>'{}'
            OR NOT coalesce(jsonb_typeof(item->'crimeTentado') IN ('boolean','null'),false)
            OR NOT EXISTS (SELECT FROM jsonb_array_elements(naturezas_permitidas) n
              WHERE n->>'id'=item->>'naturezaId')) THEN
        RAISE EXCEPTION USING ERRCODE='22023';
      END IF;
    END IF;
    IF antes.origem='manual' AND dados ?| ARRAY['data','raId','coordenadas','naturezas'] AND NOT coalesce(
      sentinela_ocorrencias_manual.referencias_validas(jsonb_build_object(
        'data',ocorreu_em,'raId',regiao,'coordenadas',jsonb_build_object('latitude',nova_latitude,'longitude',nova_longitude),
        'naturezas',coalesce(dados->'naturezas',sentinela_lixeira.naturezas(alvo)))),false) THEN
      RAISE EXCEPTION USING ERRCODE='22023';
    END IF;
    SELECT coalesce(jsonb_object_agg(key,value),'{}') INTO novos_complementos FROM jsonb_each(dados)
      WHERE key IN ('bairroOuSetor','cep','numero','complemento','referencia','dadosCrime');
    IF novos_complementos<>'{}' OR dados ? 'naturezas' THEN
      INSERT INTO sentinela_lixeira.correcoes (ocorrencia_id,naturezas,complementos)
      VALUES (alvo,dados->'naturezas',novos_complementos)
      ON CONFLICT (ocorrencia_id) DO UPDATE SET naturezas=coalesce(excluded.naturezas,correcoes.naturezas),
        complementos=correcoes.complementos || excluded.complementos;
    END IF;
    UPDATE sentinela.ocorrencias
    SET data_fato=ocorreu_em,horario_fato=ocorreu_as,local=endereco,ra_id=regiao,
      unidade_apuracao=CASE WHEN dados ? 'unidadeApuracao' THEN nullif(btrim(dados->>'unidadeApuracao'),'') ELSE antes.unidade_apuracao END,
      flagrante=CASE WHEN dados ? 'flagrante' THEN (dados->>'flagrante')::boolean ELSE antes.flagrante END,
      geometria=ponto,latitude=nova_latitude,longitude=nova_longitude,
      localizacao_status=CASE WHEN dados ? 'coordenadas' THEN CASE WHEN ponto IS NULL THEN 'ausente' ELSE 'validada' END ELSE antes.localizacao_status END,
      referencia_espacial_confirmada=CASE WHEN dados ? 'coordenadas' THEN CASE WHEN ponto IS NOT NULL THEN 'WGS84; IDE-DF-2026-11-13' END ELSE antes.referencia_espacial_confirmada END,
      regra_transformacao=CASE WHEN dados ? 'coordenadas' THEN 'ocorrencia-edicao-wgs84-v1' ELSE antes.regra_transformacao END
    WHERE id=alvo RETURNING * INTO depois;
    IF (dados ? 'coordenadas' AND ponto IS NOT NULL) OR (dados ? 'local' AND endereco IS NOT NULL) THEN
      SELECT array_agg(a.id),array_agg(a.linha_origem_id) FILTER (WHERE a.linha_origem_id IS NOT NULL)
        INTO associacoes_alvo,origens_alvo FROM sentinela.ocorrencia_naturezas a WHERE a.ocorrencia_id=alvo;
      WITH alvo_pendencias AS MATERIALIZED (
        SELECT pend.id,to_jsonb(pend) AS anterior FROM sentinela.pendencias_revisao pend
        WHERE pend.status IN ('aberta','em_analise')
          AND (pend.ocorrencia_id=alvo OR pend.associacao_id=ANY(associacoes_alvo) OR pend.linha_origem_id=ANY(origens_alvo))
          AND ((dados ? 'coordenadas' AND ponto IS NOT NULL AND pend.campo='coordenada_status'
              AND pend.regra IN ('ausente','geo_ausente','revisao_utm_sem_geo'))
            OR (dados ? 'local' AND endereco IS NOT NULL AND pend.campo='local' AND pend.regra='endereco_pendente'))
        FOR UPDATE OF pend
      ), resolvidas AS (
        UPDATE sentinela.pendencias_revisao pend
        SET status='resolvida',responsavel_id=ator,justificativa=justificativa_operacao,encerrada_em=agora
        FROM alvo_pendencias a WHERE pend.id=a.id
        RETURNING pend.id,a.anterior,to_jsonb(pend) AS posterior
      ), eventos AS (
        INSERT INTO sentinela.eventos_auditoria(ator_tipo,usuario_id,acao,pendencia_id,antes,depois,justificativa,request_id)
        SELECT 'usuario',ator,'pendencia.reavaliada',r.id,r.anterior,r.posterior,justificativa_operacao,evento::text FROM resolvidas r
        RETURNING pendencia_id
      ) SELECT coalesce(jsonb_agg(e.pendencia_id),'[]') INTO reavaliadas FROM eventos e;
      SET CONSTRAINTS sentinela.pendencia_exige_evento IMMEDIATE;
      SET CONSTRAINTS sentinela.pendencia_exige_evento DEFERRED;
    END IF;
    tipo_evento := 'ocorrencia.editada';
  END IF;

  INSERT INTO sentinela.eventos_auditoria(id,ator_tipo,usuario_id,acao,ocorrencia_id,antes,depois,justificativa,request_id)
  VALUES (evento,'usuario',ator,tipo_evento,alvo,
    jsonb_build_object('registro',to_jsonb(antes),'operacional',anteriores),
    jsonb_build_object('registro',to_jsonb(depois),'operacional',sentinela_lixeira.contexto(alvo,false),
      'ciclo',ciclo.id,'pendenciasReavaliadas',reavaliadas),justificativa_operacao,evento::text);
  RETURN jsonb_build_object('id',alvo,'auditoria',evento);
END $$;
REVOKE ALL ON FUNCTION sentinela_lixeira.mutar(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.mutar(jsonb) TO sentinela_local_admin;
RESET ROLE;



-- A proveniência e as regras homologadas continuam usando os vínculos originais.
CREATE VIEW sentinela_ocorrencias_local.naturezas_operacionais WITH (security_invoker=true) AS
SELECT v.ocorrencia_id,v.associacao,v.linha_origem_id,v.nome,v.categoria_pcdf,v.categoria,v.ra_origem
FROM sentinela_ocorrencias_local.painel_naturezas v
WHERE NOT EXISTS (SELECT FROM sentinela_lixeira.correcoes c WHERE c.ocorrencia_id=v.ocorrencia_id AND c.naturezas IS NOT NULL)
UNION ALL
SELECT o.id,NULL::uuid,NULL::uuid,n.descricao_original::text COLLATE "C",n.categoria_pcdf_original::text,NULL::text,NULL::text
FROM sentinela_lixeira.correcoes c JOIN sentinela.ocorrencias o ON o.id=c.ocorrencia_id
CROSS JOIN LATERAL jsonb_to_recordset(c.naturezas) a("naturezaId" uuid)
JOIN sentinela.naturezas_criminais n ON n.id=a."naturezaId";
ALTER VIEW sentinela_ocorrencias_local.naturezas_operacionais OWNER TO sentinela_ocorrencias_reader;

SET LOCAL ROLE sentinela_ocorrencias_reader;
CREATE OR REPLACE VIEW sentinela_ocorrencias_analytics.ocorrencia_naturezas WITH (security_barrier=true) AS
SELECT a.ocorrencia_id,a.natureza_id,a.mapeamento_id,coalesce(l.natureza_padronizada_pcdf,n.categoria_pcdf_original) AS categoria_pcdf_original,a.crime_tentado
FROM sentinela.ocorrencia_naturezas a JOIN sentinela.naturezas_criminais n ON n.id=a.natureza_id
LEFT JOIN sentinela.linhas_origem l ON l.id=a.linha_origem_id
WHERE NOT EXISTS (SELECT FROM sentinela_lixeira.correcoes c WHERE c.ocorrencia_id=a.ocorrencia_id AND c.naturezas IS NOT NULL)
UNION ALL
SELECT o.id,a."naturezaId",NULL::uuid,n.categoria_pcdf_original,a."crimeTentado"
FROM sentinela_lixeira.correcoes c JOIN sentinela.ocorrencias o ON o.id=c.ocorrencia_id
CROSS JOIN LATERAL jsonb_to_recordset(c.naturezas) a("naturezaId" uuid,"crimeTentado" boolean)
JOIN sentinela.naturezas_criminais n ON n.id=a."naturezaId";

CREATE OR REPLACE VIEW sentinela_ocorrencias_analytics.pontos_pcdf_publicados WITH (security_barrier=true) AS
SELECT p.ocorrencia_id AS id,p.latitude,p.longitude,p.ra_codigo
FROM sentinela_ocorrencias_analytics.pcdf_pontos p JOIN sentinela.ocorrencias o ON o.id=p.ocorrencia_id
WHERE o.ativo AND o.consolidacao_status='consolidada' AND o.fonte='PCDF' AND o.origem='importacao'
  AND o.versao=p.versao_ocorrencia AND o.regra_transformacao IS DISTINCT FROM 'ocorrencia-edicao-wgs84-v1'
UNION ALL
SELECT o.id,o.latitude,o.longitude,r.codigo_interno::text
FROM sentinela.ocorrencias o JOIN sentinela.regioes_administrativas r ON r.id=o.ra_id
WHERE o.ativo AND o.consolidacao_status='consolidada' AND o.fonte='PCDF' AND o.origem='importacao'
  AND o.regra_transformacao='ocorrencia-edicao-wgs84-v1' AND o.localizacao_status='validada';

DO $$
DECLARE
  resumo text := pg_get_functiondef('sentinela_ocorrencias_local.painel_resumo()'::regprocedure);
  lista text := pg_get_functiondef('sentinela_ocorrencias_local.painel_lista(jsonb,integer,text,text)'::regprocedure);
BEGIN
  IF strpos(resumo,'FROM sentinela_ocorrencias_local.painel_naturezas')=0 OR
     strpos(lista,'FROM vinculos_pagina GROUP BY ocorrencia_id')=0 OR
     strpos(lista,'FROM sentinela_ocorrencias_local.painel_naturezas n JOIN alvo a')=0 THEN
    RAISE EXCEPTION 'Consultas do painel incompatíveis com as correções operacionais';
  END IF;
  EXECUTE replace(replace(resumo,'FROM sentinela_ocorrencias_local.painel_naturezas',
    'FROM sentinela_ocorrencias_local.naturezas_operacionais'),'SELECT DISTINCT ra_origem FROM naturezas',
    'SELECT DISTINCT ra_origem FROM sentinela_ocorrencias_local.painel_naturezas');
  lista := overlay(lista PLACING
    'FROM sentinela_ocorrencias_local.naturezas_operacionais WHERE ocorrencia_id IN (SELECT id FROM pagina) GROUP BY ocorrencia_id'
    FROM strpos(lista,'FROM vinculos_pagina GROUP BY ocorrencia_id') FOR length('FROM vinculos_pagina GROUP BY ocorrencia_id'));
  EXECUTE replace(lista,'FROM sentinela_ocorrencias_local.painel_naturezas n JOIN alvo a',
    'FROM sentinela_ocorrencias_local.naturezas_operacionais n JOIN alvo a');
END $$;
RESET ROLE;

SET LOCAL ROLE sentinela_lixeira_owner;
-- O detalhe original continua responsável pela autorização e por todos os dados de procedência.
CREATE FUNCTION sentinela_lixeira.detalhe_efetivo(base jsonb) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE c sentinela_lixeira.correcoes; alvo uuid;
BEGIN
  IF base IS NULL OR sentinela_ambiente.ator_operacional() IS NULL THEN RETURN base; END IF;
  alvo := (base->>'id')::uuid;
  SELECT c0.* INTO c FROM sentinela_lixeira.correcoes c0
  JOIN sentinela.ocorrencias o ON o.id=c0.ocorrencia_id WHERE o.id=alvo AND o.ativo;
  IF NOT FOUND THEN RETURN base; END IF;
  IF c.naturezas IS NOT NULL THEN
    base := base || jsonb_build_object('naturezas',(
      SELECT coalesce(jsonb_agg(jsonb_build_object('nome',n->>'descricao','classificacao','pendente',
        'crimeTentado',n->'crimeTentado')),'[]') FROM jsonb_array_elements(sentinela_lixeira.naturezas(alvo)) n));
  END IF;
  IF base->>'origem'='manual' AND c.complementos<>'{}' THEN
    base := base || jsonb_build_object('endereco',jsonb_strip_nulls(coalesce(base->'endereco','{}') ||
      (c.complementos-'dadosCrime') || jsonb_build_object('endereco',base->'local')));
  END IF;
  IF c.complementos ? 'dadosCrime' THEN
    base := base || jsonb_build_object('dadosCrime',c.complementos->'dadosCrime');
  END IF;
  RETURN base;
END $$;
CREATE FUNCTION sentinela_lixeira.rotulos_manuais(alvo uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT string_agg(DISTINCT item->>'descricao',' · ' ORDER BY item->>'descricao')
  FROM jsonb_array_elements(sentinela_lixeira.naturezas(alvo)) item
  WHERE (SELECT sentinela_ambiente.ator_operacional()) IS NOT NULL
    AND EXISTS (SELECT FROM sentinela.ocorrencias o WHERE o.id=alvo AND o.ativo AND o.fonte='SENTINELA_MANUAL')
$$;
REVOKE ALL ON FUNCTION sentinela_lixeira.detalhe_efetivo(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.detalhe_efetivo(jsonb) TO sentinela_local_admin,sentinela_local_operator,sentinela_local_analyst;
REVOKE ALL ON FUNCTION sentinela_lixeira.rotulos_manuais(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.rotulos_manuais(uuid) TO sentinela_manual_reader;
RESET ROLE;

DO $$
DECLARE
  lista text := pg_get_functiondef('sentinela_ocorrencias_manual.lista(jsonb,integer,text,text)'::regprocedure);
  mudar text := pg_get_functiondef('sentinela_ocorrencias_manual.transicionar(jsonb,text,uuid)'::regprocedure);
  validacao text := pg_get_functiondef('sentinela_ocorrencias_manual.pendencias_publicacao(uuid)'::regprocedure);
  vinculos text := 'sentinela_ocorrencias_manual.naturezas_ativas(o.id)';
  efetivos text := 'coalesce(e.naturezas,' || vinculos || ')';
BEGIN
  IF strpos(lista,'FROM sentinela.ocorrencia_naturezas a JOIN sentinela.naturezas_criminais n ON n.id=a.natureza_id')=0
    OR strpos(mudar,'perfil:=sentinela_ocorrencias_manual.exigir_autor')=0 THEN
    RAISE EXCEPTION 'Fluxo manual incompatível com a Lixeira';
  END IF;
  EXECUTE replace(lista,$old$(SELECT string_agg(DISTINCT n.descricao_original,' · ' ORDER BY n.descricao_original)
       FROM sentinela.ocorrencia_naturezas a JOIN sentinela.naturezas_criminais n ON n.id=a.natureza_id
       WHERE a.ocorrencia_id=p.id)$old$,'sentinela_lixeira.rotulos_manuais(p.id)');
  EXECUTE replace(mudar,'perfil:=sentinela_ocorrencias_manual.exigir_autor',
    'IF acao IS DISTINCT FROM ''consolidar_manual'' THEN RAISE EXCEPTION USING ERRCODE=''42501''; END IF; ' ||
    'perfil:=sentinela_ocorrencias_manual.exigir_autor');
  EXECUTE replace(replace(replace(replace(validacao,vinculos,efetivos),
    ' CROSS JOIN LATERAL (VALUES',' LEFT JOIN sentinela_lixeira.correcoes e ON e.ocorrencia_id=o.id CROSS JOIN LATERAL (VALUES'),
    'c.endereco ?&', 'jsonb_strip_nulls(c.endereco || coalesce(e.complementos,''{}''::jsonb)) ?&'),
    'c.dados_crime ?&', 'coalesce(e.complementos->''dadosCrime'',c.dados_crime) ?&');
END $$;
REVOKE EXECUTE ON FUNCTION sentinela_ocorrencias_manual.editar(jsonb,text,uuid)
  FROM sentinela_local_admin,sentinela_local_operator;
REVOKE EXECUTE ON FUNCTION sentinela_ocorrencias_manual.transicionar(jsonb,text,uuid) FROM sentinela_local_operator;
INSERT INTO sentinela.schema_migrations VALUES ('0027','Gestão administrativa e Lixeira de ocorrências',DEFAULT);
COMMIT;
