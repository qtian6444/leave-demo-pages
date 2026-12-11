begin;
alter table public.leave_profiles add column student_avatar text check(student_avatar in ('male','female')),add column counselor_avatar text check(counselor_avatar in ('male','female'));
create table leave_internal.pending_profiles(user_id uuid primary key references auth.users(id) on delete cascade, student_name text, college text,counselor_name text,student_avatar text,counselor_avatar text);
alter table leave_internal.pending_profiles enable row level security;
revoke all on leave_internal.pending_profiles from public,anon,authenticated;
create function leave_internal.manage_roster(p_actor uuid,p_action text,p_input jsonb) returns jsonb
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
   u.created_at
   from auth.users u left join public.leave_profiles p on p.user_id=u.id left join leave_internal.pending_profiles d on d.user_id=u.id
   where u.email is not null and not exists(select 1 from leave_internal.site_admins adm where adm.user_id=u.id)
  ), matches as (select * from roster where (f='all' or f=state) and (q='' or strpos(lower(email),q)>0 or strpos(lower(name),q)>0)),
  batch as (select email,name,college,counselor,"studentAvatar","counselorAvatar",state from matches order by created_at desc,email asc limit 31 offset skip)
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
create function public.leave_admin_roster(p_actor uuid,p_action text,p_input jsonb) returns jsonb language sql security invoker set search_path='' as $$select leave_internal.manage_roster(p_actor,p_action,p_input)$$;
revoke execute on function public.leave_admin_roster(uuid,text,jsonb),leave_internal.manage_roster(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.leave_admin_roster(uuid,text,jsonb),leave_internal.manage_roster(uuid,text,jsonb) to service_role;
create or replace function leave_internal.create_record(p_request_id uuid, p_snapshot jsonb)
returns public.leave_records language plpgsql security definer set search_path = '' as $$
declare
  u uuid := auth.uid(); p public.leave_profiles; r public.leave_records; s jsonb; k text;
begin
  if u is null then raise exception 'login required' using errcode='42501'; end if;
  -- Serializes account disable/rebind with creation, including old but valid JWTs.
  select * into p from public.leave_profiles where user_id=u for update;
  if not found or not p.enabled then raise exception 'account disabled' using errcode='42501'; end if;
  if p_request_id is null then raise exception 'request id required' using errcode='22023'; end if;
  select * into r from public.leave_records where user_id=u and request_id=p_request_id;
  if found then return r; end if;
  if jsonb_typeof(p_snapshot) is distinct from 'object' or octet_length(p_snapshot::text)>32768 then
    raise exception 'invalid snapshot' using errcode='22023'; end if;
  s := '{}'::jsonb;
  foreach k in array array['kind','start','end','course','reason','origin','campus','destination','address','contact','phone','overnight','transport','studentAvatar','approverAvatar','approvalOpinion'] loop
    if p_snapshot ? k and (jsonb_typeof(p_snapshot->k)<>'string' or length(p_snapshot->>k)>4096) then
      raise exception 'invalid text field' using errcode='22023'; end if;
    s:=s||jsonb_build_object(k,coalesce(p_snapshot->>k,''));
  end loop;
  if coalesce(s->>'campus','') not in ('是','否') or coalesce(s->>'studentAvatar','') not in ('male','female') or
     coalesce(s->>'approverAvatar','') not in ('male','female') or nullif(s->>'kind','') is null or
     nullif(s->>'start','') is null or nullif(s->>'end','') is null or
     jsonb_typeof(p_snapshot->'showOpinion') is distinct from 'boolean' then
     raise exception 'invalid record fields' using errcode='22023'; end if;
  if p.is_owner then
    foreach k in array array['name','college','approverName'] loop
      if jsonb_typeof(p_snapshot->k) is distinct from 'string' or length(btrim(p_snapshot->>k)) not between 1 and (case when k='college' then 60 else 32 end) then
        raise exception 'invalid owner profile' using errcode='22023'; end if;
      s:=s||jsonb_build_object(k,btrim(p_snapshot->>k));
    end loop;
  else
    s:=s||jsonb_build_object('name',p.student_name,'college',p.college,'approverName',p.counselor_name,'studentAvatar',coalesce(p.student_avatar,s->>'studentAvatar'),'approverAvatar',coalesce(p.counselor_avatar,s->>'approverAvatar'));
  end if;
  s:=s||jsonb_build_object('showOpinion',p_snapshot->'showOpinion','schemaVersion',1);
  insert into public.leave_records(user_id,request_id,snapshot) values (u,p_request_id,s) returning * into r;
  return r;
end;
$$;
notify pgrst, 'reload schema';
commit;