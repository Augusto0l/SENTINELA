"use client"

import { useCallback, useId, useRef, useState, type FormEvent } from "react"
import NavigationIcon from "@/components/NavigationIcon"
import Button from "@/components/ui/button"
import ViewAction from "@/components/ui/view-action"
import { Fields, ImportDialog, Pager, formatCount } from "@/features/import/ImportUi"
import { successSchema } from "@/contracts/common"
import { managementReceipt } from "@/contracts/occurrence-management"
import { manualMeans, manualQuantityMaximum } from "@/contracts/manual-occurrences"
import {
  occurrenceChanges, occurrenceLifecyclePath, occurrenceLifecycleRecord, trashPage,
  type OccurrenceLifecycleRecord, type OccurrenceLifecycleWrite, type TrashPage,
} from "@/contracts/occurrence-lifecycle"
import { readOccurrenceLifecycle } from "./client"
import ManualNaturePicker from "./ManualNaturePicker"
import ReadError from "./ReadError"
import useRead from "./use-read"
import styles from "./OccurrenceWorkspace.module.css"

type TrashRow = TrashPage["itens"][number]
type Action = { id: string; operation: "editar" | "excluir" | "restaurar" | "detalhes" }
const titles = { editar: "Editar ocorrência", excluir: "Excluir ocorrência",
  restaurar: "Restaurar ocorrência", detalhes: "Detalhes da ocorrência na Lixeira" }
const emptyFilters = { busca: "", origem: "", prazo: "" }
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })
const sourceLabel = (origem: string) => origem === "PCDF" ? "PCDF" : "Cadastro manual"
const day = (value: string | null) => value?.split("-").reverse().join("/")
const receipt = successSchema(managementReceipt)

export function OccurrenceLifecycleAction({ id, operation, onClose, onSaved }: Action & { onClose: () => void; onSaved: () => void }) {
  const read = useCallback((signal: AbortSignal) => readOccurrenceLifecycle({
    view: "registro", id, ...(operation === "editar" ? { catalogo: "1" } : {}),
  }, occurrenceLifecycleRecord, signal), [id, operation])
  const [retry, setRetry] = useState(0)
  const { data, error, loading } = useRead(id + ":" + operation, read, retry)
  const lock = useRef(false)
  const [busy, setBusy] = useState(false)
  const [errorMessage, setErrorMessage] = useState("")
  const [reason, setReason] = useState("")
  const [checked, setChecked] = useState(false)
  const retention = data?.lixeira
  const close = () => { if (!lock.current) onClose() }

  async function save(payload: OccurrenceLifecycleWrite) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setErrorMessage("")
    try {
      const response = await fetch(occurrenceLifecyclePath, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
      const body = await response.json()
      const validated = receipt.safeParse(body)
      if (!response.ok || !validated.success || !validated.data.meta.execution.persisted || validated.data.data.id !== id)
        throw new Error(body?.error?.message ?? "Não foi possível confirmar a operação.")
      onSaved()
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Não foi possível confirmar a operação.")
    } finally { lock.current = false; setBusy(false) }
  }

  return <ImportDialog title={titles[operation]} onClose={close} wide={operation === "editar"}>
    {loading && <p role="status">Carregando ocorrência…</p>}
    {error && <ReadError error={error} retry={() => setRetry(version => version + 1)} />}
    {data && <>
      <Fields items={[{ label: "Identificação", value: data.identificacao }, { label: "Origem", value: sourceLabel(data.origem) },
        { label: "Naturezas criminais", value: data.naturezas.join(" · ") || null }]} />
      {operation === "editar" && !data.lixeira && data.catalogo && <OccurrenceEditor record={data} busy={busy} onClose={close} onSave={save} />}
      {operation === "excluir" && !data.lixeira && <form onSubmit={event => {
        event.preventDefault()
        if (checked && reason.trim()) void save({ acao: "excluir", id, versao: data.versao, motivo: reason.trim(), confirmado: true })
      }}>
        <p className={styles.trashNotice}>A ocorrência será enviada para a Lixeira e poderá ser restaurada durante um ano.</p>
        <fieldset className={styles.managementForm} disabled={busy}>
          <label>Motivo da exclusão<textarea required maxLength={500} rows={3} value={reason} onChange={event => setReason(event.target.value)} /></label>
          <label className={styles.definitiveCheck}><input required type="checkbox" checked={checked}
            onChange={event => setChecked(event.target.checked)} /> Confirmo a exclusão desta ocorrência.</label>
          <div className={styles.actions}>
            <Button variant="outline" onClick={close}>Cancelar</Button>
            <Button type="submit" className={styles.trashSubmit} disabled={!reason.trim() || !checked}>
              {busy ? "Excluindo…" : "Excluir ocorrência"}
            </Button>
          </div>
        </fieldset>
      </form>}
      {operation === "restaurar" && retention && <div className={styles.managementForm}>
        <p>{retention.podeRestaurar ? "A ocorrência retornará à situação anterior à exclusão." : "O prazo de restauração expirou."}</p>
        <div className={styles.actions}>
          <Button variant="outline" onClick={close} disabled={busy}>Cancelar</Button>
          <Button disabled={busy || !retention.podeRestaurar} onClick={() => void save({
            acao: "restaurar", id, versao: data.versao, ciclo: retention.ciclo,
          })}>{busy ? "Restaurando…" : "Confirmar restauração"}</Button>
        </div>
      </div>}
      {operation === "detalhes" && data.lixeira && <Fields items={[
        { label: "Data do fato", value: day(data.dados.data) }, { label: "Horário do fato", value: data.dados.horario },
        { label: "Local do fato", value: data.dados.local },
        { label: "Coordenadas", value: data.dados.coordenadas ? Object.values(data.dados.coordenadas).join(", ") : null },
        { label: "Unidade de apuração", value: data.dados.unidadeApuracao },
        { label: "Descrição complementar", value: data.dados.dadosCrime.descricao },
        { label: "Observações", value: data.dados.dadosCrime.observacoes },
        { label: "Excluída em", value: dateTime.format(new Date(data.lixeira.excluidaEm)) },
        { label: "Administrador responsável", value: data.lixeira.administrador }, { label: "Motivo", value: data.lixeira.motivo },
        { label: "Exclusão definitiva prevista", value: dateTime.format(new Date(data.lixeira.expiraEm)) },
      ]} />}
    </>}
    {errorMessage && <p className={styles.validation} role="alert">{errorMessage}</p>}
  </ImportDialog>
}

