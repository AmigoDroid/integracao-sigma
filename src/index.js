#!/usr/bin/env node
/*
 * integracao-sigma — worker residencial do DeltaTV.
 *
 *   node src/index.js parear        troca o código de pareamento por um token próprio
 *   node src/index.js rodar         fica ligado, executando as tarefas da VPS
 *   node src/index.js diagnostico   confere ambiente, Chromium, token e conexão com a VPS
 *
 * Config em .env (ver .env.example): DELTATV_API_URL e WORKER_PAIR_CODE. A senha do
 * Sigma não fica aqui — ela é cadastrada e cifrada no backend e chega por tarefa.
 */
import { hostname } from "node:os";
import { pathToFileURL } from "node:url";
import { apiUrl, chromePath, readState, writeState } from "./config.js";
import { log } from "./log.js";
import { runWorker } from "./worker.js";
import { vpsClient } from "./vps.js";

async function parear() {
  const code = (process.env.WORKER_PAIR_CODE || process.argv[3] || "").trim();
  if (!/^[A-Z0-9]{10}$/i.test(code)) throw new Error("Informe o código de pareamento (10 caracteres) em WORKER_PAIR_CODE ou como argumento.");
  const vps = vpsClient(apiUrl());
  const token = await vps.pair(code, hostname().slice(0, 80) || "PC");
  if (!token) throw new Error("A VPS não devolveu o token. Confira o código e tente de novo.");
  writeState({ token, apiUrl: apiUrl(), pairedAt: new Date().toISOString() });
  log.info("Pareado com a VPS. Este computador já pode executar o login. Use: node src/index.js rodar");
}

async function rodar() {
  const st = readState();
  if (!st.token) throw new Error("Este worker ainda não está pareado. Rode: node src/index.js parear");
  const vps = vpsClient(apiUrl(), st.token);
  let parar = false; const fim = () => { parar = true; };
  process.on("SIGINT", fim); process.on("SIGTERM", fim);
  await runWorker(vps, { executablePath: chromePath() || undefined, headless: true, stop: () => parar });
}

async function diagnostico() {
  const linhas = [];
  try { linhas.push(`VPS: ${apiUrl()}`); } catch (e) { linhas.push(`VPS: ${e.message}`); }
  const st = readState();
  linhas.push(`Pareado: ${st.token ? "sim" : "não"}`);
  try { const { chromium } = await import("playwright-core"); const ctx = await chromium.launchPersistentContext("/tmp/sigma-diag", { headless: true, ...(chromePath() ? { executablePath: chromePath() } : { channel: "chrome" }) }); await ctx.close(); linhas.push("Chromium: ok"); }
  catch (e) { linhas.push(`Chromium: ${String(e.message).split("\n")[0]}`); }
  if (st.token) { try { const vps = vpsClient(apiUrl(), st.token); await vps.beat("diagnostico"); linhas.push("Conexão com a VPS: ok"); } catch (e) { linhas.push(`Conexão com a VPS: ${e.message}`); } }
  for (const l of linhas) log.info(l);
}

const COMANDOS = { parear, rodar, diagnostico };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  const fn = COMANDOS[cmd];
  if (!fn) { log.info("Comandos: parear | rodar | diagnostico"); process.exit(cmd ? 1 : 0); }
  fn().then(() => process.exit(0), (e) => { log.erro(e.message); process.exit(1); });
}
