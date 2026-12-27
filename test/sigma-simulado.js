/*
 * Sigma simulado para os testes: serve uma tela de login real (o Chromium carrega e
 * o worker preenche) e as respostas de /api/auth/login, /api/auth/me e do CAP
 * (/api/cap/challenge e /api/cap/redeem). O comportamento muda pelo `mode`:
 *
 *   ok          login aceita e abre a sessão
 *   senha       login recusa usuário/senha (401 JSON)
 *   dois_fatores login pede 2FA
 *   cap_ok      CAP aprova e o login entra
 *   cap_bloqueia CAP recusa por navegador automatizado
 *   cloudflare  a página nem abre (403 com cabeçalhos da Cloudflare)
 *   cf_desafio  a Cloudflare pede verificação (cf-mitigated: challenge)
 *
 * NENHUM atalho de automação: o worker não falsifica nem contorna o CAP; aqui apenas
 * decidimos como o CAP responderia, para exercitar cada estado.
 */
import { createServer } from "node:http";

function page(mode) {
  const cap = mode === "cap_ok" || mode === "cap_bloqueia";
  return `<!doctype html><html><head><meta charset="utf-8"><title>Sigma</title>
<script>window.MODE=${JSON.stringify(mode)};window.CAP=${cap};</script></head><body>
<h1>Entrar</h1>
<form id="f">
  ${cap ? "<cap-widget></cap-widget>" : ""}
  <input id="u" name="username" type="text" placeholder="Usuário" autocomplete="username">
  <input id="p" name="password" type="password" placeholder="Senha" autocomplete="current-password">
  <button type="submit">Entrar</button>
</form>
<p id="msg"></p>
<script>
const f=document.getElementById('f'),msg=document.getElementById('msg');
f.addEventListener('submit',async(e)=>{
  e.preventDefault();
  let capToken='';
  if(window.CAP){
    const ch=await fetch('/api/cap/challenge',{method:'POST'}).then(r=>r.json()).catch(()=>null);
    const rd=await fetch('/api/cap/redeem',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:ch&&ch.token})})
      .then(async r=>({ok:r.ok,j:await r.json().catch(()=>null)})).catch(()=>null);
    if(!rd||!rd.j||rd.j.success!==true){msg.textContent='Verificação falhou';return;}
    capToken=rd.j.token||'ok';
  }
  const body={username:document.getElementById('u').value,password:document.getElementById('p').value};
  if(capToken)body['cap-token']=capToken;
  const r=await fetch('/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  if(r.ok){f.remove();location.hash='#/home';const t=(await r.json()).token;await fetch('/api/auth/me',{headers:{authorization:'Bearer '+t}});msg.textContent='ok';}
  else{msg.textContent='erro';}
});
</script></body></html>`;
}

