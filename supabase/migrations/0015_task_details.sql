-- Detalhes próprios das tarefas. O prazo usa data_limite, existente desde a 0001.
-- Aditiva e idempotente: preserva tarefas, timers e políticas de acesso existentes.
alter table public.tasks
  add column if not exists descricao text not null default '',
  add column if not exists observacoes text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_descricao_len' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_descricao_len check (char_length(descricao) <= 5000) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_observacoes_len' and conrelid = 'public.tasks'::regclass) then
    alter table public.tasks add constraint tasks_observacoes_len check (char_length(observacoes) <= 5000) not valid;
  end if;
end $$;
