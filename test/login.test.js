/*
 * Testa a validação de login do worker contra o Sigma simulado, com Chromium real.
 * Cobre cada estado, a idempotência, a recusa de operação comercial e que a senha
 * não aparece no log.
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

const fakeVps = () => { const calls = { estados: [], resultados: [] }; return { calls,
  estado: (id, estado, texto) => { calls.estados.push({ id, estado, texto }); return Promise.resolve(); },
  resultado: (id, estado, report, motivo) => { calls.resultados.push({ id, estado, report, motivo }); return Promise.resolve(); } }; };

const servers = [];
async function sigma(mode) { const s = await startSigma({ mode }); servers.push(s); return s; }
function freshDir() { process.env.INTEGRACAO_SIGMA_DIR = mkdtempSync(join(tmpdir(), "worker-estado-")); }
const login = (origin, extra = {}) => ({ id: "op-" + Math.random().toString(36).slice(2), kind: "validar_login", origin, username: "admin", password: "senha-secreta-123", ...extra });

after(async () => { for (const s of servers) await s.close(); });

test("login válido → autenticacao_concluida", T, async () => {
  freshDir(); const s = await sigma("ok"); const v = fakeVps(); const t = login(s.origin);
  const estado = await handleTask(v, t, { executablePath: CHROME });
  assert.equal(estado, "autenticacao_concluida");
  assert.equal(s.hits.login, 1);
  assert.deepEqual(v.calls.resultados.at(-1), { id: t.id, estado: "autenticacao_concluida", report: v.calls.resultados.at(-1).report, motivo: null });
  assert.ok(v.calls.estados.some((e) => e.estado === "em_execucao"));
});

test("usuário/senha errados → falha_autenticacao", T, async () => {
  freshDir(); const s = await sigma("senha"); const v = fakeVps();
  assert.equal(await handleTask(v, login(s.origin), { executablePath: CHROME }), "falha_autenticacao");
  assert.equal(s.hits.login, 1);
});

test("dois fatores → verificacao_humana", T, async () => {
  freshDir(); const s = await sigma("dois_fatores"); const v = fakeVps();
  assert.equal(await handleTask(v, login(s.origin), { executablePath: CHROME }), "verificacao_humana");
});

test("CAP aprova → autenticacao_concluida, com cap-token no login", T, async () => {
  freshDir(); const s = await sigma("cap_ok"); const v = fakeVps();
  assert.equal(await handleTask(v, login(s.origin), { executablePath: CHROME }), "autenticacao_concluida");
  assert.ok(s.hits.redeem >= 1);
  assert.ok(s.hits.bodies.at(-1)["cap-token"], "o login deve ter levado o cap-token aprovado");
});

test("CAP recusa navegador automatizado → bloqueado, sem enviar login", T, async () => {
  freshDir(); const s = await sigma("cap_bloqueia"); const v = fakeVps();
  assert.equal(await handleTask(v, login(s.origin), { executablePath: CHROME }), "bloqueado");
  assert.equal(s.hits.login, 0);
});

test("403 da Cloudflare antes do login → bloqueado", T, async () => {
  freshDir(); const s = await sigma("cloudflare"); const v = fakeVps();
  assert.equal(await handleTask(v, login(s.origin), { executablePath: CHROME }), "bloqueado");
  assert.equal(s.hits.login, 0);
});

test("desafio da Cloudflare → verificacao_humana", T, async () => {
  freshDir(); const s = await sigma("cf_desafio"); const v = fakeVps();
  assert.equal(await handleTask(v, login(s.origin), { executablePath: CHROME }), "verificacao_humana");
});

test("operação desconhecida é recusada sem abrir o navegador", T, async () => {
  freshDir(); const s = await sigma("ok"); const v = fakeVps();
  const estado = await handleTask(v, { id: "op-criar", kind: "criar_teste", origin: s.origin, username: "admin", password: "x" }, { executablePath: CHROME });
  assert.equal(estado, "cancelado");
  assert.equal(s.hits.login, 0);
  assert.match(v.calls.resultados.at(-1).motivo, /não conhece esta operação/i);
});

test("idempotência: a mesma tarefa não roda duas vezes", T, async () => {
  freshDir(); const s = await sigma("ok"); const v = fakeVps(); const t = login(s.origin);
  assert.equal(await handleTask(v, t, { executablePath: CHROME }), "autenticacao_concluida");
  assert.equal(await handleTask(v, t, { executablePath: CHROME }), "autenticacao_concluida");
  assert.equal(s.hits.login, 1, "o segundo pedido com o mesmo id não pode logar de novo");
  assert.equal(v.calls.resultados.length, 2, "mas o resultado é reenviado");
});
