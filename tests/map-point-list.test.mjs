import test from "node:test"
import assert from "node:assert/strict"
import "../scripts/contracts-runtime.mjs"

const { encodeMapPoints, decodeMapPoints, MAP_POINTS_PATH } = await import("../src/contracts/map-point-list.ts")
const { allMapPointsSql } = await import("../src/lib/db/analytics-query.ts")
const { withAnalyticsAccess } = await import("../src/lib/db/analytics-http.ts")
const { isLocalReadEndpoint } = await import("../src/lib/db/http.ts")
const { prepareMapPoints } = await import("../src/components/map/webglPoints.ts")

const first = { id: "a0000000-0000-4000-8000-000000000001", latitude: -15.761234567891,
  longitude: -47.901234567891, raCode: "RA-01", territorialRaCode: "RA-02", publicationStatus: "validated" }
const second = { ...first, id: "a0000000-0000-4000-8000-000000000002", publicationStatus: "pcdf_crs_unverified" }

test("reconhece a lista de pontos como leitura no provedor local", () => {
  assert.equal(isLocalReadEndpoint(MAP_POINTS_PATH, "GET"), true)
  assert.equal(isLocalReadEndpoint(MAP_POINTS_PATH, "POST"), false)
})

test("preserva precisão, metadados e IDs distintos em coordenadas coincidentes", () => {
  const list = [first, second]
  const body = encodeMapPoints(list)
  assert.deepEqual(decodeMapPoints(body.buffer), list)
  assert.throws(() => decodeMapPoints(body.buffer.slice(0, -1)), /incompleta/)
  assert.throws(() => encodeMapPoints([first, first]), /repetido/)
  assert.throws(() => encodeMapPoints([second, first]), /fora de ordem|repetido/)
  const legacy = decodeMapPoints(encodeMapPoints([{ ...first, id: null }]).buffer)
  assert.equal(legacy[0].id, undefined)
})

test("reutiliza os filtros e a elegibilidade do mapa publicado sem limitar a consulta de pontos", () => {
  const options = { startDate: "2021-01-01", endDate: "2021-01-31", hour: "18-24", category: "Teste", ra: "RA-01", nature: first.id }
  const { text, values } = allMapPointsSql(options, "integrated", true)
  assert.deepEqual(values, ["2021-01-01", "2021-01-31", 18, "24:00", first.id, "Teste", "RA-01"])
  assert.match(text, /FROM matched m JOIN sentinela_ocorrencias_analytics.pontos_confirmados p USING\(id\)/)
  assert.match(text, /coalesce\(to_jsonb\(p\)->>'ra_codigo',m.code\)=\$7::text/)
  assert.match(text, /o\.id IN \(SELECT a\.ocorrencia_id FROM links a/)
  assert.doesNotMatch(text, /LIMIT|pontos_no_enquadramento|GROUP BY|jsonb_agg/)
  assert.match(allMapPointsSql({}).text, /NULL::uuid AS id/)
})

test("a API de pontos exige sessão, permissão e filtros válidos antes da leitura", async t => {
  for (const [key, value] of Object.entries({ NODE_ENV: "development", SENTINELA_AUTH_PROVIDER: "local",
    SENTINELA_LOCAL_BIND: "127.0.0.1", SENTINELA_APP_ORIGIN: "http://127.0.0.1:3317" })) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  const req = query => new Request("http://127.0.0.1:3317/api/v1/analytics/pontos" + query,
    { headers: { host: "127.0.0.1:3317" } })
  const noRead = () => assert.fail("a consulta não deveria ter sido iniciada")
  const principal = { source: "local", role: "Administrador", id: "fixture" }
  assert.equal((await withAnalyticsAccess(req(""), async () => null, noRead)).status, 401)
  assert.equal((await withAnalyticsAccess(req(""), async () => ({ ...principal, source: "preview" }), noRead)).status, 403)
  assert.equal((await withAnalyticsAccess(req("?ra=RA-01&ra=RA-02"), async () => principal, noRead)).status, 400)
  assert.equal((await withAnalyticsAccess(req("?zoom=20"), async () => principal, noRead)).status, 400)
})

test("o picking segue a ordem de desenho e preserva os coincidentes para o teclado", () => {
  const points = [{ x: 0, y: 0, occurrenceId: first.id }, { x: 0, y: 0, occurrenceId: second.id },
    { x: 25, y: 5, occurrenceId: first.id }, { x: 16, y: 17 }]
  const prepared = prepareMapPoints(points)
  assert.deepEqual([...prepared.positions], [0, 0, 0, 0, 25, 5, 16, 17])
  assert.deepEqual(prepared.selectable, [0, 1, 2])
  assert.equal(prepared.hit(1, 0, 5), points[1])
  assert.equal(prepared.hit(23, 5, 8), points[2])
  assert.equal(prepared.hit(13, 13, 2), undefined)
})
