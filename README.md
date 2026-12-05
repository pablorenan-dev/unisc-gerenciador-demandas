# UGD — Demandas com o Chiquinho

Kanban e calendário para organizar trabalhos, provas e leituras da faculdade. O mascote é o Chiquinho, um gato de verdade (a foto é dele).

Quando o prazo do card já passou, mas há uma tarefa pendente com data posterior ainda em dia (hoje ou depois), o card fica laranja: **Atrasada · tarefas em dia**. Se outra tarefa pendente estiver atrasada, continua valendo o alerta de atraso. Tarefas concluídas não entram nessa conta. O resumo, o calendário e o plano de foco compartilham essa regra; nesse estado o Chiquinho usa a foto desconfiada, sem preocupação. A data original do card e os lembretes do Telegram são mantidos. Não requer migration adicional.

SPA em React + Vite + TypeScript. O frontend fala direto com o Supabase (Auth + Postgres), com autorização pela RLS. O acesso opcional por IAs usa um Worker MCP separado e RPCs que verificam token, escopos e membership atual no banco.

## Rodar localmente

```bash
npm install
npm run dev
```

- **Sem `.env`**: abre em **modo demonstração** (dados em memória, sem login). Só existe em desenvolvimento; um build de produção sem variáveis mostra uma tela de erro de configuração.
- **Com Supabase**: copie `.env.example` para `.env` e preencha `VITE_SUPABASE_URL` e `VITE_SUPABASE_ANON_KEY` (use apenas a chave `anon`/publishable; nunca a `service_role`).

Comandos de qualidade: `npm run build`, `npm run lint`, `npm run test`.

Pomodoro: fica na visão Foco (atalho `4`). Continua contando ao trocar de tela ou recarregar a página, e o tempo de foco vinculado a uma tarefa é somado ao timer dela. Dá para começar pela pausa (ou sair do foco para descansar): quando ela acaba, o foco começa sozinho. Além dos três ritmos prontos, "Outro" aceita minutos à escolha.

## Banco de dados

Execute as migrations de `supabase/migrations/` em ordem, no SQL Editor do Supabase (`0001` a `0019`). Todas são aditivas.

A [0018_chiquinho_volume.sql](supabase/migrations/0018_chiquinho_volume.sql) guarda o volume do Chiquinho no perfil. Ela veio de outra branch como `0015_chiquinho_volume.sql` e foi renumerada para não colidir com a migration dos detalhes das tarefas. Se você já executou o SQL de volume manualmente, os dados continuam válidos; executar a 0018 novamente é seguro. Quem registra versões pelo Supabase CLI deve conferir o histórico remoto antes de sincronizar migrations: a versão 0015 pode ter sido usada para scripts diferentes nas duas branches.

A [0015_task_details.sql](supabase/migrations/0015_task_details.sql) adiciona descrição e observações em texto às tarefas, com limite de 5000 caracteres por campo. O prazo individual usa a coluna `data_limite`, que já existia. Use a seta abaixo da tarefa para expandir sua descrição e conversa. Título, prazo e descrição são editados clicando no próprio texto; o check salva e o X ou Escape cancela. Enter salva título/prazo; Ctrl+Enter salva a descrição. É possível abrir várias tarefas e recolhê-las sem perder rascunhos. O prazo é independente da entrega da demanda e não altera o calendário ou os lembretes dela. Antes de aplicar a migration, o checklist, os timers e a edição de prazos continuam funcionando, mas a descrição fica indisponível.

A [0016_task_comments.sql](supabase/migrations/0016_task_comments.sql) cria os comentários por tarefa, com autor, data/hora e até 5000 caracteres por entrada. Eles aparecem em uma timeline abaixo da descrição, com os mais recentes primeiro e o compositor no topo. Observações antigas continuam visíveis no fim do histórico. Os comentários são salvos separadamente dos campos e timers, com acesso restrito aos membros do quadro; apenas donos e editores podem enviar. Ao excluir a tarefa, seus comentários são excluídos em cascata.

A [0017_task_comment_threads.sql](supabase/migrations/0017_task_comment_threads.sql) adiciona respostas aninhadas e edição/exclusão dos próprios comentários, exigindo que o autor continue sendo dono ou editor do quadro. Respostas ficam conectadas abaixo do comentário original, com as mais recentes primeiro em cada nível. Ao excluir, o texto é removido; se houver respostas, fica um marcador “Comentário excluído” para preservar o contexto da conversa. O banco impede responder a comentários de outra tarefa ou alterar autor, vínculo e data original. Sem a 0017, os comentários anteriores continuam sendo lidos e novos comentários simples podem ser enviados, mas respostas e edição ficam indisponíveis.

