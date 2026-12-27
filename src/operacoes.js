/*
 * Operações no Sigma já logado, pela sessão do próprio navegador (os cookies da
 * context). Nesta etapa: sincronizar (ler clientes) e, se o painel pedir,
 * auto-renovar os vencidos. Caminhos conferidos no código do DeltaTV (modo login):
 * GET /api/customers (lista, paginada), POST /api/customers/{id}/renew {package_id, connections}.
 *
 * Travas de dinheiro (renovar gasta crédito):
 *  - só clientes de verdade vencidos (vencimento no passado), nunca teste;
 *  - renova no MESMO pacote e número de telas que o cliente já tem;
 *  - clicar/enviar não é sucesso: relê o cliente e só o vencimento novo confirma;
 *  - salto grande no vencimento vira "incerto" (pode ter renovado duas vezes) → confira no Sigma;
 *  - teto por sincronização e lista `evitar` (clientes renovados há pouco) limitam o estrago de um erro.
 */
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const seconds = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? Math.floor(t / 1000) : null; };
const word = (v, n) => String(v ?? "").trim().slice(0, n);
const DIA = 86_400;

class SessaoCaiu extends Error {}
async function api(context, origin, path, opts = {}) {
  const r = await context.request.fetch(`${origin}${path}`, { timeout: 20_000, failOnStatusCode: false, ...opts });
  if (r.status() === 401) throw new SessaoCaiu("A sessão do Sigma caiu no meio da sincronização.");
  return { status: r.status(), json: await r.json().catch(() => null) };
}

/** Lê a lista inteira de clientes (paginada). */
export async function listClients(context, origin) {
  const out = new Map();
  for (let page = 1; page <= 100; page += 1) {
    const { status, json } = await api(context, origin, `/api/customers?page=${page}&perPage=100`);
    if (status !== 200 || !Array.isArray(json?.data)) break;
    for (const c of json.data) if (c?.id != null && c.username && !c.deleted_at) out.set(String(c.id), c);
    const last = Number(json.meta?.last_page) || 1; if (page >= last) break;
  }
  return [...out.values()];
}
async function findOne(context, origin, username) {
  const { status, json } = await api(context, origin, `/api/customers?page=1&perPage=20&username=${encodeURIComponent(username)}`);
  if (status !== 200 || !Array.isArray(json?.data)) return null;
  return json.data.find((c) => String(c.username) === username && !c.deleted_at) || null;
}
const isExpired = (c, now) => { const t = seconds(c.expires_at); return t != null && t < now; };

/** Renova um cliente no pacote que ele já tem e confirma relendo. Nunca repete sozinho. */
export async function renewOne(context, origin, c) {
  const username = word(c.username, 128); const id = String(c.id); const before = seconds(c.expires_at);
  if (!before) return { username, ok: false, motivo: "Cliente sem vencimento no Sigma." };
  const body = { package_id: c.package_id, connections: Number(c.connections) || 1 };
  const { status } = await api(context, origin, `/api/customers/${encodeURIComponent(id)}/renew`, { method: "POST", headers: { "content-type": "application/json" }, data: body });
  if (status >= 400) return { username, ok: false, motivo: `O Sigma recusou a renovação (HTTP ${status}).` };
  for (const w of [0, 2500, 5000]) { // o pedido saiu: só o vencimento novo, lido de volta, confirma
    await sleep(w);
    const back = await findOne(context, origin, username).catch(() => null); const after = back ? seconds(back.expires_at) : null;
    if (after && after > before) {
      if ((after - before) / DIA > 400) return { username, ok: false, unsure: true, motivo: "O vencimento saltou muito: pode ter renovado duas vezes. Confira no Sigma." };
      return { username, ok: true, before, until: after };
    }
  }
  return { username, ok: false, unsure: true, motivo: "A renovação saiu, mas não consegui confirmar. Confira no Sigma antes de tentar de novo." };
}

/**
 * Sincroniza: conta os clientes e, se `autoRenovar`, renova os vencidos (até `cap`,
 * pulando quem está em `evitar`). Devolve um resumo sem dados pessoais.
 */
export async function sincronizar(context, origin, { autoRenovar = false, cap = 50, evitar = [] } = {}) {
  const clients = await listClients(context, origin);
  const now = Math.floor(Date.now() / 1000);
  const report = { clientes: clients.length, vencidos: 0, renovados: [], incertos: [], falhas: [], fila: 0 };
  if (!autoRenovar) return report;
  const pular = new Set(evitar);
  const vencidos = clients.filter((c) => c.is_trial !== "YES" && isExpired(c, now) && !pular.has(word(c.username, 128)));
  report.vencidos = vencidos.length;
  const alvo = vencidos.slice(0, Math.max(0, cap));
  report.fila = vencidos.length - alvo.length;
  for (const c of alvo) {
    const r = await renewOne(context, origin, c);
    if (r.ok) report.renovados.push(r.username);
    else if (r.unsure) report.incertos.push({ u: r.username, motivo: r.motivo });
    else report.falhas.push({ u: r.username, motivo: r.motivo });
  }
  return report;
}
export { SessaoCaiu };