/** Sobe um Sigma simulado. Devolve { origin, close, hits }. `hits` conta as chamadas vistas. */
export function startSigma({ mode = "ok", renewNoop = false, cai = false } = {}) {
  const hits = { login: 0, me: 0, challenge: 0, redeem: 0, renew: 0, renewed: [], bodies: [] };
  const DIA = 86_400_000; const iso = (ms) => new Date(ms).toISOString();
  // vencidos (NO), um ativo e um teste vencido (deve ser pulado)
  const clients = [
    { id: "1", username: "cli-venc-1", name: "A", expires_at: iso(Date.now() - 2 * DIA), status: "ACTIVE", is_trial: "NO", package_id: "P1", connections: 1, package: "Mensal", server: "S1", server_id: "S1" },
    { id: "2", username: "cli-venc-2", name: "B", expires_at: iso(Date.now() - 5 * DIA), status: "ACTIVE", is_trial: "NO", package_id: "P1", connections: 2, package: "Mensal", server: "S1", server_id: "S1" },
    { id: "3", username: "cli-ativo", name: "C", expires_at: iso(Date.now() + 20 * DIA), status: "ACTIVE", is_trial: "NO", package_id: "P1", connections: 1, package: "Mensal", server: "S1", server_id: "S1" },
    { id: "4", username: "cli-teste", name: "D", expires_at: iso(Date.now() - 1 * DIA), status: "ACTIVE", is_trial: "YES", package_id: "T1", connections: 1, package: "Teste", server: "S1", server_id: "S1" },
  ];
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const send = (status, headers, body) => { res.writeHead(status, headers); res.end(body); };
    const json = (status, obj) => send(status, { "content-type": "application/json" }, JSON.stringify(obj));

    if (req.method === "GET" && (u.pathname === "/" || u.pathname === "/index.html")) {
      if (mode === "cloudflare") return send(403, { "content-type": "text/html", server: "cloudflare", "cf-ray": "7a1b2c3d4e5f-GRU" }, "<h1>Acesso negado</h1>");
      if (mode === "cf_desafio") return send(403, { "content-type": "text/html", server: "cloudflare", "cf-ray": "7a1b2c3d4e5f-GRU", "cf-mitigated": "challenge" }, "<h1>Just a moment...</h1>");
      return send(200, { "content-type": "text/html; charset=utf-8" }, page(mode));
    }
    if (req.method === "POST" && u.pathname === "/api/cap/challenge") { hits.challenge += 1; return json(200, { token: "cap-challenge-1", challenge: [[1, 2, 3]] }); }
    if (req.method === "POST" && u.pathname === "/api/cap/redeem") {
      hits.redeem += 1;
      if (mode === "cap_bloqueia") return json(403, { success: false, reason: "instr_automated_browser" });
      return json(200, { success: true, token: "cap-ok-token" });
    }
    if (req.method === "POST" && u.pathname === "/api/auth/login") {
      let raw = ""; req.on("data", (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
      return req.on("end", () => {
        hits.login += 1; let b = {}; try { b = JSON.parse(raw); } catch { /* vazio */ }
        hits.bodies.push(b);
        if (mode === "senha") return json(401, { error: "invalid_credentials" });
        if (mode === "dois_fatores") return json(401, { error: "two_factor_required" });
        if (mode === "cap_ok" && !b["cap-token"]) return json(401, { error: "cap-token ausente" });
        return json(200, { token: "sessao-do-sigma" });
      });
    }
    if (req.method === "GET" && u.pathname === "/api/auth/me") { hits.me += 1; return json(200, { data: { username: "admin" } }); }
    // Como no painel real: cookie não basta, cada pedido leva o token da sessão.
    if (/^\/api\/(customers|servers)/.test(u.pathname) && req.headers.authorization !== "Bearer sessao-do-sigma") return json(401, { message: "Unauthenticated." });
    if (req.method === "GET" && u.pathname === "/api/servers") return json(200, { data: [{ id: "S1", name: "S1", status: "ACTIVE", packages: [
      { id: "P1", name: "Mensal", duration: 1, duration_in: "MONTHS", connections: 1, is_trial: "NO", status: "ACTIVE" }, { id: "P3", name: "Trimestral", duration: 3, duration_in: "MONTHS", connections: 1, is_trial: "NO", status: "ACTIVE" },
      { id: "P6a", name: "Semestral A", duration: 6, duration_in: "MONTHS", connections: 1, is_trial: "NO" }, { id: "P6b", name: "Semestral B", duration: 6, duration_in: "MONTHS", connections: 1, is_trial: "NO" },
      { id: "T1", name: "Teste", duration: 6, duration_in: "HOURS", connections: 1, is_trial: "YES", status: "ACTIVE" }] }], meta: { last_page: 1 } });
    if (req.method === "GET" && u.pathname === "/api/customers") {
      const uname = u.searchParams.get("username"); const per = Number(u.searchParams.get("perPage") || u.searchParams.get("per_page") || 100); const page = Number(u.searchParams.get("page") || 1);
      const all = uname ? clients.filter((c) => c.username === uname) : clients;
      return json(200, { data: all.slice((page - 1) * per, page * per), meta: { total: all.length, last_page: Math.max(1, Math.ceil(all.length / per)) } });
    }
    const ren = req.method === "POST" && u.pathname.match(/^\/api\/customers\/([^/]+)\/renew$/);
    if (ren) {
      hits.renew += 1; const c = clients.find((x) => x.id === decodeURIComponent(ren[1]));
      if (!c) return json(404, { error: "not_found" });
      let raw = ""; req.on("data", (d) => { raw += d; });
      return req.on("end", () => {
      const b = JSON.parse(raw || "{}"); hits.renewed.push([c.username, b.package_id]); const meses = b.package_id === "P3" ? 3 : 1;
      if (!renewNoop) Object.assign(c, { is_trial: "NO", expires_at: iso((c.expires_at && Date.parse(c.expires_at) > Date.now() ? Date.parse(c.expires_at) : Date.now()) + meses * 30 * DIA) });
      if (cai) return req.socket.destroy(); // renovou, mas a resposta se perdeu
      return json(200, { data: { id: c.id } });
      });
    }
    return json(404, { error: "not_found" });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ origin: `http://127.0.0.1:${server.address().port}`, hits, clients, close: () => new Promise((r) => server.close(r)) })));
}
