# Rodar o worker como serviço (inicia com o PC)

Pareie e teste antes (ver [`docs/INSTALACAO.md`](../docs/INSTALACAO.md)).

## Linux (systemd do usuário)

Não precisa de root. Na pasta do projeto:

```bash
mkdir -p ~/.config/systemd/user
cp install/integracao-sigma.service ~/.config/systemd/user/
# se você clonou em outro lugar, edite WorkingDirectory e EnvironmentFile no arquivo copiado
systemctl --user daemon-reload
systemctl --user enable --now integracao-sigma
loginctl enable-linger "$USER"   # para subir mesmo sem login aberto

systemctl --user status integracao-sigma     # ver estado
journalctl --user -u integracao-sigma -f      # ver o log (sem senhas)
systemctl --user restart integracao-sigma     # após um git pull
```

## Windows (serviço com nssm)

1. Instale o Node.js e o Chrome.
2. Baixe o [nssm](https://nssm.cc/download) e deixe o `nssm.exe` no PATH.
3. Em um Prompt como administrador, na pasta do projeto:

```bat
nssm install integracao-sigma "C:\Program Files\nodejs\node.exe" "src\index.js" "rodar"
nssm set integracao-sigma AppDirectory "%CD%"
nssm set integracao-sigma AppEnvironmentExtra DELTATV_API_URL=https://painel.seu-deltatv.com
nssm set integracao-sigma Start SERVICE_AUTO_START
nssm start integracao-sigma
```

- Ver estado: `nssm status integracao-sigma`
- Reiniciar após atualizar: `nssm restart integracao-sigma`
- Remover: `nssm remove integracao-sigma confirm`

> O token de pareamento fica em `%USERPROFILE%\.integracao-sigma\estado.json`. Faça o
> `npm run parear` com o mesmo usuário que roda o serviço.
