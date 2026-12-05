-- supabase/tests/mcp_isolation.sql
-- Execute inteiro no SQL Editor como postgres, após 0001–0019.
-- Use duas contas de TESTE existentes e distintas. Substitua somente os dois UUIDs.
-- Não é migration: cria fixtures dentro de uma transação e desfaz com ROLLBACK.
-- Se houver erro, execute ROLLBACK antes de corrigir e repetir.
-- Nunca substitua os tokens gerados abaixo por tokens reais.
begin;
set local statement_timeout = '120s';
set local lock_timeout = '5s';

create temporary table mcp_test_results (test_name text, passed boolean) on commit drop;
grant select, insert on mcp_test_results to anon, authenticated;

create function pg_temp.check_mcp(label text, ok boolean)
returns void language plpgsql security invoker as $$
begin
  if ok is distinct from true then raise exception 'Teste falhou: %', label; end if;
  insert into pg_temp.mcp_test_results values (label, true);
end;
$$;

-- Parâmetros são enviados separadamente: nenhum segredo é interpolado no SQL.
create function pg_temp.deny_mcp(label text, statement text, expected_state text,
  secret text default null, target uuid default null, other_id uuid default null,
  payload jsonb default null, expected_message text default null)
returns void language plpgsql security invoker as $$
declare actual_state text; actual_message text;
begin
  begin
    execute statement using secret, target, other_id, payload;
  exception when others then
    get stacked diagnostics actual_state = returned_sqlstate, actual_message = message_text;
  end;
  perform pg_temp.check_mcp(label, actual_state = expected_state
    and (expected_message is null or actual_message = expected_message));
end;
$$;

do $test$
declare
  user_a uuid := '00000000-0000-0000-0000-00000000000a'; -- SUBSTITUA
  user_b uuid := '00000000-0000-0000-0000-00000000000b'; -- SUBSTITUA
  board_a uuid; board_b uuid; column_a uuid; column_b uuid;
  card_a uuid; card_b uuid; task_a uuid; comment_a uuid;
  full_a text; read_a text; full_b text; restricted_b text;
  full_a_id uuid; response jsonb; snapshot jsonb; i integer;
  all_scopes text[] := array['boards:read','cards:read','cards:write','cards:delete',
    'tasks:read','tasks:write','comments:read','comments:write','focus:read'];
