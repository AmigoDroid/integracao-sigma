/*
 * VPS do DeltaTV simulada para os testes: implementa o protocolo que o worker usa
 * (parear, sinal, estado, resultado). Guarda a fila de tarefas e o que o worker
 * reportou, para os testes conferirem o estado final sem um backend de verdade.
 *
 * A tarefa de login carrega as credenciais (como o backend real faria, decifrando-as
 * e mandando pelo canal autenticado). Aqui elas ficam só na memória do teste.
 */
import { createServer } from "node:http";

const BASE = "/api/v1/revenda-pro/panels/integracao-sigma/worker";

export function startVps({ code = "ABCDEFGHJK" } = {}) {
  const st = { token: "", fila: [], resultados: new Map(), estados: new Map(), sinais: 0 };
  const server = createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    const path = u.pathname.startsWith(BASE) ? u.pathname.slice(BASE.length) : null;
    const auth = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    let raw = ""; req.on("data", (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on("end", () => {
      const body = (() => { try { return JSON.parse(raw || "{}"); } catch { return {}; } })();
      const json = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj || {})); };
      if (path === null || req.method !== "POST") return json(404, { message: "not_found" });

      if (path === "/parear") { if (body.code !== code) return json(404, { code: "SIGMA_BAD_CODE", message: "Código inválido." }); st.token = "token-worker-" + Math.random().toString(36).slice(2); return json(200, { token: st.token }); }
      if (!st.token || auth !== st.token) return json(401, { code: "SIGMA_BROWSER_OFF", message: "Worker não pareado." });

      if (path === "/sinal") { st.sinais += 1; const t = st.fila.find((x) => !st.resultados.has(x.id)); return json(200, { tarefa: t || null }); }
      const m = path.match(/^\/tarefa\/([^/]+)\/(estado|resultado)$/);
      if (m) {
        const id = decodeURIComponent(m[1]);
        if (m[2] === "estado") { (st.estados.get(id) || st.estados.set(id, []).get(id)).push(body.estado); return json(200, { ok: true }); }
        st.resultados.set(id, { estado: body.estado, report: body.report || null, motivo: body.motivo || null });
        (st.estados.get(id) || st.estados.set(id, []).get(id)).push(body.estado);
        return json(200, { ok: true });
      }
      return json(404, { message: "not_found" });
    });
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({
    origin: `http://127.0.0.1:${server.address().port}`, code,
    enfileirar: (t) => st.fila.push(t),
    resultado: (id) => st.resultados.get(id),
    estados: (id) => st.estados.get(id) || [],
    sinais: () => st.sinais,
    close: () => new Promise((r) => server.close(r)),
  })));
}
