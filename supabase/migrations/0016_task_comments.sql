-- Histórico de comentários por tarefa. Aditiva e idempotente.
-- Mantém as observações da 0015, que continuam visíveis no início da timeline.
create table if not exists public.task_comments (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  author_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  texto text not null check (char_length(btrim(texto)) between 1 and 5000),
  created_at timestamptz not null default now()
);

create index if not exists task_comments_task_id_created_at_idx on public.task_comments (task_id, created_at, id);
create index if not exists task_comments_author_id_idx on public.task_comments (author_id);

-- Autor e horário vêm da sessão/banco, não do cliente.
create or replace function public.stamp_task_comment()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.author_id := auth.uid();
  new.created_at := now();
  new.texto := btrim(new.texto);
  return new;
end;
$$;
revoke execute on function public.stamp_task_comment() from public, anon, authenticated;

drop trigger if exists task_comments_stamp on public.task_comments;
create trigger task_comments_stamp before insert on public.task_comments
  for each row execute function public.stamp_task_comment();

alter table public.task_comments enable row level security;
revoke all on public.task_comments from anon, authenticated;
grant select, insert on public.task_comments to authenticated;

drop policy if exists "members read task comments" on public.task_comments;
create policy "members read task comments" on public.task_comments for select to authenticated using (
  exists (
    select 1 from public.tasks t join public.cards c on c.id = t.card_id
    where t.id = task_id and public.is_board_member(c.board_id)
  )
);

drop policy if exists "editors add task comments" on public.task_comments;
create policy "editors add task comments" on public.task_comments for insert to authenticated with check (
  author_id = auth.uid()
  and exists (
    select 1 from public.tasks t join public.cards c on c.id = t.card_id
    where t.id = task_id and public.board_role(c.board_id) in ('owner', 'editor')
  )
);
