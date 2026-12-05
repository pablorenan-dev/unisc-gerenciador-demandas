-- supabase/migrations/0019_mcp_tokens.sql
-- MCP v1. Aplicar depois de 0001–0018, como postgres no SQL Editor.
-- Aditiva e idempotente. Não desativa RLS, constraints ou triggers existentes.
-- Os helpers ficam em schema privado, sem USAGE/EXECUTE para clientes.
-- As RPCs públicas autorizam no banco; o Worker usa exclusivamente a chave anon.
begin;

create schema if not exists ugd_mcp_private;
revoke all on schema ugd_mcp_private from public, anon, authenticated;

create or replace function ugd_mcp_private.allowed_scopes()
returns text[] language sql immutable set search_path = public
as $$ select array['boards:read','cards:read','cards:write','cards:delete',
  'tasks:read','tasks:write','comments:read','comments:write','focus:read']::text[] $$;

create table if not exists public.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 80),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  prefixo text not null check (prefixo ~ '^ugd_[0-9a-f]{8}$'),
  escopos text[] not null check (
    cardinality(escopos) > 0 and array_ndims(escopos) = 1
    and array_position(escopos, null) is null
    and escopos <@ ugd_mcp_private.allowed_scopes()
  ),
  board_ids uuid[] check (board_ids is null or (
    cardinality(board_ids) > 0 and array_ndims(board_ids) = 1
    and array_position(board_ids, null) is null
  )),
  expira_em timestamptz check (expira_em is null or isfinite(expira_em)),
  ultimo_uso_em timestamptz,
  revogado_em timestamptz,
  criado_em timestamptz not null default now()
);
create index if not exists mcp_tokens_user_id_idx on public.mcp_tokens(user_id);

create table if not exists public.mcp_audit (
  id bigint generated always as identity primary key,
  token_id uuid not null references public.mcp_tokens(id) on delete cascade,
  ferramenta text not null,
  quadro uuid references public.boards(id) on delete set null,
  quando timestamptz not null default clock_timestamp()
);
create index if not exists mcp_audit_token_id_idx on public.mcp_audit(token_id);
create index if not exists mcp_audit_quadro_idx on public.mcp_audit(quadro);
create index if not exists mcp_audit_quando_idx on public.mcp_audit(quando);

alter table public.mcp_tokens enable row level security;
alter table public.mcp_audit enable row level security;
revoke all on public.mcp_tokens, public.mcp_audit from public, anon, authenticated;
revoke all on sequence public.mcp_audit_id_seq from public, anon, authenticated;
drop policy if exists "users read own mcp tokens" on public.mcp_tokens;
create policy "users read own mcp tokens" on public.mcp_tokens
  for select to authenticated using (user_id = auth.uid());
-- Sem SELECT na tabela: nem mesmo o dono pode obter token_hash via REST.
-- list_mcp_tokens() expõe somente metadados explicitamente enumerados.

create or replace function ugd_mcp_private.token_hash(p_token text)
returns text language sql immutable strict set search_path = public
as $$ select encode(sha256(convert_to(p_token, 'UTF8')), 'hex') $$;

-- pgcrypto pode ter sido instalado em public (0001) ou extensions (Supabase).
-- Resolve o schema real sem depender de search_path controlável pelo cliente.
do $setup$
declare extension_schema text;
begin
  select n.nspname into extension_schema from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pgcrypto';
  if extension_schema is null then
    raise exception 'A extensão pgcrypto da migration 0001 é necessária.';
  end if;
  execute format($ddl$
    create or replace function ugd_mcp_private.new_secret()
    returns text language sql volatile set search_path = public
    as $body$ select 'ugd_' || encode(%I.gen_random_bytes(32), 'hex') $body$
  $ddl$, extension_schema);
end $setup$;

create or replace function ugd_mcp_private.enforce_token_quota()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  -- Serializa criações concorrentes da mesma conta antes da contagem.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 19));
  if (select count(*) from public.mcp_tokens t where t.user_id = new.user_id
      and t.revogado_em is null and (t.expira_em is null or t.expira_em > clock_timestamp())) >= 10 then
    raise exception 'Limite atingido: 10 tokens ativos por conta.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists mcp_tokens_quota on public.mcp_tokens;
create trigger mcp_tokens_quota before insert on public.mcp_tokens
  for each row execute function ugd_mcp_private.enforce_token_quota();

