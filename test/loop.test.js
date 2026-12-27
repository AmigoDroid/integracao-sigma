/*
 * Testa o laço completo contra a VPS simulada e o Sigma simulado: parear, dar sinal
 * de vida, receber a tarefa, executar o login real e reportar o resultado.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readState, writeState } from "../src/config.js";
import { runWorker } from "../src/worker.js";
import { vpsClient } from "../src/vps.js";
import { startSigma } from "./sigma-simulado.js";
import { startVps } from "./vps-simulada.js";

process.env.CHROMIUM_NO_SANDBOX = "1";
const CHROME = process.env.SIGMA_TEST_CHROME || "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome";
const T = { timeout: 60_000 };
const servers = [];
after(async () => { for (const s of servers) await s.close(); });

async function cenario(mode) {
  process.env.INTEGRACAO_SIGMA_DIR = mkdtempSync(join(tmpdir(), "worker-loop-"));
  const sigma = await startSigma({ mode }); const vps = await startVps(); servers.push(sigma, vps);
  const token = await vpsClient(vps.origin).pair(vps.code, "PC-de-teste");
  writeState({ token, apiUrl: vps.origin });
  assert.ok(readState().token, "pareou e guardou o token");
  return { sigma, vps, cliente: vpsClient(vps.origin, token) };
}

test("pareia, recebe a tarefa e reporta autenticacao_concluida", T, async () => {
  const { sigma, vps, cliente } = await cenario("ok");
  vps.enfileirar({ id: "op1", kind: "validar_login", origin: sigma.origin, username: "admin", password: "segredo" });
  await runWorker(cliente, { executablePath: CHROME, every: 150, stop: () => !!vps.resultado("op1") });
  assert.equal(vps.resultado("op1").estado, "autenticacao_concluida");
  assert.ok(vps.estados("op1").includes("em_execucao"));
  assert.equal(sigma.hits.login, 1);
  assert.ok(vps.sinais() >= 1, "deu sinal de vida");
});

test("tarefa com senha errada reporta falha_autenticacao", T, async () => {
  const { sigma, vps, cliente } = await cenario("senha");
  vps.enfileirar({ id: "op-senha", kind: "validar_login", origin: sigma.origin, username: "admin", password: "errada" });
  await runWorker(cliente, { executablePath: CHROME, every: 150, stop: () => !!vps.resultado("op-senha") });
  assert.equal(vps.resultado("op-senha").estado, "falha_autenticacao");
  assert.equal(sigma.hits.login, 1);
});