begin
  perform pg_temp.check_mcp('Duas contas de teste existentes', user_a <> user_b and
    (select count(*) = 2 from auth.users where id in (user_a, user_b)));
  perform pg_temp.check_mcp('Contas de teste sem tokens ativos', not exists (
    select 1 from public.mcp_tokens where user_id in (user_a,user_b)
      and revogado_em is null and (expira_em is null or expira_em > now())));
  perform pg_temp.check_mcp('RLS de tokens e auditoria', (
    select bool_and(relrowsecurity) from pg_class where oid in ('public.mcp_tokens'::regclass,'public.mcp_audit'::regclass)));
  perform pg_temp.check_mcp('Nenhum EXECUTE herdado de PUBLIC nas funções MCP', not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace,
      lateral aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) acl
    where (n.nspname='ugd_mcp_private' or (n.nspname='public' and
      (p.proname like 'mcp_%' or p.proname in ('create_mcp_token','list_mcp_tokens','revoke_mcp_token','stamp_task_comment'))))
      and acl.grantee=0 and acl.privilege_type='EXECUTE'));
  perform pg_temp.check_mcp('Helpers privadas inacessíveis',
    not has_schema_privilege('anon','ugd_mcp_private','USAGE') and
    not has_schema_privilege('authenticated','ugd_mcp_private','USAGE'));
  perform pg_temp.check_mcp('Papéis de execução separados',
    has_function_privilege('authenticated','public.list_mcp_tokens()','EXECUTE') and
    not has_function_privilege('anon','public.list_mcp_tokens()','EXECUTE') and
    has_function_privilege('anon','public.mcp_whoami(text)','EXECUTE') and
    not has_function_privilege('authenticated','public.mcp_whoami(text)','EXECUTE'));

  perform set_config('request.jwt.claim.sub',user_a::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',user_a,'role','authenticated')::text,true);
  set local role authenticated;
  insert into public.boards(nome,owner_id) values ('MCP teste A',user_a) returning id into board_a;
  select id into column_a from public.columns where board_id=board_a order by posicao limit 1;
  response := public.create_mcp_token('MCP full A',all_scopes,null,now()+interval '7 days');
  full_a := response->>'token'; full_a_id := (response->>'id')::uuid;
  read_a := public.create_mcp_token('MCP read A',array['boards:read','cards:read'],array[board_a],null)->>'token';
  perform pg_temp.check_mcp('Segredo tem 32 bytes em hex e prefixo', full_a ~ '^ugd_[0-9a-f]{64}$' and full_a <> read_a);
  perform pg_temp.check_mcp('Listagem nunca entrega segredo/hash', not exists (
    select 1 from public.list_mcp_tokens() t where to_jsonb(t) ?| array['token','token_hash']));
  perform pg_temp.deny_mcp('Hash inacessível até ao dono','select token_hash from public.mcp_tokens','42501');
  perform pg_temp.deny_mcp('Escopo inválido','select public.create_mcp_token(''bad'',array[''admin''],null,null)','22023');
  perform pg_temp.deny_mcp('Validade passada','select public.create_mcp_token(''bad'',array[''boards:read''],null,now()-interval ''1 day'')','22023');
  perform pg_temp.deny_mcp('Quadros vazios','select public.create_mcp_token(''bad'',array[''boards:read''],array[]::uuid[],null)','22023');
  for i in 3..10 loop
    perform public.create_mcp_token('quota '||i,array['boards:read'],null,null);
  end loop;
  perform pg_temp.deny_mcp('Cota de dez tokens','select public.create_mcp_token(''overflow'',array[''boards:read''],null,null)','23514');
  reset role;
  perform pg_temp.check_mcp('Banco guarda somente SHA-256', (select token_hash=encode(sha256(convert_to(full_a,'UTF8')),'hex') from public.mcp_tokens where id=full_a_id));

  perform set_config('request.jwt.claim.sub',user_b::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',user_b,'role','authenticated')::text,true);
  set local role authenticated;
  insert into public.boards(nome,owner_id) values ('MCP teste B',user_b) returning id into board_b;
  select id into column_b from public.columns where board_id=board_b order by posicao limit 1;
  full_b := public.create_mcp_token('MCP full B',all_scopes,null,null)->>'token';
  restricted_b := public.create_mcp_token('MCP restrito B',all_scopes,array[board_b],null)->>'token';
  perform pg_temp.check_mcp('B não lista token de A', not exists(select 1 from public.list_mcp_tokens() where id=full_a_id));
  perform public.revoke_mcp_token(full_a_id);
  perform pg_temp.deny_mcp('B não cria token para quadro A',
    'select public.create_mcp_token(''foreign'',array[''boards:read''],array[$2],null)','42501',null,board_a);
  reset role;
  perform pg_temp.check_mcp('B não revoga token de A', (select revogado_em is null from public.mcp_tokens where id=full_a_id));

  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{}',true);
  set local role anon;
  perform pg_temp.check_mcp('RPC de token roda sem auth.uid', auth.uid() is null and current_user='anon');
  perform pg_temp.deny_mcp('Anon não gerencia tokens','select public.list_mcp_tokens()','42501');
  perform pg_temp.deny_mcp('Anon não lê tabela de tokens','select * from public.mcp_tokens','42501');
  perform pg_temp.deny_mcp('Token inexistente genérico','select public.mcp_whoami($1)','28000','ugd_'||repeat('0',64),null,null,null,'Token inválido.');
  card_a := (public.mcp_create_card(full_a,board_a,column_a,'{"title":"Demanda A"}')->>'id')::uuid;
  card_b := (public.mcp_create_card(full_b,board_b,column_b,'{"title":"Demanda B"}')->>'id')::uuid;
  task_a := (public.mcp_create_task(full_a,card_a,'{"title":"Tarefa A"}')->>'id')::uuid;
  comment_a := (public.mcp_add_comment(full_a,task_a,'Comentário A')->>'id')::uuid;
  perform pg_temp.check_mcp('A lê demanda com tarefa', jsonb_array_length(public.mcp_get_card(full_a,card_a)->'tasks')=1);
  perform pg_temp.check_mcp('A lê comentários', (public.mcp_list_comments(full_a,task_a)->>'total')::int=1);
  perform pg_temp.check_mcp('Quadro B ausente na lista de A', not exists (
    select 1 from jsonb_array_elements(public.mcp_list_boards(full_a)) b where b->>'id'=board_b::text));
  perform pg_temp.deny_mcp('B não lê demanda A','select public.mcp_get_card($1,$2)','42501',full_b,card_a);
  perform pg_temp.deny_mcp('B não lista cards A','select public.mcp_list_cards($1,$2)','42501',full_b,board_a);
  perform pg_temp.deny_mcp('B não lê foco A','select public.mcp_get_focus_plan($1,$2)','42501',full_b,board_a);
  perform pg_temp.deny_mcp('B não lê resumo A','select public.mcp_get_overview($1,$2)','42501',full_b,board_a);
  perform pg_temp.deny_mcp('B não altera A','select public.mcp_update_card($1,$2,''{"title":"invadido"}'')','42501',full_b,card_a);
  perform pg_temp.deny_mcp('B não exclui A','select public.mcp_delete_card($1,$2)','42501',full_b,card_a);
  perform pg_temp.deny_mcp('B não conclui tarefa A','select public.mcp_complete_task($1,$2)','42501',full_b,task_a);
  perform pg_temp.deny_mcp('B não lê comentários A','select public.mcp_list_comments($1,$2)','42501',full_b,task_a);
  perform pg_temp.deny_mcp('B não comenta em A','select public.mcp_add_comment($1,$2,''invadido'')','42501',full_b,task_a);
  perform pg_temp.deny_mcp('Somente leitura não escreve','select public.mcp_update_card($1,$2,''{"title":"invadido"}'')','42501',read_a,card_a);
  perform pg_temp.deny_mcp('get_card exige tasks:read','select public.mcp_get_card($1,$2)','42501',read_a,card_a);
  perform pg_temp.deny_mcp('Card não cruza quadros','select public.mcp_create_card($1,$2,$3,''{"title":"bad"}'')','42501',full_a,board_a,column_b);
  perform pg_temp.deny_mcp('Movimento não cruza quadros','select public.mcp_move_card($1,$2,$3)','42501',full_a,card_a,column_b);
  perform pg_temp.deny_mcp('Campos de autoria proibidos','select public.mcp_update_card($1,$2,$4)','22023',full_a,card_a,null,jsonb_build_object('created_by',user_b));
  perform pg_temp.deny_mcp('Título limitado a 200','select public.mcp_update_card($1,$2,$4)','22023',full_a,card_a,null,jsonb_build_object('title',repeat('x',201)));
  perform pg_temp.deny_mcp('Descrição limitada a 5000','select public.mcp_update_card($1,$2,$4)','22023',full_a,card_a,null,jsonb_build_object('description',repeat('x',5001)));
  perform pg_temp.deny_mcp('Comentário limitado a 5000','select public.mcp_add_comment($1,$2,repeat(''x'',5001))','22023',full_a,task_a);
  snapshot := public.mcp_move_card(full_a,card_a,column_a);
  perform pg_temp.deny_mcp('Revisão divergente não move','select public.mcp_move_card($1,$2,$3,$4)','40001',full_a,card_a,column_a,
    jsonb_build_object('position',500,'renumber','[]'::jsonb,'revision','invalid'));
  perform public.mcp_move_card(full_a,card_a,column_a,jsonb_build_object('position',500,'renumber','[]'::jsonb,'revision',snapshot->>'revision'));
  perform public.mcp_complete_task(full_a,task_a);
  reset role;
  perform pg_temp.check_mcp('Autoria do comentário é A', (select author_id=user_a from public.task_comments where id=comment_a));
  perform pg_temp.check_mcp('Movimento gravado', (select posicao=500 from public.cards where id=card_a));
  perform pg_temp.check_mcp('Conclusão gravada', (select concluida from public.tasks where id=task_a));
  perform pg_temp.check_mcp('Uso e auditoria gravados', (select ultimo_uso_em is not null from public.mcp_tokens where id=full_a_id)
    and exists(select 1 from public.mcp_audit where token_id=full_a_id and ferramenta='add_comment' and quadro=board_a));

  -- Fixture administrativa: B recebe editor, depois viewer e finalmente perde membership.
  insert into public.board_members(board_id,user_id,role) values(board_a,user_b,'editor');
  set local role anon;
  perform public.mcp_update_card(full_b,card_a,'{"title":"Editor permitido"}');
  perform pg_temp.deny_mcp('Restrição de board_ids prevalece mesmo sendo editor','select public.mcp_get_card($1,$2)','42501',restricted_b,card_a);
  reset role;
  update public.board_members set role='viewer' where board_id=board_a and user_id=user_b;
  set local role anon;
  perform pg_temp.check_mcp('Viewer continua lendo', public.mcp_get_card(full_b,card_a)->>'titulo'='Editor permitido');
  perform pg_temp.deny_mcp('Rebaixamento bloqueia escrita imediatamente','select public.mcp_update_card($1,$2,''{"title":"bad"}'')','42501',full_b,card_a);
  reset role;
  delete from public.board_members where board_id=board_a and user_id=user_b;
  set local role anon;
  perform pg_temp.deny_mcp('Remoção bloqueia leitura imediatamente','select public.mcp_get_card($1,$2)','42501',full_b,card_a);
  reset role;

  -- Preenche somente a demanda de teste, sem desativar triggers.
  insert into public.tasks(card_id,titulo,posicao)
    select card_a,'quota '||n,n*1000 from generate_series(2,200) n;
  set local role anon;
  perform pg_temp.deny_mcp('MCP respeita cota de 200 tarefas','select public.mcp_create_task($1,$2,''{"title":"overflow"}'')','23514',full_a,card_a);
  reset role;
  update public.mcp_tokens set expira_em=now()-interval '1 day' where id=full_a_id;
  set local role anon;
  perform pg_temp.deny_mcp('Expiração com erro genérico','select public.mcp_whoami($1)','28000',full_a,null,null,null,'Token inválido.');
  reset role;
  update public.mcp_tokens set expira_em=null where id=full_a_id;
  perform set_config('request.jwt.claim.sub',user_a::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',user_a,'role','authenticated')::text,true);
  set local role authenticated;
  perform public.revoke_mcp_token(full_a_id);
  perform public.revoke_mcp_token(full_a_id);
  perform public.create_mcp_token('Cota liberada',array['boards:read'],null,null);
  reset role;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{}',true);
  set local role anon;
  perform pg_temp.deny_mcp('Revogação com erro genérico','select public.mcp_whoami($1)','28000',full_a,null,null,null,'Token inválido.');
  perform public.mcp_delete_card(full_b,card_b);
  reset role;
  perform pg_temp.check_mcp('Exclusão autorizada funcionou', not exists(select 1 from public.cards where id=card_b));
end;
$test$;

select test_name, passed from mcp_test_results order by test_name;
select count(*) as passed_tests from mcp_test_results;
rollback;