create or replace function public.create_mcp_token(
  nome text, escopos text[], board_ids uuid[] default null, expira_em timestamptz default null
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  me uuid := auth.uid();
  secret text;
  token_id uuid;
  scopes text[];
  boards uuid[];
begin
  if me is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  if $1 is null or char_length(btrim($1)) not between 1 and 80 then
    raise exception 'O nome deve ter entre 1 e 80 caracteres.' using errcode = '22023';
  end if;
  if $2 is null or cardinality($2) = 0 or array_ndims($2) <> 1
      or array_position($2, null) is not null or not ($2 <@ ugd_mcp_private.allowed_scopes()) then
    raise exception 'Selecione escopos válidos.' using errcode = '22023';
  end if;
  select array_agg(distinct s order by s) into scopes from unnest($2) s;
  if $3 is not null then
    if cardinality($3) = 0 or array_ndims($3) <> 1 or array_position($3, null) is not null then
      raise exception 'Selecione ao menos um quadro.' using errcode = '22023';
    end if;
    select array_agg(distinct b order by b) into boards from unnest($3) b;
    if exists (select 1 from unnest(boards) b where not exists (
      select 1 from public.board_members m where m.board_id = b and m.user_id = me
    )) then
      raise exception 'Quadro indisponível ou sem permissão.' using errcode = '42501';
    end if;
  end if;
  if $4 is not null and (not isfinite($4) or $4 <= clock_timestamp()) then
    raise exception 'A validade deve ser uma data futura.' using errcode = '22023';
  end if;
  secret := ugd_mcp_private.new_secret();
  insert into public.mcp_tokens(user_id, nome, token_hash, prefixo, escopos, board_ids, expira_em)
    values (me, btrim($1), ugd_mcp_private.token_hash(secret), left(secret, 12), scopes, boards, $4)
    returning id into token_id;
  -- Único ponto que devolve o segredo. Ele não é persistido nem recuperável.
  return jsonb_build_object('id', token_id, 'token', secret, 'prefixo', left(secret, 12));
end;
$$;

create or replace function public.list_mcp_tokens()
returns table (
  id uuid, nome text, prefixo text, escopos text[], board_ids uuid[],
  expira_em timestamptz, ultimo_uso_em timestamptz, revogado_em timestamptz, criado_em timestamptz
)
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  return query select t.id, t.nome, t.prefixo, t.escopos, t.board_ids,
    t.expira_em, t.ultimo_uso_em, t.revogado_em, t.criado_em
    from public.mcp_tokens t where t.user_id = auth.uid() order by t.criado_em desc, t.id;
end;
$$;

create or replace function public.revoke_mcp_token(id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Não autenticado.' using errcode = '28000'; end if;
  update public.mcp_tokens t set revogado_em = coalesce(t.revogado_em, clock_timestamp())
    where t.id = $1 and t.user_id = auth.uid();
  -- Idempotente; não revela se um UUID alheio existe.
end;
$$;

-- Variante explícita das helpers de RLS. FOR SHARE impede remover/rebaixar a
-- membership enquanto uma operação já autorizada está sendo executada.
create or replace function ugd_mcp_private.board_role_for(p_user_id uuid, p_board_id uuid)
returns public.board_role language plpgsql security definer set search_path = public
as $$
declare result public.board_role;
begin
  select m.role into result from public.board_members m
    where m.user_id = p_user_id and m.board_id = p_board_id for share;
  return result;
end;
$$;

create or replace function ugd_mcp_private.is_board_member_for(p_user_id uuid, p_board_id uuid)
returns boolean language sql security definer set search_path = public
as $$ select ugd_mcp_private.board_role_for(p_user_id, p_board_id) is not null $$;

create or replace function ugd_mcp_private.authenticate(p_token text, p_scopes text[])
returns public.mcp_tokens language plpgsql security definer set search_path = public
as $$
declare result public.mcp_tokens;
begin
  if p_token is null or p_token !~ '^ugd_[0-9a-f]{64}$' then
    raise exception 'Token inválido.' using errcode = '28000';
  end if;
  -- O lock também serializa revogação e uso. Após a revogação confirmar,
  -- nenhuma nova chamada passa; uma operação anterior pode terminar antes dela.
  select t.* into result from public.mcp_tokens t
    where t.token_hash = ugd_mcp_private.token_hash(p_token) for update;
  if not found or result.revogado_em is not null
      or (result.expira_em is not null and result.expira_em <= clock_timestamp()) then
    raise exception 'Token inválido.' using errcode = '28000';
  end if;
  if p_scopes is null or not (p_scopes <@ result.escopos) then
    raise exception 'O token não permite esta ferramenta.' using errcode = '42501';
  end if;
  -- Evita misturar a identidade do token com uma sessão JWT de outra pessoa.
  if auth.uid() is not null then
    raise exception 'Use a chave anon sem sessão de usuário.' using errcode = '42501';
  end if;
  update public.mcp_tokens set ultimo_uso_em = clock_timestamp() where id = result.id;
  return result;
end;
$$;

create or replace function ugd_mcp_private.authorize_board(
  p_token public.mcp_tokens, p_board_id uuid, p_write boolean default false
)
returns void language plpgsql security definer set search_path = public
as $$
declare member_role public.board_role;
begin
  if p_board_id is null or (p_token.board_ids is not null and not (p_board_id = any(p_token.board_ids))) then
    raise exception 'Recurso indisponível ou sem permissão.' using errcode = '42501';
  end if;
  member_role := ugd_mcp_private.board_role_for(p_token.user_id, p_board_id);
  if member_role is null or (p_write and member_role not in ('owner', 'editor')) then
    raise exception 'Recurso indisponível ou sem permissão.' using errcode = '42501';
  end if;
end;
$$;

create or replace function ugd_mcp_private.audit(p_token_id uuid, p_tool text, p_board_id uuid)
returns void language sql security definer set search_path = public
as $$ insert into public.mcp_audit(token_id, ferramenta, quadro) values (p_token_id, p_tool, p_board_id) $$;

create or replace function public.mcp_whoami(p_token text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens;
begin
  verified := ugd_mcp_private.authenticate(p_token, '{}'::text[]);
  perform ugd_mcp_private.audit(verified.id, 'whoami', null);
  return jsonb_build_object('id', verified.id, 'user_id', verified.user_id,
    'nome', verified.nome, 'escopos', verified.escopos, 'board_ids', verified.board_ids,
    'expira_em', verified.expira_em);
end;
$$;

create or replace function public.mcp_list_boards(p_token text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; board record; result jsonb := '[]'::jsonb;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['boards:read']);
  for board in
    select b.id, b.nome, m.role from public.boards b
    join public.board_members m on m.board_id = b.id and m.user_id = verified.user_id
    where verified.board_ids is null or b.id = any(verified.board_ids)
    order by b.id for share of m
  loop
    result := result || jsonb_build_array(jsonb_build_object(
      'id', board.id, 'nome', board.nome, 'role', board.role,
      'columns', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome,
        'cor', c.cor, 'posicao', c.posicao) order by c.posicao, c.id), '[]'::jsonb)
        from public.columns c where c.board_id = board.id),
      'disciplines', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'nome', d.nome,
        'icone', d.icone, 'cor', d.cor) order by d.nome, d.id), '[]'::jsonb)
        from public.disciplines d where d.board_id = board.id)
    ));
    perform ugd_mcp_private.audit(verified.id, 'list_boards', board.id);
  end loop;
  if result = '[]'::jsonb then perform ugd_mcp_private.audit(verified.id, 'list_boards', null); end if;
  return result;
