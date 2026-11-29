-- Pacote de expurgo separado da migration 0027. Instalação desativada.
-- A política institucional e a qualificação da rotina são pré-requisitos de qualquer ativação.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='5s';

DO $$
BEGIN
  IF NOT sentinela_ambiente.vinculado() OR NOT EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0027') THEN
    RAISE EXCEPTION 'A Lixeira precisa estar instalada em ambiente vinculado.';
  END IF;
END $$;

CREATE ROLE sentinela_lixeira_expurgo NOLOGIN NOINHERIT;
GRANT sentinela_lixeira_expurgo TO postgres WITH INHERIT FALSE,SET TRUE;
GRANT USAGE ON SCHEMA sentinela,sentinela_lixeira,sentinela_ambiente,sentinela_ocorrencias_manual,
  sentinela_ocorrencias_analytics,sentinela_pcdf_historico,sentinela_migracao TO sentinela_lixeira_expurgo;
GRANT EXECUTE ON FUNCTION sentinela_ambiente.vinculado() TO sentinela_lixeira_expurgo;
GRANT SELECT,DELETE ON sentinela.ocorrencias,sentinela.ocorrencia_naturezas,sentinela.linhas_staging,
  sentinela.pendencias_revisao,sentinela.historico_correcoes,sentinela.eventos_auditoria,
  sentinela_ocorrencias_manual.naturezas_retiradas,sentinela_ocorrencias_manual.cadastros,
  sentinela_ocorrencias_analytics.pcdf_pontos,sentinela_lixeira.correcoes TO sentinela_lixeira_expurgo;
GRANT SELECT ON sentinela.linhas_origem,sentinela_migracao.auditoria_origem,
  sentinela_pcdf_historico.tratamento_pendencias,sentinela_lixeira.ciclos TO sentinela_lixeira_expurgo;
GRANT UPDATE (id) ON sentinela.ocorrencias TO sentinela_lixeira_expurgo;
GRANT UPDATE (expurgada_em) ON sentinela_lixeira.ciclos TO sentinela_lixeira_expurgo;

-- Relacionamentos de origem e coortes documentais conservam integralmente suas proteções.
DO $$
DECLARE alvo regclass;
BEGIN
  FOREACH alvo IN ARRAY ARRAY['sentinela.ocorrencias','sentinela.ocorrencia_naturezas','sentinela.linhas_staging',
    'sentinela.pendencias_revisao','sentinela.historico_correcoes','sentinela.eventos_auditoria',
    'sentinela_ocorrencias_manual.naturezas_retiradas','sentinela_ocorrencias_manual.cadastros',
    'sentinela_ocorrencias_analytics.pcdf_pontos','sentinela_lixeira.correcoes']::regclass[]
  LOOP
    EXECUTE format('CREATE POLICY lixeira_expurgo_leitura ON %s FOR SELECT TO sentinela_lixeira_expurgo USING (true)',alvo);
    EXECUTE format('CREATE POLICY lixeira_expurgo_remocao ON %s FOR DELETE TO sentinela_lixeira_expurgo USING (true)',alvo);
  END LOOP;
END $$;
CREATE POLICY lixeira_expurgo_trava ON sentinela.ocorrencias FOR UPDATE TO sentinela_lixeira_expurgo USING (NOT ativo) WITH CHECK (false);
CREATE POLICY lixeira_expurgo_ciclos ON sentinela_lixeira.ciclos FOR SELECT TO sentinela_lixeira_expurgo USING (true);
CREATE POLICY lixeira_expurgo_resultado ON sentinela_lixeira.ciclos FOR UPDATE TO sentinela_lixeira_expurgo USING (true) WITH CHECK (true);
CREATE POLICY lixeira_expurgo_origens ON sentinela.linhas_origem FOR SELECT TO sentinela_lixeira_expurgo USING (true);
CREATE POLICY lixeira_expurgo_arquivo ON sentinela_migracao.auditoria_origem FOR SELECT TO sentinela_lixeira_expurgo USING (true);
CREATE POLICY lixeira_expurgo_coorte ON sentinela_pcdf_historico.tratamento_pendencias FOR SELECT TO sentinela_lixeira_expurgo USING (true);

