# Instalar e parear o worker no seu PC

O worker roda num computador da **sua rede de casa** (Windows ou Linux), não na VPS.
Ele só faz conexões de saída para a VPS; não precisa abrir porta no MikroTik.

## 1. Pré-requisitos

- **Node.js 22 ou mais novo** — https://nodejs.org (LTS).
- **Google Chrome** instalado (o worker usa o Chrome do sistema). Se o Chrome
  estiver num caminho fora do padrão, defina `CHROME_PATH` no `.env`.

## 2. Baixar e instalar

```bash
git clone https://github.com/AmigoDroid/integracao-sigma
cd integracao-sigma
npm ci
```

## 3. Configurar

```bash
cp .env.example .env
```

Edite o `.env`:

- `DELTATV_API_URL` — o endereço do seu DeltaTV (ex.: `https://painel.seu-deltatv.com`).
- `WORKER_PAIR_CODE` — o código gerado no Revenda Pro, em **Adicionar painel →
  Sigma Integração Residencial → parear executor**. É de uso único.

> A senha do Sigma **não** vai no `.env`. Ela é cadastrada e cifrada no DeltaTV e
> chega ao worker por tarefa.

## 4. Parear

```bash
npm run parear
```

Troca o código por um token próprio, guardado em `~/.integracao-sigma/estado.json`
(permissão 0600). Depois disso o `WORKER_PAIR_CODE` pode sair do `.env`.

## 5. Conferir o ambiente

```bash
npm run diagnostico
```

Mostra: endereço da VPS, se está pareado, se o Chromium abre e se a VPS responde.

## 6. Rodar

```bash
npm start
```

Para rodar sozinho em segundo plano e voltar depois de reiniciar o PC, instale como
serviço: **Linux** → [`install/README.md`](../install/README.md) (systemd);
**Windows** → mesmo arquivo (serviço com nssm).

## Atualizar

```bash
git pull
npm ci
# reinicie o serviço (systemctl --user restart integracao-sigma  ou  nssm restart integracao-sigma)
```

## Diagnóstico de problemas

- `npm run diagnostico` aponta onde parou (VPS, pareamento, Chromium).
- Estados de uma validação de login: `autenticacao_concluida`, `falha_autenticacao`
  (confira usuário/senha), `verificacao_humana` (2FA ou desafio — conclua pela
  sessão remota), `bloqueado` (CAP/Cloudflare recusaram este acesso),
  `erro_comunicacao` (internet ou URL).

## Desinstalar

```bash
# pare o serviço (veja install/README.md), depois:
rm -rf ~/.integracao-sigma        # token e estado local
rm -rf integracao-sigma           # a pasta do projeto
```
