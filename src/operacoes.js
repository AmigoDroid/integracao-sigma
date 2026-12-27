/*
 * Operações no Sigma já logado, pela sessão do próprio navegador (os cookies da
 * context): sincronizar (só lê e conta) e renovar os clientes PAGOS que a VPS
 * mandou. Caminhos conferidos no código do DeltaTV (modo login):
 * GET /api/customers (lista, paginada), GET /api/servers (pacotes),
 * POST /api/customers/{id}/renew {package_id, connections}.
 *
 * Travas de dinheiro (renovar gasta crédito):
 *  - só renova item da fila de pagos da VPS. Estar vencido nunca é motivo;
 *  - pede licença à VPS para cada item, logo antes; a licença vale uma vez;
 *  - o pacote soma exatamente os meses pagos; na dúvida entre pacotes, não renova;
 *  - enviar não é sucesso: relê o cliente e só o vencimento novo confirma;
 *  - salto grande no vencimento vira "conferir" (pode ter renovado duas vezes).
 */
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const seconds = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? Math.floor(t / 1000) : null; };
const word = (v, n) => String(v ?? "").trim().slice(0, n);
const DIA = 86_400;

class SessaoCaiu extends Error {}
/**
 * Sessão que a própria página usa: o Sigma manda "Authorization: Bearer" em cada pedido dele. Guardada só em memória, por context, e
 * enviada só para o endereço do próprio Sigma. Chamar antes do login.
 */
const sessoes = new WeakMap();
export function acompanharSessao(context, origin, onToken = () => {}) {
  context.on("request", (req) => {
    const u = req.url(); if (!u.startsWith(`${origin}/api/`)) return;
    const a = req.headers().authorization; if (/^Bearer\s+\S+/i.test(a || "") && sessoes.get(context) !== a) { sessoes.set(context, a); onToken(a.replace(/^Bearer\s+/i, "")); }
  });
}
export async function esperarSessao(context, ms = 5000) { for (let t = 0; t < ms && !sessoes.has(context); t += 100) await sleep(100); }
async function api(context, origin, path, { headers, ...opts } = {}) {
  const authorization = sessoes.get(context);
  const r = await context.request.fetch(`${origin}${path}`, { timeout: 20_000, failOnStatusCode: false, maxRedirects: 0, headers: { accept: "application/json", ...(authorization ? { authorization } : {}), ...headers }, ...opts });
  if (r.status() === 401) throw new SessaoCaiu("A sessão do Sigma caiu no meio da sincronização.");
  return { status: r.status(), json: await r.json().catch(() => null) };
}

/** Lê a lista inteira de clientes (paginada). */
export async function listClients(context, origin) {
  const out = new Map();
  for (let page = 1; page <= 100; page += 1) {
    const { status, json } = await api(context, origin, `/api/customers?page=${page}&perPage=100`);
    if (status !== 200 || !Array.isArray(json?.data)) throw new Error(`O Sigma não devolveu a lista de clientes (HTTP ${status}).`);
    for (const c of json.data) if (c?.id != null && c.username && !c.deleted_at) out.set(String(c.id), c);
    const last = Number(json.meta?.last_page) || 1; if (page >= last) break;
  }
  return [...out.values()];
}
async function findOne(context, origin, username) {
  const { status, json } = await api(context, origin, `/api/customers?page=1&perPage=20&username=${encodeURIComponent(username)}`);
  if (status !== 200 || !Array.isArray(json?.data)) throw new Error(`O Sigma não respondeu à consulta do cliente (HTTP ${status}).`);
  return json.data.find((c) => String(c.username) === username && !c.deleted_at) || null;
}
const isExpired = (c, now) => { const t = seconds(c.expires_at); return t != null && t < now; };

/** Sincroniza: lê a lista e conta. Não muda nada no Sigma. */
export async function sincronizar(context, origin) {
  const clients = await listClients(context, origin); const now = Math.floor(Date.now() / 1000);
  return { clientes: clients.length, vencidos: clients.filter((c) => c.is_trial !== "YES" && isExpired(c, now)).length, renovados: [], incertos: [], falhas: [], fila: 0 };
}

