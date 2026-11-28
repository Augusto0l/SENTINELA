"use client"

import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react"
import type { MapOccurrence } from "@/components/map/MapaDF"
import type { MarkerHover } from "@/components/map/MapOccurrenceTooltip"
import { pointRadius } from "@/components/map/mapSymbols"
import { parseMapFrame } from "@/components/map/streetViewport"
import { createPointRenderer, prepareMapPoints } from "@/components/map/webglPoints"
import { createRegionRenderer } from "@/components/map/webglRegions"
import { loadRegionMesh, type RegionMesh } from "@/components/map/loadRegionMesh"
import type { RAData } from "@/components/map/raMapData"
import styles from "@/components/map/AnalyticMap.module.css"

type Props = {
  points: readonly MapOccurrence[]
  focusedPoint?: MapOccurrence
  svgRef: RefObject<SVGSVGElement | null>
  fittedWidth: number
  fittedHeight: number
  detail: number
  onReady: (ready: boolean) => void
  regions?: readonly RAData[]
  selectedRegion?: string
  hoveredRegion: string | null
  onRegionsReady: (ready: boolean) => void
  onHover: (marker: MarkerHover | null) => void
  onOpen: (point: MapOccurrence) => void
}

function PointWebGLLayer({ points, focusedPoint, svgRef, fittedWidth, fittedHeight, detail, regions, selectedRegion, hoveredRegion,
  onRegionsReady, onReady, onHover, onOpen }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const instructions = useId()
  const ring = useRef<SVGCircleElement>(null)
  const showFromKeyboard = useRef<(point: MapOccurrence) => void>(null)
  const clearHighlight = useRef<() => void>(null)
  const repaintRegion = useRef<(code: string | null) => void>(null)
  const lastRegion = useRef<string | null>(null)
  const [ready, setReady] = useState(false)
  const [index, setIndex] = useState<number>()
  const prepared = useMemo(() => prepareMapPoints(points), [points])
  const focusIndex = focusedPoint ? prepared.selectable.indexOf(points.length - 1) : -1
  const keyboardIndex = index !== undefined && index < prepared.selectable.length ? index : Math.max(0, focusIndex)
  const keyboardPoint = points[prepared.selectable[keyboardIndex]]

  useLayoutEffect(() => {
    const element = canvas.current
    const svg = svgRef.current
    if (!element || !svg) return
    const selectedIndex = focusedPoint ? points.length - 1 : -1
    let gl: WebGL2RenderingContext | null = null
    try {
      gl = element.getContext("webgl2", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true })
    } catch { /* A browser policy may disable WebGL. The SVG layer handles that case. */ }
    let renderer: ReturnType<typeof createPointRenderer> = null
    let regionRenderer: ReturnType<typeof createRegionRenderer> = null
    let mesh: RegionMesh | null = null
    let cancelled = false
    const tileLayer = svg.querySelector('[data-testid="street-basemap"]')
    const hasTiles = () => Boolean(tileLayer?.querySelector('[data-street-tile="loaded"]'))
    let tilesLoaded = hasTiles()
    let width = element.clientWidth
    let height = element.clientHeight
    let bounds: DOMRect | undefined
    let dpr = window.devicePixelRatio || 1
    let x = 0
    let y = 0
    let scale = 1
    let current: MapOccurrence | undefined
    let frame = 0
    let pointer: PointerEvent | undefined

    const available = (value: boolean) => {
      setReady(value)
      onReady(value)
      onRegionsReady(value && Boolean(regionRenderer))
    }
    const position = (point: MapOccurrence) => ({
      x: (point.x - x) * scale + width / 2,
      y: (point.y - y) * scale + height / 2,
    })
    const halo = (point: MapOccurrence | undefined) => {
      if (!ring.current) return
      if (!point) { ring.current.style.visibility = "hidden"; return }
      const center = position(point)
      ring.current.setAttribute("cx", String(center.x))
      ring.current.setAttribute("cy", String(center.y))
      ring.current.style.visibility = "visible"
    }
    const highlight = (point: MapOccurrence | undefined, clientX = 0, clientY = 0) => {
      if (current === point) return
      current = point
      halo(point)
      onHover(point ? { point, clientX, clientY } : null)
    }
    const draw = () => {
      if (!renderer || !width || !height) return
      const box = parseMapFrame(svg.dataset.pointCamera ?? svg.getAttribute("viewBox") ?? "")
      if (!box.width || !box.height) return
      x = box.x + box.width / 2
      y = box.y + box.height / 2
      scale = Math.min(width / box.width, height / box.height)
      dpr = window.devicePixelRatio || 1
      const targetWidth = Math.round(width * dpr)
      const targetHeight = Math.round(height * dpr)
      if (element.width !== targetWidth) element.width = targetWidth
      if (element.height !== targetHeight) element.height = targetHeight
      const fit = Math.min(width / fittedWidth, height / fittedHeight)
      renderer.draw(width, height, dpr, x, y, scale, pointRadius(fit, detail) * fit, points.length,
        regionRenderer ? () => regionRenderer?.draw(width, height, dpr, x, y, scale, lastRegion.current, tilesLoaded, selectedRegion) : undefined)
      halo(current)
    }
    repaintRegion.current = code => {
      if (lastRegion.current === code) return
      lastRegion.current = code
      if (regionRenderer && svg.dataset.navigating !== "true") draw()
    }
    const start = () => {
      renderer?.dispose()
      regionRenderer?.dispose()
      regionRenderer = null
      try {
        renderer = gl ? createPointRenderer(gl) : null
        if (renderer?.upload(prepared.positions, selectedIndex)) {
          if (gl && mesh) regionRenderer = createRegionRenderer(gl, mesh, getComputedStyle(svg))
          draw()
          available(true)
          return
        }
      } catch { /* The original markers remain available if initialization fails. */ }
      if (renderer) {
        renderer.dispose()
        renderer = null
      }
      available(false)
    }
    const loss = (event: Event) => {
      event.preventDefault()
      renderer = null
      regionRenderer = null
      highlight(undefined)
      available(false)
    }
    const hit = (event: MouseEvent) => {
      if (!renderer || svg.dataset.navigating === "true") return
      const { left, top } = bounds ??= svg.getBoundingClientRect()
      return prepared.hit(x + (event.clientX - left - width / 2) / scale,
        y + (event.clientY - top - height / 2) / scale, 12 / scale)
    }
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !renderer || svg.dataset.navigating === "true") return
      pointer = event
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        if (pointer) highlight(hit(pointer), pointer.clientX, pointer.clientY)
      })
    }
    const leave = () => {
      pointer = undefined
      bounds = undefined
      highlight(undefined)
    }
    const invalidateBounds = () => { bounds = undefined }
    clearHighlight.current = leave
    const click = (event: MouseEvent) => {
      if (event.defaultPrevented || event.detail === 0) return
      const point = hit(event)
      if (!point) return
      event.stopPropagation()
      onOpen(point)
    }
    showFromKeyboard.current = point => {
      if (!renderer) return
      const center = position(point)
      const { left, top } = svg.getBoundingClientRect()
      highlight(point, left + Math.max(0, Math.min(center.x, width)), top + Math.max(0, Math.min(center.y, height)))
    }
    const camera = new MutationObserver(records => {
      if (svg.dataset.navigating === "true") leave()
      if (records.some(record => record.attributeName !== "data-navigating")) draw()
    })
    const size = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width
      height = entry.contentRect.height
      invalidateBounds()
      draw()
    })
    const tiles = new MutationObserver(() => {
      const loaded = hasTiles()
      if (tilesLoaded === loaded) return
      tilesLoaded = loaded
      if (regionRenderer && svg.dataset.navigating !== "true") draw()
    })
    if (tileLayer && regions) tiles.observe(tileLayer, {
      subtree: true, childList: true, attributes: true, attributeFilter: ["data-street-tile"],
    })
    camera.observe(svg, { attributes: true, attributeFilter: ["viewBox", "data-point-camera", "data-navigating"] })
    size.observe(element)
    element.addEventListener("webglcontextlost", loss)
    element.addEventListener("webglcontextrestored", start)
    svg.addEventListener("pointermove", move)
    svg.addEventListener("pointerleave", leave)
    svg.addEventListener("click", click)
    window.addEventListener("scroll", invalidateBounds, { capture: true, passive: true })
    start()
    if (regions) void loadRegionMesh(regions).then(preparedMesh => {
      if (cancelled || !preparedMesh) return
      mesh = preparedMesh
      if (!gl || !renderer || gl.isContextLost()) return
      regionRenderer = createRegionRenderer(gl, mesh, getComputedStyle(svg))
      draw()
      onRegionsReady(Boolean(regionRenderer))
    }).catch(() => { /* The SVG cartography stays active when processing fails. */ })
    return () => {
      cancelled = true
      camera.disconnect()
      size.disconnect()
      tiles.disconnect()
      cancelAnimationFrame(frame)
      leave()
      renderer?.dispose()
      regionRenderer?.dispose()
      repaintRegion.current = null
      showFromKeyboard.current = null
      clearHighlight.current = null
      element.removeEventListener("webglcontextlost", loss)
      element.removeEventListener("webglcontextrestored", start)
      svg.removeEventListener("pointermove", move)
      svg.removeEventListener("pointerleave", leave)
      svg.removeEventListener("click", click)
      window.removeEventListener("scroll", invalidateBounds, true)
    }
  }, [prepared, points, focusedPoint, svgRef, fittedWidth, fittedHeight, detail, regions, selectedRegion, onRegionsReady, onHover, onOpen, onReady])

  useLayoutEffect(() => { repaintRegion.current?.(hoveredRegion) }, [hoveredRegion])

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>) {
    const last = prepared.selectable.length - 1
    let next: number
    switch (event.key) {
      case "ArrowRight":
      case "ArrowDown": next = Math.min(last, keyboardIndex + 1); break
      case "ArrowLeft":
      case "ArrowUp": next = Math.max(0, keyboardIndex - 1); break
      case "Home": next = 0; break
      case "End": next = last; break
      default: return
    }
    event.preventDefault()
    setIndex(next)
    const point = points[prepared.selectable[next]]
    if (point) showFromKeyboard.current?.(point)
  }

  return <>
    <canvas ref={canvas} className={styles.webglPointOverlay} aria-hidden="true"
      data-testid={ready ? "occurrence-points" : undefined}
      data-renderer={ready ? "webgl2" : undefined} data-point-count={ready ? points.length : undefined} />
    <svg className={styles.webglPointOverlay} aria-hidden="true">
      <circle ref={ring} r={6.5} fill="none" stroke="#fff" strokeWidth={2}
        style={{ visibility: "hidden" }} data-testid={ready ? "occurrence-point-halo" : undefined} />
    </svg>
    {ready && keyboardPoint && <>
      <span id={instructions} hidden>Use as setas para percorrer as ocorrências, Home ou End para ir ao início ou ao fim e Enter para abrir os detalhes.</span>
      <button type="button" className={styles.webglPointKeyboard}
      aria-label={`Detalhes da ocorrência em ${keyboardPoint.raName}, ${keyboardIndex + 1} de ${prepared.selectable.length}`}
      aria-describedby={instructions}
      onFocus={() => showFromKeyboard.current?.(keyboardPoint)}
      onBlur={() => clearHighlight.current?.()}
      onKeyDown={moveFocus} onClick={() => onOpen(keyboardPoint)} />
    </>}
  </>
}

export default memo(PointWebGLLayer)