end;
$$;

-- Projeções explícitas: novas colunas futuras nunca são expostas por acidente.
-- mode=state entrega apenas conclusão/prazo para isDone/cardDueTone; não entrega
-- texto de tarefa sem tasks:read. focus inclui o título da próxima tarefa,
-- necessário ao plano, mas nunca descrições, observações, comentários ou timers.
create or replace function ugd_mcp_private.task_data(p_card_id uuid, p_mode text)
returns jsonb language sql stable security definer set search_path = public
as $$
  select coalesce(jsonb_agg(
    jsonb_build_object('concluida', t.concluida, 'data_limite', t.data_limite)
    || case when p_mode in ('full', 'focus') then
      jsonb_build_object('id', t.id, 'titulo', t.titulo, 'posicao', t.posicao) else '{}'::jsonb end
    || case when p_mode = 'full' then
      jsonb_build_object('descricao', t.descricao, 'observacoes', t.observacoes) else '{}'::jsonb end
    order by t.posicao, t.created_at, t.id), '[]'::jsonb)
  from public.tasks t where t.card_id = p_card_id
$$;

create or replace function ugd_mcp_private.card_data(p_card public.cards, p_mode text)
returns jsonb language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('id', p_card.id, 'board_id', p_card.board_id,
    'column_id', p_card.column_id, 'posicao', p_card.posicao, 'titulo', p_card.titulo,
    'disciplina', p_card.disciplina, 'discipline_id', p_card.discipline_id,
    'tipo', p_card.tipo, 'prioridade', p_card.prioridade,
    'data_inicio', p_card.data_inicio, 'data_entrega', p_card.data_entrega,
    'tasks', ugd_mcp_private.task_data(p_card.id, p_mode))
    || case when p_mode <> 'focus' then jsonb_build_object('descricao', p_card.descricao,
      'labels', p_card.labels) else '{}'::jsonb end
$$;

create or replace function ugd_mcp_private.check_page(p_offset integer, p_limit integer)
returns void language plpgsql set search_path = public
as $$
begin
  if p_offset is null or p_offset < 0 or p_limit is null or p_limit not between 1 and 100 then
    raise exception 'Paginação inválida: use de 1 a 100 itens.' using errcode = '22023';
  end if;
end;
$$;

-- A paginação é explícita para não sofrer o truncamento de 1000 linhas do REST.
-- O Worker percorre páginas para resumir e aplica status com isDone, sem duplicar
-- a regra do app em SQL. date_from/date_to filtram data_entrega (inclusive).
create or replace function public.mcp_list_cards(
  p_token text, p_board_id uuid, p_column_id uuid default null,
  p_discipline_id uuid default null, p_priority public.priority default null,
  p_date_from date default null, p_date_to date default null,
  p_offset integer default 0, p_limit integer default 100
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; result jsonb; total bigint;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['cards:read']);
  perform ugd_mcp_private.authorize_board(verified, p_board_id);
  perform ugd_mcp_private.check_page(p_offset, p_limit);
  if p_date_from > p_date_to then raise exception 'Período inválido.' using errcode = '22023'; end if;
  select count(*) into total from public.cards c where c.board_id = p_board_id
    and (p_column_id is null or c.column_id = p_column_id)
    and (p_discipline_id is null or c.discipline_id = p_discipline_id)
    and (p_priority is null or c.prioridade = p_priority)
    and (p_date_from is null or c.data_entrega >= p_date_from)
    and (p_date_to is null or c.data_entrega <= p_date_to);
  select coalesce(jsonb_agg(ugd_mcp_private.card_data(c, 'state')
    order by c.column_id, c.posicao, c.created_at, c.id), '[]'::jsonb) into result
  from (select k.* from public.cards k where k.board_id = p_board_id
    and (p_column_id is null or k.column_id = p_column_id)
    and (p_discipline_id is null or k.discipline_id = p_discipline_id)
    and (p_priority is null or k.prioridade = p_priority)
    and (p_date_from is null or k.data_entrega >= p_date_from)
    and (p_date_to is null or k.data_entrega <= p_date_to)
    order by k.column_id, k.posicao, k.created_at, k.id offset p_offset limit p_limit
  ) c;
  perform ugd_mcp_private.audit(verified.id, 'list_cards', p_board_id);
  return jsonb_build_object('cards', result, 'total', total,
    'next_offset', case when p_offset::bigint + p_limit < total then p_offset + p_limit end,
    'columns', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'posicao', c.posicao)
      order by c.posicao, c.id), '[]'::jsonb) from public.columns c where c.board_id = p_board_id));