/* ---------- renovar quem pagou ---------- */
export function mesesDe({ duration, duration_in: unit }) {
  const n = Number(duration); const u = String(unit || "").toLowerCase();
  if (!(n > 0)) return null;
  if (/^(month|m[eê]s)/.test(u)) return n;
  if (/^(year|ano)/.test(u)) return n * 12;
  if (/^(day|dia)/.test(u)) return n % 365 === 0 ? (n / 365) * 12 : n % 30 === 0 ? n / 30 : null;
  return null;
}
/** Pacotes da conta: na tela do Sigma eles vêm dentro de cada servidor. */
async function pacotes(context, origin) {
  const out = [];
  for (let page = 1; page <= 50; page += 1) {
    const { status, json } = await api(context, origin, `/api/servers?page=${page}&perPage=100`);
    if (status !== 200 || !Array.isArray(json?.data)) throw new Error("Não consegui ler os pacotes do Sigma.");
    for (const s of json.data) for (const p of s.packages || []) out.push({ id: String(p.id), server: String(p.server_id || s.id), meses: mesesDe(p), teste: p.is_trial === "YES", adulto: !!p.is_adult, telas: Number(p.connections) || 1, ativo: !/^(inactive|disabled|inativo)$/i.test(`${p.status || ""}`) });
    if (page >= (Number(json.meta?.last_page) || 1)) return out;
  }
  return out;
}
/** Pacote que soma os meses pagos: o atual, se for desse período; ou o único do mesmo servidor, tipo e telas (regra do panel-sigma.js). */
export function escolherPacote(lista, c, meses) {
  const atual = lista.find((p) => p.id === String(c.package_id ?? ""));
  if (atual && !atual.teste && atual.meses === meses) return { id: atual.id };
  let fit = lista.filter((p) => p.server === String(c.server_id ?? atual?.server ?? "") && !p.teste && p.ativo && p.meses === meses);
  for (const regra of [(p) => !atual || p.adulto === atual.adulto, (p) => p.telas === Number(c.connections)]) { const some = fit.filter(regra); if (some.length) fit = some; }
  const periodo = meses === 1 ? "1 mês" : `${meses} meses`;
  if (fit.length === 1) return { id: fit[0].id };
  return { erro: fit.length ? `Há ${fit.length} pacotes de ${periodo} para este cliente. Renove no Sigma e marque como feita.` : `Não há pacote de ${periodo} no servidor deste cliente.` };
}

/**
 * Quem pagou pode já ter sido renovado à mão no Sigma. Devolve o resultado quando não é para renovar, ou null quando pode.
 * `baseAte`: vencimento na hora do pagamento. Avançou depois disso = alguém renovou. Sem ele, ou se a data já cobria o que foi pago, é dúvida:
 * nenhum crédito é gasto e a revenda decide. `forcar`: ela já decidiu renovar.
 */