A `0009_integrity_and_account_deletion.sql` adiciona:
- trigger que impede um card de apontar para a coluna de outro quadro;
- função `delete_my_account()` usada pelo botão "Excluir minha conta" (sem ela, o botão avisa que a função não está ativa);
- índices de ordenação.

A `0010_security_hardening.sql` fecha as funções auxiliares para visitantes sem login, fixa o autor do card em quem está logado, repete no banco os limites de tamanho dos campos e cria cotas por conta (50 quadros, 30 colunas por quadro, 2000 demandas por quadro, 200 tarefas por demanda).

A `0011_disciplines.sql` cria o cadastro de disciplinas por quadro (nome, ícone e cor), liga os cards a ele e converte os nomes já digitados em disciplinas. A coluna de texto antiga é mantida. Enquanto ela não for aplicada, o app continua funcionando com a disciplina em texto livre.

A `0012_profile_photos_and_notes.sql` cria a tabela `notes` (observações dos cards) e dois buckets **privados** no Storage: `avatars` (foto de perfil, só o dono vê) e `card-images` (imagens coladas nas observações, só membros do quadro veem). As imagens são reduzidas e regravadas em WebP no navegador antes do envio, o que também remove os metadados (EXIF/GPS). O app exibe as imagens por links temporários de 1 hora. O conteúdo das observações é guardado como blocos de texto e imagem, nunca HTML.

Limpeza de arquivos: ao excluir observação, demanda, coluna, quadro ou conta, o app apaga as imagens correspondentes. Se essa limpeza falhar (ex.: queda de conexão no meio), sobram arquivos órfãos no bucket; eles não ficam acessíveis a ninguém além dos membros do quadro e podem ser apagados pelo painel Storage.

### Lembretes no Telegram (migration 0013)

O próprio Supabase manda as mensagens: o `pg_cron` roda o envio a cada 10 minutos e lê as mensagens do bot a cada minuto, e o `pg_net` chama a API do Telegram. Não há servidor extra. A migration ativa as duas extensões e agenda as tarefas.

1. No Telegram, fale com o **@BotFather**, envie `/newbot`, escolha nome e usuário (terminado em `bot`) e copie o token.
2. Opcional: no @BotFather, `/setcommands` → escolha o bot → envie `resumo - O que vence nos próximos dias` e `parar - Desligar os lembretes`.
3. No SQL Editor do Supabase (troque os valores; **não** commite o token):
   ```sql
   select vault.create_secret('123456:ABC-token-do-BotFather', 'telegram_bot_token');
   insert into public.app_settings (key, value) values
     ('telegram_bot_username', 'NomeDoSeuBot'),
     ('site_url', 'https://seu-dominio.com.br')
   on conflict (key) do update set value = excluded.value;
   ```
4. No app: Configurações → Lembretes no Telegram → Conectar Telegram → Abrir o bot → Iniciar.

Cada pessoa escolhe o horário e a antecedência (1 a 7 dias). O resumo traz as atrasadas, as de hoje e as dos próximos dias, e só é enviado se houver algo. No bot, `/resumo` mostra na hora e `/parar` desliga. Os títulos e as disciplinas dessas demandas passam pelos servidores do Telegram.

Para trocar o token: `select vault.update_secret(id, 'novo-token') from vault.secrets where name = 'telegram_bot_token';`. Para conferir se está rodando: `select * from net._http_response order by created desc limit 5;`.

A `0014_indexes_and_cron_cleanup.sql` é só manutenção: cria os índices que faltavam (`boards.owner_id`, `notes.author_id`), remove os redundantes e agenda uma limpeza diária do histórico do `pg_cron` (que, com o bot rodando a cada minuto, cresce ~1.600 linhas por dia e nunca é apagado sozinho). Não mexe em dados nem em policies.

### Cadastro e limite de e-mails

O Supabase Auth, com o servidor de e-mail embutido, envia no máximo **2 e-mails por hora para o projeto inteiro** (confirmação de cadastro e recuperação de senha somados). Depois disso, ninguém consegue criar conta nem recuperar senha até a hora virar; o app mostra "O limite de e-mails do sistema nesta hora foi atingido". Não é limite do banco e não tem como aumentar pelo código.