CREATE TABLE sentinela_lixeira.expurgo_config (
  unico boolean PRIMARY KEY CHECK (unico),
  habilitado boolean NOT NULL DEFAULT false,
  homologacao text CHECK (NOT habilitado OR coalesce(length(btrim(homologacao))>0,false))
);
INSERT INTO sentinela_lixeira.expurgo_config(unico) VALUES (true);
CREATE TABLE sentinela_lixeira.expurgadas (
  ocorrencia_id uuid PRIMARY KEY,
  ciclo_id uuid NOT NULL,
  identidade_sha256 bytea UNIQUE,
  processada_em timestamptz NOT NULL
);
CREATE TABLE sentinela_lixeira.origens_expurgadas (
  linha_origem_id uuid PRIMARY KEY,
  ocorrencia_id uuid NOT NULL REFERENCES sentinela_lixeira.expurgadas(ocorrencia_id)
);
CREATE TABLE sentinela_lixeira.expurgo_auditoria (
  ciclo_id uuid NOT NULL,
  registro_id uuid NOT NULL,
  fonte text NOT NULL,
  acao text NOT NULL,
  responsavel uuid,
  ocorrido_em timestamptz NOT NULL,
  PRIMARY KEY (ciclo_id,fonte,registro_id)
);
CREATE TABLE sentinela_lixeira.expurgo_execucoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ciclo_id uuid NOT NULL,
  executada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  resultado text NOT NULL CHECK (resultado IN ('concluida','falha')),
  codigo_sql text
);
CREATE INDEX expurgo_ultima_tentativa ON sentinela_lixeira.expurgo_execucoes(ciclo_id,executada_em DESC);
REVOKE ALL ON sentinela_lixeira.expurgo_config,sentinela_lixeira.expurgadas,sentinela_lixeira.origens_expurgadas,
  sentinela_lixeira.expurgo_auditoria,sentinela_lixeira.expurgo_execucoes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON sentinela_lixeira.expurgo_config,sentinela_lixeira.expurgadas,sentinela_lixeira.origens_expurgadas TO sentinela_lixeira_expurgo;
GRANT SELECT (ciclo_id,executada_em) ON sentinela_lixeira.expurgo_execucoes TO sentinela_lixeira_expurgo;
GRANT INSERT ON sentinela_lixeira.expurgadas,sentinela_lixeira.origens_expurgadas,
  sentinela_lixeira.expurgo_auditoria,sentinela_lixeira.expurgo_execucoes TO sentinela_lixeira_expurgo;
GRANT SELECT ON sentinela_lixeira.origens_expurgadas TO sentinela_lixeira_owner;

CREATE FUNCTION sentinela_lixeira.chave_importacao(o sentinela.ocorrencias) RETURNS bytea
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE WHEN o.fonte='PCDF' AND o.origem='importacao'
    AND num_nonnulls(nullif(btrim(o.ano_registro),''),nullif(btrim(o.unidade_registro),''),nullif(btrim(o.numero_registro),''))=3
  THEN sha256(convert_to(jsonb_build_array('PCDF',btrim(o.ano_registro),upper(btrim(o.unidade_registro)),btrim(o.numero_registro))::text,'UTF8')) END
$$;
ALTER FUNCTION sentinela_lixeira.chave_importacao(sentinela.ocorrencias) OWNER TO sentinela_lixeira_expurgo;

CREATE FUNCTION sentinela_lixeira.impedir_recriacao() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chave bytea;
BEGIN
  IF TG_TABLE_NAME='ocorrencias' THEN
    chave := sentinela_lixeira.chave_importacao(NEW);
    IF chave IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(encode(chave,'hex'),0)); END IF;
    IF EXISTS (SELECT FROM sentinela_lixeira.expurgadas e WHERE e.ocorrencia_id=NEW.id OR e.identidade_sha256=chave) THEN
      RAISE EXCEPTION 'A ocorrência consta como definitivamente excluída.' USING ERRCODE='23514';
    END IF;
  ELSIF EXISTS (SELECT FROM sentinela_lixeira.origens_expurgadas e WHERE e.linha_origem_id=NEW.linha_origem_id) THEN
    RAISE EXCEPTION 'A origem pertence a uma ocorrência definitivamente excluída.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lixeira_impedir_recriacao BEFORE INSERT ON sentinela.ocorrencias
  FOR EACH ROW EXECUTE FUNCTION sentinela_lixeira.impedir_recriacao();
CREATE TRIGGER lixeira_impedir_novo_vinculo BEFORE INSERT ON sentinela.ocorrencia_naturezas
  FOR EACH ROW WHEN (NEW.linha_origem_id IS NOT NULL) EXECUTE FUNCTION sentinela_lixeira.impedir_recriacao();
ALTER FUNCTION sentinela_lixeira.impedir_recriacao() OWNER TO sentinela_lixeira_expurgo;

DO $$
DECLARE bloqueio text := pg_get_functiondef('sentinela.bloquear_correcao_sem_backend()'::regprocedure);
  imutavel text := pg_get_functiondef('sentinela.impedir_mutacao()'::regprocedure);
