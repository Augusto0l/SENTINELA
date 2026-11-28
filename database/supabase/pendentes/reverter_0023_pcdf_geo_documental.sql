-- Reversão compensatória. As ressalvas voltam à fila e o histórico permanece auditável.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '5s';
SELECT pg_advisory_xact_lock(hashtextextended('sentinela-pcdf-local-v1',0));

DO $pre$
BEGIN
  IF NOT sentinela_ambiente.vinculado()
     OR NOT EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0023')
     OR EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='reverter-0023') THEN
    RAISE EXCEPTION 'A reversao exige 0023 ativa no ambiente vinculado.';
  END IF;
END $pre$;

DROP POLICY pendencias_pcdf_geo_documental_leitura ON sentinela.pendencias_revisao;
DROP POLICY tratamento_geo_cartografia ON sentinela.regioes_administrativas;
DROP POLICY tratamento_geo_origem ON sentinela.linhas_origem;
DROP POLICY tratamento_geo_retiradas ON sentinela_ocorrencias_manual.naturezas_retiradas;
REVOKE SELECT (id, limite, referencia_cartografica) ON sentinela.regioes_administrativas FROM sentinela_pcdf_historico_owner;
REVOKE SELECT (associacao_id) ON sentinela_ocorrencias_manual.naturezas_retiradas FROM sentinela_pcdf_historico_owner;
REVOKE USAGE ON SCHEMA extensions,sentinela_ocorrencias_manual FROM sentinela_pcdf_historico_owner;
REVOKE EXECUTE ON FUNCTION sentinela_pcdf_revisao.estado_geo(text,text), sentinela_pcdf_revisao.informado(text),
  sentinela_pcdf_revisao.decimal_geo(text,integer) FROM sentinela_pcdf_historico_owner;
REVOKE USAGE ON SCHEMA sentinela_pcdf_historico FROM sentinela_revisao_owner;
GRANT CREATE ON SCHEMA sentinela_pcdf_historico TO sentinela_pcdf_historico_owner;
SET LOCAL ROLE sentinela_pcdf_historico_owner;
DROP POLICY coorte_geo_revisao ON sentinela_pcdf_historico.tratamento_pendencias;
REVOKE SELECT (pendencia_id,regra) ON sentinela_pcdf_historico.tratamento_pendencias FROM sentinela_revisao_owner;
DROP FUNCTION sentinela_pcdf_historico.tratar_lote(uuid,text);
ALTER FUNCTION sentinela_pcdf_historico.tratar_lote_utm_v1(uuid,text) RENAME TO tratar_lote;
GRANT EXECUTE ON FUNCTION sentinela_pcdf_historico.tratar_lote(uuid,text) TO sentinela_local_admin;
DROP FUNCTION sentinela_pcdf_historico.situacao_tratamento();
ALTER FUNCTION sentinela_pcdf_historico.situacao_tratamento_utm_v1() RENAME TO situacao_tratamento;
GRANT EXECUTE ON FUNCTION sentinela_pcdf_historico.situacao_tratamento() TO sentinela_local_admin,sentinela_local_operator;
DROP FUNCTION sentinela_pcdf_historico.tratar_geo_documental(uuid,text);
DROP FUNCTION sentinela_pcdf_historico.classificar_geo_documental(uuid);
RESET ROLE;
REVOKE CREATE ON SCHEMA sentinela_pcdf_historico FROM sentinela_pcdf_historico_owner;

INSERT INTO sentinela.eventos_auditoria(ator_tipo,servico,acao,depois,justificativa)
SELECT 'servico','sentinela-pcdf','pcdf.tratamento.revertido',
  jsonb_build_object('versao','pcdf-tratamento-v2','pendenciasRestauradas',count(*),'historicoPreservado',true),
  'Reversão compensatória da projeção GEO documental, sem alterar o tratamento UTM da 0019.'
FROM sentinela_pcdf_historico.tratamento_pendencias WHERE regra='pcdf-geo-crs-documental-v1';
INSERT INTO sentinela.schema_migrations VALUES ('reverter-0023','Reversao da projecao GEO documental PCDF',DEFAULT);
COMMIT;