Para resolver, no painel do Supabase:
1. Authentication > Emails > SMTP Settings: ative um SMTP próprio (Resend, Brevo, Amazon SES…). É o que libera o limite.
2. Authentication > Rate Limits: suba "Rate limit for sending emails" para o volume esperado (ex.: 100/h).
3. Recomendado: Authentication > Attack Protection > CAPTCHA (Cloudflare Turnstile), para que um script não gaste a cota de todo mundo. Isso exige enviar o token do captcha no `signUp` e liberar o domínio do Turnstile na CSP (`public/_headers`).

Para conferir se foi isso: Logs > Auth, buscando por `over_email_send_rate_limit`.

No painel do Supabase, em Authentication > URL Configuration:
- `Site URL`: a URL de produção;
- Redirect URLs: `http://localhost:5173/**` e `https://SEU-DOMINIO/**` (o link de recuperação de senha volta para `/redefinir-senha`).

## Deploy (Cloudflare Workers Static Assets)

`wrangler.json` publica a pasta `dist` com fallback de SPA. Build: `npm run build`. Cadastre as duas variáveis `VITE_*` no ambiente de build.

`public/_headers` define CSP, HSTS e demais cabeçalhos de segurança. Se o projeto Supabase usar domínio próprio (fora de `*.supabase.co`), ajuste o `connect-src` da CSP.

## Estrutura

```
src/
  lib/        tipos, datas, ordenação, resumo/filtros, acesso ao Supabase (api.ts)
  state/      sessão (auth), quadros e demandas com atualização otimista (board), preferências, avisos
  ui/         diálogo e menu acessíveis
  mascot/     Chiquinho (foto + adereços por humor), MiniChico (silhueta em SVG dos cards e tarefas), companheiro de canto, miado
  features/   auth, shell (barra superior, filtros), board (Kanban), card, overview, calendar, settings
  styles/     tokens.css (design tokens), base.css, app.css, mascot.css
```

Regras do design system: componentes usam só as variáveis de `styles/tokens.css`; o menor texto é 12px; todo estado de tela (vazio, carregando, erro, 404) é apresentado pelo Chiquinho.

## Segurança e teste de isolamento

Para conferir a RLS: crie os usuários A e B. Entre como A e copie a URL de um quadro (`/q/<id>`). Em uma janela anônima, entre como B e abra essa URL: deve aparecer "Não achei esse quadro". Pelo console, `supabase.from('cards').select()` como B não pode retornar cards de A.

## Acesso para IAs (MCP)

**Para conectar sua IA:** veja o [guia rápido para Claude, Claude Code e VS Code](docs/MCP.md).

Servidor público UGD: `https://ugd-mcp.pablonichterwistz.workers.dev/mcp`.

Em **Configurações → Acesso para IAs (MCP)**, o app mostra a URL, um botão para copiá-la e o link do guia. Esse endereço também é usado nos trechos gerados ao criar o token. Sem `VITE_MCP_URL` (ou com valor vazio), o app usa o servidor público acima. Uma variável preenchida substitui esse padrão; valores inválidos mostram um aviso. Em instalações próprias, configure a URL do seu Worker para não usar o servidor público UGD.

Implementação: [migration 0019](supabase/migrations/0019_mcp_tokens.sql), [Worker](mcp/src/index.ts), [ferramentas](mcp/src/tools.ts) e [interface de tokens](src/features/settings/McpTokensField.tsx). O Worker usa o SDK oficial MCP, Streamable HTTP sem sessão em `/mcp` e somente `SUPABASE_URL` + `SUPABASE_ANON_KEY`. O [wrangler do frontend](wrangler.json) permanece separado do [wrangler MCP](mcp/wrangler.jsonc).

### Preparação e validação

Requer Node 22 ou superior para o Worker, migrations 0001–0019 aplicadas e uma conta Cloudflare. Se a 0019 já foi aplicada, não há outro SQL de instalação nesta entrega. Sem ela, Configurações mostra a seção inativa; o modo demonstração não gera tokens.

Na raiz do projeto:

```powershell
npm ci
npm test
npm run lint
npm run build
cd mcp
npm ci
npm test
npm run build
```

No Worker, `build` verifica TypeScript e faz **dry-run**, sem publicar. Os scripts indicam explicitamente `--config ./wrangler.jsonc` para não selecionar a configuração da SPA.