end;
$$;

create or replace function public.mcp_get_card(p_token text, p_card_id uuid)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; card public.cards;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['cards:read', 'tasks:read']);
  select c.* into card from public.cards c where c.id = p_card_id for share;
  perform ugd_mcp_private.authorize_board(verified, card.board_id);
  perform ugd_mcp_private.audit(verified.id, 'get_card', card.board_id);
  return ugd_mcp_private.card_data(card, 'full');
end;
$$;

create or replace function ugd_mcp_private.focus_page(p_board_id uuid, p_offset integer, p_limit integer)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare result jsonb; total bigint;
begin
  perform ugd_mcp_private.check_page(p_offset, p_limit);
  select count(*) into total from public.cards where board_id = p_board_id;
  select coalesce(jsonb_agg(ugd_mcp_private.card_data(c, 'focus') order by c.id), '[]'::jsonb)
    into result from (select k.* from public.cards k where k.board_id = p_board_id
      order by k.id offset p_offset limit p_limit) c;
  return jsonb_build_object('cards', result, 'total', total,
    'next_offset', case when p_offset::bigint + p_limit < total then p_offset + p_limit end,
    'columns', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'nome', c.nome,
      'cor', c.cor, 'posicao', c.posicao) order by c.posicao, c.id), '[]'::jsonb)
      from public.columns c where c.board_id = p_board_id));
end;
$$;

-- Estas duas RPCs entregam o dataset autorizado. summarize/buildPlan e o fuso
-- são aplicados no Worker importando src/lib/insights.ts e src/lib/dates.ts.
create or replace function public.mcp_get_overview(
  p_token text, p_board_id uuid, p_offset integer default 0, p_limit integer default 100
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['focus:read']);
  perform ugd_mcp_private.authorize_board(verified, p_board_id);
  perform ugd_mcp_private.audit(verified.id, 'get_overview', p_board_id);
  return ugd_mcp_private.focus_page(p_board_id, p_offset, p_limit);
end;
$$;

create or replace function public.mcp_get_focus_plan(
  p_token text, p_board_id uuid, p_offset integer default 0, p_limit integer default 100
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['focus:read']);
  perform ugd_mcp_private.authorize_board(verified, p_board_id);
  perform ugd_mcp_private.audit(verified.id, 'get_focus_plan', p_board_id);
  return ugd_mcp_private.focus_page(p_board_id, p_offset, p_limit);
end;
$$;

-- Contratos JSON usam identificadores em inglês. Os nomes reais do banco são
-- mapeados explicitamente; nenhum cliente pode enviar owner_id/created_by/etc.
create or replace function ugd_mcp_private.validate_input(p_input jsonb, p_kind text)
returns void language plpgsql set search_path = public
as $$
declare allowed text[]; item record;
begin
  allowed := case p_kind
    when 'card' then array['title','description','disciplineId','type','priority','dueStart','due','labels']
    when 'task' then array['title','description','due','done']
    else '{}'::text[] end;
  if p_input is null or jsonb_typeof(p_input) <> 'object' or p_input = '{}'::jsonb then
    raise exception 'Informe os campos da alteração.' using errcode = '22023';
  end if;
  for item in select key, value from jsonb_each(p_input) loop
    if not (item.key = any(allowed)) then
      raise exception 'Campo não permitido.' using errcode = '22023';
    end if;
    if item.key = 'labels' then
      if jsonb_typeof(item.value) <> 'array' then
        raise exception 'Marcadores inválidos.' using errcode = '22023';
      end if;
      if jsonb_array_length(item.value) > 20 or exists (
        select 1 from jsonb_array_elements(item.value) e where jsonb_typeof(e) <> 'string'
      ) then raise exception 'Use até 20 marcadores de texto.' using errcode = '22023'; end if;
    elsif item.key = 'done' then
      if jsonb_typeof(item.value) <> 'boolean' then
        raise exception 'Conclusão inválida.' using errcode = '22023';
      end if;
    elsif item.value = 'null'::jsonb and item.key in ('disciplineId','dueStart','due') then
      continue;
    elsif jsonb_typeof(item.value) <> 'string' then
      raise exception 'Tipo de campo inválido.' using errcode = '22023';
    elsif item.key = 'title' and char_length(btrim(p_input->>item.key)) not between 1 and 200 then
      raise exception 'O título deve ter entre 1 e 200 caracteres.' using errcode = '22023';
    elsif item.key = 'description' and char_length(p_input->>item.key) > 5000 then
      raise exception 'A descrição deve ter até 5000 caracteres.' using errcode = '22023';
    elsif item.key in ('dueStart','due') then
      if (p_input->>item.key) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'Use uma data no formato AAAA-MM-DD ou null.' using errcode = '22023';
      end if;
      perform (p_input->>item.key)::date;
    end if;
  end loop;
end;
$$;

-- Locks antes dos triggers de cota existentes: incluem inserções vindas do app
-- e evitam duas criações simultâneas ultrapassarem 2000 cards / 200 tarefas.
-- Não substituem enforce_quota nem mudam seus limites.
create or replace function ugd_mcp_private.lock_quota_parent()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_table_name = 'cards' then
    perform b.id from public.boards b where b.id = new.board_id for no key update;
  elsif tg_table_name = 'tasks' then
    perform c.id from public.cards c where c.id = new.card_id for no key update;
  end if;
  return new;
