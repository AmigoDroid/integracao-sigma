/*
 * Abre o Chromium (headless) e faz o LOGIN automático no Sigma com o usuário e a
 * senha recebidos por tarefa. Diferença para o fluxo antigo (onde a pessoa digita):
 * aqui o worker preenche os campos padrão de um formulário de login e envia uma vez.
 *
 * O que NÃO fazemos: o navegador não se disfarça (continua se declarando
 * automatizado), não mexemos no CAP além de deixá-lo rodar na página, e não
 * inventamos seletor do Sigma — preenchemos o input de senha e o campo de texto do
 * mesmo formulário, como em qualquer tela de login. Caminhos conferidos no código
 * do DeltaTV: /#/sign-in, POST /api/auth/login, GET /api/auth/me, CAP …/challenge e
 * …/redeem (widget oficial).
 *
 * A senha fica só em memória, usada no fill. Não é gravada e não vai para o log.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockedAt, capAnswer, loginAnswer, NEXT_STEP } from "./estado.js";

const OPEN_MS = 45_000; const FORM_MS = 25_000; const LOGIN_MS = 90_000;
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const fail = (kind, text, extra = {}) => ({ ok: false, kind, text, next: NEXT_STEP[kind] || NEXT_STEP.desconhecido, ...extra });

export function originOf(address) {
  let u; try { u = new URL(/^https?:\/\//i.test(address) ? address : `https://${address}`); } catch { throw new Error("URL inválida. Ex.: https://seu-painel.com"); }
  if (u.username || u.password) throw new Error("Não coloque usuário e senha na URL.");
  if (u.protocol !== "https:" && !LOCAL.test(u.hostname)) throw new Error("Use a URL com https://, para a senha ir protegida.");
  return u.origin;
}

export async function openBrowser({ profile, headless = true, executablePath, channel = "chrome", sandbox = !process.env.CHROMIUM_NO_SANDBOX }) {
  const { chromium } = await import("playwright-core");
  // Desliga o gerenciador de senhas e a checagem de vazamento pela preferência do perfil: a senha do Sigma digitada no login nunca é
  // enviada ao Google para conferência, nem salva. Reforça os flags de --disable-features.
  try { const d = join(profile, "Default"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "Preferences"), JSON.stringify({ credentials_enable_service: false, profile: { password_manager_enabled: false, password_manager_leak_detection: false } })); } catch { /* perfil gerenciado pelo Playwright */ }
  try {
    // Sem telemetria do Chrome: a senha digitada no formulário não pode ir para o Google (checagem de vazamento), nem pings de fundo.
    const args = ["--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync", "--disable-component-update",
      "--disable-features=PasswordLeakDetection,BulkLeakCheck,AutofillServerCommunication,OptimizationHints,Translate,InterestFeedContentSuggestions,Reporting"];
    return await chromium.launchPersistentContext(profile, { headless, args, ...(executablePath ? { executablePath } : { channel }), chromiumSandbox: sandbox, viewport: null, acceptDownloads: false, serviceWorkers: "block" });
  } catch (e) {
    const m = String(e?.message || "");
    if (/not found|doesn't exist|ENOENT|is not supported/i.test(m)) throw new Error("Não achei o Chrome/Chromium neste computador. Instale o Chrome ou defina CHROME_PATH.");
    throw new Error(`O navegador não abriu: ${m.split("\n")[0].slice(0, 200)}`);
  }
}

const jsonOf = async (r) => { try { return await r.json(); } catch { return null; } };

/** Observa a rede da entrada: documento, CAP (challenge/redeem), login e me. Não lê o corpo do login no sucesso (tem o token). */
export function watch(page, origin) {
  const seen = { document: null, cap: { asked: 0, approved: 0, refused: null, unreachable: false }, login: null, me: null, fields: [], pending: new Set() };
  const wake = new Set(); const ring = () => { for (const f of wake) f(); };
  const kindOf = (req) => {
    let u; try { u = new URL(req.url()); } catch { return ""; }
    if (req.method() === "POST" && /\/challenge\/?$/.test(u.pathname)) return "cap_pedido";
    if (req.method() === "POST" && /\/redeem\/?$/.test(u.pathname)) return "cap_resposta";
    if (req.method() === "POST" && /\/api\/auth\/login\/?$/.test(u.pathname)) return "login";
    if (req.method() === "GET" && /\/api\/auth\/me\/?$/.test(u.pathname)) return "me";
    return req.isNavigationRequest() && req.frame() === page.mainFrame() && u.origin === origin ? "document" : "";
  };
  const read = async (r) => {
    const req = r.request(); const kind = kindOf(req); const status = r.status();
    if (!kind || (status >= 300 && status < 400)) return;
    if (kind === "document") { seen.document = { status, block: blockedAt(status, r.headers()) }; if (!seen.document.block) seen.login = null; }
    if (kind === "cap_pedido") { if (status < 300) seen.cap.asked += 1; else seen.cap.refused = { reason: `desafio_http_${status}`, automation: false }; }
    if (kind === "cap_resposta") { const a = capAnswer(status, await jsonOf(r)); if (a.ok) { seen.cap.approved += 1; seen.cap.refused = null; } else seen.cap.refused = a; }
    if (kind === "me") seen.me = status;
    if (kind === "login") {
      try { seen.fields = Object.keys(req.postDataJSON() || {}).filter((k) => /^[\w-]{1,40}$/.test(k)); } catch { seen.fields = []; }
      seen.login = { status, ...loginAnswer(status, status < 300 ? "" : (await r.text().catch(() => "")).slice(0, 4000)) };
    }
  };
  page.on("response", (r) => { const p = read(r).catch(() => {}).finally(() => { seen.pending.delete(p); ring(); }); seen.pending.add(p); });
  page.on("requestfailed", (req) => { if (/^cap_/.test(kindOf(req))) { seen.cap.unreachable = true; ring(); } });
  page.on("close", ring);
  const change = (ms) => new Promise((ok) => { const end = () => { clearTimeout(t); wake.delete(end); ok(); }; const t = setTimeout(end, ms); wake.add(end); });
  return { seen, change };
}

