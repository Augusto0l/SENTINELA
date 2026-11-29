import assert from "node:assert/strict";
import test from "node:test";
import { historicalStatus } from "../src/contracts/pcdf-direct.ts";
import { hostedImportMode, hostedManualCreationEnabled, hostedManualManagementEnabled, hostedOperationalMode } from "../src/lib/db/pcdf-direct-mode.ts";

const hosted = {
  SENTINELA_IMPORT_MODE: "supabase",
  SENTINELA_AUTH_PROVIDER: "supabase",
  SENTINELA_APP_ORIGIN: "https://sentinela.example",
};

test("the historical import flag leaves the other operational write gates closed", () => {
  const env = { ...hosted, SENTINELA_SUPABASE_IMPORT_WRITE: "1", SENTINELA_SUPABASE_OPERATIONAL_WRITE: "0" };
  assert.deepEqual(hostedImportMode(env), { origin: hosted.SENTINELA_APP_ORIGIN, historicalWrite: true, write: false });
  assert.equal(hostedOperationalMode(env).write, false);
  assert.equal(hostedImportMode({ ...env, SENTINELA_SUPABASE_OPERATIONAL_WRITE: "1" }).write, true);
  assert.equal(hostedImportMode(hosted).historicalWrite, false);
});

test("incomplete hosted inventory remains readable and cannot be approved", () => {
  const status = { items: [], canApprove: false, canValidate: false, block: "inventory" };
  assert.deepEqual(historicalStatus.parse(status), status);
  assert.equal(historicalStatus.safeParse({ ...status, canApprove: true }).success, false);
});

test("manual management can enable only the administrator without opening operational writes", () => {
  const env = { ...hosted, SENTINELA_SUPABASE_MANUAL_MANAGEMENT_WRITE: "1" };
  assert.equal(hostedManualManagementEnabled("Administrador", hosted), false);
  assert.equal(hostedManualManagementEnabled("Administrador", env), true);
  assert.equal(hostedManualManagementEnabled("Operador", env), false);
  assert.equal(hostedManualManagementEnabled("Analista", env), false);
  assert.equal(hostedManualManagementEnabled("Operador", { ...env, SENTINELA_SUPABASE_OPERATIONAL_WRITE: "1" }), true);
  assert.equal(hostedManualManagementEnabled("Administrador", { SENTINELA_SUPABASE_MANUAL_MANAGEMENT_WRITE: "1" }), false);
  assert.equal(hostedManualCreationEnabled(env), false);
  assert.equal(hostedOperationalMode(env).write, false);
  assert.equal(hostedImportMode(env).write, false);
});
