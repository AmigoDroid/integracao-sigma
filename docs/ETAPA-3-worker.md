# Etapa 3 (worker) — sincronizar e renovar quem pagou

**Regra:** o worker só renova cliente com pagamento confirmado no DeltaTV. Estar
vencido nunca é motivo para renovar.

## Tarefas

- `sincronizar` `{ id, kind, origin, username, password }`: entra, lê a lista e conta.
  Não muda nada. Campos antigos (`autoRenovar`, `cap`, `evitar`) são ignorados.
- `renovar` `{ …, itens: [{ id, username, months, pagoAte, conferirAntes, baseAte, pagoEm, forcar, incerto }] }`: a VPS
  manda só itens da fila de pagos (`sigma_renewals`). Resultado em `report.sync.itens`:
  `{ id, r: renovado|conferir|falhou|adiado, until?, motivo? }`.

## Travas de dinheiro (renovar gasta crédito)

- **Licença por item:** logo antes de renovar, `POST /tarefa/:id/comecar { item }`. A VPS
  responde `ok` uma vez só. Sem resposta ou sem `ok`, não renova.
- **Meses certos:** usa o pacote atual se ele soma os meses pagos; senão, o único pacote
  do mesmo servidor com esse período. Na dúvida entre dois, não renova e explica.
- **Confirma relendo:** só o vencimento novo confirma. Sem confirmação, ou com salto maior
  do que foi pago, vira `conferir` e não se repete sozinho.
- **Renovado à mão:** `baseAte` é o vencimento na hora do pagamento. Se avançou depois disso, a revenda já
  renovou no Sigma: não gasta crédito. Se a data já cobria o que foi pago, vira `conferir`. `forcar`: a revenda
  conferiu e mandou renovar mesmo assim.
- **Queda no meio:** item sem licença volta para a fila; item com licença vira `conferir`.

## Sinal de vida e sessão

Durante a tarefa o worker manda `sinal { estado: "ocupado" }` a cada 15 s; sem isso a VPS
encerra a tarefa em 60 s. Os pedidos levam o mesmo `Authorization` que a página do Sigma
usa depois do login, guardado só em memória e enviado só ao endereço do Sigma.
