begin;
create table leave_internal.site_admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table leave_internal.site_admins enable row level security;
revoke all on leave_internal.site_admins from public, anon, authenticated;

create function leave_internal.admin_allowed(p_actor uuid)
returns boolean language sql security definer stable set search_path='' as $$
 select exists(select 1 from leave_internal.site_admins a where a.user_id=p_actor)
$$;
create function leave_internal.admin_lookup(p_actor uuid,p_email text)
returns table(email text,student_name text,college text,counselor_name text,enabled boolean)
language plpgsql security definer set search_path='' as $$
begin
 if not leave_internal.admin_allowed(p_actor) then raise exception 'forbidden' using errcode='42501'; end if;
 return query select u.email::text,p.student_name,p.college,p.counselor_name,p.enabled
   from auth.users u left join public.leave_profiles p on p.user_id=u.id
   where lower(u.email)=lower(p_email);
end $$;
create function leave_internal.admin_bind(p_actor uuid,p_email text,p_student_name text,p_college text,p_counselor_name text,p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
 if not leave_internal.admin_allowed(p_actor) then raise exception 'forbidden' using errcode='42501'; end if;
 if coalesce(length(btrim(p_student_name)),0) not between 1 and 32
  or coalesce(length(btrim(p_college)),0) not between 1 and 60
  or coalesce(length(btrim(p_counselor_name)),0) not between 1 and 32
  or p_enabled is null then raise exception 'invalid profile' using errcode='22023'; end if;
 select u.id into strict target from auth.users u where lower(u.email)=lower(p_email);
 insert into public.leave_profiles(user_id,student_name,college,counselor_name,enabled,is_owner)
 values(target,btrim(p_student_name),btrim(p_college),btrim(p_counselor_name),p_enabled,false)
 on conflict (user_id) do update set student_name=excluded.student_name,college=excluded.college,
 counselor_name=excluded.counselor_name,enabled=excluded.enabled;
 return true;
end $$;

-- Public wrappers are invoker-only and executable exclusively by the service role.
create function public.leave_admin_allowed(p_actor uuid) returns boolean
language sql security invoker stable set search_path='' as $$
 select leave_internal.admin_allowed(p_actor)
$$;
create function public.leave_admin_lookup(p_actor uuid,p_email text)
returns table(email text,student_name text,college text,counselor_name text,enabled boolean)
language sql security invoker set search_path='' as $$
 select * from leave_internal.admin_lookup(p_actor,p_email)
$$;
create function public.leave_admin_bind(p_actor uuid,p_email text,p_student_name text,p_college text,p_counselor_name text,p_enabled boolean) returns boolean
language sql security invoker set search_path='' as $$
 select leave_internal.admin_bind(p_actor,p_email,p_student_name,p_college,p_counselor_name,p_enabled)
$$;
grant usage on schema leave_internal to service_role;
revoke execute on function leave_internal.admin_allowed(uuid),leave_internal.admin_lookup(uuid,text),
 leave_internal.admin_bind(uuid,text,text,text,text,boolean),
 public.leave_admin_allowed(uuid),public.leave_admin_lookup(uuid,text),
 public.leave_admin_bind(uuid,text,text,text,text,boolean) from public,anon,authenticated;
grant execute on function leave_internal.admin_allowed(uuid),leave_internal.admin_lookup(uuid,text),
 leave_internal.admin_bind(uuid,text,text,text,text,boolean),
 public.leave_admin_allowed(uuid),public.leave_admin_lookup(uuid,text),
 public.leave_admin_bind(uuid,text,text,text,text,boolean) to service_role;
commit;