end;
$$;
drop trigger if exists cards_mcp_quota_lock on public.cards;
create trigger cards_mcp_quota_lock before insert on public.cards
  for each row execute function ugd_mcp_private.lock_quota_parent();
drop trigger if exists tasks_mcp_quota_lock on public.tasks;
create trigger tasks_mcp_quota_lock before insert on public.tasks
  for each row execute function ugd_mcp_private.lock_quota_parent();

create or replace function public.mcp_create_card(
  p_token text, p_board_id uuid, p_column_id uuid, p_input jsonb
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; new_id uuid; next_position integer;
  discipline_id_value uuid; discipline_name text := '';
begin
  verified := ugd_mcp_private.authenticate(p_token, array['cards:write']);
  perform ugd_mcp_private.authorize_board(verified, p_board_id, true);
  perform ugd_mcp_private.validate_input(p_input, 'card');
  if not (p_input ? 'title') then raise exception 'Informe o título.' using errcode = '22023'; end if;
  perform b.id from public.boards b where b.id = p_board_id for no key update;
  perform c.id from public.columns c where c.id = p_column_id and c.board_id = p_board_id for update;
  if not found then raise exception 'Recurso indisponível ou sem permissão.' using errcode = '42501'; end if;
  discipline_id_value := (p_input->>'disciplineId')::uuid;
  if discipline_id_value is not null then
    select d.nome into discipline_name from public.disciplines d
      where d.id = discipline_id_value and d.board_id = p_board_id for share;
    if not found then raise exception 'Recurso indisponível ou sem permissão.' using errcode = '42501'; end if;
  end if;
  select greatest(coalesce(max(c.posicao), 0), 0) + 1000 into next_position
    from public.cards c where c.column_id = p_column_id;
  insert into public.cards(board_id, column_id, titulo, descricao, discipline_id, disciplina,
    tipo, prioridade, data_inicio, data_entrega, labels, posicao, created_by)
  values (p_board_id, p_column_id, btrim(p_input->>'title'), coalesce(p_input->>'description', ''),
    discipline_id_value, discipline_name, coalesce((p_input->>'type')::public.card_type, 'outro'),
    coalesce((p_input->>'priority')::public.priority, 'media'), (p_input->>'dueStart')::date,
    (p_input->>'due')::date, case when p_input ? 'labels' then
      array(select jsonb_array_elements_text(p_input->'labels')) else '{}'::text[] end,
    next_position, verified.user_id) returning id into new_id;
  perform ugd_mcp_private.audit(verified.id, 'create_card', p_board_id);
  return jsonb_build_object('id', new_id);
end;
$$;

create or replace function public.mcp_update_card(p_token text, p_card_id uuid, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; card public.cards; discipline_name text; discipline_id_value uuid;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['cards:write']);
  select c.* into card from public.cards c where c.id = p_card_id for update;
  perform ugd_mcp_private.authorize_board(verified, card.board_id, true);
  perform ugd_mcp_private.validate_input(p_patch, 'card');
  discipline_name := card.disciplina;
  discipline_id_value := card.discipline_id;
  if p_patch ? 'disciplineId' then
    discipline_id_value := (p_patch->>'disciplineId')::uuid;
    discipline_name := '';
    if discipline_id_value is not null then
      select d.nome into discipline_name from public.disciplines d
        where d.id = discipline_id_value and d.board_id = card.board_id for share;
      if not found then raise exception 'Recurso indisponível ou sem permissão.' using errcode = '42501'; end if;
    end if;
  end if;
  update public.cards set
    titulo = case when p_patch ? 'title' then btrim(p_patch->>'title') else card.titulo end,
    descricao = case when p_patch ? 'description' then p_patch->>'description' else card.descricao end,
    discipline_id = discipline_id_value, disciplina = discipline_name,
    tipo = case when p_patch ? 'type' then (p_patch->>'type')::public.card_type else card.tipo end,
    prioridade = case when p_patch ? 'priority' then (p_patch->>'priority')::public.priority else card.prioridade end,
    data_inicio = case when p_patch ? 'dueStart' then (p_patch->>'dueStart')::date else card.data_inicio end,
    data_entrega = case when p_patch ? 'due' then (p_patch->>'due')::date else card.data_entrega end,
    labels = case when p_patch ? 'labels' then array(select jsonb_array_elements_text(p_patch->'labels')) else card.labels end
    where id = card.id;
  perform ugd_mcp_private.audit(verified.id, 'update_card', card.board_id);
  return jsonb_build_object('id', card.id);
end;
$$;

-- Protocolo de movimento em duas chamadas à MESMA RPC:
-- 1. p_plan=null devolve só IDs/posições e revision, autorizado por cards:write.
-- 2. Worker importa planMove de src/lib/order.ts, calcula {position, renumber},
--    junta revision e envia p_plan. Nenhuma escrita exige cards:read.
-- Snapshot divergente gera 40001; o Worker pode obter novo plano e tentar outra vez.
-- Os vizinhos só são alterados quando planMove precisa abrir espaço nos inteiros.
create or replace function public.mcp_move_card(
  p_token text, p_card_id uuid, p_column_id uuid, p_plan jsonb default null
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; card public.cards; siblings jsonb; revision text;
  item jsonb; new_position integer; seen uuid[] := '{}'; sibling_id uuid;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['cards:write']);
  select c.* into card from public.cards c where c.id = p_card_id for update;
  perform ugd_mcp_private.authorize_board(verified, card.board_id, true);
  perform c.id from public.columns c where c.id = p_column_id and c.board_id = card.board_id for update;
  if not found then raise exception 'Recurso indisponível ou sem permissão.' using errcode = '42501'; end if;
  perform c.id from public.cards c where c.column_id = p_column_id and c.id <> card.id order by c.id for update;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'position', c.posicao)
    order by c.posicao, c.created_at, c.id), '[]'::jsonb) into siblings
    from public.cards c where c.column_id = p_column_id and c.id <> card.id;
  revision := ugd_mcp_private.token_hash(jsonb_build_object('siblings', siblings,
    'card', card.id, 'column', card.column_id, 'target', p_column_id,
    'position', card.posicao, 'updated_at', card.updated_at)::text);
  if p_plan is null then
    perform ugd_mcp_private.audit(verified.id, 'move_card:prepare', card.board_id);
    return jsonb_build_object('siblings', siblings, 'revision', revision);
  end if;
  if jsonb_typeof(p_plan) <> 'object' or not (p_plan ?& array['position','renumber','revision'])
    or exists (select 1 from jsonb_object_keys(p_plan) k where k not in ('position','renumber','revision'))
    or jsonb_typeof(p_plan->'position') <> 'number' or jsonb_typeof(p_plan->'renumber') <> 'array' then
    raise exception 'Plano de movimento inválido.' using errcode = '22023';
  end if;
  if (p_plan->>'revision') is distinct from revision then
    raise exception 'O quadro mudou. Recalcule o movimento.' using errcode = '40001';
  end if;
  new_position := (p_plan->>'position')::integer;
  if new_position < 1 or jsonb_array_length(p_plan->'renumber') > jsonb_array_length(siblings) then
    raise exception 'Plano de movimento inválido.' using errcode = '22023';
  end if;
  for item in select value from jsonb_array_elements(p_plan->'renumber') loop
    if jsonb_typeof(item) <> 'object' or not (item ?& array['id','position'])
      or jsonb_typeof(item->'position') <> 'number'
      or exists (select 1 from jsonb_object_keys(item) k where k not in ('id','position')) then
      raise exception 'Plano de movimento inválido.' using errcode = '22023';
    end if;
    sibling_id := (item->>'id')::uuid;
    if sibling_id is null or sibling_id = card.id or sibling_id = any(seen) or (item->>'position')::integer < 1 then
      raise exception 'Plano de movimento inválido.' using errcode = '22023';
    end if;
    seen := array_append(seen, sibling_id);
    update public.cards set posicao = (item->>'position')::integer
      where id = sibling_id and column_id = p_column_id and board_id = card.board_id;
    if not found then raise exception 'Plano de movimento inválido.' using errcode = '22023'; end if;
  end loop;
  update public.cards set column_id = p_column_id, posicao = new_position where id = card.id;
  perform ugd_mcp_private.audit(verified.id, 'move_card', card.board_id);
  return jsonb_build_object('id', card.id);
