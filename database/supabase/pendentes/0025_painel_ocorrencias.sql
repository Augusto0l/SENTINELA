-- Consultas da página de Ocorrências. Usa o leitor e as políticas de revisão existentes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = pg_catalog, pg_temp;
DO $check$
BEGIN
  IF NOT sentinela_ambiente.vinculado()
     OR (SELECT count(*) FROM sentinela.schema_migrations WHERE versao IN ('0019','0023','0024')) <> 3
     OR EXISTS (SELECT FROM sentinela.schema_migrations WHERE versao='0025') THEN
    RAISE EXCEPTION 'Ambiente incompatível com o painel de ocorrências.';
  END IF;
END
$check$;

SET LOCAL ROLE sentinela_ocorrencias_reader;
CREATE VIEW sentinela_ocorrencias_local.painel_naturezas WITH (security_invoker=true) AS
SELECT a.ocorrencia_id, a.id AS associacao, a.linha_origem_id,
  coalesce(nullif(btrim(l.natureza_original::text),''), nullif(btrim(n.descricao_original::text),'')) COLLATE "C" AS nome,
  nullif(btrim(l.natureza_padronizada_pcdf::text),'') AS categoria_pcdf,
  CASE WHEN c.status='homologada' THEN c.nome::text END AS categoria
FROM sentinela.ocorrencia_naturezas a
LEFT JOIN sentinela.linhas_origem l ON l.id=a.linha_origem_id
LEFT JOIN sentinela.naturezas_criminais n ON n.id=a.natureza_id
LEFT JOIN sentinela.mapeamentos_natureza m ON m.id=a.mapeamento_id
LEFT JOIN sentinela.categorias_criminais c ON c.id=m.categoria_id;

CREATE FUNCTION sentinela_ocorrencias_local.painel_resumo() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
SET jit=off SET enable_nestloop=off SET work_mem='32MB' AS $sql$
  WITH naturezas AS MATERIALIZED (
    SELECT ocorrencia_id,nome,categoria FROM sentinela_ocorrencias_local.painel_naturezas
  ), grupos AS (
    SELECT o.id,count(DISTINCT n.nome) AS total FROM sentinela.ocorrencias o
    LEFT JOIN naturezas n ON n.ocorrencia_id=o.id GROUP BY o.id
  ), totais AS (
    SELECT count(*) AS total,count(*) FILTER(WHERE total=0) AS nenhuma,
      count(*) FILTER(WHERE total=1) AS unica,count(*) FILTER(WHERE total>1) AS multiplas FROM grupos
  ), acesso AS (
    SELECT session_user IN ('sentinela_local_admin','sentinela_local_operator') AS staging
  )
  SELECT jsonb_build_object('canImport',a.staging,'recebidas',NULL,'consolidadas',t.total,
    'pendencias',CASE WHEN a.staging THEN (SELECT count(*) FROM sentinela.pendencias_revisao
      WHERE status IN ('aberta','em_analise')) END,
    'competencias','[]'::jsonb,
    'rasImportadas','[]'::jsonb,'naturezasImportadas','[]'::jsonb,'naturezasConsolidadas','[]'::jsonb,
    'naturezasOriginais',coalesce((SELECT jsonb_agg(nome ORDER BY nome) FROM (SELECT DISTINCT nome FROM naturezas WHERE nome IS NOT NULL) n),'[]'),
    'categoriasConsolidadas',coalesce((SELECT jsonb_agg(categoria ORDER BY categoria) FROM
      (SELECT DISTINCT categoria FROM naturezas WHERE categoria IS NOT NULL) c),'[]'),
    'rasConsolidadas',coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'label',r.nome) ORDER BY r.nome,r.id)
      FROM sentinela.regioes_administrativas r WHERE EXISTS (SELECT FROM sentinela.ocorrencias o WHERE o.ra_id=r.id)),'[]'),
    'distribuicao',jsonb_build_object('nenhuma',t.nenhuma,'unica',t.unica,'multiplas',t.multiplas))
  FROM totais t CROSS JOIN acesso a
$sql$;

