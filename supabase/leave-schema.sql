-- Apply ONCE in the dedicated leave-demo Supabase project, as dashboard administrator.
-- Not a migration of any local anonymous data. No existing objects are replaced.
begin;
create schema leave_internal;
revoke all on schema leave_internal from public, anon, authenticated;
create table public.leave_profiles (
  user_id uuid primary key references auth.users(id) on delete restrict,
  enabled boolean not null default false,
  is_owner boolean not null default false,
  student_name text not null check(length(btrim(student_name)) between 1 and 32),
  college text not null check(length(btrim(college)) between 1 and 60),
  counselor_name text not null check(length(btrim(counselor_name)) between 1 and 32)
);
create unique index leave_single_owner on public.leave_profiles(is_owner) where is_owner;
create table public.leave_records (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.leave_profiles(user_id) on delete restrict,
  request_id uuid not null,
  created_at timestamptz not null default now(),
  snapshot jsonb not null,
  unique(user_id,request_id)
);
alter table public.leave_profiles enable row level security;
alter table public.leave_records enable row level security;
revoke all on table public.leave_profiles, public.leave_records from public, anon, authenticated;
revoke all on sequence public.leave_records_id_seq from public, anon, authenticated;
grant select on public.leave_profiles, public.leave_records to authenticated;
create policy leave_read_profile on public.leave_profiles for select to authenticated using (user_id=(select auth.uid()));
create policy leave_read_history on public.leave_records for select to authenticated using (user_id=(select auth.uid()));
create function leave_internal.create_record(p_request_id uuid, p_snapshot jsonb)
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
    s:=s||jsonb_build_object('name',p.student_name,'college',p.college,'approverName',p.counselor_name);
  end if;
  s:=s||jsonb_build_object('showOpinion',p_snapshot->'showOpinion','schemaVersion',1);
  insert into public.leave_records(user_id,request_id,snapshot) values (u,p_request_id,s) returning * into r;
  return r;
end;
$$;
revoke all on function leave_internal.create_record(uuid,jsonb) from public, anon, authenticated;
grant usage on schema leave_internal to authenticated;
grant execute on function leave_internal.create_record(uuid,jsonb) to authenticated;
create function public.create_leave_record(p_request_id uuid,p_snapshot jsonb)
returns public.leave_records language sql security invoker set search_path='' as $$
  select * from leave_internal.create_record(p_request_id,p_snapshot);
$$;
revoke all on function public.create_leave_record(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.create_leave_record(uuid,jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
