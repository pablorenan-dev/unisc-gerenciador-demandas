# Conectar uma IA ao UGD

Use o UGD no Claude, Claude Code ou GitHub Copilot no VS Code para consultar seus quadros e, se você permitir, atualizar demandas e tarefas.

## 1. Copie a URL

O servidor público do UGD é:

```text
https://ugd-mcp.pablonichterwistz.workers.dev/mcp
```

Você também encontra esse endereço com botão de copiar em **Configurações → Acesso para IAs (MCP)**. Se estiver usando outra instalação do UGD, use a URL mostrada nela. Não use o endereço do site nem `/health` para conectar a IA.

## 2. Crie seu token

No UGD, abra **Configurações → Acesso para IAs (MCP) → Criar token**:

1. Dê um nome, como “Claude pessoal”.
2. Comece com **Somente leitura** e escolha quais quadros liberar.
3. Escolha a validade e crie o token.
4. Copie e guarde o segredo: ele só aparece nessa hora. A tela também oferece configurações prontas para copiar.

O token começa com `ugd_`. Ele é diferente da chave anon do Supabase. Cada pessoa cria seu próprio token; você não precisa de acesso ao painel do Supabase ou Cloudflare.

## 3. Configure seu cliente

### Claude web ou Desktop

Na área de conectores do Claude, adicione um conector personalizado:

- **Nome:** UGD.
- **URL:** o endereço público acima.
- **Autenticação:** escolha **No sign-in**, quando essa opção aparecer.
- Em **Request headers**, adicione **Authorization** com o valor **Bearer SEU_TOKEN**.

Substitua SEU_TOKEN pelo segredo completo, incluindo `ugd_`, e mantenha um espaço após Bearer. Salve e habilite o conector na conversa. O Claude conecta pela nuvem; um endereço localhost não funciona nesse conector.

[Instruções oficiais do Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### Claude Code

No terminal, substitua o marcador pelo seu token:

```sh
claude mcp add --transport http ugd https://ugd-mcp.pablonichterwistz.workers.dev/mcp --header "Authorization: Bearer ugd_SUBSTITUA_PELO_TOKEN"
```

Abra o Claude Code e use `/mcp` para conferir a conexão. O comando contém uma credencial: não compartilhe seu histórico de terminal.

[Instruções oficiais do Claude Code](https://code.claude.com/docs/en/mcp).

### VS Code / GitHub Copilot

Crie ou edite `.vscode/mcp.json` no projeto onde usa o Copilot. Se já houver outros servidores, acrescente apenas `ugd` dentro de `servers`:

```json
{
  "servers": {
    "ugd": {
      "type": "http",
      "url": "https://ugd-mcp.pablonichterwistz.workers.dev/mcp",
      "headers": {
        "Authorization": "Bearer ugd_SUBSTITUA_PELO_TOKEN"
      }
    }
  }
}
```

Substitua o marcador pelo seu token. Abra a paleta de comandos, execute **MCP: List Servers**, selecione **ugd** e inicie o servidor. Habilite as ferramentas no chat do Copilot. Não envie esse arquivo com credenciais ao Git; inclua `.vscode/mcp.json` no `.gitignore` do projeto consumidor.

[Referência oficial do VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

## 4. Faça o primeiro teste

Peça à IA:

> Liste meus quadros do UGD e mostre as demandas atrasadas.

O preset Somente leitura permite esse teste. Você verá apenas os quadros autorizados e as ferramentas dos escopos escolhidos. Para criar ou alterar demandas, gere um token com escrita; excluir demandas exige a permissão separada de exclusão. Mesmo com escrita marcada, um usuário viewer continua sem poder editar aquele quadro.

## Se não conectar

- **Token inválido / 401:** confira o segredo, o espaço após Bearer, a validade e se ele foi revogado.
- **Sem permissão / 403:** confira escopos, quadros selecionados e seu papel atual no quadro.
- **Ferramenta ausente:** o token não tem todos os escopos necessários. Ler uma demanda com tarefas exige leitura de demandas e de tarefas.
- **Muitas solicitações / 429:** espere um minuto e tente novamente.
- **Servidor indisponível / 503:** informe o responsável pelo UGD.
- **405 ao abrir a URL no navegador:** `/mcp` espera o protocolo MCP. Isso não é uma página web; conecte pelo cliente de IA.

## Privacidade e revogação

O conteúdo consultado passa pelo provedor da IA utilizada. Use um token por cliente, libere só os quadros necessários e não compartilhe tokens em mensagens, imagens ou repositórios. Se perder ou expuser um token, revogue-o nas Configurações e crie outro. Remover o conector da IA não revoga o token no UGD.

Para instalar e publicar sua própria instância, veja o [README do projeto](../README.md#acesso-para-ias-mcp).