CREATE FUNCTION sentinela_ocorrencias_local.painel_lista(filtros jsonb, pagina integer, ordenar text, direcao text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp
SET jit=off SET work_mem='32MB' AS $sql$
DECLARE
  resultado jsonb;
  pode_revisar boolean := session_user IN ('sentinela_local_admin','sentinela_local_operator');
BEGIN
  IF pagina IS NULL OR pagina NOT BETWEEN 1 AND 1000000 OR ordenar IS NULL OR ordenar NOT IN ('data','identificacao','ra')
     OR direcao IS NULL OR direcao NOT IN ('asc','desc') OR jsonb_typeof(filtros) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE='22023';
  END IF;
  IF filtros ? 'pendencias' AND NOT pode_revisar THEN
    RAISE EXCEPTION USING ERRCODE='42501';
  END IF;
  EXECUTE format($query$
    WITH alvo AS MATERIALIZED (
      SELECT c.id,c.identificacao,c.data,c.hora,c.ra,c.local,c.situacao
      FROM sentinela_ocorrencias_local.consolidadas c
      WHERE ($1->>'identificacao' IS NULL OR strpos(lower(concat_ws(' ',c.identificacao,c.id::text)),lower($1->>'identificacao'))>0)
        AND ($1->>'dataInicial' IS NULL OR c.data>=($1->>'dataInicial')::date)
        AND ($1->>'dataFinal' IS NULL OR c.data<=($1->>'dataFinal')::date)
        AND ($1->>'raId' IS NULL OR EXISTS(SELECT FROM sentinela.ocorrencias o WHERE o.id=c.id AND o.ra_id=($1->>'raId')::uuid))
    ), naturezas AS (
      SELECT n.ocorrencia_id,count(DISTINCT n.nome) AS quantidade,
        bool_or(n.nome=($1->>'naturezaOriginal') COLLATE "C") AS natureza,
        bool_or(n.categoria=$1->>'categoria') AS categoria
      FROM sentinela_ocorrencias_local.painel_naturezas n JOIN alvo a ON a.id=n.ocorrencia_id
      WHERE $1 ?| ARRAY['naturezaOriginal','categoria','quantidadeNaturezas'] GROUP BY n.ocorrencia_id
    ), fontes AS (
      SELECT DISTINCT v.ocorrencia_id
      FROM sentinela.ocorrencia_naturezas v JOIN alvo a ON a.id=v.ocorrencia_id
      JOIN sentinela.linhas_staging s ON s.linha_origem_id=v.linha_origem_id
      JOIN sentinela.lotes_importacao l ON l.id=s.lote_id
      WHERE l.competencia=($1->>'competencia'||'-01')::date
    ), revisao AS MATERIALIZED (
      SELECT coalesce(p.ocorrencia_id,a.ocorrencia_id,b.ocorrencia_id) AS id,count(*) AS total
      FROM sentinela.pendencias_revisao p
      LEFT JOIN sentinela.ocorrencia_naturezas a ON a.id=p.associacao_id
      LEFT JOIN sentinela.ocorrencia_naturezas b ON b.linha_origem_id=p.linha_origem_id
      WHERE $3 AND $1 ? 'pendencias' AND p.status IN ('aberta','em_analise')
        AND (p.associacao_id IS NULL OR a.id IS NOT NULL)
      GROUP BY 1
    ), filtradas AS MATERIALIZED (
      SELECT a.*,r.total AS total_revisao
      FROM alvo a LEFT JOIN naturezas n ON n.ocorrencia_id=a.id
      LEFT JOIN fontes f ON f.ocorrencia_id=a.id LEFT JOIN revisao r ON $1 ? 'pendencias' AND r.id=a.id
      WHERE ($1->>'naturezaOriginal' IS NULL OR n.natureza)
        AND ($1->>'categoria' IS NULL OR n.categoria)
        AND ($1->>'competencia' IS NULL OR f.ocorrencia_id IS NOT NULL)
        AND CASE $1->>'quantidadeNaturezas' WHEN 'unica' THEN n.quantidade=1
          WHEN 'multiplas' THEN n.quantidade>1 ELSE true END
        AND CASE $1->>'pendencias' WHEN 'com' THEN coalesce(r.total,0)>0 WHEN 'sem' THEN coalesce(r.total,0)=0 ELSE true END
    ), pagina AS MATERIALIZED (
      SELECT * FROM filtradas ORDER BY %1$I %2$s NULLS LAST,id LIMIT 25 OFFSET ($2-1)*25
    ), vinculos_pagina AS MATERIALIZED (
      SELECT v.* FROM sentinela_ocorrencias_local.painel_naturezas v JOIN pagina p ON p.id=v.ocorrencia_id
    ), naturezas_pagina AS (
      SELECT ocorrencia_id,array_agg(DISTINCT nome ORDER BY nome) FILTER(WHERE nome IS NOT NULL) AS nomes,
        CASE WHEN count(DISTINCT nome)=1 THEN min(categoria_pcdf) END AS padronizada
      FROM vinculos_pagina GROUP BY ocorrencia_id
    ), fontes_pagina AS (
      SELECT DISTINCT ON (a.ocorrencia_id) a.ocorrencia_id,to_char(l.competencia,'YYYY-MM') AS competencia,s.registro_csv AS ordinal
      FROM vinculos_pagina a JOIN sentinela.linhas_staging s ON s.linha_origem_id=a.linha_origem_id
      JOIN sentinela.lotes_importacao l ON l.id=s.lote_id
      WHERE $1->>'competencia' IS NULL OR l.competencia=($1->>'competencia'||'-01')::date
      ORDER BY a.ocorrencia_id,l.competencia,s.registro_csv,s.id
    ), revisao_pagina AS (
      SELECT coalesce(p.ocorrencia_id,a.ocorrencia_id,b.ocorrencia_id) AS id,count(*) AS total
      FROM sentinela.pendencias_revisao p
      LEFT JOIN vinculos_pagina a ON a.associacao=p.associacao_id
      LEFT JOIN vinculos_pagina b ON b.linha_origem_id=p.linha_origem_id
      WHERE $3 AND NOT ($1 ? 'pendencias') AND p.status IN ('aberta','em_analise')
        AND (p.associacao_id IS NULL OR a.associacao IS NOT NULL OR EXISTS (
          SELECT FROM sentinela.ocorrencia_naturezas v WHERE v.id=p.associacao_id))
        AND (p.ocorrencia_id=ANY(ARRAY(SELECT id FROM pagina))
          OR p.associacao_id=ANY(ARRAY(SELECT associacao FROM vinculos_pagina))
          OR p.linha_origem_id=ANY(ARRAY(SELECT linha_origem_id FROM vinculos_pagina WHERE linha_origem_id IS NOT NULL)))
      GROUP BY 1
    ), dados AS (
      SELECT p.*,n.nomes,n.padronizada,f.competencia,f.ordinal,
        CASE WHEN $3 THEN coalesce(p.total_revisao,r.total,0) END AS pendencias
      FROM pagina p LEFT JOIN naturezas_pagina n ON n.ocorrencia_id=p.id
      LEFT JOIN fontes_pagina f ON f.ocorrencia_id=p.id LEFT JOIN revisao_pagina r ON r.id=p.id
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM filtradas),'pagina',$2,'itens',coalesce(jsonb_agg(
      (to_jsonb(p)-'nomes'-'total_revisao') || jsonb_build_object('naturezasOriginais',coalesce(to_jsonb(p.nomes),'[]'),
        'natureza',array_to_string(p.nomes,' · '),'origem_id',NULL,'lote',NULL,'arquivo',NULL,'execucao',NULL)
      ORDER BY p.%1$I %2$s NULLS LAST,p.id),'[]')) FROM dados p
  $query$,ordenar,direcao) INTO resultado USING filtros,pagina,pode_revisar;
  RETURN resultado;
