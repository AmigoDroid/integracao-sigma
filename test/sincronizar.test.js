/*
 * Testa a sincronização e o auto-renovar dos vencidos contra o Sigma simulado, com
 * Chromium real: renova só os vencidos de verdade, pula ativo e teste, respeita o
 * teto e a lista `evitar`, não repete depois de renovado, e marca "incerto" quando
 * não confirma. Nunca renova se o login não entrou.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { handleTask } from "../src/worker.js";
import { startSigma } from "./sigma-simulado.js";

process.env.CHROMIUM_NO_SANDBOX = "1";
const CHROME = process.env.SIGMA_TEST_CHROME || "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const T = { timeout: 60_000 };
const servers = [];
async function sigma(opts) { const s = await startSigma(opts); servers.push(s); return s; }
function freshDir() { process.env.INTEGRACAO_SIGMA_DIR = mkdtempSync(join(tmpdir(), "worker-sinc-")); }
const fakeVps = () => { const calls = { estados: [], resultados: [] }; return { calls,
  estado: (id, estado) => { calls.estados.push({ id, estado }); return Promise.resolve(); },
  resultado: (id, estado, report, motivo) => { calls.resultados.push({ id, estado, report, motivo }); return Promise.resolve(); } }; };
const task = (origin, over = {}) => ({ id: "op-" + Math.random().toString(36).slice(2), kind: "sincronizar", origin, username: "admin", password: "x", autoRenovar: false, cap: 50, evitar: [], ...over });
const syncOf = (v) => v.calls.resultados.at(-1).report.sync;
after(async () => { for (const s of servers) await s.close(); });

async function roda(s, over) { freshDir(); const v = fakeVps(); const estado = await handleTask(v, task(s.origin, over), { executablePath: CHROME }); return { estado, v, sync: syncOf(v) }; }

test("sem auto-renovar: só conta os clientes, não renova nada", T, async () => {
  const s = await sigma({}); const { estado, sync } = await roda(s, { autoRenovar: false });
  assert.equal(estado, "concluido"); assert.equal(sync.clientes, 4); assert.equal(sync.renovados.length, 0); assert.equal(s.hits.renew, 0);
});

test("auto-renovar: renova só os vencidos de verdade, pula ativo e teste, e não repete", T, async () => {
  const s = await sigma({});
  const { estado, sync } = await roda(s, { autoRenovar: true });
  assert.equal(estado, "concluido");
  assert.deepEqual(sync.renovados.sort(), ["cli-venc-1", "cli-venc-2"]);
  assert.equal(sync.vencidos, 2); assert.equal(s.hits.renew, 2);
  assert.ok(Date.parse(s.clients.find((c) => c.id === "3").expires_at) > Date.now(), "o ativo não foi tocado");
  const dois = await roda(s, { autoRenovar: true }); // já renovados, ninguém mais vencido
  assert.equal(dois.sync.vencidos, 0); assert.equal(dois.sync.renovados.length, 0); assert.equal(s.hits.renew, 2);
});

test("teto limita a renovação e informa a fila", T, async () => {
  const s = await sigma({}); const { sync } = await roda(s, { autoRenovar: true, cap: 1 });
  assert.equal(sync.renovados.length, 1); assert.equal(sync.fila, 1); assert.equal(s.hits.renew, 1);
});

test("evitar pula o cliente renovado há pouco", T, async () => {
  const s = await sigma({}); const { sync } = await roda(s, { autoRenovar: true, evitar: ["cli-venc-1"] });
  assert.deepEqual(sync.renovados, ["cli-venc-2"]); assert.equal(s.hits.renew, 1);
});

test("login bloqueado não renova nada", T, async () => {
  const s = await sigma({ mode: "cloudflare" }); const { estado, v } = await roda(s, { autoRenovar: true });
  assert.equal(estado, "bloqueado"); assert.equal(s.hits.renew, 0);
  assert.equal(v.calls.resultados.at(-1).report.sync, undefined, "nem chegou a sincronizar");
});

test("renovação não confirmada vira incerto, nunca conta como feita", T, async () => {
  const s = await sigma({ renewNoop: true }); const { estado, sync } = await roda(s, { autoRenovar: true });
  assert.equal(estado, "concluido"); assert.equal(sync.renovados.length, 0);
  assert.equal(sync.incertos.length, 2); assert.match(sync.incertos[0].motivo, /Confira no Sigma/); assert.equal(s.hits.renew, 2);
});
