import assert from "node:assert/strict"
import test from "node:test"
import { replyToAuthenticatedDetail } from "../scripts/benchmark-auth-detail.mjs"

test("ignora diagnósticos de leitura e de encerramento do transporte autenticado", async () => {
  let aborts = 0
  const transportError = new Error("Cookie: fixture-sensitive-header")
  const route = {
    request: () => ({ url: "http://127.0.0.1/consulta?id=fixture" }),
    abort: async () => { aborts++; throw transportError },
  }
  await assert.doesNotReject(replyToAuthenticatedDetail(route, async () => { throw transportError }))
  assert.equal(aborts, 1)
})