end;
$$;

create or replace function public.mcp_delete_card(p_token text, p_card_id uuid)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; card public.cards;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['cards:delete']);
  select c.* into card from public.cards c where c.id = p_card_id for update;
  perform ugd_mcp_private.authorize_board(verified, card.board_id, true);
  -- Cascatas existentes removem tarefas/comentários/notes. Não acessa Storage;
  -- imagens órfãs seguem a limitação de limpeza descrita no README do app.
  delete from public.cards where id = card.id;
  perform ugd_mcp_private.audit(verified.id, 'delete_card', card.board_id);
  return jsonb_build_object('id', card.id);
end;
$$;

create or replace function public.mcp_create_task(p_token text, p_card_id uuid, p_input jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; card public.cards; new_id uuid; next_position integer;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['tasks:write']);
  select c.* into card from public.cards c where c.id = p_card_id for no key update;
  perform ugd_mcp_private.authorize_board(verified, card.board_id, true);
  perform ugd_mcp_private.validate_input(p_input, 'task');
  if not (p_input ? 'title') then raise exception 'Informe o título.' using errcode = '22023'; end if;
  select greatest(coalesce(max(t.posicao), 0), 0) + 1000 into next_position
    from public.tasks t where t.card_id = card.id;
  insert into public.tasks(card_id, titulo, descricao, data_limite, concluida, posicao)
    values (card.id, btrim(p_input->>'title'), coalesce(p_input->>'description', ''),
      (p_input->>'due')::date, coalesce((p_input->>'done')::boolean, false), next_position)
    returning id into new_id;
  perform ugd_mcp_private.audit(verified.id, 'create_task', card.board_id);
  return jsonb_build_object('id', new_id);
end;
$$;

