-- Execute on test database only. Fixtures roll back.
begin;
insert into auth.users(id,email) values ('9ebe5370-a55e-4d98-9529-698f159270e1','leave-admin-fixture@example.invalid'),('9ebe5370-a55e-4d98-9529-698f159270e2','leave-student-fixture@example.invalid');
insert into leave_internal.site_admins(user_id) values('9ebe5370-a55e-4d98-9529-698f159270e1');
do $test$
declare actor uuid:='9ebe5370-a55e-4d98-9529-698f159270e1'; other_user uuid:='9ebe5370-a55e-4d98-9529-698f159270e2'; target text:='leave-student-fixture@example.invalid';
begin
 if not public.leave_admin_allowed(actor) or public.leave_admin_allowed(other_user) then raise exception 'membership';end if;
 if has_function_privilege('anon','public.leave_admin_allowed(uuid)','EXECUTE') or has_function_privilege('authenticated','public.leave_admin_bind(uuid,text,text,text,text,boolean)','EXECUTE') or has_function_privilege('authenticated','public.leave_admin_lookup(uuid,text)','EXECUTE') or has_table_privilege('authenticated','leave_internal.site_admins','INSERT') then raise exception 'browser can access admin functions'; end if;
 if not has_function_privilege('service_role','public.leave_admin_bind(uuid,text,text,text,text,boolean)','EXECUTE') then raise exception 'missing service permission';end if;
 begin perform leave_internal.admin_bind(other_user,target,'测试甲','测试学院','测试辅导员',true);raise exception 'write not refused';exception when insufficient_privilege then null;end;
 begin perform * from leave_internal.admin_lookup(other_user,target);raise exception 'lookup not refused';exception when insufficient_privilege then null;end;
 if (select x.enabled from public.leave_admin_lookup(actor,target) x) is not null then raise exception 'unbound should have null enabled';end if;
 perform public.leave_admin_bind(actor,target,'测试甲','测试学院','测试辅导员',true);
 if not exists(select 1 from public.leave_profiles p where p.user_id=other_user and p.enabled and not p.is_owner and p.student_name='测试甲') then raise exception 'binding check';end if;
 perform public.leave_admin_bind(actor,target,'测试乙','测试学院','测试辅导员',false);
 if not exists(select 1 from public.leave_profiles p where p.user_id=other_user and not p.enabled and not p.is_owner and p.student_name='测试乙') then raise exception 'disable check';end if;
 perform public.leave_admin_bind(actor,target,'测试甲','测试学院','测试辅导员',true);
 if not exists(select 1 from public.leave_profiles p where p.user_id=other_user and p.enabled) then raise exception 'reenable check';end if;
end $test$;
select 'PASS admin checks, binding, disable, re-enable' as result;
rollback;