const textInputs = [
  ["local", "Endereço / local", 400], ["bairroOuSetor", "Bairro ou setor", 100], ["cep", "CEP", 8],
  ["numero", "Número", 24], ["complemento", "Complemento", 120], ["referencia", "Referência", 240],
  ["unidadeApuracao", "Unidade de apuração", 160],
] as const

function OccurrenceEditor({ record, busy, onClose, onSave }: {
  record: OccurrenceLifecycleRecord; busy: boolean; onClose: () => void; onSave: (payload: OccurrenceLifecycleWrite) => void;
}) {
  const prefix = useId()
  const [error, setError] = useState("")
  const [reason, setReason] = useState("")
  const [natureEdited, setNatureEdited] = useState(false)
  const sequence = useRef(record.vinculos.length)
  const [links, setLinks] = useState(record.vinculos.map(({ naturezaId, crimeTentado }, key) => ({ key, naturezaId, crimeTentado })))
  const { dados, catalogo } = record

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const read = (key: string) => String(form.get(key) ?? "").trim()
    const changes: Record<string, unknown> = {}
    for (const name of ["data", "horario", "raId", ...textInputs.map(input => input[0])] as const) {
      let value = read(name) || null
      if (name === "horario" && value?.length === 5) value += ":00"
      if (value !== dados[name]) changes[name] = value
    }
    const latitude = read("latitude")
    const longitude = read("longitude")
    if ((latitude !== "") !== (longitude !== "")) { setError("Informe latitude e longitude juntas."); return }
    const position = latitude && longitude ? { latitude: Number(latitude), longitude: Number(longitude) } : null
    if (position?.latitude !== dados.coordenadas?.latitude || position?.longitude !== dados.coordenadas?.longitude)
      changes.coordenadas = position
    const flagrante = read("flagrante")
    const flag = flagrante === "" ? null : flagrante === "sim"
    if (flag !== dados.flagrante) changes.flagrante = flag
    const description = read("descricao")
    const observations = read("observacoes")
    const means = read("meio")
    const victims = read("vitimas")
    const authors = read("autores")
    const crime = { ...(description ? { descricao: description } : {}), ...(observations ? { observacoes: observations } : {}),
      ...(means ? { meio: means } : {}), ...(victims ? { vitimas: Number(victims) } : {}), ...(authors ? { autores: Number(authors) } : {}) }
    if (description !== (dados.dadosCrime.descricao ?? "") || observations !== (dados.dadosCrime.observacoes ?? "")
      || means !== (dados.dadosCrime.meio ?? "") || crime.vitimas !== dados.dadosCrime.vitimas
      || crime.autores !== dados.dadosCrime.autores) changes.dadosCrime = crime
    if (natureEdited) changes.naturezas = links.map(({ naturezaId, crimeTentado }) => ({ naturezaId, crimeTentado }))
    const parsed = occurrenceChanges.safeParse(changes)
    if (!parsed.success) { setError(Object.keys(changes).length ? "Confira os campos e use naturezas distintas." : "Altere ao menos um campo."); return }
    setError("")
    onSave({ acao: "editar", id: record.id, versao: record.versao, motivo: reason.trim(), dados: parsed.data })
  }

  if (!catalogo) return null
  return <form onSubmit={submit}>
    <fieldset className={styles.managementForm} disabled={busy}>
      <div className={styles.filterGrid}>
        <label>Data do fato<input name="data" type="date" defaultValue={dados.data ?? ""} /></label>
        <label>Horário do fato<input name="horario" type="time" step="1" defaultValue={dados.horario ?? ""} /></label>
        <label>Região Administrativa<select name="raId" defaultValue={dados.raId ?? ""}>
          <option value="">Não informada</option>
          {catalogo.regioes.map(ra => <option key={ra.id} value={ra.id}>{ra.nome}</option>)}
        </select></label>
        <label>Latitude (WGS84)<input name="latitude" type="number" step="any" min="-90" max="90" defaultValue={dados.coordenadas?.latitude} /></label>
        <label>Longitude (WGS84)<input name="longitude" type="number" step="any" min="-180" max="180" defaultValue={dados.coordenadas?.longitude} /></label>
        {textInputs.map(([name, label, max]) => <label key={name}>{label}
          <input name={name} maxLength={max} defaultValue={dados[name] ?? ""} />
        </label>)}
        <label>Flagrante<select name="flagrante" defaultValue={dados.flagrante == null ? "" : dados.flagrante ? "sim" : "nao"}>
          <option value="">Não informado</option><option value="sim">Sim</option><option value="nao">Não</option>
        </select></label>
      </div>
      <div className={styles.managementForm} aria-label="Naturezas criminais">
        <h3>Naturezas criminais</h3>
        {links.map((link, index) => <div className={styles.trashNatureRow} key={link.key}>
          <ManualNaturePicker inputId={prefix + link.key} label={"Natureza " + (index + 1)}
            options={catalogo.naturezas} value={link.naturezaId} onChange={naturezaId => {
              setNatureEdited(true)
              setLinks(current => current.map(item => item.key === link.key ? { ...item, naturezaId } : item))
            }} />
          <label>Crime tentado<select value={link.crimeTentado == null ? "" : link.crimeTentado ? "sim" : "nao"} onChange={event => {
            const value = event.target.value
            setNatureEdited(true)
            setLinks(current => current.map(item => item.key === link.key ? { ...item, crimeTentado: value ? value === "sim" : null } : item))
          }}><option value="">Não informado</option><option value="sim">Sim</option><option value="nao">Não</option></select></label>
          <Button variant="outline" onClick={() => {
            setNatureEdited(true)
            setLinks(current => current.filter(item => item.key !== link.key))
          }} aria-label={"Remover natureza " + (index + 1)}>Remover</Button>
        </div>)}
        <span id="manual-nature-status" className="sr-only">Catálogo de naturezas criminais</span>
        <Button variant="outline" disabled={links.length >= 40} onClick={() => {
          setNatureEdited(true)
          const key = sequence.current++
          setLinks(current => [...current, { key, naturezaId: "", crimeTentado: null }])
        }}>Adicionar natureza</Button>
      </div>
      <label>Descrição complementar<textarea name="descricao" maxLength={3000} rows={2} defaultValue={dados.dadosCrime.descricao} /></label>
      <div className={styles.filterGrid}>
        <label>Meio empregado<select name="meio" defaultValue={dados.dadosCrime.meio ?? ""}>
          <option value="">Não informado</option>
          {Object.entries(manualMeans).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>
        <label>Quantidade de vítimas<input name="vitimas" type="number" min="0" max={manualQuantityMaximum} defaultValue={dados.dadosCrime.vitimas} /></label>
        <label>Quantidade de autores<input name="autores" type="number" min="0" max={manualQuantityMaximum} defaultValue={dados.dadosCrime.autores} /></label>
      </div>
      <label>Observações<textarea name="observacoes" maxLength={1500} rows={2} defaultValue={dados.dadosCrime.observacoes} /></label>
      <label>Motivo da edição<textarea required maxLength={500} rows={2} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <div className={styles.actions}>
        <Button variant="outline" onClick={onClose}>Cancelar</Button>
        <Button type="submit" disabled={!reason.trim()}>{busy ? "Salvando…" : "Salvar alterações"}</Button>
      </div>
    </fieldset>
    {error && <p role="alert" className={styles.validation}>{error}</p>}
  </form>
}

