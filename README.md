# integracao-sigma — worker residencial

Executor das operações do Sigma para o DeltaTV. **Roda num computador da sua rede
residencial** (Windows ou Linux), nunca na VPS. A VPS só orquestra: enfileira
tarefas, autentica o worker e recebe o resultado.

```
Revenda Pro → Backend DeltaTV (VPS) → fila → worker residencial → Chromium → Sigma
                                   ← resultado ←
```

## Princípios

- **Origem honesta.** O Chromium fala com o Sigma pela conexão residencial deste
  computador. Não há proxy, túnel de saída pela VPS, rotação de IP nem disfarce de
  origem. O navegador continua se declarando automatizado.
- **CAP preservado.** A verificação anti-bot roda normalmente na página. Se exigir
  uma pessoa, o worker abre uma sessão remota segura para você concluir. Se o Sigma
  bloquear, a operação termina com estado `bloqueado` e nada é forçado.
- **A senha do Sigma não mora aqui.** As credenciais ficam cifradas no backend
  DeltaTV e são entregues ao worker pareado, por tarefa, pelo canal autenticado.
  Este repositório não guarda senha do Sigma, e os logs nunca a registram.
- **Sem duplicar.** Cada tarefa tem um id; uma queda ou um reinício não repete uma
  operação já feita.

## Configuração

Só o necessário para falar com a VPS (ver `.env.example`): o endereço da API do
DeltaTV e o código de pareamento de uso único. O worker troca o código por um token
próprio, revogável, guardado localmente.

## Estados de uma operação

`aguardando` · `em_execucao` · `autenticacao_concluida` · `falha_autenticacao` ·
`verificacao_humana` · `bloqueado` · `erro_comunicacao` · `concluido` · `cancelado`

## Instalação

Instalador para Windows (serviço) e Linux (systemd) em `install/`. Passo a passo em
`docs/` (instalação, atualização, diagnóstico, desinstalação). Em construção.