Os testes Vitest do app cobrem permissões predefinidas, seleção de quadros, cota visual, segredo descartado ao fechar, cópia explícita, confirmação de revogação, indisponibilidade da migration e contratos das RPCs. Os testes do Worker cobrem o cliente oficial MCP, ferramentas filtradas, validação de entradas, CORS, rate limiting, ausência de cache de autenticação, erros sanitizados, paginação, threads, datas/foco compartilhados e movimento com conflito. As RPCs são simuladas nesses testes: eles não substituem o teste SQL.

### Teste SQL de isolamento A/B

1. Crie duas contas **de teste** no Supabase Auth. Use contas sem tokens ativos e com espaço na cota de quadros.
2. Abra [supabase/tests/mcp_isolation.sql](supabase/tests/mcp_isolation.sql). Substitua os dois UUIDs de `user_a` e `user_b` pelos IDs dessas contas.
3. Execute o arquivo inteiro no SQL Editor como `postgres`. O roteiro alterna explicitamente entre `authenticated` e `anon`; consultas administrativas servem apenas à preparação e conferência das fixtures.
4. Espere **54 testes aprovados**, sem exceção. O `ROLLBACK` final desfaz quadros, demandas, comentários, tokens e alterações de papel criados pelo teste. Se houver falha, execute `ROLLBACK` antes de repetir. Não execute fragmentos isolados nem troque o rollback por commit.

O roteiro cobre isolamento, hash inacessível, grants sem PUBLIC, escopos, restrição de quadros, papel atual, remoção de membership, autoria, cota de tokens e tarefas, limites de campos, movimento entre quadros, revisão divergente, validade, revogação e auditoria. Não usa service_role nem segredos reais. A execução local em PostgreSQL embarcado (PGlite) passou, inclusive reaplicação da 0019; Auth/Storage foram representados por estruturas mínimas e as migrations de Telegram/cron não foram executadas nesse ambiente. Execute também no Supabase real.

Confira separadamente o agendador, como postgres:

```sql
select jobname, schedule, active from cron.job
where jobname = 'ugd-mcp-audit-cleanup';
```

Deve existir uma tarefa ativa, diária, `27 6 * * *`, removendo auditoria com mais de 30 dias. Se não existir, confirme a instalação de pg_cron pela migration 0013 e reaplique a 0019. A auditoria contém token_id, ferramenta, quadro e horário, sem conteúdos ou segredos; operações que falham são revertidas e não deixam registro nessa tabela.

### Desenvolvimento local

Dentro de `mcp`, copie [.dev.vars.example](mcp/.dev.vars.example) para `.dev.vars` **se ainda não existir** e preencha URL e chave anon do projeto de teste. Esse arquivo está ignorado pelo Git. Nunca use service_role nem uma chave `sb_secret_*`.

```powershell
npm run dev
```

Servidor local: `http://127.0.0.1:8788/mcp`. Health: `http://127.0.0.1:8788/health`. No frontend, defina `VITE_MCP_URL=http://127.0.0.1:8788/mcp` e reinicie o Vite. O health verifica a configuração do Worker, não a conectividade com o banco ou as migrations.

### Deploy do Worker e subdomínio

