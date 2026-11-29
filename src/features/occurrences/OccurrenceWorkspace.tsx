"use client"

import { useCallback, useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react"
import Button from "@/components/ui/button"
import ViewAction from "@/components/ui/view-action"
import Header from "@/components/Header"
import NavigationIcon, { type NavigationIconName } from "@/components/NavigationIcon"
import Dialog, { DialogClose, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Fields, ImportDialog, Pager, formatCount, formatMonth } from "@/features/import/ImportUi"
import { fieldCategory, pcdfFieldGroups } from "@/features/import/PcdfRecords"
import ReadError from "@/features/occurrences/ReadError"
import useRead from "@/features/occurrences/use-read"
import { readConsolidatedOccurrence, readLocalConsultation, readManagement } from "@/features/occurrences/client"
import { occurrenceMapPosition, type OccurrenceMapPosition } from "@/features/occurrences/map-link"
import { managedOccurrence } from "@/contracts/occurrence-management"
import { manualMeans } from "@/contracts/manual-occurrences"
import {
  type LocalOccurrenceRow, type LocalOccurrencesListQuery, type LocalOccurrenceSummary,
  importedOccurrenceDetail, occurrenceOrigins, localOccurrenceList, localOccurrenceSummary, localOccurrencesQuery,
} from "@/contracts/local-occurrences"
import styles from "./OccurrenceWorkspace.module.css"
import { AssociationHistory, ImportedFiles, OccurrenceAction } from "@/features/occurrences/OccurrenceManagement"
import OccurrenceOverview from "./OccurrenceOverview"
import OccurrenceTrash, { OccurrenceLifecycleAction } from "./OccurrenceTrash"

const tabs = [
  { id: "consolidadas", label: "Todas as ocorrências", icon: "list" },
  { id: "pendencias", label: "Pendências", icon: "alert" },
  { id: "manuais", label: "Cadastro manual", icon: "plus" },
  { id: "arquivos", label: "Arquivos importados", icon: "folder" },
  { id: "lixeira", label: "Lixeira", icon: "trash" },
] as const
type WorkspaceTab = (typeof tabs)[number]["id"]
const areaLabels = { consolidadas: "Todas as ocorrências", pendencias: "Pendências", manuais: "Cadastro manual" } as const
const stateNames = {
  recebida: "Recebida", apta: "Apta", bloqueada: "Bloqueada", consolidada: "Consolidada", reenviada: "Reenviada",
  em_revisao: "Em revisão",
} as const
const issueStates = { aberta: "Aberta", em_analise: "Em análise", resolvida: "Resolvida", encerrada_sem_solucao: "Encerrada sem solução" }
const issuePriorities = { alta: "alta", media: "média", baixa: "baixa" }
const importedFieldLabels: Record<string, string> = {
  ano_registro: "Ano do registro", unidade_registro: "Unidade de registro", numero_registro: "Número do registro",
  ocorrencia_chave: "Chave da ocorrência", ano_fato: "Ano do fato", data_inicio_fato_original: "Data e hora originais do início do fato",
  data: "Data do fato", horario: "Horário do fato", natureza_original: "Natureza criminal original", crime_tentado: "Crime tentado",
  natureza_padronizada_pcdf: "Natureza padronizada pela PCDF", natureza_sentinela_codigo: "Código da natureza no SENTINELA",
  classificacao_status: "Situação da classificação", versao_mapeamento: "Versão do mapeamento",
  cidade_endereco_original: "Cidade original", ra_original: "Região Administrativa original", area_endereco_original: "Área do endereço original",
  quadra_endereco_original: "Quadra original", ra_codigo: "Código da Região Administrativa", local: "Local do fato",
  latitude_geo_original: "Latitude geográfica original", longitude_geo_original: "Longitude geográfica original",
  latitude_utm_original: "Latitude UTM original", longitude_utm_original: "Longitude UTM original",
  latitude: "Latitude", longitude: "Longitude", coordenada_status: "Situação das coordenadas",
  flagrante: "Flagrante", unidade_apuracao: "Unidade de apuração", fonte: "Fonte do registro",
  linha_origem_id: "Identificador da linha de origem", linha_xml: "Linha do XML", aba_origem: "Aba de origem",
  versao_tratamento: "Versão do tratamento",
}
const importedFieldLabel = (name: string) => Object.prototype.hasOwnProperty.call(importedFieldLabels, name)
  ? `${importedFieldLabels[name]} (${name})` : name
const empty = { identificacao: "", ra: "", natureza: "", categoria: "", competencia: "", quantidade: "", pendencias: "", dataInicial: "", dataFinal: "" }
const civilDate = (value: string | null) => value ? value.split("-").reverse().join("/") : "—"
const sortDefault = { ordenar: "data", direcao: "desc" } as const

function SummaryItem({ icon, label, children }: { icon: NavigationIconName; label: string; children: ReactNode }) {
  return <div className={styles.summaryItem}>
    <NavigationIcon name={icon} size={21} />
    <dt>{label}</dt>
    <dd>{children}</dd>
  </div>
}

function ImportedDetail({ row, manage }: { row: { id: string; identificacao: string | null }; manage: boolean }) {
  const [retry, setRetry] = useState(0)
  const read = useCallback((signal: AbortSignal) =>
    readLocalConsultation({ view: "detalhe", area: "importados", id: row.id }, importedOccurrenceDetail, signal), [row.id])
  const state = useRead(row.id + ":" + retry, read)
  const readHistory = useCallback((signal: AbortSignal) => manage
    ? readManagement({ view: "importados", id: row.id }, managedOccurrence, signal) : Promise.resolve(undefined), [manage, row.id])
  const history = useRead(row.id + ":" + retry, readHistory)
  const record = state.data
  return <div aria-busy={state.loading}>
      {state.loading && <p role="status">Carregando detalhes…</p>}
      {state.error && <ReadError error={state.error} retry={() => setRetry(n => n + 1)} />}
      {record && <ImportedAssociation row={row} record={record} review={<>
        {history.data && <AssociationHistory data={history.data} />}
        {manage && history.error && <ReadError error={history.error} retry={() => setRetry(n => n + 1)} />}
      </>} />}
  </div>
}

function ImportedAssociation({ row, record, review }: {
  row: { identificacao: string | null }; record: ReturnType<typeof importedOccurrenceDetail.parse>; review: ReactNode;
}) {
  const [identification, dates, nature, location, coordinates, complementary, technical] = pcdfFieldGroups
  const fields = (names: readonly string[]) => names.filter(name => Object.prototype.hasOwnProperty.call(record.campos, name))
    .map(name => ({ label: importedFieldLabel(name), value: record.campos[name] }))
  const technicalFields = fields(technical[1])
  const natureFields = [...nature[1], "natureza_padronizada_pcdf", "natureza_sentinela_codigo", "classificacao_status", "versao_mapeamento",
    ...location[1], ...coordinates[1]]
  const otherFields = fields([...complementary[1], ...Object.keys(record.campos).filter(name => !fieldCategory.has(name))]
    .filter(name => !natureFields.includes(name)))
  const total = record.pendencias.length
  const tabs = [
    { label: `Pendências (${formatCount(total)})`, content: <>
      <div className={styles.associationPanelHeading}>
        <span className={styles.associationIcon}><NavigationIcon name="alert" size={19} /></span>
        <h3>Pendências registradas</h3>
      </div>
      {total ? <ul className={styles.associationIssues}>{record.pendencias.map(issue =>
        <li key={issue.campo + ":" + issue.regra}>
          <span className={styles.issueIcon}><NavigationIcon name="alert" size={20} /></span>
          <div><strong>{importedFieldLabel(issue.campo)}</strong>
            <small>{issueStates[issue.situacao]} · Prioridade {issuePriorities[issue.prioridade]}</small>
            <p>{issue.motivo.replace(/_/g, " ")}</p>
          </div>
        </li>)}</ul> : <p className={styles.associationEmpty}>Nenhuma pendência registrada para esta linha.</p>}
    </> },
    { label: "Proveniência", content: <>
      <Fields items={[
        { label: "Arquivo", value: record.arquivo },
        { label: "Linha de origem", value: <span className={styles.associationId}>{record.origemId}</span> },
        { label: "Linha de staging", value: <span className={styles.associationId}>{record.stagingId}</span> },
        { label: "Registro no CSV", value: formatCount(record.ordinal) },
        { label: "Lote", value: <span className={styles.associationId}>{record.lote}</span> },
        { label: "Execução", value: <span className={styles.associationId}>{record.execucao}</span> },
      ]} />
      {technicalFields.length > 0 && <><h3>{technical[0]}</h3><Fields items={technicalFields} /></>}
      {review}
    </> },
    { label: identification[0], content: <Fields items={fields(identification[1])} /> },
    { label: "Natureza e local", content: <Fields items={fields(natureFields)} /> },
    { label: dates[0], content: <Fields items={fields(dates[1])} /> },
    { label: "Demais campos", content: <Fields items={otherFields} /> },
  ]
  return <>
    <dl className={styles.associationSummary} aria-label="Resumo da associação">
      <SummaryItem label="Identificação" icon="hash">
        <strong>{row.identificacao || "Registro " + formatCount(record.ordinal)}</strong>
        {row.identificacao && <small>Registro {formatCount(record.ordinal)}</small>}
      </SummaryItem>
      <SummaryItem label="Competência" icon="calendar">{formatMonth(record.competencia)}</SummaryItem>
      <SummaryItem label="Situação" icon="layers">
        <span className={styles.state} data-state={record.situacao}>{stateNames[record.situacao]}</span>
      </SummaryItem>
    </dl>
    <DetailTabs label="Detalhes da associação" tabs={tabs} />
  </>
}

function DetailTabs({ label, tabs }: { label: string; tabs: { label: string; content: ReactNode }[] }) {
  const id = useId()
  const [active, setActive] = useState(0)
  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1
    const next = { ArrowLeft: index === 0 ? last : index - 1,
      ArrowRight: index === last ? 0 : index + 1, Home: 0, End: last }[event.key]
    if (next === undefined) return
    event.preventDefault()
    setActive(next)
    event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus()
  }
  return <>
    <div className={`${styles.switcher} ${styles.associationTabs}`} role="tablist" aria-label={label}>
      {tabs.map(({ label }, index) => <button key={label} type="button" role="tab" id={`${id}-tab-${index}`}
        aria-selected={active === index} aria-controls={`${id}-panel-${index}`} tabIndex={active === index ? 0 : -1}
        onClick={() => setActive(index)} onKeyDown={event => moveTab(event, index)}>{label}</button>)}
    </div>
    {tabs.map(({ label, content }, index) => <section key={label} role="tabpanel" id={`${id}-panel-${index}`}
      aria-labelledby={`${id}-tab-${index}`} className={styles.associationPanel} hidden={active !== index} tabIndex={0}>
      {active === index && content}
    </section>)}
  </>
}

