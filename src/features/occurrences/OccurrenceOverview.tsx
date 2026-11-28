import { useState } from "react"
import NavigationIcon from "@/components/NavigationIcon"
import { formatCount } from "@/features/import/ImportUi"
import type { LocalOccurrenceSummary } from "@/contracts/local-occurrences"
import styles from "./OccurrenceWorkspace.module.css"

const percentage = new Intl.NumberFormat("pt-BR", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 })
const count = (value: number | null | undefined) => value == null ? "—" : formatCount(value)

function NatureDistribution({ data }: { data: NonNullable<LocalOccurrenceSummary["distribuicao"]> }) {
  const [active, setActive] = useState<string>()
  const total = data.unica + data.multiplas + data.nenhuma
  const groups = [
    { id: "unica", label: "Natureza única", value: data.unica },
    { id: "multiplas", label: "Múltiplas naturezas", value: data.multiplas },
    ...(data.nenhuma ? [{ id: "nenhuma", label: "Sem natureza identificada", value: data.nenhuma }] : []),
  ]
  const percent = (value: number) => percentage.format(total ? value / total : 0)
  const description = (group: typeof groups[number]) => `${group.label}: ${formatCount(group.value)} (${percent(group.value)})`
  const hovered = groups.find(group => group.id === active)
  let offset = 0
  return <section className={styles.distribution} aria-label="Distribuição das naturezas">
    <div className={styles.chart}>
      <svg viewBox="0 0 160 160" aria-label="Distribuição das naturezas" role="group">
        <circle className={styles.chartTrack} cx="80" cy="80" r="67" />
        {groups.filter(group => group.value > 0).map(group => {
          const length = 100 * group.value / total
          const start = offset
          offset += length
          return <circle key={group.id} data-group={group.id} className={styles.chartArc} cx="80" cy="80" r="67"
            pathLength="100" strokeDasharray={`${length} ${100 - length}`} strokeDashoffset={-start}
            transform="rotate(-90 80 80)" tabIndex={0} aria-label={description(group)}
            onPointerEnter={() => setActive(group.id)} onPointerLeave={() => setActive(undefined)}
            onFocus={() => setActive(group.id)} onBlur={() => setActive(undefined)} />
        })}
      </svg>
      <div className={styles.chartTotal}><strong>{formatCount(total)}</strong><span>ocorrências</span></div>
      {hovered && <div className={styles.chartTooltip} role="tooltip">{description(hovered)}</div>}
    </div>
    <div className={styles.legend}>
      <h2>Distribuição das naturezas</h2>
      <ul>{groups.map(group => <li key={group.id} data-group={group.id}>
        <span className={styles.legendDot} aria-hidden="true" />
        <span>{group.label}</span>
        <span className={styles.legendValue}><strong>{formatCount(group.value)}</strong> ({percent(group.value)})</span>
      </li>)}</ul>
    </div>
  </section>
}

export default function OccurrenceOverview({ summary }: { summary?: LocalOccurrenceSummary }) {
  const indicators = [
    { label: "Total de ocorrências", icon: "records", color: "blue", value: summary?.consolidadas },
    { label: "Pendências registradas", icon: "alert", color: "amber", value: summary?.pendencias },
    { label: "Meses importados", icon: "calendar", color: "purple", value: summary?.competencias?.length },
  ] as const
  return <div className={styles.overview}>
    <dl className={styles.indicators}>
      {indicators.map(({ label, icon, color, value }) => <div className={styles.indicator} key={label}>
        <span className={styles.metricIcon} data-color={color}><NavigationIcon name={icon} size={29} /></span>
        <dt>{label}</dt><dd>{count(value)}</dd>
      </div>)}
    </dl>
    {summary?.distribuicao
      ? <NatureDistribution data={summary.distribuicao} />
      : <section className={styles.distribution} aria-label="Distribuição das naturezas">
        <div className={styles.legend}><h2>Distribuição das naturezas</h2><p>{summary ? "Dados indisponíveis." : "Carregando…"}</p></div>
      </section>}
  </div>
}
