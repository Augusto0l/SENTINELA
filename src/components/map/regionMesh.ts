import earcut from "earcut"
import type { RAData } from "@/components/map/raMapData"

const RESTART = 0xffffffff
const meshes = new WeakMap<readonly RAData[], ReturnType<typeof buildRegionMesh>>()

function regionRings(path: string) {
  return path.split("Z").filter(Boolean).map(part => {
    const numbers = part.match(/-?\d+(?:\.\d+)?/g) ?? []
    const ring: number[] = []
    for (let i = 0; i < numbers.length; i += 2) {
      const x = Number(numbers[i]), y = Number(numbers[i + 1])
      if (x !== ring.at(-2) || y !== ring.at(-1)) ring.push(x, y)
    }
    if (ring[0] === ring.at(-2) && ring[1] === ring.at(-1)) ring.length -= 2
    return ring
  })
}

function buildRegionMesh(regions: readonly RAData[]) {
  let vertexCapacity = 0, ringCapacity = 0
  for (const region of regions) {
    if (!region.polygonVertexCount || !region.polygonRingCounts) throw new Error("Metadados da malha ausentes.")
    vertexCapacity += region.polygonVertexCount
    ringCapacity += region.polygonRingCounts.reduce((sum, count) => sum + count, 0)
  }
  const vertices = new Float32Array(vertexCapacity * 15)
  const elements = new Uint32Array(vertexCapacity * 5 + ringCapacity * 9)
  let v = 0, e = 0
  const putVertex = (x: number, y: number, nx: number, ny: number, side: number) => {
    vertices[v++] = x
    vertices[v++] = y
    vertices[v++] = nx
    vertices[v++] = ny
    vertices[v++] = side
  }
  const batches = regions.map(({ code, bounds, path, polygonRingCounts }) => {
    if (!polygonRingCounts) throw new Error("Faltam os anéis da cartografia oficial.")
    const rings = regionRings(path)
    let ringIndex = 0
    const fillStart = e
    for (const count of polygonRingCounts) {
      const polygon: number[] = []
      const holes: number[] = []
      for (let i = 0; i < count; i++) {
        const ring = rings[ringIndex++]
        if (!ring || ring.length < 6) throw new Error("Anel territorial inválido.")
        if (i > 0) holes.push(polygon.length / 2)
        for (const coordinate of ring) polygon.push(coordinate)
      }
      const offset = v / 5
      const triangles = earcut(polygon, holes, 2)
      if (!triangles.length) throw new Error("Polígono territorial sem triangulação.")
      for (const index of triangles) elements[e++] = offset + index
      for (let i = 0; i < polygon.length; i += 2) putVertex(polygon[i], polygon[i + 1], 0, 0, 0)
    }
    const strokeStart = e
    if (ringIndex !== rings.length) throw new Error("Contagem de anéis da cartografia inválida.")
    for (const ring of rings) {
      const start = v / 5
      for (let i = 0; i < ring.length; i += 2) {
        const prev = (i + ring.length - 2) % ring.length, next = (i + 2) % ring.length
        const x = ring[i], y = ring[i + 1]
        const ax = x - ring[prev], ay = y - ring[prev + 1]
        const bx = ring[next] - x, by = ring[next + 1] - y
        const a = Math.hypot(ax, ay), b = Math.hypot(bx, by)
        const denominator = Math.max(0.125, 1 + (ax * bx + ay * by) / (a * b))
        const mx = (-ay / a - by / b) / denominator, my = (ax / a + bx / b) / denominator
        putVertex(x, y, mx, my, 1)
        putVertex(x, y, -mx, -my, -1)
        elements[e++] = start + i
        elements[e++] = start + i + 1
      }
      elements[e++] = start
      elements[e++] = start + 1
      elements[e++] = RESTART
    }
    return { code, bounds, fillStart, fillCount: strokeStart - fillStart,
      strokeStart, strokeCount: e - strokeStart }
  })
  if (v > vertices.length || e > elements.length) throw new Error("Malha territorial incompleta.")
  return { vertices: vertices.subarray(0, v), elements: elements.subarray(0, e), batches }
}

export function regionMesh(regions: readonly RAData[]) {
  let mesh = meshes.get(regions)
  if (!mesh) {
    mesh = buildRegionMesh(regions)
    meshes.set(regions, mesh)
  }
  return mesh
}
