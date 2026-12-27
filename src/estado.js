/*
 * Lê o que o Sigma respondeu e diz, com nome certo, em que ponto a entrada parou.
 * Só regras puras: sem rede, sem navegador e sem segredo. Reaproveitado do
 * sigma-local do DeltaTV (mesma análise usada no fluxo que já funciona).
 *
 * Três coisas parecidas e diferentes:
 *   1. BLOQUEIO: a página nem abriu (403, 429). Quem barra é o servidor ou a
 *      Cloudflare, antes de existir login. O CAP não participa;
 *   2. CAP: a página abriu, pediu o desafio (…/challenge) e o painel aprovou ou
 *      recusou a solução (…/redeem);
 *   3. LOGIN: o painel recebeu usuário e senha (POST /api/auth/login) e respondeu.
 */
const lower = (h, k) => String(h?.[k] || "").toLowerCase();

/** A página de entrada não abriu? Devolve { kind, status, text } ou null. */
export function blockedAt(status, headers = {}) {
  const cf = lower(headers, "server").includes("cloudflare") || !!headers["cf-ray"];
  if (lower(headers, "cf-mitigated") === "challenge") return { kind: "cloudflare_desafio", status, text: `A Cloudflare do Sigma pediu uma verificação antes de abrir a página (HTTP ${status}).` };
  if (status === 429) return { kind: "limite", status, text: "O Sigma recebeu acessos demais deste endereço de internet e pediu para esperar (HTTP 429)." };
  if (status === 403) return cf ? { kind: "cloudflare_403", status, text: "O acesso foi recusado antes da tela de login, e a resposta passou pela Cloudflare (HTTP 403)." }
    : { kind: "servidor_403", status, text: "O servidor do Sigma recusou este acesso antes da tela de login (HTTP 403)." };
  if (status >= 500) return { kind: "fora_do_ar", status, text: `O Sigma está com erro ou fora do ar (HTTP ${status}).` };
  return null;
}

/** Resposta do CAP à solução do navegador: { ok } ou { ok: false, automation, reason }. `reason` é só o código, nunca o token. */
export function capAnswer(status, json) {
  if (json?.success === true && status < 300) return { ok: true };
  const raw = [json?.reason, json?.error].map((x) => String(x || "")).find((x) => /^[a-z][a-z0-9_]{2,60}$/.test(x)) || `http_${status}`;
  const said = `${json?.reason || ""} ${json?.error || ""}`;
  return { ok: false, reason: raw, automation: /automated|automation|behavior_agent/i.test(said), environment: json?.instr_error === true };
}

/** Resposta do painel ao login: { ok } ou { ok: false, kind, text }. Em caso de sucesso o corpo nem deve ser lido por quem chama. */
export function loginAnswer(status, text = "") {
  if (status >= 200 && status < 300) return { ok: true };
  if (/cap[-_]token|captcha|turnstile|not a robot|n[ãa]o (é|sou) um rob[ôo]/i.test(text)) return { ok: false, kind: "cap_no_login", text: "O Sigma recusou o login porque a verificação (CAP) não foi concluída." };
  if (/two.?factor|2fa|duas etapas|dois fatores/i.test(text)) return { ok: false, kind: "duas_etapas", text: "O Sigma pediu o código em duas etapas." };
  if (status === 429) return { ok: false, kind: "limite", text: "O Sigma pediu para esperar: foram muitas tentativas de entrar." };
  const json = /^\s*[{[]/.test(text);
  if (json && [400, 401, 403, 422].includes(status)) return { ok: false, kind: "senha", text: "O Sigma não aceitou o usuário e a senha." };
  if ([403, 503].includes(status)) return { ok: false, kind: "bloqueio_no_login", text: `A página abriu, mas o envio do login foi bloqueado (HTTP ${status}).` };
  return { ok: false, kind: "desconhecido", text: `O Sigma respondeu ao login de um jeito que não reconhecemos (HTTP ${status}).` };
}

/** O que dá para fazer em cada caso, sem contornar nada. */
export const NEXT_STEP = {
  cloudflare_desafio: "Se a verificação aparecer, conclua pela sessão remota. Se não passar, quem administra a Cloudflare do Sigma precisa liberar este acesso.",
  cloudflare_403: "Quem administra a Cloudflare do Sigma vê o motivo em Segurança → Eventos e pode liberar este endereço de internet.",
  servidor_403: "Quem administra o servidor do Sigma precisa ver a regra que recusou este endereço de internet.",
  limite: "Espere alguns minutos antes de tentar de novo.", fora_do_ar: "Tente mais tarde. Se continuar, fale com quem administra o Sigma.",
  cap_automacao: "Este Sigma não aceita navegador automatizado no login. Quem administra o CAP pode criar uma chave de teste ou usar o modo “sinalizar”. Sem isso, a entrada é manual.",
  cap_ambiente: "O CAP recusou este navegador. Quem administra o CAP vê o motivo no painel dele.",
  cap_falhou: "Conclua a verificação pela sessão remota. Se repetir, mande este relatório para quem administra o Sigma.",
  cap_no_login: "Conclua a verificação pela sessão remota e espere ela terminar.",
  senha: "Confira o usuário e a senha cadastrados no painel.", duas_etapas: "Informe o código em duas etapas pela sessão remota.",
  bloqueio_no_login: "Quem administra o Sigma precisa ver qual regra bloqueou o envio.",
  outro_endereco: "Confira a URL cadastrada: ela levou para outro site.", sem_tela: "Confira se a URL é a mesma que você usa para entrar no Sigma.",
  sem_conexao: "Confira a internet deste computador e a URL cadastrada.", tempo: "Tente a validação de novo.", fechada: "A sessão do navegador caiu antes de terminar.",
  desconhecido: "Mande este relatório para o suporte do DeltaTV.",
};

/*
 * Estados da operação para o DeltaTV (seção 7 do projeto). Traduz o `kind` técnico
 * da entrada para um dos estados combinados.
 */
export const ESTADOS = ["aguardando", "em_execucao", "autenticacao_concluida", "falha_autenticacao", "verificacao_humana", "bloqueado", "erro_comunicacao", "concluido", "cancelado"];
const MAPA = {
  senha: "falha_autenticacao",
  duas_etapas: "verificacao_humana", cap_no_login: "verificacao_humana", cap_falhou: "verificacao_humana", cloudflare_desafio: "verificacao_humana",
  cap_automacao: "bloqueado", cap_ambiente: "bloqueado", cloudflare_403: "bloqueado", servidor_403: "bloqueado", limite: "bloqueado", bloqueio_no_login: "bloqueado", fora_do_ar: "bloqueado", outro_endereco: "bloqueado",
  sem_conexao: "erro_comunicacao", tempo: "erro_comunicacao", fechada: "erro_comunicacao", sem_tela: "erro_comunicacao", desconhecido: "erro_comunicacao",
};
/** Resultado da entrada → estado da operação. */
export const estadoDe = (r) => (r.ok ? "autenticacao_concluida" : MAPA[r.kind] || "erro_comunicacao");
