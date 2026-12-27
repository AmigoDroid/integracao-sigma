/*
 * Log simples que nunca grava segredo. Qualquer valor passado por `secrets` é
 * trocado por ••• antes de escrever. Use sempre log.info/erro, nunca console.log cru.
 */
const SENSITIVE = /(senha|password|pass|token|cookie|authorization|cap-token|secret)/i;

let secrets = [];
/** Registra valores que nunca podem aparecer no log (senha, token). */
export function hide(...values) {
  for (const v of values) if (typeof v === "string" && v.length >= 3) secrets.push(v);
}
export function clearSecrets() { secrets = []; }

function scrub(text) {
  let s = String(text);
  for (const v of secrets) if (v) s = s.split(v).join("•••");
  // Também mascara pares chave: valor com nome sensível, caso escape algo.
  return s.replace(/("?\b[\w-]*(?:senha|password|pass|token|cookie|authorization|secret)[\w-]*"?\s*[:=]\s*)("[^"]*"|\S+)/gi, "$1•••");
}
const line = (nivel, args) => scrub(`[${new Date().toISOString()}] ${nivel} ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`);

export const log = {
  info: (...a) => console.log(line("INFO", a)),
  aviso: (...a) => console.warn(line("AVISO", a)),
  erro: (...a) => console.error(line("ERRO", a)),
  SENSITIVE,
};