BEGIN
  EXECUTE overlay(bloqueio PLACING $pl$BEGIN
    IF current_user='sentinela_lixeira_expurgo' AND session_user='postgres' AND TG_TABLE_SCHEMA='sentinela'
      AND TG_OP='DELETE' AND TG_TABLE_NAME IN ('ocorrencias','linhas_staging','pendencias_revisao','ocorrencia_naturezas')
    THEN RETURN NULL; END IF;
$pl$ FROM strpos(bloqueio,'BEGIN') FOR 5);
  EXECUTE overlay(imutavel PLACING $pl$BEGIN
    IF current_user='sentinela_lixeira_expurgo' AND session_user='postgres' AND TG_TABLE_SCHEMA='sentinela'
      AND TG_OP='DELETE' AND TG_TABLE_NAME IN ('eventos_auditoria','historico_correcoes') THEN RETURN OLD; END IF;
$pl$ FROM strpos(imutavel,'BEGIN') FOR 5);
END $$;

CREATE FUNCTION sentinela_lixeira.expurgar_vencidas(limite integer DEFAULT 30) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  c sentinela_lixeira.ciclos;
  o sentinela.ocorrencias;
  candidato record;
  associacoes uuid[];
  origens uuid[];
  staging uuid[];
  pendencias uuid[];
  correcoes uuid[];
  chave bytea;
  concluidas integer := 0;
  falhas integer := 0;
BEGIN
  IF session_user<>'postgres' OR NOT sentinela_ambiente.vinculado() THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (SELECT FROM sentinela_lixeira.expurgo_config WHERE unico AND habilitado) THEN
    RETURN jsonb_build_object('estado','desativado','concluidas',0,'falhas',0);
  END IF;
  IF limite IS NULL OR limite NOT BETWEEN 1 AND 100 THEN RAISE EXCEPTION USING ERRCODE='22023'; END IF;
  FOR candidato IN
    SELECT c0.id,c0.ocorrencia_id FROM sentinela_lixeira.ciclos c0 JOIN sentinela.ocorrencias o0 ON o0.id=c0.ocorrencia_id
    LEFT JOIN LATERAL (SELECT e.executada_em FROM sentinela_lixeira.expurgo_execucoes e
      WHERE e.ciclo_id=c0.id ORDER BY e.executada_em DESC LIMIT 1) tentativa ON true
    WHERE c0.expira_em<=statement_timestamp() AND c0.restaurada_em IS NULL AND c0.expurgada_em IS NULL AND NOT o0.ativo
      AND (tentativa.executada_em IS NULL OR tentativa.executada_em<=statement_timestamp()-interval '1 day')
    ORDER BY tentativa.executada_em NULLS FIRST,c0.expira_em,c0.id LIMIT limite FOR UPDATE OF o0 SKIP LOCKED
  LOOP
    BEGIN
      SELECT * INTO c FROM sentinela_lixeira.ciclos WHERE id=candidato.id
        AND restaurada_em IS NULL AND expurgada_em IS NULL AND expira_em<=statement_timestamp() FOR UPDATE;
      IF NOT FOUND THEN CONTINUE; END IF;
      SELECT * INTO o FROM sentinela.ocorrencias WHERE id=c.ocorrencia_id AND NOT ativo;
      IF NOT FOUND THEN CONTINUE; END IF;
      SELECT coalesce(array_agg(id),'{}'),coalesce(array_agg(linha_origem_id) FILTER (WHERE linha_origem_id IS NOT NULL),'{}')
        INTO associacoes,origens FROM sentinela.ocorrencia_naturezas WHERE ocorrencia_id=o.id;
      staging := ARRAY(SELECT id FROM sentinela.linhas_staging WHERE ocorrencia_id=o.id AND associacao_id=ANY(associacoes));
      pendencias := ARRAY(SELECT id FROM sentinela.pendencias_revisao WHERE ocorrencia_id=o.id OR associacao_id=ANY(associacoes));
      correcoes := ARRAY(SELECT id FROM sentinela.historico_correcoes WHERE ocorrencia_id=o.id
        OR associacao_id=ANY(associacoes) OR staging_id=ANY(staging) OR pendencia_id=ANY(pendencias));
      -- Um vínculo arquivado não pode ser descartado sem decisão de retenção específica.
      IF EXISTS (SELECT FROM sentinela_migracao.auditoria_origem
        WHERE ocorrencia_id=o.id OR pendencia_id=ANY(pendencias) OR correcao_id=ANY(correcoes))
        OR EXISTS (SELECT FROM sentinela_pcdf_historico.tratamento_pendencias WHERE pendencia_id=ANY(pendencias)) THEN
        RAISE EXCEPTION USING ERRCODE='P0028',MESSAGE='Vínculo documental exige retenção específica';
      END IF;
      chave := sentinela_lixeira.chave_importacao(o);
      -- O importador adquire a mesma trava antes de inserir a identidade tombada.
      IF chave IS NOT NULL AND NOT pg_try_advisory_xact_lock(hashtextextended(encode(chave,'hex'),0)) THEN
        RAISE EXCEPTION USING ERRCODE='55P03';
      END IF;
      INSERT INTO sentinela_lixeira.expurgadas VALUES (o.id,c.id,chave,clock_timestamp());
      INSERT INTO sentinela_lixeira.origens_expurgadas
        SELECT origem,o.id FROM unnest(origens) origem;
      INSERT INTO sentinela_lixeira.expurgo_auditoria
        SELECT c.id,id,'auditoria',acao,usuario_id,registrado_em FROM sentinela.eventos_auditoria
        WHERE ocorrencia_id=o.id OR pendencia_id=ANY(pendencias) OR correcao_id=ANY(correcoes);
      INSERT INTO sentinela_lixeira.expurgo_auditoria
        SELECT c.id,id,'correcao',campo,responsavel_id,corrigido_em FROM sentinela.historico_correcoes WHERE id=ANY(correcoes);

      DELETE FROM sentinela.eventos_auditoria WHERE ocorrencia_id=o.id OR pendencia_id=ANY(pendencias) OR correcao_id=ANY(correcoes);
      DELETE FROM sentinela.historico_correcoes WHERE id=ANY(correcoes);
      DELETE FROM sentinela.pendencias_revisao WHERE id=ANY(pendencias);
      DELETE FROM sentinela.linhas_staging WHERE id=ANY(staging);
      DELETE FROM sentinela_ocorrencias_manual.naturezas_retiradas WHERE associacao_id=ANY(associacoes);
      DELETE FROM sentinela_ocorrencias_manual.cadastros WHERE ocorrencia_id=o.id;
      DELETE FROM sentinela_ocorrencias_analytics.pcdf_pontos WHERE ocorrencia_id=o.id;
      DELETE FROM sentinela_lixeira.correcoes WHERE ocorrencia_id=o.id;
      DELETE FROM sentinela.ocorrencia_naturezas WHERE id=ANY(associacoes);
      DELETE FROM sentinela.ocorrencias WHERE id=o.id AND NOT ativo;
      IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='40001'; END IF;
      UPDATE sentinela_lixeira.ciclos SET expurgada_em=clock_timestamp() WHERE id=c.id;
      INSERT INTO sentinela_lixeira.expurgo_execucoes(ciclo_id,resultado) VALUES (c.id,'concluida');
      concluidas := concluidas+1;
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO sentinela_lixeira.expurgo_execucoes(ciclo_id,resultado,codigo_sql) VALUES (candidato.id,'falha',SQLSTATE);
      falhas := falhas+1;
    END;
  END LOOP;
  RETURN jsonb_build_object('estado','processado','concluidas',concluidas,'falhas',falhas);
