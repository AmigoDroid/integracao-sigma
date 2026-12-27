/*
 * Laço do worker: dá sinal de vida para a VPS, pega no máximo uma tarefa por vez e
 * a executa. Nesta etapa só existe a tarefa `validar_login` — nenhuma operação
 * comercial (renovar, criar teste) roda por aqui. Isso é garantido pela lista
 * PERMITIDAS: qualquer outra tarefa é recusada sem abrir o navegador.
 *
 * Isolamento e credenciais: cada login usa um perfil de navegador temporário,
 * apagado ao fim (sessão isolada por operação). A senha chega na tarefa, é usada em
 * memória e não é gravada nem registrada em log.
 *
 * Sem duplicar: a última tarefa concluída fica guardada; se a VPS reenviar a mesma
 * (por exemplo após um reinício), o worker só repete o resultado, sem rodar de novo.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readState, writeState } from "./config.js";
import { estadoDe } from "./estado.js";
import { hide, log } from "./log.js";
import { autoLogin, openBrowser, originOf } from "./navegador.js";

const PERMITIDAS = new Set(["validar_login"]); // ETAPA 1: só validação de login
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Executa uma tarefa e reporta o resultado. Devolve o estado final. */
export async function handleTask(vps, task, { executablePath, headless = true } = {}) {
  const { id, kind } = task;
  if (!id) return;
  if (task.password) hide(task.password);

  const last = readState().lastTask; // idempotência: tarefa já concluída não roda de novo
  if (last?.id === id) { await vps.resultado(id, last.estado, last.report, last.motivo).catch(() => {}); return last.estado; }

  if (!PERMITIDAS.has(kind)) {
    const motivo = "Operação não habilitada nesta etapa: este worker só valida login. Renovar e criar teste virão depois, com autorização.";
    await vps.resultado(id, "cancelado", null, motivo).catch(() => {});
    writeState({ lastTask: { id, estado: "cancelado", motivo } });
    log.aviso("Tarefa recusada (não é login):", kind);
    return "cancelado";
  }

  let origin; try { origin = originOf(task.origin || ""); } catch (e) {
    await vps.resultado(id, "erro_comunicacao", null, e.message).catch(() => {});
    writeState({ lastTask: { id, estado: "erro_comunicacao", motivo: e.message } });
    return "erro_comunicacao";
  }

  await vps.estado(id, "em_execucao");
  const profile = mkdtempSync(join(tmpdir(), "sigma-op-"));
  let r = null; let estado;
  try {
    const ctx = await openBrowser({ profile, headless, executablePath });
    try { r = await autoLogin(ctx, { origin, username: String(task.username || ""), password: String(task.password || ""), say: (t) => log.info(t) }); }
    finally { await ctx.close().catch(() => {}); }
    estado = estadoDe(r);
  } catch (e) {
    r = { ok: false, report: null, text: `Falha técnica no navegador: ${e.message}`, next: "" };
    estado = "erro_comunicacao";
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }

  const motivo = r.ok ? null : `${r.text || ""} ${r.next || ""}`.trim();
  await vps.resultado(id, estado, r.report || null, motivo);
  writeState({ lastTask: { id, estado, report: r.report || null, motivo } });
  log.info("Validação de login:", estado);
  return estado;
}

/** Laço principal. `stop()` encerra; `every` é o intervalo do sinal de vida sem tarefa. */
export async function runWorker(vps, { executablePath, headless = true, every = 4000, stop = () => false } = {}) {
  log.info("Worker ligado. Aguardando tarefas da VPS...");
  while (!stop()) {
    let task = null;
    try { task = await vps.beat("online"); }
    catch (e) {
      if (e.status === 401) { log.erro("A VPS revogou este worker. Pareie de novo."); return; }
      log.aviso("Sinal de vida falhou:", e.message);
    }
    if (task) { try { await handleTask(vps, task, { executablePath, headless }); } catch (e) { log.erro("Falha ao executar a tarefa:", e.message); } }
    else await sleep(every);
  }
  log.info("Worker encerrado.");
}