function Provenance({ id, identificacao, manage }: { id: string; identificacao: string | null; manage: boolean }) {
  const [originId, setOriginId] = useState("")
  const [retry, setRetry] = useState(0)
  const read = useCallback((signal: AbortSignal) =>
    readLocalConsultation({ view: "proveniencia", id }, occurrenceOrigins, signal), [id])
  const { data, loading, error } = useRead(id + ":" + retry, read)
  if (loading) return <p role="status">Carregando registros de origem…</p>
  if (error) return <ReadError error={error} retry={() => setRetry(value => value + 1)} />
  if (!data?.length) return <p>Nenhum registro de origem vinculado.</p>
  const current = data.find(item => item.id === originId) ?? data[0]
  return <>
    <div className={styles.filterGrid}><label>Registro de origem
      <select value={current.id} onChange={event => setOriginId(event.target.value)}>
        {data.map(item => <option key={item.id} value={item.id}>
          {item.arquivo} · Registro {formatCount(item.ordinal)}{item.natureza ? " · " + item.natureza : ""}
        </option>)}
      </select></label>
    </div>
    <ImportedDetail key={current.id} row={{ id: current.id, identificacao }} manage={manage} />
  </>
}

export function ConsolidatedDetail({ id, area, onClose, mapPosition, fromMap = false, provenance }: {
  id: string; area: "consolidadas" | "manuais"; onClose: () => void;
  mapPosition?: OccurrenceMapPosition; fromMap?: boolean;
  provenance?: { allowed: boolean; manage: boolean };
}) {
  const [retry, setRetry] = useState(0)
  const [linkedPosition] = useState(() => fromMap ? occurrenceMapPosition(id) : undefined)
  const position = mapPosition ?? linkedPosition
  const read = useCallback((signal: AbortSignal) =>
    readConsolidatedOccurrence(id, area, signal), [area, id])
  const state = useRead(id + ":" + retry, read)
  const record = state.data
  const unverifiedPcdf = fromMap && record?.fonte === "PCDF" && record.origem === "importacao" && record.localizacaoStatus !== "validada"
  const summary = record && <>
      <Fields items={[
        { label: "Identificação", value: record.identificacao ?? record.id }, { label: "Fonte", value: record.fonte },
        { label: "Data", value: civilDate(record.data) }, { label: "Horário", value: record.hora },
        { label: "Região Administrativa", value: record.ra ?? (position?.raName ? `${position.raName} (pela posição do ponto no mapa)` : null) },
        { label: "Local", value: record.local },
        // PCDF points are published by decision while their source CRS remains unproven; only validated locations say so.
        { label: "Situação da localização", value: position && record.localizacaoStatus !== "validada"
          ? "Publicada no mapa; CRS de origem sem comprovação formal"
          : unverifiedPcdf ? "CRS de origem sem comprovação formal" : position ? "Localização validada" : record.localizacaoStatus },
        ...(record.localizacaoConfirmada === undefined ? [] : [{ label: "Ponto confirmado", value: record.localizacaoConfirmada ? "Sim" : "Não" }]),
        { label: "Unidade de apuração", value: record.unidadeApuracao },
        { label: "Latitude", value: position?.latitude ?? record.latitude }, { label: "Longitude", value: position?.longitude ?? record.longitude },
        ...(record.situacao ? [{ label: "Situação", value: stateNames[record.situacao] }] : []),
      ]} />
      {record.endereco && <section className={styles.detailGroup}><h3>Endereço do fato</h3>
        <Fields items={[
          { label: "Endereço", value: record.endereco.endereco },
          { label: "Bairro / Setor", value: record.endereco.bairroOuSetor },
          { label: "CEP", value: record.endereco.cep },
          { label: "Número", value: record.endereco.numero },
          { label: "Complemento", value: record.endereco.complemento },
          { label: "Referência", value: record.endereco.referencia },
        ]} />
      </section>}
  </>
  const natures = record && <section className={styles.detailGroup}><h3>Naturezas vinculadas</h3>
        {record.naturezas.length ? <ul>{record.naturezas.map((item, index) =>
          <li key={index}>{item.nome}
            {item.categoria !== undefined && (item.categoria ? ` · Categoria: ${item.categoria}`
              : item.classificacao === "conflitante" ? " · Categoria: indeterminada (requer revisão)" : " · Categoria: não classificada")}
            {area === "manuais" && (item.crimeTentado === null ? " · Tentativa não informada" : item.crimeTentado ? " · Tentativa: sim" : " · Tentativa: não")}
          </li>)}</ul>
          : <p>Nenhuma natureza vinculada.</p>}
      </section>
  const crime = record?.dadosCrime && <section className={styles.detailGroup}><h3>Dados do crime</h3>
        <Fields items={[
          { label: "Descrição do fato", value: record.dadosCrime.descricao },
          { label: "Meio empregado", value: record.dadosCrime.meio && manualMeans[record.dadosCrime.meio] },
          { label: "Quantidade de vítimas", value: record.dadosCrime.vitimas },
          { label: "Quantidade de autores", value: record.dadosCrime.autores },
          { label: "Observações adicionais", value: record.dadosCrime.observacoes },
        ]} />
  </section>
  const title = area === "manuais" ? "Detalhes do cadastro manual" : "Detalhes da ocorrência consolidada"
  if (provenance) return <Dialog className={styles.associationDialog} onClose={onClose}>
    <header className={styles.associationHeader}>
      <span className={styles.associationIcon}><NavigationIcon name="records" size={28} /></span>
      <div><DialogTitle className={styles.associationTitle}>{title}</DialogTitle>
        <DialogDescription className={styles.associationDescription}>{record?.identificacao ?? "Dados da ocorrência"}</DialogDescription></div>
      <DialogClose className={styles.associationClose} aria-label="Fechar detalhes"><NavigationIcon name="close" /></DialogClose>
    </header>
    <div className={styles.associationBody} aria-busy={state.loading}>
      {state.loading && <p role="status">Carregando detalhes…</p>}
      {state.error && <ReadError error={state.error} retry={() => setRetry(n => n + 1)} />}
      {record && <DetailTabs label="Detalhes da ocorrência" tabs={[
        { label: "Identificação e local", content: <>{summary}{crime}</> },
        { label: "Naturezas", content: natures },
        ...(provenance.allowed && record.origem === "importacao" ? [{ label: "Proveniência e pendências",
          content: <Provenance id={id} identificacao={record.identificacao} manage={provenance.manage} /> }] : []),
      ]} />}
    </div>
  </Dialog>
  return <ImportDialog title={title} onClose={onClose}>
    {state.loading && <p role="status">Carregando detalhes…</p>}
    {state.error && <ReadError error={state.error} retry={() => setRetry(n => n + 1)} />}
    {summary}{natures}{crime}
  </ImportDialog>
}

