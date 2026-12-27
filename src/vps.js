/*
 * Conversa com o backend DeltaTV na VPS. Só conexões de SAÍDA deste computador
 * (não exige porta aberta no roteador). Autenticação por token próprio do worker,
 * trocado pelo código de pareamento e revogável pela VPS.
 *
 * Protocolo (implementado no backend na etapa 2):
 *   POST /parear            { code, computer }            → { token }
 *   POST /sinal   (Bearer)  { estado }                    → { tarefa | null }
 *   POST /tarefa/:id/estado (Bearer) { estado, texto? }   → { ok }
 *   POST /tarefa/:id/comecar (Bearer) { item }            → { ok }  licença para renovar UM item pago, dada uma vez só
 *   POST /tarefa/:id/resultado (Bearer) { estado, report?, motivo? } → { ok }
 *
 * A tarefa de login traz { id, kind:"validar_login", origin, username, password }.
 * A senha chega aqui cifrada em trânsito (HTTPS), é usada em memória e nunca gravada.
 */
import { hide } from "./log.js";

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

export function vpsClient(apiUrl, token = "") {
  const base = `${apiUrl}/api/v1/revenda-pro/panels/integracao-sigma/worker`;
  const call = async (path, body, { auth = true, tries = 1 } = {}) => {
    for (let n = 1; ; n += 1) {
      let r;
      try {
        r = await fetch(`${base}${path}`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
          headers: { "content-type": "application/json", ...(auth && token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body || {}) });
      } catch { if (n >= tries) throw Object.assign(new Error("Sem conexão com a VPS do DeltaTV."), { status: 0 }); await sleep(1500 * n); continue; }
      const j = await r.json().catch(() => null);
      if (r.status >= 500 && n < tries) { await sleep(1500 * n); continue; }
      if (!r.ok) throw Object.assign(new Error(j?.message || `A VPS respondeu HTTP ${r.status}.`), { status: r.status, code: j?.code });
      return j || {};
    }
  };
  return {
    setToken(t) { token = t; },
    async pair(code, computer) { const j = await call("/parear", { code, computer }, { auth: false, tries: 3 }); if (j.token) hide(j.token); return j.token; },
    async beat(estado) { const j = await call("/sinal", { estado }, { tries: 3 }); const t = j.tarefa || null; if (t?.password) hide(t.password); return t; },
    estado: (id, estado, texto) => call(`/tarefa/${encodeURIComponent(id)}/estado`, { estado, ...(texto ? { texto: String(texto).slice(0, 400) } : {}) }, { tries: 2 }).catch(() => {}),
    /** Licença antes de renovar. Sem resposta ou sem `ok`, não renova. Nunca é repetida. */
    comecar: async (id, item) => (await call(`/tarefa/${encodeURIComponent(id)}/comecar`, { item })).ok === true,
    resultado: (id, estado, report, motivo) => call(`/tarefa/${encodeURIComponent(id)}/resultado`, { estado, ...(report ? { report } : {}), ...(motivo ? { motivo: String(motivo).slice(0, 400) } : {}) }, { tries: 5 }),
  };
}
