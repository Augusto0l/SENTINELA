-- Exibe e filtra a RA declarada pela PCDF quando falta o vínculo territorial.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
SET LOCAL lock_timeout='5s';
DO $check$
BEGIN
  IF NOT sentinela_ambiente.vinculado()
    OR NOT EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0025')
    OR EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0026') THEN
    RAISE EXCEPTION 'Ambiente incompatível com o complemento de RA do painel.';
  END IF;
END
$check$;

SET LOCAL ROLE sentinela_ocorrencias_reader;
CREATE OR REPLACE VIEW sentinela_ocorrencias_local.painel_naturezas WITH (security_invoker=true) AS
SELECT a.ocorrencia_id, a.id AS associacao, a.linha_origem_id,
  coalesce(nullif(btrim(l.natureza_original::text),''), nullif(btrim(n.descricao_original::text),'')) COLLATE "C" AS nome,
  nullif(btrim(l.natureza_padronizada_pcdf::text),'') AS categoria_pcdf,
  CASE WHEN c.status='homologada' THEN c.nome::text END AS categoria,
  nullif(btrim(l.ra_original::text),'') COLLATE "C" AS ra_origem
FROM sentinela.ocorrencia_naturezas a
LEFT JOIN sentinela.linhas_origem l ON l.id=a.linha_origem_id
LEFT JOIN sentinela.naturezas_criminais n ON n.id=a.natureza_id
LEFT JOIN sentinela.mapeamentos_natureza m ON m.id=a.mapeamento_id
LEFT JOIN sentinela.categorias_criminais c ON c.id=m.categoria_id;

-- Estende as duas consultas instaladas preservando proprietário, privilégios e regras de revisão.
DO $patch$
DECLARE
  resumo text := pg_get_functiondef('sentinela_ocorrencias_local.painel_resumo()'::regprocedure);
  lista text := pg_get_functiondef('sentinela_ocorrencias_local.painel_lista(jsonb,integer,text,text)'::regprocedure);
  antigo_resumo text := $x$    'naturezasOriginais',$x$;
  novo_resumo text := $x$    'rasOriginais',coalesce((SELECT jsonb_agg(ra_origem ORDER BY ra_origem) FROM
      (SELECT DISTINCT ra_origem FROM naturezas WHERE ra_origem IS NOT NULL) r),'[]'),
    'naturezasOriginais',$x$;
  antigo_alvo text := $x$    WITH alvo AS MATERIALIZED (
      SELECT c.id,c.identificacao,c.data,c.hora,c.ra,c.local,c.situacao
      FROM sentinela_ocorrencias_local.consolidadas c
      WHERE ($1->>'identificacao'$x$;
  novo_alvo text := $x$    WITH ras AS (
      SELECT ocorrencia_id,string_agg(DISTINCT ra_origem,' · ' ORDER BY ra_origem) AS nomes,
        bool_or(ra_origem=($1->>'raOriginal') COLLATE "C") AS selecionada
      FROM sentinela_ocorrencias_local.painel_naturezas
      WHERE $4='ra' OR $1 ? 'raOriginal'
      GROUP BY ocorrencia_id
    ), alvo AS MATERIALIZED (
      SELECT c.id,c.identificacao,c.data,c.hora,coalesce(c.ra,r.nomes) AS ra,c.local,c.situacao
      FROM sentinela_ocorrencias_local.consolidadas c LEFT JOIN ras r ON r.ocorrencia_id=c.id
      WHERE ($1->>'raOriginal' IS NULL OR r.selecionada)
        AND ($1->>'identificacao'$x$;
  antigo_dados text := $x$    ), dados AS (
      SELECT p.*,n.nomes,n.padronizada,f.competencia,f.ordinal,$x$;
  novo_dados text := $x$    ), ras_pagina AS (
      SELECT ocorrencia_id,string_agg(DISTINCT ra_origem,' · ' ORDER BY ra_origem) AS nomes
      FROM vinculos_pagina GROUP BY ocorrencia_id
    ), dados AS (
      SELECT p.*,n.nomes,n.padronizada,f.competencia,f.ordinal,coalesce(p.ra,ra.nomes) AS ra_exibida,$x$;
  antigo_join text := $x$      LEFT JOIN fontes_pagina f ON f.ocorrencia_id=p.id LEFT JOIN revisao_pagina r ON r.id=p.id$x$;
  novo_join text := antigo_join || E'\n      LEFT JOIN ras_pagina ra ON ra.ocorrencia_id=p.id';
  antigo_json text := $x$      (to_jsonb(p)-'nomes'-'total_revisao') || jsonb_build_object('naturezasOriginais',$x$;
  novo_json text := $x$      (to_jsonb(p)-'nomes'-'total_revisao'-'ra_exibida') || jsonb_build_object('ra',p.ra_exibida,'naturezasOriginais',$x$;
BEGIN
  IF cardinality(string_to_array(resumo,antigo_resumo))<>2
    OR cardinality(string_to_array(resumo,'SELECT ocorrencia_id,nome,categoria FROM'))<>2
    OR cardinality(string_to_array(lista,antigo_alvo))<>2 OR cardinality(string_to_array(lista,antigo_dados))<>2
    OR cardinality(string_to_array(lista,antigo_join))<>2 OR cardinality(string_to_array(lista,antigo_json))<>2
    OR cardinality(string_to_array(lista,'INTO resultado USING filtros,pagina,pode_revisar;'))<>2 THEN
    RAISE EXCEPTION 'Definição das consultas da 0025 diverge da revisão esperada.';
  END IF;
  EXECUTE replace(replace(resumo,antigo_resumo,novo_resumo),'SELECT ocorrencia_id,nome,categoria FROM',
    'SELECT ocorrencia_id,nome,categoria,ra_origem FROM');
  EXECUTE replace(replace(replace(replace(replace(lista,antigo_alvo,novo_alvo),antigo_dados,novo_dados),
    antigo_join,novo_join),antigo_json,novo_json),'INTO resultado USING filtros,pagina,pode_revisar;',
      'INTO resultado USING filtros,pagina,pode_revisar,ordenar;');
END
$patch$;
RESET ROLE;
INSERT INTO sentinela.schema_migrations VALUES ('0026','RA original da PCDF na consulta de ocorrências',DEFAULT);
COMMIT;
