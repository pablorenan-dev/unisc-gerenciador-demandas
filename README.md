# UGD — Demandas com o Chiquinho

Kanban e calendário para organizar trabalhos, provas e leituras da faculdade. O mascote é o Chiquinho, um gato de verdade (a foto é dele).

Quando o prazo do card já passou, mas há uma tarefa pendente com data posterior ainda em dia (hoje ou depois), o card fica laranja: **Atrasada · tarefas em dia**. Se outra tarefa pendente estiver atrasada, continua valendo o alerta de atraso. Tarefas concluídas não entram nessa conta. O resumo, o calendário e o plano de foco compartilham essa regra; nesse estado o Chiquinho usa a foto desconfiada, sem preocupação. A data original do card e os lembretes do Telegram são mantidos. Não requer migration adicional.

SPA em React + Vite + TypeScript. O frontend fala direto com o Supabase (Auth + Postgres); não há servidor próprio. A autorização é feita pela RLS do banco, nunca pelo frontend.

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

Execute as migrations de `supabase/migrations/` em ordem, no SQL Editor do Supabase (`0001` a `0018`). Todas são aditivas.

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

## Atalhos

`N` nova demanda · `/` buscar · `1` `2` `3` trocar de visão · `Espaço` pegar/soltar card · `Enter` abrir card · `?` ajuda.