create or replace function ugd_mcp_private.change_task(
  p_token text, p_task_id uuid, p_patch jsonb, p_tool text
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; task public.tasks; board_id_value uuid; finish boolean;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['tasks:write']);
  select t.* into task from public.tasks t where t.id = p_task_id for update;
  select c.board_id into board_id_value from public.cards c where c.id = task.card_id for share;
  perform ugd_mcp_private.authorize_board(verified, board_id_value, true);
  perform ugd_mcp_private.validate_input(p_patch, 'task');
  finish := coalesce((p_patch->>'done')::boolean, false);
  update public.tasks set
    titulo = case when p_patch ? 'title' then btrim(p_patch->>'title') else task.titulo end,
    descricao = case when p_patch ? 'description' then p_patch->>'description' else task.descricao end,
    data_limite = case when p_patch ? 'due' then (p_patch->>'due')::date else task.data_limite end,
    concluida = case when p_patch ? 'done' then (p_patch->>'done')::boolean else task.concluida end,
    -- Completar também para um timer que já estava ativo (mesma semântica de
    -- finishTask). A API MCP não permite iniciar/editar timers.
    tempo_segundos = case when finish and task.timer_iniciado_em is not null then
      least(2147483647::bigint, task.tempo_segundos::bigint + greatest(0,
        floor(extract(epoch from clock_timestamp() - task.timer_iniciado_em))::bigint))::integer
      else task.tempo_segundos end,
    timer_iniciado_em = case when finish then null else task.timer_iniciado_em end
    where id = task.id;
  perform ugd_mcp_private.audit(verified.id, p_tool, board_id_value);
  return jsonb_build_object('id', task.id);
end;
$$;

create or replace function public.mcp_update_task(p_token text, p_task_id uuid, p_patch jsonb)
returns jsonb language sql security definer set search_path = public
as $$ select ugd_mcp_private.change_task(p_token, p_task_id, p_patch, 'update_task') $$;

create or replace function public.mcp_complete_task(p_token text, p_task_id uuid)
returns jsonb language sql security definer set search_path = public
as $$ select ugd_mcp_private.change_task(p_token, p_task_id, '{"done":true}'::jsonb, 'complete_task') $$;

create or replace function public.mcp_list_comments(
  p_token text, p_task_id uuid, p_offset integer default 0, p_limit integer default 100
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; board_id_value uuid; result jsonb; total bigint;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['comments:read']);
  select c.board_id into board_id_value from public.tasks t join public.cards c on c.id = t.card_id
    where t.id = p_task_id for share of t, c;
  perform ugd_mcp_private.authorize_board(verified, board_id_value);
  perform ugd_mcp_private.check_page(p_offset, p_limit);
  select count(*) into total from public.task_comments where task_id = p_task_id;
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'task_id', c.task_id,
    'author_id', c.author_id, 'texto', c.texto, 'parent_id', c.parent_id,
    'created_at', c.created_at, 'updated_at', c.updated_at, 'deleted_at', c.deleted_at)
    order by c.created_at desc, c.id desc), '[]'::jsonb) into result
    from (select k.* from public.task_comments k where k.task_id = p_task_id
      order by k.created_at desc, k.id desc offset p_offset limit p_limit) c;
  perform ugd_mcp_private.audit(verified.id, 'list_comments', board_id_value);
  return jsonb_build_object('comments', result, 'total', total,
    'next_offset', case when p_offset::bigint + p_limit < total then p_offset + p_limit end);
end;
$$;

