-- Dedicated isolated leave project only; no real users or credentials are read.
begin;
create temporary table leave_fixture(a uuid,b uuid,r uuid,s jsonb) on commit drop;
insert into leave_fixture values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
'{"studentAvatar":"female","approverAvatar":"male","showOpinion":false,"campus":"否","kind":"事假","start":"2030-01-01T09:00","end":"2030-01-01T10:00","name":"伪造值"}');
insert into auth.users(id) select a from leave_fixture union all select b from leave_fixture;
insert into public.leave_profiles(user_id,enabled,student_name,college,counselor_name)
select a,true,'测试甲','模拟学院','测试辅导员' from leave_fixture union all select b,true,'测试乙','模拟学院','测试辅导员' from leave_fixture;
grant select on leave_fixture to authenticated;
set local role authenticated;
select set_config('request.jwt.claim.sub',(select a::text from leave_fixture),true);
do $$
declare f record; x public.leave_records; y public.leave_records;
begin
 select * into f from leave_fixture;
 select * into x from public.create_leave_record(f.r,f.s);
 select * into y from public.create_leave_record(f.r,f.s);
 if x.id is null or x.id<>y.id or x.snapshot->>'name' is distinct from '测试甲' or x.user_id<>f.a then raise exception 'snapshot, owner, idempotency failed'; end if;
 if has_table_privilege(current_user,'public.leave_profiles','UPDATE') or has_table_privilege(current_user,'public.leave_records','INSERT') then raise exception 'unexpected write privilege'; end if;
end; $$;
select set_config('request.jwt.claim.sub',(select b::text from leave_fixture),true);
do $$begin
 if exists(select 1 from public.leave_records) or exists(select 1 from public.leave_profiles where user_id=(select a from leave_fixture)) then raise exception 'cross-account read'; end if;
end;$$;
reset role;
update public.leave_profiles set enabled=false where user_id=(select a from leave_fixture);
set local role authenticated;
select set_config('request.jwt.claim.sub',(select a::text from leave_fixture),true);
do $$declare f record; begin
 select * into f from leave_fixture;
 begin perform public.create_leave_record(gen_random_uuid(),f.s); raise exception 'disabled create accepted'; exception when insufficient_privilege then null; end;
 if (select count(*) from public.leave_records)<>1 then raise exception 'disabled history unavailable'; end if;
end;$$;
reset role;
update public.leave_profiles set enabled=true where user_id=(select a from leave_fixture);
set local role authenticated;
do $$declare f record; begin
 select * into f from leave_fixture;
 perform public.create_leave_record(gen_random_uuid(),f.s);
 if (select count(*) from public.leave_records)<>2 then raise exception 'reactivation failed'; end if;
end;$$;
reset role;
do $$begin
 if has_function_privilege('anon','public.create_leave_record(uuid,jsonb)','EXECUTE') or has_table_privilege('anon','public.leave_records','SELECT') then raise exception 'anonymous access'; end if;
end;$$;
rollback;
