# Etapa 3 (worker) — sincronizar e auto-renovar os vencidos

Motor do worker para a sincronização que a tela dispara quando a revenda abre o
painel. Entregue e testado no repo; o gatilho pela tela e a configuração por painel
ficam no backend e no Revenda Pro (próximo passo).

## Tarefa `sincronizar`

`{ id, kind:"sincronizar", origin, username, password, autoRenovar, cap, evitar }`

1. Faz o login (mesmo fluxo da etapa 1). Se não entrar (`bloqueado`, `falha`,
   `verificacao_humana`), **não renova nada** e reporta esse estado.
2. Lê a lista de clientes pela sessão já logada (`GET /api/customers`, paginado).
3. Se `autoRenovar`, renova os **vencidos de verdade** (vencimento no passado, nunca
   teste), até `cap`, pulando quem está em `evitar`.
4. Reporta `concluido` com um resumo: `{ clientes, vencidos, renovados[], incertos[], falhas[], fila }`.

## Travas de dinheiro (renovar gasta crédito)

- **Mesmo pacote e telas** que o cliente já tem (`POST /api/customers/{id}/renew`).
- **Confirma relendo:** clicar/enviar não é sucesso; só o vencimento novo, lido de
  volta, confirma. Salto acima de ~400 dias vira `incerto` (pode ter renovado duas
  vezes) → “Confira no Sigma”, nunca conta como feito.
- **Não repete:** depois de renovado o cliente deixa de estar vencido; `evitar`
  ainda pula quem foi renovado há pouco; `cap` limita o estrago de um erro de data.
- **Credencial:** a senha só é usada no login; a renovação usa a sessão do
  navegador. O gerenciador de senhas e a checagem de vazamento do Chrome ficam
  desligados, então a senha nunca é conferida fora nem salva.

## Testes (Chromium real, Sigma simulado) — no `test/sincronizar.test.js`

Sem auto-renovar só conta; auto-renovar renova só os vencidos (pula ativo e teste) e
não repete numa segunda rodada; `cap` limita e informa a fila; `evitar` pula;
login bloqueado não renova nada; renovação não confirmada vira `incerto`.