export function jaRenovado(item, before) {
  if (item.forcar) return null;
  const br = (t) => new Date(t * 1000).toLocaleDateString("pt-BR", { timeZone: "America/Fortaleza" }); const slack = 1.5 * DIA;
  if (item.baseAte && before > item.baseAte + slack) {
    const enough = !item.incerto && before >= Math.max(item.baseAte, item.pagoEm || 0) + item.months * 28 * DIA - slack;
    return enough ? { r: "renovado", until: before, motivo: `Já tinha sido renovado no Sigma (vence ${br(before)}). Não gastei outro crédito.` }
      : { r: "conferir", motivo: `O vencimento mudou no Sigma depois do pagamento (de ${br(item.baseAte)} para ${br(before)}), e não dá para ter certeza de que cobre este pagamento. Não renovei.` };
  }
  const due = item.pagoAte ? Math.floor(Date.parse(`${item.pagoAte}T23:59:59-03:00`) / 1000) : 0;
  if (!due || before < due - slack) return null;
  if (item.conferirAntes && !item.baseAte) return { r: "renovado", until: before }; // a tentativa anterior deu certo
  return { r: "conferir", motivo: `No Sigma ele já vence em ${br(before)}, que cobre o que foi pago. Parece já renovado, então não gastei crédito.` };
}
/** Renova um item pago. Devolve { r: renovado|conferir|falhou|adiado, until?, motivo? }. */
export async function renovarPago(context, origin, item, { lista, licenca, waits = [0, 2500, 5000] }) {
  const c = await findOne(context, origin, item.username);
  if (!c) return { r: "falhou", motivo: "Não achei este usuário no Sigma.", semLicenca: true };
  const before = seconds(c.expires_at);
  if (!before) return { r: "falhou", motivo: "Cliente sem vencimento no Sigma.", semLicenca: true };
  const feito = jaRenovado(item, before); if (feito) return { ...feito, semLicenca: true };
  const pac = escolherPacote(lista, c, item.months);
  if (pac.erro) return { r: "falhou", motivo: pac.erro, semLicenca: true };

  if (!(await licenca())) return null; // cancelado, ou outra tarefa cuidou dele
  const base = Math.max(before, Math.floor(Date.now() / 1000)); let status = 0;
  try {
    ({ status } = await api(context, origin, `/api/customers/${encodeURIComponent(String(c.id))}/renew`, { method: "POST", headers: { "content-type": "application/json" }, data: { package_id: pac.id, connections: Number(c.connections) || 1 } }));
  } catch (e) { if (e instanceof SessaoCaiu) { e.semEfeito = true; throw e; } /* sem resposta: a releitura diz */ }
  if (status >= 400 && status < 500) return { r: "falhou", motivo: status === 402 ? "O Sigma recusou: sem crédito suficiente." : `O Sigma recusou a renovação (HTTP ${status}).` };
  for (const w of waits) {
    await sleep(w);
    const back = await findOne(context, origin, item.username).catch(() => null); const after = back ? seconds(back.expires_at) : null;
    if (after && after >= base + DIA / 2) {
      if (after - base > item.months * 31 * 1.5 * DIA) return { r: "conferir", motivo: "O vencimento avançou mais do que foi pago: pode ter renovado duas vezes. Confira no Sigma." };
      return { r: "renovado", until: after };
    }
  }
  return { r: "conferir", motivo: "A renovação saiu, mas não consegui confirmar. Confira no Sigma antes de tentar de novo." };
}

/** Renova os itens pagos da tarefa, um por vez. Uma falha não derruba os outros; sessão caída adia o resto. */
export async function renovarPagos(context, origin, itens, { comecar, waits } = {}) {
  const report = { ...(await sincronizar(context, origin)), itens: [] };
  if (!itens.length) return report;
  const lista = await pacotes(context, origin); let caiu = "";
  for (const item of itens) {
    if (caiu) { report.itens.push({ id: item.id, r: "adiado", motivo: caiu }); continue; }
    let pediu = false; let x;
    const licenca = async () => { pediu = true; return comecar(item.id); };
    try {
      x = await renovarPago(context, origin, item, { lista, licenca, waits });
      if (!x) continue;
      // A VPS só aceita resposta de item com licença: o que parou antes também pede a dele, sem renovar nada.
      if (x.semLicenca && !(await licenca())) continue;
    } catch (e) {
      const semEfeito = !pediu || e.semEfeito;
      if (e instanceof SessaoCaiu) caiu = e.message;
      x = semEfeito ? { r: "adiado", motivo: e.message } : null;
      if (!x) continue; // pediu licença e a resposta se perdeu: a VPS decide pelo estado que ela tem
    }
    report.itens.push({ id: item.id, r: x.r, ...(x.until ? { until: x.until } : {}), ...(x.motivo ? { motivo: word(x.motivo, 400) } : {}) });
    if (x.r === "renovado") report.renovados.push(item.username);
    else if (x.r === "conferir") report.incertos.push({ u: item.username, motivo: x.motivo });
    else if (x.r === "falhou") report.falhas.push({ u: item.username, motivo: x.motivo });
  }
  return report;
}
export { SessaoCaiu };