export default function OccurrenceTrash({ active, cycle, onChanged }: { active: boolean; cycle: number; onChanged: () => void }) {
  const [draft, setDraft] = useState(emptyFilters)
  const [filters, setFilters] = useState({ ...emptyFilters, pagina: 1 })
  const [action, setAction] = useState<Action>()
  const [retry, setRetry] = useState(0)
  const read = useCallback((signal: AbortSignal) => active ? readOccurrenceLifecycle({
    view: "lixeira", ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value !== "")),
  }, trashPage, signal) : Promise.resolve(undefined), [active, filters])
  const { data, error, loading } = useRead(active ? JSON.stringify(filters) : "inativa", read, cycle + retry)
  const open = (row: TrashRow, operation: Action["operation"]) => setAction({ id: row.id, operation })
  return <section id="consulta-lixeira" className={styles.tabPanel} hidden={!active} aria-labelledby="titulo-lixeira">
    <div className={styles.trashMetrics}>
      <div className={styles.panel}>Ocorrências na lixeira <strong>{data ? formatCount(data.naLixeira) : "—"}</strong></div>
      <div className={styles.panel}>Prazo de retenção <strong>1 ano</strong></div>
      <div className={styles.panel}>Vencem nos próximos 30 dias <strong>{data ? formatCount(data.proximas) : "—"}</strong></div>
    </div>
    <section className={styles.panel}>
      <h2 id="titulo-lixeira">Lixeira</h2>
      <form className={styles.managementForm} onSubmit={event => { event.preventDefault(); setFilters({ ...draft, busca: draft.busca.trim(), pagina: 1 }) }}>
        <div className={styles.filterGrid}>
          <label>Buscar por identificação<input maxLength={200} value={draft.busca} onChange={event => setDraft({ ...draft, busca: event.target.value })} /></label>
          <label>Origem<select value={draft.origem} onChange={event => setDraft({ ...draft, origem: event.target.value })}>
            <option value="">Todas</option><option value="PCDF">PCDF</option><option value="SENTINELA_MANUAL">Cadastro manual</option>
          </select></label>
          <label>Prazo<select value={draft.prazo} onChange={event => setDraft({ ...draft, prazo: event.target.value })}>
            <option value="">Todos</option><option value="proximas">Próximos 30 dias</option><option value="vencidas">Vencido</option>
          </select></label>
        </div>
        <div className={styles.actions}>
          <Button type="submit">Aplicar filtros</Button>
          <Button variant="outline" onClick={() => { setDraft(emptyFilters); setFilters({ ...emptyFilters, pagina: 1 }) }}>Limpar filtros</Button>
        </div>
      </form>
      {loading && <p role="status" className={styles.empty}>Carregando ocorrências…</p>}
      {error && <ReadError error={error} retry={() => setRetry(count => count + 1)} />}
      {data && (data.itens.length > 0 ? <>
        <div className={styles.tableScroll} role="region" aria-label="Ocorrências na Lixeira" tabIndex={0}>
          <table><thead><tr>{["Identificação", "Naturezas criminais", "Origem", "Data da exclusão", "Administrador responsável",
            "Motivo", "Exclusão definitiva prevista", "Prazo restante", "Ações"].map(name => <th key={name} scope="col">{name}</th>)}</tr></thead>
            <tbody>{data.itens.map(row => <tr key={row.ciclo} className={row.proxima ? styles.trashExpiring : undefined}>
              <th scope="row">{row.identificacao}</th><td>{row.naturezas.join(" · ") || "—"}</td><td>{sourceLabel(row.origem)}</td>
              <td>{dateTime.format(new Date(row.excluidaEm))}</td><td>{row.administrador}</td><td>{row.motivo}</td>
              <td>{dateTime.format(new Date(row.expiraEm))}</td>
              <td>{row.podeRestaurar ? row.diasRestantes + (row.diasRestantes === 1 ? " dia" : " dias") : "Vencido"}</td>
              <td><div className={styles.rowActions}>
                <ViewAction onClick={() => open(row, "detalhes")} />
                {row.podeRestaurar && <button type="button" className={styles.trashRestore} onClick={() => open(row, "restaurar")}>
                  <NavigationIcon name="refresh" size={17} /> Restaurar
                </button>}
              </div></td>
            </tr>)}</tbody>
          </table>
        </div>
        <Pager page={data.pagina} total={data.total} label="Paginação da Lixeira" onChange={pagina => setFilters(current => ({ ...current, pagina }))} />
      </> : <p className={styles.empty}>Nenhuma ocorrência na Lixeira para esta consulta.</p>)}
    </section>
    {active && action && <OccurrenceLifecycleAction key={action.id + action.operation} {...action} onClose={() => setAction(undefined)}
      onSaved={() => { setAction(undefined); setFilters(current => ({ ...current, pagina: 1 })); onChanged() }} />}
  </section>
}
