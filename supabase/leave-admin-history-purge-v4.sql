begin;
create or replace function leave_internal.list_v4(p_actor uuid,p_input jsonb) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare q text;f text;skip integer;result jsonb;
begin
 if not coalesce(leave_internal.admin_allowed(p_actor),false) then raise exception 'forbidden' using errcode='42501'; end if;
  q:=left(lower(btrim(coalesce(p_input->>'query',''))),254);f:=coalesce(p_input->>'filter','all');skip:=greatest(0,least(50000,coalesce((p_input->>'offset')::int,0)));
  if f not in ('all','on','off','pending') then raise exception 'invalid filter' using errcode='22023';end if;
  with roster as (
   select u.id as user_id,coalesce(p.is_owner,false) as protected,u.email::text as email,coalesce(p.student_name,d.student_name,'') as name,coalesce(p.college,d.college,'') as college,coalesce(p.counselor_name,d.counselor_name,'') as counselor,
   coalesce(p.student_avatar,d.student_avatar,'') as "studentAvatar",coalesce(p.counselor_avatar,d.counselor_avatar,'') as "counselorAvatar",
   case when p.user_id is null then 'pending' when p.enabled then 'on' else 'off' end as state,
   exists(select 1 from public.leave_records r where r.user_id=u.id) as "hasHistory",
   u.created_at
   from auth.users u left join public.leave_profiles p on p.user_id=u.id left join leave_internal.pending_profiles d on d.user_id=u.id
   where u.email is not null and not exists(select 1 from leave_internal.site_admins adm where adm.user_id=u.id)
  ), matches as (select * from roster where (f='all' or f=state) and (q='' or strpos(lower(email),q)>0 or strpos(lower(name),q)>0)),
  batch as (select user_id,protected,email,name,college,counselor,"studentAvatar","counselorAvatar",state,"hasHistory" from matches order by created_at desc,email asc limit 31 offset skip)
  select jsonb_build_object('accounts',coalesce((select jsonb_agg(to_jsonb(batch)) from batch),'[]'::jsonb),'counts',jsonb_build_object('on',(select count(*) from roster where state='on'),'pending',(select count(*) from roster where state='pending'),'off',(select count(*) from roster where state='off')),'matched',(select count(*) from matches)) into result;
 return result;
end
$f$;
create or replace function public.leave_admin_list_v4(p_actor uuid,p_input jsonb) returns jsonb
language sql security invoker set search_path='' as $w$ select leave_internal.list_v4(p_actor,p_input) $w$;
revoke all on function leave_internal.list_v4(uuid,jsonb) from public, anon, authenticated;
grant execute on function leave_internal.list_v4(uuid,jsonb) to service_role;
revoke all on function public.leave_admin_list_v4(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.leave_admin_list_v4(uuid,jsonb) to service_role;
create or replace function leave_internal.history_v4(p_actor uuid,p_target uuid,p_offset integer) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare result jsonb;
begin
 if not coalesce(leave_internal.admin_allowed(p_actor),false) then raise exception 'forbidden' using errcode='42501'; end if;
 if p_offset is null or p_offset<0 or p_offset>99999999 then raise exception 'invalid offset' using errcode='22023'; end if;
 if not exists(select 1 from auth.users where id=p_target) or leave_internal.admin_allowed(p_target) then raise exception 'not found' using errcode='P0002'; end if;
 with slice as (select r.id,r.created_at, left(r.snapshot->>'kind',64) as leave_type,left(r.snapshot->>'start',64) as start_at,left(r.snapshot->>'end',64) as end_at
 from public.leave_records r where r.user_id=p_target order by r.created_at desc,r.id desc limit 21 offset p_offset),
 page as (select * from slice order by created_at desc,id desc limit 20)
 select jsonb_build_object('records',coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at desc,p.id desc) from page p),'[]'::jsonb),'has_more',(select count(*)>20 from slice)) into result;
 return result;
end
$f$;
create or replace function public.leave_admin_history_v4(p_actor uuid,p_target uuid,p_offset integer) returns jsonb
language sql security invoker set search_path='' as $w$ select leave_internal.history_v4(p_actor,p_target,p_offset) $w$;
revoke all on function leave_internal.history_v4(uuid,uuid,integer) from public, anon, authenticated;
grant execute on function leave_internal.history_v4(uuid,uuid,integer) to service_role;
revoke all on function public.leave_admin_history_v4(uuid,uuid,integer) from public, anon, authenticated;
grant execute on function public.leave_admin_history_v4(uuid,uuid,integer) to service_role;
create or replace function leave_internal.purge_v4(p_actor uuid,p_target uuid,p_email text,p_confirmation text) returns boolean
language plpgsql security definer set search_path='' as $f$
declare normalized text:=lower(btrim(p_email)); profile public.leave_profiles;
begin
 if not coalesce(leave_internal.admin_allowed(p_actor),false) then raise exception 'forbidden' using errcode='42501'; end if;
 if p_target is null or p_target=p_actor then raise exception 'protected' using errcode='42501'; end if;
 if coalesce(normalized,'')='' or length(normalized)>254 or normalized is distinct from lower(btrim(p_confirmation)) then raise exception 'confirmation mismatch' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtext(p_target::text)::bigint);
 perform 1 from auth.users where id=p_target and lower(email)=normalized for update;
 if not found then raise exception 'not found' using errcode='P0002'; end if;
 if leave_internal.admin_allowed(p_target) then raise exception 'protected' using errcode='42501';end if;
 select * into profile from public.leave_profiles where user_id=p_target for update;
 if profile.is_owner then raise exception 'protected' using errcode='42501'; end if;
 if profile.enabled then raise exception 'disable first' using errcode='55000'; end if;
 delete from public.leave_records where user_id=p_target;
 delete from leave_internal.pending_profiles where user_id=p_target;
 delete from public.leave_profiles where user_id=p_target;
 delete from auth.users where id=p_target;
 return true;
end
$f$;
create or replace function public.leave_admin_purge_v4(p_actor uuid,p_target uuid,p_email text,p_confirmation text) returns boolean
language sql security invoker set search_path='' as $w$ select leave_internal.purge_v4(p_actor,p_target,p_email,p_confirmation) $w$;
revoke all on function leave_internal.purge_v4(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function leave_internal.purge_v4(uuid,uuid,text,text) to service_role;
revoke all on function public.leave_admin_purge_v4(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function public.leave_admin_purge_v4(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
