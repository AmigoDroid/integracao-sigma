/*
 * Laço do worker: dá sinal de vida para a VPS, pega no máximo uma tarefa por vez e
 * a executa: `validar_login`, `sincronizar` (só lê) e `renovar` (só os clientes
 * PAGOS que a VPS mandou na tarefa). Tarefa fora da lista PERMITIDAS é recusada
 * sem abrir o navegador. Enquanto trabalha, segue avisando a VPS que está vivo.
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
import { acompanharSessao, esperarSessao, renovarPagos, SessaoCaiu, sincronizar } from "./operacoes.js";

const PERMITIDAS = new Set(["validar_login", "sincronizar", "renovar"]);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Executa uma tarefa e reporta o resultado. Devolve o estado final. */
export async function handleTask(vps, task, { executablePath, headless = true, pulse = 15_000, waits } = {}) {
  const { id, kind } = task;
  if (!id) return;
  if (task.password) hide(task.password);

  const last = readState().lastTask; // idempotência: tarefa já concluída não roda de novo
  if (last?.id === id) { await vps.resultado(id, last.estado, last.report, last.motivo).catch(() => {}); return last.estado; }

  if (!PERMITIDAS.has(kind)) {
    const motivo = "Este executor não conhece esta operação. Atualize o programa do PC executor.";
    await vps.resultado(id, "cancelado", null, motivo).catch(() => {});
    writeState({ lastTask: { id, estado: "cancelado", motivo } });
    log.aviso("Tarefa recusada:", kind);
    return "cancelado";
  }

  let origin; try { origin = originOf(task.origin || ""); } catch (e) {
    await vps.resultado(id, "erro_comunicacao", null, e.message).catch(() => {});
    writeState({ lastTask: { id, estado: "erro_comunicacao", motivo: e.message } });
    return "erro_comunicacao";
  }

  await vps.estado(id, "em_execucao");
  const vivo = setInterval(() => { Promise.resolve(vps.beat?.("ocupado")).catch(() => {}); }, pulse); // sem isto a VPS acha que o PC caiu
  const profile = mkdtempSync(join(tmpdir(), "sigma-op-"));
  let r = null; let estado; let sync = null;
  try {
    const ctx = await openBrowser({ profile, headless, executablePath });
    try {
      acompanharSessao(ctx, origin, hide);
      r = await autoLogin(ctx, { origin, username: String(task.username || ""), password: String(task.password || ""), say: (t) => log.info(t) });
      estado = estadoDe(r);
      if (r.ok && kind !== "validar_login") { // login validado: aí sim lê clientes ou renova os pagos
        await esperarSessao(ctx);
        sync = kind === "renovar" ? await renovarPagos(ctx, origin, Array.isArray(task.itens) ? task.itens : [], { comecar: (item) => vps.comecar(id, item), waits }) : await sincronizar(ctx, origin);
        estado = "concluido";
      }
    } finally { await ctx.close().catch(() => {}); }
  } catch (e) {
    estado = "erro_comunicacao";
    r = { ok: false, report: r?.report || null, text: e instanceof SessaoCaiu ? e.message : `Falha técnica no navegador: ${e.message}`, next: "" };
  } finally {
    clearInterval(vivo);
    rmSync(profile, { recursive: true, force: true });
  }

  const report = sync ? { ...(r.report || {}), sync } : r.report || null;
  const motivo = estado === "concluido"
    ? (kind === "renovar" ? `${sync.renovados.length} renovados, ${sync.incertos.length} a conferir, ${sync.falhas.length} falhas` : `${sync.clientes} clientes sincronizados`)
    : (r.ok ? null : `${r.text || ""} ${r.next || ""}`.trim());
  await vps.resultado(id, estado, report, motivo);
  writeState({ lastTask: { id, estado, report, motivo } });
  log.info({ sincronizar: "Sincronização:", renovar: "Renovação dos pagos:" }[kind] || "Validação de login:", estado, motivo || "");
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
