/*
 * Sincronizar e renovar os PAGOS contra o Sigma simulado, com Chromium real. O ponto principal: cliente vencido
 * que não está na lista de pagos nunca é renovado.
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
const fakeVps = (nega = []) => { const calls = { estados: [], resultados: [], licencas: [], sinais: 0 }; return { calls,
  beat: (e) => { assert.equal(e, "ocupado"); calls.sinais += 1; return Promise.resolve(null); },
  comecar: (_id, item) => { calls.licencas.push(item); return Promise.resolve(!nega.includes(item)); },
  estado: (id, estado) => { calls.estados.push({ id, estado }); return Promise.resolve(); },
  resultado: (id, estado, report, motivo) => { calls.resultados.push({ id, estado, report, motivo }); return Promise.resolve(); } }; };
const task = (origin, over = {}) => ({ id: "op-" + Math.random().toString(36).slice(2), kind: "sincronizar", origin, username: "admin", password: "x", ...over });
const syncOf = (v) => v.calls.resultados.at(-1).report?.sync;
after(async () => { for (const s of servers) await s.close(); });

async function roda(s, over, { nega, pulse } = {}) { freshDir(); const v = fakeVps(nega); const estado = await handleTask(v, task(s.origin, over), { executablePath: CHROME, waits: [0, 50], pulse }); return { estado, v, sync: syncOf(v) }; }
const pagos = (...itens) => ({ kind: "renovar", itens: itens.map(([id, username, months = 1, more = {}]) => ({ id, username, months, pagoAte: null, conferirAntes: false, ...more })) });

test("sincronizar só conta: nem com autoRenovar de uma VPS antiga renova os vencidos", T, async () => {
  const s = await sigma({}); const { estado, sync } = await roda(s, { autoRenovar: true, cap: 50 });
  assert.equal(estado, "concluido"); assert.equal(sync.clientes, 4); assert.equal(sync.vencidos, 2); assert.equal(s.hits.renew, 0);
});

test("renovar mexe só em quem pagou; o outro vencido fica como está", T, async () => {
  const s = await sigma({}); const { estado, sync, v } = await roda(s, pagos(["a", "cli-venc-1"]), { pulse: 20 });
  assert.equal(estado, "concluido"); assert.deepEqual(s.hits.renewed, [["cli-venc-1", "P1"]]); assert.deepEqual(v.calls.licencas, ["a"]);
  assert.equal(sync.itens[0].r, "renovado"); assert.ok(sync.itens[0].until > Date.now() / 1000);
  assert.ok(Date.parse(s.clients[1].expires_at) < Date.now(), "cli-venc-2 não pagou e segue vencido");
  assert.ok(v.calls.sinais > 0, "avisou que está vivo durante a tarefa");
});

test("fila vazia não renova ninguém", T, async () => {
  const s = await sigma({}); const { sync } = await roda(s, pagos()); assert.deepEqual(sync.itens, []); assert.equal(s.hits.renew, 0);
});

test("quem pagou adiantado também renova, e o pacote segue os meses pagos", T, async () => {
  const s = await sigma({}); await roda(s, pagos(["a", "cli-ativo", 1], ["b", "cli-venc-1", 3], ["c", "cli-teste", 1]));
  assert.deepEqual(s.hits.renewed, [["cli-ativo", "P1"], ["cli-venc-1", "P3"], ["cli-teste", "P1"]]);
});

test("sem pacote certo, ou com dois possíveis, não renova e explica", T, async () => {
  const s = await sigma({}); const { sync } = await roda(s, pagos(["a", "cli-venc-1", 12], ["b", "cli-venc-2", 6], ["c", "nao-existe"]));
  assert.equal(s.hits.renew, 0); assert.deepEqual(sync.itens.map((i) => i.r), ["falhou", "falhou", "falhou"]);
  assert.match(sync.itens[0].motivo, /Não há pacote de 12 meses/); assert.match(sync.itens[1].motivo, /Há 2 pacotes/); assert.match(sync.itens[2].motivo, /Não achei/);
});

test("sem a licença da VPS não renova", T, async () => {
  const s = await sigma({}); const { sync } = await roda(s, pagos(["a", "cli-venc-1"]), { nega: ["a"] }); assert.equal(s.hits.renew, 0); assert.deepEqual(sync.itens, []);
});

test("nova tentativa de quem já chegou na data paga não gasta outro crédito", T, async () => {
  const s = await sigma({}); const ate = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const { sync } = await roda(s, pagos(["a", "cli-ativo", 1, { pagoAte: ate, conferirAntes: true }])); assert.equal(sync.itens[0].r, "renovado"); assert.equal(s.hits.renew, 0);
});

test("resposta perdida: a releitura confirma, sem repetir", T, async () => {
  const s = await sigma({ cai: true }); const { sync } = await roda(s, pagos(["a", "cli-venc-1"])); assert.equal(sync.itens[0].r, "renovado"); assert.equal(s.hits.renew, 1);
});

test("renovação não confirmada vira conferir, nunca conta como feita", T, async () => {
  const s = await sigma({ renewNoop: true }); const { sync } = await roda(s, pagos(["a", "cli-venc-1"]));
  assert.equal(sync.itens[0].r, "conferir"); assert.match(sync.incertos[0].motivo, /Confira no Sigma/); assert.equal(sync.renovados.length, 0); assert.equal(s.hits.renew, 1);
});

test("login bloqueado não renova nada", T, async () => {
  const s = await sigma({ mode: "cloudflare" }); const { estado, v } = await roda({ ...s, origin: s.origin }, pagos(["a", "cli-venc-1"]));
  assert.equal(estado, "bloqueado"); assert.equal(s.hits.renew, 0); assert.deepEqual(v.calls.licencas, []); assert.equal(v.calls.resultados.at(-1).report.sync, undefined);
});

test("quem a revenda já renovou no Sigma depois de pagar não gasta outro crédito", T, async () => {
  const s = await sigma({}); const now = Math.floor(Date.now() / 1000);
  const { sync } = await roda(s, pagos(["a", "cli-ativo", 1, { baseAte: now - 40 * 86_400, pagoEm: now - 40 * 86_400 }]));
  assert.equal(sync.itens[0].r, "renovado"); assert.match(sync.itens[0].motivo, /Não gastei outro crédito/); assert.equal(s.hits.renew, 0);
});

test("na dúvida vira conferir sem gastar crédito; com a ordem da revenda, renova", T, async () => {
  const s = await sigma({}); const now = Math.floor(Date.now() / 1000); const pagoAte = new Date().toISOString().slice(0, 10);
  const pouco = { baseAte: now - 2 * 86_400, pagoEm: now, pagoAte: null };
  const { sync } = await roda(s, pagos(["a", "cli-ativo", 3, pouco], ["b", "cli-ativo", 1, { pagoAte }])); assert.deepEqual(sync.itens.map((x) => x.r), ["conferir", "conferir"]); assert.equal(s.hits.renew, 0);
  const f = await roda(s, pagos(["b", "cli-ativo", 1, { pagoAte, forcar: true }])); assert.equal(f.sync.itens[0].r, "renovado"); assert.equal(s.hits.renew, 1);
});
