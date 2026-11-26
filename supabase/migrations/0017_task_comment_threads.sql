-- Respostas, edição e exclusão de comentários. Pode ser reaplicada.
-- A exclusão remove o texto, mantendo o vínculo das respostas já existentes.
alter table public.task_comments
  add column if not exists parent_id uuid,
  add column if not exists updated_at timestamptz,
  add column if not exists deleted_at timestamptz;

update public.task_comments set updated_at = created_at where updated_at is null;
alter table public.task_comments alter column updated_at set default now();
alter table public.task_comments alter column updated_at set not null;

create unique index if not exists task_comments_task_id_id_idx on public.task_comments (task_id, id);
create index if not exists task_comments_parent_id_idx on public.task_comments (parent_id);
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'task_comments_parent_same_task' and conrelid = 'public.task_comments'::regclass) then
    alter table public.task_comments add constraint task_comments_parent_same_task
      foreign key (task_id, parent_id) references public.task_comments (task_id, id) on delete cascade;
  end if;
end $$;

create or replace function public.stamp_task_comment()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.author_id := auth.uid();
    new.created_at := now();
    new.deleted_at := null;
    -- O pai já precisa existir na mesma tarefa: impede ciclos e vínculos entre quadros.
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
revoke execute on function public.stamp_task_comment() from public, anon, authenticated;

drop trigger if exists task_comments_stamp on public.task_comments;
create trigger task_comments_stamp before insert or update on public.task_comments
  for each row execute function public.stamp_task_comment();

grant update on public.task_comments to authenticated;
drop policy if exists "authors edit task comments" on public.task_comments;
create policy "authors edit task comments" on public.task_comments for update to authenticated
  using (
    author_id = auth.uid() and deleted_at is null
    and exists (
      select 1 from public.tasks t join public.cards c on c.id = t.card_id
      where t.id = task_id and public.board_role(c.board_id) in ('owner', 'editor')
    )
  )
  with check (
    author_id = auth.uid()
    and exists (
      select 1 from public.tasks t join public.cards c on c.id = t.card_id
      where t.id = task_id and public.board_role(c.board_id) in ('owner', 'editor')
    )
  );
