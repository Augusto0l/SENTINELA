import { CARTOGRAPHY_SHA256 } from "@/data/territorial-validation"
import type { RaGeoJSON } from "@/data/geoLoader"
import { projectLonLat, RA_BY_CODE, type RAData } from "@/components/map/raMapData"

export const OFFICIAL_GEOJSON_PATH = "/data/cartography/ras-ide-2026-11-13.geojson"

// Only cartography that already passed the official SHA-256 check is kept, keyed by path and hash.
// Requests in flight are never shared, so each caller keeps its own cancellation and timeout.
let verified: { key: string; geo: RaGeoJSON } | undefined
const projected = new WeakMap<RaGeoJSON, RAData[]>()

export async function loadOfficialRegions(signal: AbortSignal): Promise<RaGeoJSON> {
  const key = `${OFFICIAL_GEOJSON_PATH}#${CARTOGRAPHY_SHA256}`
  if (verified?.key === key) {
    signal.throwIfAborted()
    return verified.geo
  }
  const response = await fetch(OFFICIAL_GEOJSON_PATH, { signal })
  if (!response.ok) throw new Error("Limites oficiais indisponíveis.")
  const bytes = await response.arrayBuffer()
  const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
    .map(value => value.toString(16).padStart(2, "0")).join("")
  if (sha !== CARTOGRAPHY_SHA256) throw new Error("Versão cartográfica inesperada.")
  const geo = JSON.parse(new TextDecoder().decode(bytes)) as RaGeoJSON
  verified = { key, geo }
  return geo
}

/** Projection is a pure function of the GeoJSON object; the same verified object reuses the same result. */
export function projectOfficialRegions(geo: RaGeoJSON): RAData[] {
  let regions = projected.get(geo)
  if (!regions) projected.set(geo, regions = projectGeometry(geo))
  return regions
}

function projectGeometry(geo: RaGeoJSON): RAData[] {
  return geo.features.map(({ properties, geometry }) => {
    const code = properties.ra_codigo
    const legacy = RA_BY_CODE[code]
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates as number[][][]]
      : geometry.coordinates as number[][][][]
    const rings = polygons.flat()
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    const path = rings.map(ring => ring.map(([lon, lat], index) => {
      const { x, y } = projectLonLat(lon, lat)
      minX = Math.min(minX, x); minY = Math.min(minY, y)
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y)
      return `${index ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`
    }).join("") + "Z").join("")
    const width = maxX - minX, height = maxY - minY
    return {
      id: code, code, number: legacy?.number ?? 0, sourceName: properties.ra_nome,
      displayName: legacy?.displayName ?? properties.ra_nome, areaKm2: properties.ra_areakm2 ?? 0,
      geometryType: geometry.type, path, polygonRingCounts: polygons.map(polygon => polygon.length),
      polygonVertexCount: rings.reduce((total, ring) => total + ring.length, 0),
      bounds: { x: minX, y: minY, width, height },
      viewBox: `${minX - 12} ${minY - 12} ${width + 24} ${height + 24}`,
      labelPoint: legacy?.labelPoint ?? { x: minX + width / 2, y: minY + height / 2 },
    }
  })
}
