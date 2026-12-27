# Etapa 1 — worker residencial, pareamento, auto-login e testes

Escopo entregue: o worker que roda em casa, pareia com a VPS, recebe tarefa, abre o
Chromium e **valida o login** no Sigma, reportando o resultado. Sem renovar nem criar
nada (isso vem depois, com autorização). Login antigo dos outros painéis intacto.

## O que foi implementado (repo integracao-sigma)

- `src/index.js` — CLI: `parear`, `rodar`, `diagnostico`.
- `src/config.js` — `.env` e estado local (`~/.integracao-sigma/estado.json`, 0600);
  guarda só o token do worker e o id da última tarefa. Senha do Sigma nunca entra.
- `src/vps.js` — cliente da API do DeltaTV: pareia, dá sinal de vida, busca tarefa e
  reporta. Só conexões de saída; token revogável.
- `src/navegador.js` — Chromium via Playwright, **auto-login**: preenche usuário e
  senha do formulário padrão e envia uma vez. Sem disfarce, sem telemetria do Chrome
  (a senha digitada não vai para o Google), CAP preservado.
- `src/estado.js` — análise pura das respostas (bloqueio × CAP × login) e tradução
  para os 9 estados. Reaproveitada do fluxo que já funciona no DeltaTV.
- `src/worker.js` — laço: sinal de vida, uma tarefa por vez, perfil isolado por
  operação (apagado ao fim), idempotência (não repete tarefa concluída), e **trava
  que recusa qualquer operação que não seja validação de login**.

## Protocolo com a VPS (a implementar na etapa 2, no backend)

Base: `POST {DELTATV_API_URL}/api/v1/revenda-pro/panels/integracao-sigma/worker` (implementado na etapa 2)

| Rota | Corpo | Resposta |
|---|---|---|
| `/parear` | `{ code, computer }` | `{ token }` |
| `/sinal` (Bearer) | `{ estado }` | `{ tarefa \| null }` |
| `/tarefa/:id/estado` (Bearer) | `{ estado, texto? }` | `{ ok }` |
| `/tarefa/:id/resultado` (Bearer) | `{ estado, report?, motivo? }` | `{ ok }` |

A tarefa de login: `{ id, kind: "validar_login", origin, username, password }`. O
backend decifra a credencial do cadastro e a envia pelo canal autenticado (HTTPS).

## Estados reportados (seção 7)

`aguardando` · `em_execucao` · `autenticacao_concluida` · `falha_autenticacao` ·
`verificacao_humana` · `bloqueado` · `erro_comunicacao` · `concluido` · `cancelado`

Mapa do resultado do login → estado: login ok → `autenticacao_concluida`; usuário/
senha → `falha_autenticacao`; 2FA ou desafio da Cloudflare → `verificacao_humana`;
CAP/Cloudflare recusando o acesso → `bloqueado`; internet/URL → `erro_comunicacao`.

## Testes (Sigma e VPS simulados, Chromium real) — 15/15

- **login.test.js:** login válido → `autenticacao_concluida`; senha errada →
  `falha_autenticacao`; 2FA → `verificacao_humana`; CAP aprova → entra com `cap-token`;
  CAP recusa navegador automatizado → `bloqueado` **sem enviar login**; 403 da
  Cloudflare → `bloqueado` sem login; desafio da Cloudflare → `verificacao_humana`;
  operação comercial (`renovar`) **recusada sem abrir o navegador**; idempotência (a
  mesma tarefa não loga duas vezes).
- **loop.test.js:** pareia, recebe a tarefa, valida o login e reporta
  `autenticacao_concluida`; senha errada reporta `falha_autenticacao`.
- **log.test.js:** senha e token não aparecem no log, por `hide()` e por par
  `nome:valor` sensível.

Rodar: `CHROMIUM_NO_SANDBOX=1 node --test` (no PC, com Chrome instalado, sem a
variável). No Sigma real, o teste é seu, pelo passo a passo de `docs/INSTALACAO.md`.

## Limites desta etapa

- Só **validação de login**. Renovar, criar teste e consultar virão na próxima etapa,
  com autorização, reaproveitando `operacoes.js` do DeltaTV.
- **Sessão remota para o CAP humano:** nesta etapa o estado `verificacao_humana` é
  detectado e reportado. A sessão remota em si (ver e concluir o desafio) entra junto
  com a habilitação das operações. Enquanto isso, o estado para a operação com
  segurança, sem forçar nada.
- O backend ainda não tem as rotas do protocolo acima — é a etapa 2.