1. Em [mcp/wrangler.jsonc](mcp/wrangler.jsonc), preencha `vars.SUPABASE_URL` com `https://SEU-PROJETO.supabase.co`. Mantenha o fuso escolhido em `DEFAULT_TIMEZONE`. Confirme que os namespace IDs de rate limiting não são compartilhados com outro Worker da conta.
2. Dentro de `mcp`, autentique e publique:

   ```powershell
   npx wrangler login
   npm run deploy
   npm run secret:anon
   ```

   O primeiro deploy cria `ugd-mcp`; até cadastrar a chave anon no prompt do último comando, as chamadas de dados respondem 503. O comando de secret publica a configuração atualizada. Não coloque a chave na linha de comando. Veja [secrets do Cloudflare](https://developers.cloudflare.com/workers/configuration/secrets/).
3. Use a URL informada pelo deploy: `https://ugd-mcp.SEUA-CONTA.workers.dev/mcp`. Abra `/health`: deve retornar 200 e `status: "ok"`.
4. Para um subdomínio próprio, use uma zona ativa na conta Cloudflare. Adicione a propriedade abaixo ao objeto de configuração **do Worker MCP**, preservando as demais propriedades, e execute `npm run deploy` novamente:

   ```json
   "routes": [
     { "pattern": "mcp.seudominio.com.br", "custom_domain": true }
   ]
   ```

   O domínio aponta para o Worker inteiro; a URL MCP termina em `/mcp`. O Cloudflare gerencia DNS e certificado do [Custom Domain](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/). `workers_dev: true` mantém também o endereço workers.dev; use false se quiser desativá-lo após validar o domínio.
5. Para o UGD público, a URL já vem definida no frontend. Para um domínio próprio ou outra instalação, configure `VITE_MCP_URL` com a URL completa do seu Worker, terminando em `/mcp`, no ambiente de **build do frontend**. Refaça `npm run build` na raiz e publique a SPA pelo fluxo habitual. A variável é incorporada ao JavaScript durante o build; não é um secret nem uma variável do Worker MCP.

`ALLOWED_ORIGINS` é uma lista de origens exatas, separadas por vírgula, somente para clientes que enviam Origin. Nativos sem Origin já são aceitos. Não use `*` e não coloque `/mcp` nessa lista. A SPA administra tokens diretamente no Supabase; não precisa chamar o Worker. A borda aplica aproximadamente 120 requisições/minuto por IP e 60 por token, incluindo inicialização e descoberta. Esses limites são [locais à localização Cloudflare, não globais](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). O banco continua protegendo chamadas diretas às RPCs por escopo/papel/cota, mas chamadas que contornem o Worker não passam pelo rate limiter dele.

### Criar o token no app

Configurações → **Acesso para IAs (MCP)** → Criar token. Escolha nome, permissões, quadros e validade. Os atalhos de leitura e escrita não marcam `cards:delete`. Todos os quadros inclui memberships futuras; quadros específicos restringe aos IDs escolhidos. O papel atual sempre limita o token: um viewer não ganha escrita ao marcar um checkbox.

Copie o segredo mostrado uma única vez e os trechos de configuração. Eles contêm credenciais: não os publique no Git. Se fechar sem guardar, revogue o token e crie outro. Use tokens separados por cliente para revogar acessos independentemente. O conteúdo enviado às IAs passa pelo provedor escolhido.

| Escopo | Ferramentas |
| --- | --- |
| `boards:read` | `list_boards`, incluindo colunas e disciplinas |
| `cards:read` | `list_cards`; `get_card` exige também `tasks:read` |
| `tasks:read` | Habilita detalhes das tarefas em `get_card`, junto de `cards:read` |
| `cards:write` | `create_card`, `update_card`, `move_card` |
| `cards:delete` | `delete_card`, com cascata de tarefas/comentários/observações |
| `tasks:write` | `create_task`, `update_task`, `complete_task` |
| `comments:read` | `list_comments` |
| `comments:write` | `add_comment`, incluindo respostas |
| `focus:read` | `get_overview`, `get_focus_plan` |

`focus:read` permite títulos e prazos necessários ao resumo e à próxima tarefa, mesmo sem tasks:read. Não fornece descrições de tarefas, comentários ou timers. `list_cards` retorna estado/prazo das tarefas para calcular status, sem seu texto. Páginas usam offset/limit (até 100); em list_cards, o filtro de status pode esvaziar uma página sem encerrar nextOffset. O foco percorre todo o quadro até a cota de 2000 cards. Leituras multipágina não são um snapshot transacional único: alterações concorrentes detectáveis retornam conflito; consulte novamente se o quadro estiver sendo editado.

### VS Code / GitHub Copilot

Crie `.vscode/mcp.json` no projeto consumidor, substituindo URL e token:

```json
{
  "servers": {
    "ugd": {
      "type": "http",
      "url": "https://ugd-mcp.pablonichterwistz.workers.dev/mcp",
      "headers": { "Authorization": "Bearer ugd_SUBSTITUA_PELO_TOKEN" }
    }
  }
}
```

Abra a paleta → `MCP: List Servers` → ugd → inicie o servidor. No chat com ferramentas habilitadas, peça para listar seus quadros. O token precisa de boards:read. Só as ferramentas permitidas aparecem. Este repositório ignora `.vscode/mcp.json`; configure o ignore também em outros projetos. Referência: [configuração MCP no VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

### Claude Code

Execute com os valores reais, de preferência em uma sessão cujo histórico não seja compartilhado:

```powershell
claude mcp add --transport http ugd https://ugd-mcp.pablonichterwistz.workers.dev/mcp --header "Authorization: Bearer ugd_SUBSTITUA_PELO_TOKEN"
claude mcp list
claude mcp get ugd
```

No Claude Code, `/mcp` mostra o estado da conexão. Use `claude mcp remove ugd` para remover uma configuração antiga antes de substituir o token; remover do cliente não revoga no banco. Não compartilhe a saída de configuração contendo credenciais. Referência: [MCP no Claude Code](https://code.claude.com/docs/en/mcp).

### Claude (web/Desktop, conector personalizado)

Abra a área de conectores, adicione um conector personalizado chamado UGD e informe a URL HTTPS pública terminando em `/mcp`. Escolha **No sign-in** para autenticação fixa e, em **Request headers**, configure nome `Authorization` e valor `Bearer ugd_SEU_TOKEN`. O valor inclui um espaço após Bearer. Salve, conecte e habilite o conector na conversa. Use o mesmo formato exibido no app; não é necessário OAuth.

O Claude conecta pela infraestrutura da Anthropic: `localhost` não funciona nesse conector. Disponibilidade e permissões administrativas dependem da conta. Referência: [conectores personalizados e Request headers](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

### Conferência após publicar

1. Crie um token somente leitura, restrito a um quadro de teste, e conecte um cliente. Peça a lista de quadros e demandas; não devem aparecer os outros quadros nem ferramentas de escrita.
2. Crie outro token com escrita para o mesmo quadro. Peça para criar uma demanda de teste, adicionar/concluir uma tarefa e adicionar um comentário. Confira o resultado no app.
3. Revogue esse token no app e faça nova chamada: deve falhar. Uma operação já em andamento pode terminar antes da confirmação da revogação; chamadas posteriores não são aceitas.
4. Rode o roteiro A/B no Supabase e confira o cron. Nunca use conteúdo de produção como fixture de exclusão.

### Checklist de segurança e limites conhecidos

- [x] Segredo com 256 bits (`gen_random_bytes(32)`), prefixo ugd_, somente SHA-256 no banco; listagem explícita sem hash e sem segredo.
- [x] Criação só autenticada; exibição única em memória, validade, revogação idempotente e cota de 10 ativos com lock por conta.
- [x] Cada RPC anon revalida token, escopos, board_ids e membership atual; leitura por membro, escrita por owner/editor. Sem service_role.
- [x] EXECUTE revogado de PUBLIC, anon e authenticated antes dos grants específicos; helpers em schema privado; search_path fixo.
- [x] Triggers de cotas/integridade preservados; TITLE_MAX=200 e TASK_TEXT_MAX=5000 também validados nas entradas; movimento reutiliza order.ts, resumo/foco reutilizam insights.ts/dates.ts.
- [x] Descrições tratam textos como dados não confiáveis, sem autorização implícita; escrita e exclusão separadas. Isso reduz o risco de prompt injection, mas não garante o comportamento do provedor de IA.
- [x] Sem logs de tokens no código; observabilidade do Worker desativada; respostas no-store, payload limitado, URLs sem tokens e redirects RPC bloqueados. Não habilite captura de corpos/headers com credenciais em serviços externos.
- [x] Rate limiting por hash do IP/token; erros genéricos para token inválido; auditoria mínima com retenção de 30 dias quando cron ativo.

A v1 não gerencia quadros/colunas/membros, imagens, perfis ou pomodoro. Excluir uma demanda remove registros relacionados por cascata, mas imagens podem ficar órfãs no Storage e precisam da limpeza administrativa já descrita neste README. Falhas de rede em escrita não são repetidas automaticamente: confira o app antes de reenviar. As anotações de ferramenta orientam clientes; a barreira de autorização é o banco.

Erros comuns: 401 indica token inválido/expirado/revogado; 403 indica Origin, escopo ou papel insuficiente; 429 pede aguardar Retry-After; 503 pede conferir configuração, migration ou disponibilidade do banco. GET em `/mcp` responde 405 porque não há stream persistente; teste `/health` no navegador e o protocolo MCP no cliente. Ferramentas podem retornar `isError: true` em HTTP 200: confira o resultado MCP, não apenas o status HTTP.

## Atalhos do teclado

`N` nova demanda · `/` buscar · `1` `2` `3` trocar de visão · `Espaço` pegar/soltar card · `Enter` abrir card · `?` ajuda.
