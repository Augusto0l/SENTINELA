import type { PointPublicationStatus } from "@/contracts/persistent-analytics"

export const MAP_POINTS_PATH = "/api/v1/analytics/pontos"
export const MAP_POINTS_TYPE = "application/vnd.sentinela.map-points"

export type MapPointRow = {
  id?: string | null
  latitude: number
  longitude: number
  raCode: string | null
  territorialRaCode?: string | null
  publicationStatus?: PointPublicationStatus
}

// PNT1, count (u32), UTF-8 dictionary length (u32), dictionary, records.
// Each record has a UUID (16 bytes), two f64 coordinates, two u16 RA indexes, and flags.
const MAGIC = 0x31544e50
const HEADER = 12
const STRIDE = 37
const hex = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"))
const ra = /^[A-Z0-9-]{1,30}$/
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/

function checkCoordinates(latitude: number, longitude: number) {
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
    !Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new Error("Coordenadas inválidas.")
}

export function encodeMapPoints(points: readonly MapPointRow[]) {
  const indexes = new Map<string, number>()
  for (const point of points) {
    for (const code of [point.raCode, point.territorialRaCode]) {
      if (!code || indexes.has(code)) continue
      if (!ra.test(code) || indexes.size === 65535) throw new Error("Catálogo de RAs inválido.")
      indexes.set(code, indexes.size + 1)
    }
  }
  const dictionary = new TextEncoder().encode(JSON.stringify([...indexes.keys()]))
  const bytes = new Uint8Array(HEADER + dictionary.length + points.length * STRIDE)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, MAGIC, true)
  view.setUint32(4, points.length, true)
  view.setUint32(8, dictionary.length, true)
  bytes.set(dictionary, HEADER)
  let offset = HEADER + dictionary.length
  let previous = ""
  for (const point of points) {
    if (point.id != null) {
      if (!uuid.test(point.id) || point.id <= previous) throw new Error("Identificador repetido ou inválido.")
      previous = point.id
      const compact = point.id.replace(/-/g, "")
      for (let i = 0; i < 16; i++) bytes[offset + i] = parseInt(compact.slice(i * 2, i * 2 + 2), 16)
    }
    checkCoordinates(point.latitude, point.longitude)
    view.setFloat64(offset + 16, point.latitude, true)
    view.setFloat64(offset + 24, point.longitude, true)
    view.setUint16(offset + 32, indexes.get(point.raCode ?? "") ?? 0, true)
    view.setUint16(offset + 34, indexes.get(point.territorialRaCode ?? "") ?? 0, true)
    bytes[offset + 36] = (point.id == null ? 0 : 1) | (point.publicationStatus === "pcdf_crs_unverified" ? 2 : 0)
    offset += STRIDE
  }
  return bytes
}

export function decodeMapPoints(buffer: ArrayBuffer) {
  const view = new DataView(buffer)
  if (view.byteLength < HEADER || view.getUint32(0, true) !== MAGIC) throw new Error("Formato de pontos inválido.")
  const count = view.getUint32(4, true)
  const dictionarySize = view.getUint32(8, true)
  if (HEADER + dictionarySize + count * STRIDE !== view.byteLength) throw new Error("Resposta de pontos incompleta.")
  const dictionary: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, HEADER, dictionarySize)))
  if (!Array.isArray(dictionary) || dictionary.length > 65535 ||
    !dictionary.every(code => typeof code === "string" && ra.test(code))) throw new Error("Catálogo de RAs inválido.")
  const bytes = new Uint8Array(buffer)
  const points: MapPointRow[] = []
  let previous = ""
  for (let offset = HEADER + dictionarySize; offset < bytes.length; offset += STRIDE) {
    const latitude = view.getFloat64(offset + 16, true)
    const longitude = view.getFloat64(offset + 24, true)
    checkCoordinates(latitude, longitude)
    const spatial = view.getUint16(offset + 32, true)
    const territorial = view.getUint16(offset + 34, true)
    const flags = bytes[offset + 36]
    if (spatial > dictionary.length || territorial > dictionary.length || flags > 3) throw new Error("Ponto inválido.")
    let id: string | undefined
    if (flags & 1) {
      id = ""
      for (let i = 0; i < 16; i++) {
        if (i === 4 || i === 6 || i === 8 || i === 10) id += "-"
        id += hex[bytes[offset + i]]
      }
      if (id <= previous) throw new Error("Identificador repetido ou fora de ordem.")
      previous = id
    }
    points.push({ id, latitude, longitude, raCode: dictionary[spatial - 1] ?? null,
      territorialRaCode: dictionary[territorial - 1] ?? null,
      publicationStatus: flags & 2 ? "pcdf_crs_unverified" : id ? "validated" : undefined })
  }
  return points
}