-- Somente a RPC SECURITY DEFINER consegue executar esta helper (schema e
-- função privados). Definir um GUC com SET/set_config como anon/authenticated
-- não concede acesso. Revalida token, quadro e papel antes de aceitar autoria.
create or replace function ugd_mcp_private.comment_author(p_task_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; board_id_value uuid;
begin
  select t.* into verified from public.mcp_tokens t
    where t.id = nullif(current_setting('ugd.mcp_comment_token_id', true), '')::uuid
    and t.revogado_em is null and (t.expira_em is null or t.expira_em > clock_timestamp())
    and 'comments:write' = any(t.escopos);
  if not found then raise exception 'Autoria indisponível.' using errcode = '42501'; end if;
  select c.board_id into board_id_value from public.tasks t join public.cards c on c.id = t.card_id
    where t.id = p_task_id;
  perform ugd_mcp_private.authorize_board(verified, board_id_value, true);
  return verified.user_id;
end;
$$;

-- Extensão mínima do trigger da 0017: mantém integralmente a autoria da sessão,
-- threads, timestamps e tombstones. Não simula JWT nem altera auth.uid().
create or replace function public.stamp_task_comment()
returns trigger language plpgsql set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.author_id := auth.uid();
    if new.author_id is null then
      new.author_id := ugd_mcp_private.comment_author(new.task_id);
    end if;
    new.created_at := now();
    new.deleted_at := null;
    if new.parent_id is not null and (new.parent_id = new.id or not exists (
      select 1 from public.task_comments p
      where p.id = new.parent_id and p.task_id = new.task_id and p.deleted_at is null
    )) then
      raise exception 'Comentário de origem indisponível.' using errcode = '23514';
    end if;
  else
    if old.deleted_at is not null then
      raise exception 'Este comentário já foi excluído.' using errcode = '23514';
    end if;
    new.id := old.id;
    new.task_id := old.task_id;
    new.parent_id := old.parent_id;
    new.author_id := old.author_id;
    new.created_at := old.created_at;
    if new.deleted_at is not null then
      new.deleted_at := now();
      new.texto := 'Comentário excluído.';
    end if;
  end if;
  new.updated_at := now();
  new.texto := btrim(new.texto);
  return new;
end;
$$;

create or replace function public.mcp_add_comment(
  p_token text, p_task_id uuid, p_text text, p_parent_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare verified public.mcp_tokens; board_id_value uuid; new_id uuid; previous_context text;
begin
  verified := ugd_mcp_private.authenticate(p_token, array['comments:write']);
  select c.board_id into board_id_value from public.tasks t join public.cards c on c.id = t.card_id
    where t.id = p_task_id for share of t, c;
  perform ugd_mcp_private.authorize_board(verified, board_id_value, true);
  if p_text is null or char_length(btrim(p_text)) not between 1 and 5000 then
    raise exception 'O comentário deve ter entre 1 e 5000 caracteres.' using errcode = '22023';
  end if;
  if p_parent_id is not null then
    perform c.id from public.task_comments c where c.id = p_parent_id
      and c.task_id = p_task_id and c.deleted_at is null for share;
    if not found then raise exception 'Comentário de origem indisponível.' using errcode = '23514'; end if;
  end if;
  previous_context := current_setting('ugd.mcp_comment_token_id', true);
  perform set_config('ugd.mcp_comment_token_id', verified.id::text, true);
  insert into public.task_comments(task_id, author_id, texto, parent_id)
    values (p_task_id, verified.user_id, btrim(p_text), p_parent_id) returning id into new_id;
  perform set_config('ugd.mcp_comment_token_id', coalesce(previous_context, ''), true);
  perform ugd_mcp_private.audit(verified.id, 'add_comment', board_id_value);
  return jsonb_build_object('id', new_id);
end;
$$;

/* Permissões: fechamento explícito antes do COMMIT, inclusive em reaplicações. */
revoke all on all functions in schema ugd_mcp_private from public, anon, authenticated;
revoke all on function public.stamp_task_comment() from public, anon, authenticated;
revoke all on function public.create_mcp_token(text, text[], uuid[], timestamptz) from public, anon, authenticated;
revoke all on function public.list_mcp_tokens() from public, anon, authenticated;
revoke all on function public.revoke_mcp_token(uuid) from public, anon, authenticated;
grant execute on function public.create_mcp_token(text, text[], uuid[], timestamptz) to authenticated;
grant execute on function public.list_mcp_tokens() to authenticated;
grant execute on function public.revoke_mcp_token(uuid) to authenticated;

revoke all on function public.mcp_whoami(text) from public, anon, authenticated;
revoke all on function public.mcp_list_boards(text) from public, anon, authenticated;
revoke all on function public.mcp_list_cards(text, uuid, uuid, uuid, public.priority, date, date, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_get_card(text, uuid) from public, anon, authenticated;
revoke all on function public.mcp_get_overview(text, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_get_focus_plan(text, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_create_card(text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mcp_update_card(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mcp_move_card(text, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mcp_delete_card(text, uuid) from public, anon, authenticated;
revoke all on function public.mcp_create_task(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mcp_update_task(text, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.mcp_complete_task(text, uuid) from public, anon, authenticated;
revoke all on function public.mcp_list_comments(text, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.mcp_add_comment(text, uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.mcp_whoami(text) to anon;
grant execute on function public.mcp_list_boards(text) to anon;
grant execute on function public.mcp_list_cards(text, uuid, uuid, uuid, public.priority, date, date, integer, integer) to anon;
grant execute on function public.mcp_get_card(text, uuid) to anon;
grant execute on function public.mcp_get_overview(text, uuid, integer, integer) to anon;
grant execute on function public.mcp_get_focus_plan(text, uuid, integer, integer) to anon;
grant execute on function public.mcp_create_card(text, uuid, uuid, jsonb) to anon;
grant execute on function public.mcp_update_card(text, uuid, jsonb) to anon;
grant execute on function public.mcp_move_card(text, uuid, uuid, jsonb) to anon;
grant execute on function public.mcp_delete_card(text, uuid) to anon;
grant execute on function public.mcp_create_task(text, uuid, jsonb) to anon;
grant execute on function public.mcp_update_task(text, uuid, jsonb) to anon;
grant execute on function public.mcp_complete_task(text, uuid) to anon;
grant execute on function public.mcp_list_comments(text, uuid, integer, integer) to anon;
grant execute on function public.mcp_add_comment(text, uuid, text, uuid) to anon;

-- Auditoria mínima: nunca contém segredo/hash, argumentos ou conteúdo pessoal.
-- Só operações bem-sucedidas persistem; erros revertem a transação inteira.
-- Mantém 30 dias e recria somente este agendamento, sem afetar o Telegram.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'ugd-mcp-audit-cleanup';
    perform cron.schedule('ugd-mcp-audit-cleanup', '27 6 * * *',
      $job$delete from public.mcp_audit where quando < now() - interval '30 days'$job$);
  else
    raise warning 'pg_cron indisponível: aplique a migration 0013 e reaplique a 0019 para ativar a limpeza MCP.';
  end if;
end;
$$;

notify pgrst, 'reload schema';
commit;

-- Conferência manual, como postgres (não revela tokens nem hashes):
-- select tablename, rowsecurity from pg_tables
--   where schemaname = 'public' and tablename in ('mcp_tokens', 'mcp_audit');
-- select jobname, schedule, active from cron.job where jobname = 'ugd-mcp-audit-cleanup';
-- select p.oid::regprocedure as function_name, p.prosecdef, p.proconfig, p.proacl
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'ugd_mcp_private'
--      or (n.nspname = 'public' and (p.proname like 'mcp_%'
--          or p.proname in ('create_mcp_token', 'list_mcp_tokens', 'revoke_mcp_token')))
--   order by 1;
