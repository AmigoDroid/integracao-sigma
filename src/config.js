/*
 * Configuração e estado local do worker. Guarda só o necessário para falar com a
 * VPS: o endereço da API e o token próprio do worker (trocado pelo código de
 * pareamento). A senha do Sigma NUNCA é guardada aqui — ela chega por tarefa.
 *
 * O token fica em .integracao-sigma/estado.json com permissão 0600 e não vai para
 * o log. O arquivo guarda também o id da última tarefa concluída, para um reinício
 * não repetir uma operação já feita.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { hide } from "./log.js";

const dir = () => process.env.INTEGRACAO_SIGMA_DIR || join(homedir(), ".integracao-sigma");
const file = () => join(dir(), "estado.json");

export function apiUrl() {
  const u = (process.env.DELTATV_API_URL || "").trim().replace(/\/+$/, "");
  if (!u) throw new Error("Defina DELTATV_API_URL (endereço da API do DeltaTV).");
  let parsed; try { parsed = new URL(u); } catch { throw new Error("DELTATV_API_URL inválido."); }
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(parsed.hostname);
  if (parsed.protocol !== "https:" && !local) throw new Error("DELTATV_API_URL deve usar https.");
  return parsed.origin;
}
export const chromePath = () => (process.env.CHROME_PATH || "").trim() || null;

export function readState() {
  try { const s = JSON.parse(readFileSync(file(), "utf8")); if (s?.token) hide(s.token); return s; } catch { return {}; }
}
export function writeState(patch) {
  mkdirSync(dirname(file()), { recursive: true, mode: 0o700 });
  const next = { ...readState(), ...patch };
  writeFileSync(file(), JSON.stringify(next, null, 1), { mode: 0o600 });
  try { chmodSync(file(), 0o600); } catch { /* sistema sem permissão posix */ }
  if (next.token) hide(next.token);
  return next;
}
export const paired = () => !!readState().token;