const passwordShown = (page) => page.locator('input[type="password"]:visible').first().isVisible().catch(() => false);
const capOnPage = (page) => page.locator("cap-widget").count().then((n) => n > 0, () => false);

/** Sessão valendo = o painel respondeu a uma chamada autenticada e a tela de senha saiu. */
async function inside(page, seen, origin) {
  if (!seen.login?.ok && !(seen.me >= 200 && seen.me < 300)) return false;
  return new URL(page.url()).origin === origin && !/#\/sign-in/.test(page.url()) && !(await passwordShown(page));
}

/** Preenche o formulário de login padrão e envia uma vez. Devolve true se preencheu. */
async function fillLogin(page, username, password) {
  const form = page.locator("form", { has: page.locator('input[type="password"]') }).first();
  const scope = (await form.count()) ? form : page.locator("body");
  const pwd = scope.locator('input[type="password"]').first();
  if (!(await pwd.count())) return false;
  const user = scope.locator('input:not([type="password"]):not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])').first();
  if (await user.count()) await user.fill(username, { timeout: 8_000 });
  await pwd.fill(password, { timeout: 8_000 });
  const btn = scope.locator('button[type="submit"], input[type="submit"], button:has-text("Entrar"), button:has-text("Login"), button:has-text("Sign in"), button:has-text("Acessar")').first();
  if (await btn.count()) await btn.click({ timeout: 8_000 }).catch(() => pwd.press("Enter")); else await pwd.press("Enter");
  return true;
}

/**
 * Abre o Sigma e tenta o login com as credenciais. Devolve { ok, reused } ou
 * { ok: false, kind, text, next }, mais um `report` só com códigos e nomes de campo.
 * `say(texto)` são avisos; nenhum deles mostra a senha.
 */
export async function autoLogin(context, { origin, username, password, say = () => {}, loginMs = LOGIN_MS, formMs = FORM_MS }) {
  const page = context.pages()[0] || await context.newPage(); const { seen, change } = watch(page, origin);
  const report = async () => ({ document: seen.document?.status ?? null, block: seen.document?.block?.kind || null, cap: { element: await capOnPage(page), asked: seen.cap.asked, approved: seen.cap.approved, refused: seen.cap.refused?.reason || null, unreachable: seen.cap.unreachable }, login: seen.login?.status ?? null, loginFields: seen.fields, me: seen.me });
  const end = async (r) => ({ page, ...r, report: await report() });

  try { await page.goto(`${origin}/`, { waitUntil: "domcontentloaded", timeout: OPEN_MS }); }
  catch { if (page.isClosed()) return end(fail("fechada", "A janela do navegador fechou antes do login.")); if (!seen.document) return end(fail("sem_conexao", "Não consegui abrir a URL do Sigma.")); }

  const started = Date.now(); let filled = false; let answered = null;
  for (;;) {
    await Promise.all([...seen.pending]);
    if (page.isClosed()) return end(fail("fechada", "A janela do navegador fechou antes do login."));
    if (await inside(page, seen, origin)) return end({ ok: true, reused: !filled });
    const block = seen.document?.block;
    if (block && block.kind !== "cloudflare_desafio") return end(fail(block.kind, block.text));
    if (block) return end(fail("cloudflare_desafio", block.text)); // precisa de pessoa: a VPS decide a sessão remota
    const cap = seen.cap.refused;
    if (cap?.automation) return end(fail("cap_automacao", `O CAP reconheceu o navegador automatizado e recusou (${cap.reason}).`));
    if (cap?.environment) return end(fail("cap_ambiente", `O CAP recusou este navegador (${cap.reason}).`));
    if (seen.login && !seen.login.ok) {
      if (["senha", "limite", "bloqueio_no_login", "duas_etapas", "cap_no_login"].includes(seen.login.kind)) return end(fail(seen.login.kind, seen.login.text));
      if (seen.login !== answered) answered = seen.login;
    }
    if (!filled && await passwordShown(page)) {
      if (new URL(page.url()).origin !== origin) return end(fail("outro_endereco", "A URL levou para outro site antes do login."));
      say("Preenchendo o login na janela...");
      filled = await fillLogin(page, username, password).catch(() => false);
    }
    const past = Date.now() - started;
    if (!filled && past > formMs) return end(fail("sem_tela", "Esta URL não mostrou a tela de entrada do Sigma."));
    if (past > loginMs) {
      if (cap || seen.cap.unreachable) return end(fail(cap ? "cap_falhou" : "cap_falhou", cap ? `O CAP não aprovou a verificação (${cap.reason}).` : "O navegador não conseguiu falar com o servidor do CAP."));
      if (seen.login && !seen.login.ok) return end(fail(seen.login.kind, seen.login.text));
      return end(fail("tempo", "O login não foi concluído dentro do prazo."));
    }
    await change(400);
  }
}