END $$;
ALTER FUNCTION sentinela_lixeira.expurgar_vencidas(integer) OWNER TO sentinela_lixeira_expurgo;
REVOKE EXECUTE ON FUNCTION sentinela_lixeira.expurgar_vencidas(integer),sentinela_lixeira.chave_importacao(sentinela.ocorrencias),
  sentinela_lixeira.impedir_recriacao() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_lixeira.expurgar_vencidas(integer) TO postgres;

-- Linhas originais arquivadas permanecem consultáveis como fonte, fora da fila operacional.
CREATE OR REPLACE FUNCTION sentinela_lixeira.ocultos(tipo text) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT CASE tipo WHEN 'ocorrencias' THEN
    ARRAY(SELECT c.ocorrencia_id FROM sentinela_lixeira.ciclos c WHERE c.restaurada_em IS NULL AND c.expurgada_em IS NULL)
  ELSE ARRAY(
    SELECT CASE WHEN tipo='origens' THEN a.linha_origem_id ELSE a.id END
    FROM sentinela_lixeira.ciclos c JOIN sentinela.ocorrencia_naturezas a ON a.ocorrencia_id=c.ocorrencia_id
    WHERE c.restaurada_em IS NULL AND c.expurgada_em IS NULL AND (tipo<>'origens' OR a.linha_origem_id IS NOT NULL)
    UNION ALL SELECT e.linha_origem_id FROM sentinela_lixeira.origens_expurgadas e WHERE tipo='origens'
  ) END
$$;
COMMIT;

-- Após homologação formal e autorização independente, habilitar pg_cron e programar:
-- SELECT cron.schedule('sentinela-expurgo-ocorrencias','30 6 * * *','SELECT sentinela_lixeira.expurgar_vencidas(30)');
-- A chave e o registro de homologação na tabela expurgo_config devem ser definidos por postgres.
