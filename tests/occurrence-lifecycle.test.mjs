import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { registerHooks } from "node:module"
import test from "node:test"

const source = new URL("../src/", import.meta.url)
const origin = "https://sentinela.test"
const state = Symbol.for("sentinela-occurrence-lifecycle-test")
const id = randomUUID()
const auditoria = randomUUID()

test("API da Lixeira bloqueia perfis, origem divergente e confirmação inválida antes do banco", async () => {
  const context = { principal: null, calls: [] }
  globalThis[state] = context
  const hooks = registerHooks({ resolve(specifier, resolution, next) {
    const fixtures = {
      "@/lib/auth/operational-access": "export const operationalHostAllowed = host => host === 'sentinela.test'",
      "@/lib/auth/operational-server": "export const getOperationalPrincipal = () => globalThis[Symbol.for('sentinela-occurrence-lifecycle-test')].principal",
      "@/lib/db/pcdf-direct-mode": "export const hostedOperationalMode = () => ({origin:'https://sentinela.test'}), hostedManualManagementEnabled = () => true",
      "@/lib/db/local-occurrences": [
        "const fixture = globalThis[Symbol.for('sentinela-occurrence-lifecycle-test')]",
        "export const withOperationalDatabase = (principal, readOnly, operation, ...options) => {",
        "  fixture.calls.push({ role: principal.role, readOnly, options })",
        "  return operation({query: async (sql, [command]) => ({rows:[{data:{id:command.id,auditoria:fixture.auditoria}}]})})",
        "}",
      ].join("\n"),
    }
    if (fixtures[specifier]) return { url: "data:text/javascript," + encodeURIComponent(fixtures[specifier]), shortCircuit: true }
    if (specifier.startsWith("@/")) return next(new URL(specifier.slice(2) + ".ts", source).href, resolution)
    if (/^\.\.?\//.test(specifier) && resolution.parentURL?.startsWith(source.href)) {
      const candidate = new URL(specifier + ".ts", resolution.parentURL)
      if (existsSync(candidate)) return next(candidate.href, resolution)
    }
    return next(specifier, resolution)
  } })
  try {
    context.auditoria = auditoria
    const route = origin + "/api/v1/ocorrencias/ciclo"
    const { GET, POST } = await import("../src/app/api/v1/ocorrencias/ciclo/route.ts")
    const get = () => GET(new Request(route + "?view=lixeira", { headers: { host: "sentinela.test" } }))
    const valid = { acao: "excluir", id, versao: "1", motivo: "Registro corrigido", confirmado: true }
    const post = (command, requestOrigin = origin) => POST(new Request(route, { method: "POST",
      headers: { host: "sentinela.test", origin: requestOrigin, "content-type": "application/json" }, body: JSON.stringify(command) }))
    assert.equal((await get()).status, 401)
    for (const role of ["Operador", "Analista"]) {
      context.principal = { id, role, source: "supabase" }
      assert.equal((await get()).status, 403)
      assert.equal((await post(valid)).status, 403)
      assert.equal((await post({ acao: "restaurar", id, versao: "2", ciclo: randomUUID() })).status, 403)
    }
    context.principal = { id, role: "Administrador", source: "supabase" }
    assert.equal((await post(valid, "https://origem-divergente.test")).status, 403)
    assert.equal((await post({ ...valid, motivo: " \t\n  " })).status, 422)
    assert.equal((await post({ ...valid, confirmado: false })).status, 422)
    assert.equal((await post({ ...valid, acao: "expurgar" })).status, 422)
    assert.deepEqual(context.calls, [])
    const result = await post(valid)
    assert.equal(result.status, 200)
    const body = await result.json()
    assert.deepEqual(body.data, { id, auditoria })
    assert.equal(body.meta.execution.persisted, true)
    assert.deepEqual(context.calls, [{ role: "Administrador", readOnly: false, options: [true, 12000, "manual-management"] }])
  } finally {
    hooks.deregister()
    delete globalThis[state]
  }
})