END
$sql$;

CREATE FUNCTION sentinela_ocorrencias_local.painel_proveniencia(registro uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $sql$
  SELECT coalesce(jsonb_agg(to_jsonb(v) ORDER BY v.competencia,v.ordinal,v.id),'[]')
  FROM (
    SELECT s.id,l.id AS lote,l.nome_arquivo AS arquivo,to_char(l.competencia,'YYYY-MM') AS competencia,
      s.registro_csv AS ordinal,n.nome AS natureza
    FROM sentinela_ocorrencias_local.painel_naturezas n
    JOIN sentinela.linhas_staging s ON s.linha_origem_id=n.linha_origem_id
    JOIN sentinela.lotes_importacao l ON l.id=s.lote_id
    WHERE n.ocorrencia_id=registro AND session_user IN ('sentinela_local_admin','sentinela_local_operator')
  ) v
$sql$;

REVOKE ALL ON FUNCTION sentinela_ocorrencias_local.painel_resumo(),
  sentinela_ocorrencias_local.painel_lista(jsonb,integer,text,text),
  sentinela_ocorrencias_local.painel_proveniencia(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION sentinela_ocorrencias_local.painel_resumo(),
  sentinela_ocorrencias_local.painel_lista(jsonb,integer,text,text)
  TO sentinela_local_admin,sentinela_local_operator,sentinela_local_analyst;
GRANT EXECUTE ON FUNCTION sentinela_ocorrencias_local.painel_proveniencia(uuid)
  TO sentinela_local_admin,sentinela_local_operator;
RESET ROLE;
INSERT INTO sentinela.schema_migrations VALUES ('0025','Leitura paginada do painel de ocorrências',DEFAULT);
COMMIT;