function Consultation({ tab, active, summary, onRetry, cycle, summaryFailed, manualId, manage, admin, lifecycle, onChanged }: {
  tab: keyof typeof areaLabels; active: boolean; summary?: LocalOccurrenceSummary; onRetry: () => void
  cycle: number; summaryFailed: boolean; manualId?: string; manage: boolean; admin: boolean; lifecycle: boolean; onChanged: () => void
}) {
  const pending = tab === "pendencias"
  const manual = tab === "manuais"
  const area = manual ? "manuais" : "consolidadas"
  const enhanced = !manual && summary?.distribuicao !== undefined
  const [draft, setDraft] = useState(manual && manualId ? { ...empty, identificacao: manualId } : empty)
  const [validation, setValidation] = useState("")
  const [draftAdvanced, setDraftAdvanced] = useState(false)
  const [query, setQuery] = useState<Exclude<LocalOccurrencesListQuery, { view: "importados" }>>({ view: area, pagina: 1, ...sortDefault,
    ...(manual && manualId && { identificacao: manualId }) })
  const [selected, setSelected] = useState<LocalOccurrenceRow>()
  const [action, setAction] = useState<{ id: string; edit: boolean; publish?: boolean }>()
  const [openId, setOpenId] = useState(manual ? manualId : undefined)
  const editable = !!summary && (!pending || (summary.canImport && enhanced))
  const enabled = editable && active
  const read = useCallback((signal: AbortSignal) => {
    if (!enabled) return Promise.resolve(undefined)
    return readLocalConsultation(enhanced
      ? { ...query, view: "painel-lista", ...(pending && { pendencias: "com" }) }
      : query, localOccurrenceList, signal)
  }, [enabled, enhanced, pending, query])
  const { loading, data, error } = useRead(JSON.stringify(query) + ":" + enabled, read, cycle)

  const change = (field: keyof typeof empty, value: string) => setDraft(current => ({ ...current, [field]: value }))
  function apply(event: FormEvent) {
    event.preventDefault()
    const { ra, natureza, categoria, competencia, quantidade, pendencias, ...common } = draft
    const filters = { ...common, ...(!manual && (enhanced
      ? { ...(ra.startsWith("pcdf:") ? { raOriginal: ra.slice(5) } : { raId: ra }),
          naturezaOriginal: natureza, categoria, competencia, quantidadeNaturezas: quantidade, pendencias }
      : { raId: ra, naturezaId: natureza, categoria })) }
    const input = Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== ""))
    const result = localOccurrencesQuery.safeParse({ ...input, view: enhanced ? "painel-lista" : area,
      pagina: 1, ordenar: query.ordenar, direcao: query.direcao })
    if (!result.success || !("pagina" in result.data) || result.data.view === "importados")
      return setValidation("Revise a identificação e o intervalo de datas.")
    setValidation("")
    setQuery(result.data)
  }
  function clear() {
    setDraft(empty)
    setValidation("")
    setQuery({ view: area, pagina: 1, ...sortDefault })
  }
  function sort(field: "data" | "identificacao" | "ra") {
    setQuery(current => ({ ...current, pagina: 1, ordenar: field,
      direcao: current.ordenar === field && current.direcao === "asc" ? "desc" : "asc" }))
  }
  const ariaSort = (field: string) => query.ordenar === field ? (query.direcao === "asc" ? "ascending" : "descending") : undefined
  const natures = summary?.naturezasOriginais?.map(label => ({ id: label, label })) ?? summary?.naturezasConsolidadas ?? []
  const categories = summary?.categoriasConsolidadas ?? []
  const label = areaLabels[tab]
  const labelId = "consulta-title-" + tab
  const fieldTitle = (icon: NavigationIconName, text: string) => <span className={styles.fieldTitle}>
    <NavigationIcon name={icon} size={18} />{text}
  </span>
  return <section id={"consulta-" + tab} aria-labelledby={labelId} hidden={!active} className={styles.tabPanel}>
    {summary && pending && !editable ? <div className={styles.panel} role="status">
      <h2 id={labelId}>{label}</h2>
      <p>{summary.canImport ? "Consulta de pendências indisponível." : "A consulta de pendências está disponível para Administrador e Operador."}</p>
    </div> : <>
      <details className={`${styles.panel} ${styles.filtersPanel}`}>
        <summary className={styles.filtersHeading}>
          <h2><NavigationIcon name="filter" size={25} />Filtros da consulta
            <NavigationIcon name="chevron" size={19} /></h2>
        </summary>
        <form className={styles.filtersForm} onSubmit={apply}>
          <fieldset disabled={!editable} className={styles.filterSet}>
            <div className={styles.filterGrid}>
              <label>{fieldTitle("search", "Buscar por identificação")}
                <span className={styles.searchField}><NavigationIcon name="search" size={20} />
                  <input type="search" maxLength={240} placeholder="Número, unidade ou ID"
                    value={draft.identificacao} onChange={event => change("identificacao", event.target.value)} />
                </span>
              </label>
              {!manual && <>
                <label>{fieldTitle("pin", "Região Administrativa")}<select value={draft.ra} onChange={event => change("ra", event.target.value)}>
                  <option value="">Todas as regiões</option>
                  {summary?.rasConsolidadas.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                  {!!summary?.rasOriginais?.length && <optgroup label="RA informada pela PCDF">
                    {summary.rasOriginais.map(name => <option key={name} value={"pcdf:" + name}>{name}</option>)}
                  </optgroup>}
                </select></label>
                <label>{fieldTitle("layers", "Natureza criminal")}<select value={draft.natureza} onChange={event => change("natureza", event.target.value)}>
                  <option value="">Todas as naturezas</option>
                  {natures.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select></label>
                <label>{fieldTitle("calendar", "Competência")}<select disabled={!enhanced} value={draft.competencia}
                  onChange={event => change("competencia", event.target.value)}>
                  <option value="">Todas as competências</option>
                  {summary?.competencias?.map(month => <option key={month} value={month}>{formatMonth(month)}</option>)}
                </select></label>
              </>}
            </div>
            <div className={styles.filterSecond}>
              {!manual && <div className={`${styles.filterGrid} ${styles.extraFilters}`}>
                <label>{fieldTitle("layers", "Quantidade de naturezas")}<select disabled={!enhanced} value={draft.quantidade}
                  onChange={event => change("quantidade", event.target.value)}>
                  <option value="">Todas</option><option value="unica">Natureza única</option>
                  <option value="multiplas">Múltiplas naturezas</option>
                </select></label>
                <label>{fieldTitle("shield", "Situação da ocorrência")}<select disabled={!enhanced || !summary?.canImport || pending}
                  value={pending ? "com" : draft.pendencias} onChange={event => change("pendencias", event.target.value)}>
                  <option value="">Todas as situações</option><option value="com">Com pendências</option>
                  <option value="sem">Sem pendências</option>
                </select></label>
              </div>}
              <div className={styles.filterButtons}>
                <Button type="submit" size="sm"><NavigationIcon name="search" size={20} />Aplicar filtros</Button>
                <Button size="sm" variant="outline" onClick={clear}><NavigationIcon name="refresh" size={20} />Limpar filtros</Button>
                <button className={styles.advancedToggle} type="button" aria-expanded={draftAdvanced}
                  aria-controls={labelId + "-filtros"} onClick={() => setDraftAdvanced(value => !value)}>
                  Filtros avançados <NavigationIcon name="chevron" size={17} />
                </button>
              </div>
            </div>
            <div id={labelId + "-filtros"} className={`${styles.filterGrid} ${styles.advancedFields}`} hidden={!draftAdvanced}>
              <label>Data inicial<input type="date" value={draft.dataInicial} onChange={event => change("dataInicial", event.target.value)} /></label>
              <label>Data final<input type="date" value={draft.dataFinal} onChange={event => change("dataFinal", event.target.value)} /></label>
              {!manual && categories.length > 0 && <label>Categoria agrupada<select value={draft.categoria}
                onChange={event => change("categoria", event.target.value)}>
                <option value="">Todas as categorias</option>
                {categories.map(name => <option key={name} value={name}>{name}</option>)}
              </select></label>}
            </div>
            {validation && <p className={styles.validation} role="alert">{validation}</p>}
          </fieldset>
        </form>
      </details>

      <section className={`${styles.panel} ${styles.resultsPanel}`} aria-labelledby={labelId} aria-busy={editable && loading}>
        <div className={styles.panelHeading}>
          <div className={styles.resultTitle}><NavigationIcon name={pending ? "alert" : "records"} size={30} />
            <div><h2 id={labelId}>{label}</h2>
              <p>{pending ? "Ocorrências com pendências funcionais em revisão."
                : manual ? "Ocorrências de cadastro manual em revisão." : "Ocorrências únicas consolidadas, com ou sem pendências."}</p></div>
          </div>
          {data && <span className={styles.total} aria-live="polite"><strong>{formatCount(data.total)}</strong> {data.total === 1 ? "ocorrência" : "ocorrências"}</span>}
        </div>
        {editable && loading && <p className={styles.empty} role="status">Carregando registros…</p>}
        {error && !summaryFailed && <ReadError error={error} retry={onRetry} />}
        {data?.itens.length ? <>
          <div className={`${styles.tableScroll} ${styles.resultsTable}`} role="region" aria-label={"Tabela · " + label} tabIndex={0}>
            <table>
              <thead><tr>
                <th scope="col" aria-sort={ariaSort("identificacao")}><button type="button" onClick={() => sort("identificacao")}>Identificação</button></th>
                <th scope="col" aria-sort={ariaSort("data")}><button type="button" onClick={() => sort("data")}>Data e hora</button></th>
                <th scope="col">Natureza</th>
                <th scope="col" aria-sort={ariaSort("ra")}><button type="button" onClick={() => sort("ra")}>RA e local</button></th>
                {!manual && <th scope="col">Competência</th>}
                <th scope="col">Situação</th>
                <th scope="col">Ações</th>
              </tr></thead>
              <tbody>{data.itens.map(row => <tr key={row.id}>
                <th scope="row">{row.identificacao || (row.ordinal ? "Registro " + formatCount(row.ordinal) : row.id)}
                  {row.ordinal && row.identificacao && <small>Registro {formatCount(row.ordinal)}</small>}</th>
                <td>{civilDate(row.data)}{row.hora && <small>{row.hora}</small>}</td>
                <td>{row.naturezasOriginais && row.naturezasOriginais.length > 1
                  ? <ul className={styles.natures}>{row.naturezasOriginais.map(name => <li key={name}>{name}</li>)}</ul>
                  : row.naturezasOriginais?.[0] ?? row.natureza ?? "—"}
                  {row.padronizada && row.padronizada !== row.natureza && <small>{row.padronizada}</small>}</td>
                <td>{row.ra ?? "—"}{row.local && <small>{row.local}</small>}</td>
                {!manual && <td>{row.competencia ? formatMonth(row.competencia) : "—"}</td>}
                <td><span className={styles.state} data-state={row.situacao}>{stateNames[row.situacao]}</span>
                  {row.pendencias !== null && <small>{formatCount(row.pendencias)} {row.pendencias === 1 ? "pendência" : "pendências"}</small>}
                </td>
                <td><div className={styles.rowActions}><ViewAction onClick={event => {
                  event.currentTarget.focus({ preventScroll: true })
                  setSelected(row)
                }} aria-label={"Ver detalhes · " + (row.identificacao || (row.ordinal ? "registro " + row.ordinal : row.id))} />
                  {admin && (lifecycle ? row.gerenciamento : manage && row.acoes?.editar) &&
                    <button type="button" className={styles.lifecycleEdit} onClick={() => setAction({ id: row.id, edit: true })}>
                      <NavigationIcon name="pencil" size={17} /> Editar
                    </button>}
                  {admin && (lifecycle ? row.gerenciamento : manage && row.acoes?.inativar) &&
                    <button type="button" className={styles.trashDelete} onClick={() => setAction({ id: row.id, edit: false })}>
                      <NavigationIcon name="trash" size={17} /> Excluir
                    </button>}
                  {manage && row.acoes?.consolidar && <button type="button" className={styles.detailButton}
                    onClick={() => setAction({ id: row.id, edit: false, publish: true })}>Validar e publicar</button>}
                </div></td>
              </tr>)}</tbody>
            </table>
          </div>
          <Pager page={data.pagina} total={data.total} onChange={pagina => setQuery(current => ({ ...current, pagina }))}
            label={"Paginação · " + label} />
        </> : data && <p className={styles.empty}>Nenhuma ocorrência corresponde à consulta.</p>}
      </section>
    </>}
    {selected && active && <ConsolidatedDetail key={selected.id} id={selected.id} area={area}
      provenance={manual ? undefined : { allowed: enhanced && !!summary?.canImport, manage }}
      onClose={() => setSelected(undefined)} />}
    {manual && active && openId && <ConsolidatedDetail id={openId} area="manuais" onClose={() => setOpenId(undefined)} />}
    {active && admin && action && (lifecycle && !action.publish
      ? <OccurrenceLifecycleAction id={action.id} operation={action.edit ? "editar" : "excluir"} onClose={() => setAction(undefined)}
        onSaved={() => { setAction(undefined); onChanged() }} />
      : manage && <OccurrenceAction area={area} {...action} excludeFromActive={admin} onClose={() => setAction(undefined)}
        onSaved={() => { setAction(undefined); onChanged() }} />)}
  </section>
}

export default function OccurrenceWorkspace({ canReadStaging, manualId, fileId, consolidatedId, management, admin, canManageManual,
  manualOperational = false, lifecycle = false }: {
  canReadStaging: boolean; manualId?: string; fileId?: string; management: boolean; admin: boolean; canManageManual: boolean
  manualOperational?: boolean; consolidatedId?: string; lifecycle?: boolean
}) {
  const [area, setArea] = useState<WorkspaceTab>(consolidatedId ? "consolidadas"
    : fileId && canReadStaging ? "arquivos" : manualId ? "manuais" : "consolidadas")
  const [dismissedId, setDismissedId] = useState<string>()
  const [cycle, setCycle] = useState(0)
  const [saved, setSaved] = useState(false)
  const loadSummary = useCallback((signal: AbortSignal) =>
    readLocalConsultation({ view: "painel-resumo" }, localOccurrenceSummary, signal), [])
  const summary = useRead("resumo", loadSummary, cycle)
  const retry = () => setCycle(attempt => attempt + 1)
  const onChanged = () => { setSaved(true); retry() }
  return <div className={styles.screen}>
    <Header title="Ocorrências" dataMode="occurrence-read" />
    <div className={styles.content}>
      <h1 className="sr-only">Ocorrências</h1>
      <OccurrenceOverview summary={summary.data} />
      {saved && <p role="status">Alteração registrada com auditoria.</p>}
      {summary.error && <div className={styles.panel}><ReadError error={summary.error} retry={retry} /></div>}
      <nav className={styles.workspaceTabs} aria-label="Modo de consulta">
        {tabs.filter(tab => tab.id !== "lixeira" || (admin && lifecycle)).map(({ id, label, icon }) => <button key={id} type="button"
          aria-controls={"consulta-" + id} aria-pressed={area === id} onClick={() => { setArea(id); setSaved(false) }}>
          <NavigationIcon name={icon} size={22} />{label}
        </button>)}
      </nav>
      {(["consolidadas", "pendencias", "manuais"] as const).map(tab => <Consultation key={tab} tab={tab} active={area === tab}
        summary={summary.data} onRetry={retry} cycle={cycle} summaryFailed={!!summary.error} manualId={manualId} admin={admin} lifecycle={lifecycle}
        manage={tab === "manuais" ? (management || manualOperational) && canManageManual : (management || manualOperational) && admin}
        onChanged={onChanged} />)}
      <ImportedFiles active={area === "arquivos"} canRead={canReadStaging} admin={admin}
        cycle={cycle} onChanged={onChanged} onRetry={retry} fileId={fileId} />
      {admin && lifecycle && <OccurrenceTrash active={area === "lixeira"} cycle={cycle} onChanged={onChanged} />}
    </div>
    {consolidatedId && dismissedId !== consolidatedId && <ConsolidatedDetail key={consolidatedId}
      id={consolidatedId} area="consolidadas" fromMap onClose={() => setDismissedId(consolidatedId)} />}
  </div>
}
