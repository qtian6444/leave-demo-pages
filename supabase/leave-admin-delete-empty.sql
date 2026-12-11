begin;
create or replace function leave_internal.manage_roster(p_actor uuid,p_action text,p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare target uuid; b public.leave_profiles; email_input text; n text;c text;t text;sv text;cv text;q text;f text; skip integer; result jsonb;
begin
 if not leave_internal.admin_allowed(p_actor) then raise exception 'forbidden' using errcode='42501';end if;
 if p_action='list' then
  q:=left(lower(btrim(coalesce(p_input->>'query',''))),254);f:=coalesce(p_input->>'filter','all');skip:=greatest(0,least(50000,coalesce((p_input->>'offset')::int,0)));
  if f not in ('all','on','off','pending') then raise exception 'invalid filter' using errcode='22023';end if;
  with roster as (
   select u.email::text as email,coalesce(p.student_name,d.student_name,'') as name,coalesce(p.college,d.college,'') as college,coalesce(p.counselor_name,d.counselor_name,'') as counselor,
   coalesce(p.student_avatar,d.student_avatar,'') as "studentAvatar",coalesce(p.counselor_avatar,d.counselor_avatar,'') as "counselorAvatar",
   case when p.user_id is null then 'pending' when p.enabled then 'on' else 'off' end as state,
   exists(select 1 from public.leave_records r where r.user_id=u.id) as "hasHistory",
   u.created_at
   from auth.users u left join public.leave_profiles p on p.user_id=u.id left join leave_internal.pending_profiles d on d.user_id=u.id
   where u.email is not null and not exists(select 1 from leave_internal.site_admins adm where adm.user_id=u.id)
  ), matches as (select * from roster where (f='all' or f=state) and (q='' or strpos(lower(email),q)>0 or strpos(lower(name),q)>0)),
  batch as (select email,name,college,counselor,"studentAvatar","counselorAvatar",state,"hasHistory" from matches order by created_at desc,email asc limit 31 offset skip)
  select jsonb_build_object('accounts',coalesce((select jsonb_agg(to_jsonb(batch)) from batch),'[]'::jsonb),'counts',jsonb_build_object('on',(select count(*) from roster where state='on'),'pending',(select count(*) from roster where state='pending'),'off',(select count(*) from roster where state='off')),'matched',(select count(*) from matches)) into result;
  return result;
 end if;
 email_input:=lower(btrim(p_input->>'email'));
 if email_input is null or length(email_input)>254 then raise exception 'invalid email' using errcode='22023';end if;
 select u.id into strict target from auth.users u where lower(u.email)=email_input;
 if leave_internal.admin_allowed(target) then raise exception 'admin managed separately' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtext(target::text)::bigint);
 select * into b from public.leave_profiles where user_id=target for update;
 if p_action='toggle' then
  if b.user_id is null or jsonb_typeof(p_input->'enabled') is distinct from 'boolean' then raise exception 'profile required' using errcode='22023';end if;
  update public.leave_profiles set enabled=(p_input->>'enabled')::boolean where user_id=target;
  return jsonb_build_object('ok',true);
 end if;
 if p_action<>'profile' then raise exception 'invalid action' using errcode='22023';end if;
 n:=nullif(btrim(p_input->>'name'),'');c:=nullif(btrim(p_input->>'college'),'');t:=nullif(btrim(p_input->>'counselor'),'');
 sv:=nullif(p_input->>'studentAvatar','');cv:=nullif(p_input->>'counselorAvatar','');
 if length(n)>32 or length(c)>60 or length(t)>32 or sv not in ('male','female') or cv not in ('male','female') then raise exception 'invalid profile' using errcode='22023';end if;
 if n is not null and c is not null and t is not null then
  insert into public.leave_profiles(user_id,student_name,college,counselor_name,student_avatar,counselor_avatar) values(target,n,c,t,sv,cv)
  on conflict(user_id) do update set student_name=excluded.student_name,college=excluded.college,counselor_name=excluded.counselor_name,student_avatar=excluded.student_avatar,counselor_avatar=excluded.counselor_avatar;
  delete from leave_internal.pending_profiles where user_id=target;
 elsif b.user_id is not null then raise exception 'bound profile fields required' using errcode='22023';
 else
  insert into leave_internal.pending_profiles values(target,n,c,t,sv,cv) on conflict(user_id) do update set student_name=excluded.student_name,college=excluded.college,counselor_name=excluded.counselor_name,student_avatar=excluded.student_avatar,counselor_avatar=excluded.counselor_avatar;
 end if;
 return jsonb_build_object('ok',true);
end $$;
create function leave_internal.remove_empty_account(p_actor uuid,p_email text,p_confirmation text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare target uuid; normalized text; profile public.leave_profiles;
begin
 if not leave_internal.admin_allowed(p_actor) then raise exception 'forbidden' using errcode='42501';end if;
 normalized:=lower(btrim(p_email));
 if coalesce(normalized,'')='' or length(normalized)>254 or normalized is distinct from lower(btrim(p_confirmation)) then raise exception 'confirmation mismatch' using errcode='22023';end if;
 select u.id into target from auth.users u where lower(u.email)=normalized;
 if not found then raise exception 'not found' using errcode='P0002';end if;
 if target=p_actor then raise exception 'cannot remove own admin' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtext(target::text)::bigint);
 perform 1 from auth.users u where u.id=target and lower(u.email)=normalized for update;
 if not found then raise exception 'not found' using errcode='P0002';end if;
 if leave_internal.admin_allowed(target) then raise exception 'administrator protected' using errcode='42501';end if;
 select * into profile from public.leave_profiles where user_id=target for update;
 if profile.enabled or profile.is_owner then raise exception 'disable first' using errcode='55000';end if;
 if exists(select 1 from public.leave_records r where r.user_id=target) then raise exception 'history protected' using errcode='23503';end if;
 -- The existing record foreign key is ON DELETE RESTRICT. Nothing here deletes leave records.
 delete from leave_internal.pending_profiles where user_id=target;
 delete from public.leave_profiles where user_id=target;
 delete from auth.users where id=target;
 return true;
end $fn$;
create function public.leave_admin_remove_empty(p_actor uuid,p_email text,p_confirmation text) returns boolean
language sql security invoker set search_path='' as $fn$select leave_internal.remove_empty_account(p_actor,p_email,p_confirmation)$fn$;
revoke execute on function public.leave_admin_remove_empty(uuid,text,text),leave_internal.remove_empty_account(uuid,text,text) from public,anon,authenticated;
grant execute on function public.leave_admin_remove_empty(uuid,text,text),leave_internal.remove_empty_account(uuid,text,text) to service_role;
notify pgrst, 'reload schema';
commit;