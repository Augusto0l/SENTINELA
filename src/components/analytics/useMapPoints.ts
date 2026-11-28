"use client"

import { useEffect, useMemo, useState } from "react"
import { analyticsSearch, type AnalyticSelection } from "@/components/analytics/usePersistentAnalytics"
import { decodeMapPoints, MAP_POINTS_PATH, MAP_POINTS_TYPE, type MapPointRow } from "@/contracts/map-point-list"
import { pcdfResponse } from "@/contracts/pcdf-workspace"
import { persistentAnalyticsData } from "@/contracts/persistent-analytics"

const sandboxPoints = pcdfResponse(persistentAnalyticsData)

export function useMapPoints(enabled: boolean, filters: AnalyticSelection) {
  const url = enabled ? `${MAP_POINTS_PATH}?${analyticsSearch(filters)}` : ""
  const [attempt, setAttempt] = useState(0)
  const request = useMemo(() => ({ url, attempt }), [url, attempt])
  const [result, setResult] = useState<{ request: typeof request; points?: MapPointRow[]; error?: string }>()

  useEffect(() => {
    if (!request.url) return
    const controller = new AbortController()
    let etag: string | null = null
    let pending = false
    async function load() {
      if (pending) return
      pending = true
      try {
        const response = await fetch(request.url, {
          credentials: "same-origin", cache: "no-store",
          headers: etag ? { "If-None-Match": etag } : undefined,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]),
        })
        if (response.status === 304 && etag) return
        if (response.status === 401) throw new Error("Sessão expirada. Entre novamente.")
        if (!response.ok) throw new Error("Não foi possível consultar os pontos do mapa.")
        let points: MapPointRow[]
        if (response.headers.get("content-type")?.split(";", 1)[0].trim() === MAP_POINTS_TYPE) {
          points = decodeMapPoints(await response.arrayBuffer())
        } else {
          const { data } = sandboxPoints.parse(await response.json())
          if (data.pointsTruncated) throw new Error("A base de ensaio retornou uma lista parcial.")
          points = data.points
        }
        if (controller.signal.aborted) return
        etag = response.headers.get("etag")
        setResult({ request, points })
      } catch (error) {
        etag = null
        if (!controller.signal.aborted) setResult({ request, error:
          error instanceof Error && error.message === "Sessão expirada. Entre novamente."
            ? error.message : "Não foi possível carregar a lista completa de pontos." })
      } finally { pending = false }
    }
    const refresh = () => { if (document.visibilityState === "visible") void load() }
    void load()
    document.addEventListener("visibilitychange", refresh)
    const timer = window.setInterval(refresh, 60000)
    return () => {
      controller.abort()
      document.removeEventListener("visibilitychange", refresh)
      window.clearInterval(timer)
    }
  }, [request])

  const current = result?.request === request ? result : undefined
  return { points: current?.points, pending: Boolean(url && !current), error: current?.error,
    retry: () => setAttempt(value => value + 1) }
}
