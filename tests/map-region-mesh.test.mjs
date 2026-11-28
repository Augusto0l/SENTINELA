import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import "../scripts/contracts-runtime.mjs"

const { regionMesh } = await import("../src/components/map/regionMesh.ts")
const { projectOfficialRegions } = await import("../src/components/map/officialRegions.ts")

test("a malha preserva o buraco e desenha os dois contornos", () => {
  const bounds = { x: 0, y: 0, width: 10, height: 10 }
  const regions = [{ code: "RA-01", bounds, polygonRingCounts: [2], polygonVertexCount: 10,
    path: "M0 0L10 0L10 10L0 10L0 0ZM4 4L6 4L6 6L4 6L4 4Z" }]
  const mesh = regionMesh(regions)
  assert.equal(regionMesh(regions), mesh)
  const [batch] = mesh.batches
  let area = 0
  for (let offset = 0; offset < batch.fillCount; offset += 3) {
    const [a, b, c] = mesh.elements.slice(offset, offset + 3).map(index => index * 5)
    const vertex = mesh.vertices
    area += Math.abs((vertex[b] - vertex[a]) * (vertex[c + 1] - vertex[a + 1]) -
      (vertex[c] - vertex[a]) * (vertex[b + 1] - vertex[a + 1])) / 2
  }
  assert.equal(area, 96)
  assert.equal(mesh.elements.slice(batch.strokeStart).filter(index => index === 0xffffffff).length, 2)
})

test("os 37 limites oficiais completos geram buffers finitos", () => {
  const file = new URL("../public/data/cartography/ras-ide-2026-11-13.geojson", import.meta.url)
  const regions = projectOfficialRegions(JSON.parse(readFileSync(file, "utf8")))
  const mesh = regionMesh(regions)
  assert.equal(mesh.batches.length, 37)
  assert(mesh.batches.every(batch => batch.fillCount > 0 && batch.fillCount % 3 === 0 && batch.strokeCount > 0))
  assert(mesh.vertices.every(Number.isFinite))
  assert.equal(mesh.elements.filter(index => index === 0xffffffff).length, 40)
})
