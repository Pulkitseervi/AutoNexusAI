begin;

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated;

create table public.roles (
  role_id bigint generated always as identity primary key,
  role_key text not null unique check (role_key in ('admin', 'employee')),
  role_name text not null,
  created_at timestamptz not null default now()
);

insert into public.roles (role_key, role_name)
values ('admin', 'Admin'), ('employee', 'Employee');

create table public.permissions (
  permission_id bigint generated always as identity primary key,
  permission_key text not null unique,
  description text not null,
  admin_only boolean not null default false,
  created_at timestamptz not null default now()
);

insert into public.permissions (permission_key, description, admin_only)
values
  ('service_records.read', 'Read service records', false),
  ('service_records.create', 'Create service records', false),
  ('service_records.update', 'Update service records', false),
  ('service_records.delete', 'Delete service records', false),
  ('financial.revenue.read', 'Read revenue information', true),
  ('financial.expenses.read', 'Read expense information', true),
  ('financial.profit.read', 'Read profit information', true),
  ('employees.manage', 'Manage employee accounts', true),
  ('permissions.manage', 'Manage employee permissions', true),
  ('settings.manage', 'Manage administrative settings', true);

create table public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role_id bigint not null references public.roles (role_id),
  display_name text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.role_permissions (
  role_id bigint not null references public.roles (role_id) on delete cascade,
  permission_id bigint not null references public.permissions (permission_id) on delete cascade,
  assigned_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (role_id, permission_id)
);

insert into public.role_permissions (role_id, permission_id)
select roles.role_id, permissions.permission_id
from public.roles
cross join public.permissions
where roles.role_key = 'admin';

insert into public.role_permissions (role_id, permission_id)
select roles.role_id, permissions.permission_id
from public.roles
join public.permissions
  on permissions.permission_key in (
    'service_records.read',
    'service_records.create',
    'service_records.update'
  )
where roles.role_key = 'employee';

create or replace function private.current_role_id()
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select profile.role_id
  from public.profiles as profile
  where profile.user_id = (select auth.uid())
    and profile.is_active
  limit 1;
$function$;

create or replace function private.has_permission(requested_permission text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from public.profiles as profile
    join public.role_permissions as role_permission
      on role_permission.role_id = profile.role_id
    join public.permissions as permission
      on permission.permission_id = role_permission.permission_id
    where profile.user_id = (select auth.uid())
      and profile.is_active
      and permission.permission_key = requested_permission
  );
$function$;

create or replace function private.create_employee_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.profiles (user_id, role_id, display_name)
  values (
    new.id,
    (select role_id from public.roles where role_key = 'employee'),
    nullif(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '')
  )
  on conflict (user_id) do nothing;

  return new;
end;
$function$;

create or replace function private.prevent_employee_admin_permission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_role_key text;
  target_permission_admin_only boolean;
begin
  select role.role_key, permission.admin_only
    into target_role_key, target_permission_admin_only
  from public.roles as role
  join public.permissions as permission
    on permission.permission_id = new.permission_id
  where role.role_id = new.role_id;

  if target_role_key is null or target_permission_admin_only is null then
    raise exception 'Unknown role or permission assignment.';
  end if;

  if target_role_key = 'employee' and target_permission_admin_only then
    raise exception 'Admin-only permissions cannot be assigned to Employees.';
  end if;

  return new;
end;
$function$;

create or replace function private.prevent_self_role_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.user_id = (select auth.uid()) and new.role_id is distinct from old.role_id then
    raise exception 'Users cannot change their own application role.';
  end if;

  return new;
end;
$function$;

create trigger auth_user_profile_after_insert
after insert on auth.users
for each row execute function private.create_employee_profile();

create trigger role_permissions_restrict_admin_only
before insert or update of role_id, permission_id on public.role_permissions
for each row execute function private.prevent_employee_admin_permission();

create trigger profiles_prevent_self_role_change
before update of role_id on public.profiles
for each row execute function private.prevent_self_role_change();

alter table public.roles enable row level security;
alter table public.profiles enable row level security;
alter table public.permissions enable row level security;
alter table public.role_permissions enable row level security;

revoke all on table public.roles from anon, authenticated;
revoke all on table public.profiles from anon, authenticated;
revoke all on table public.permissions from anon, authenticated;
revoke all on table public.role_permissions from anon, authenticated;

grant select on table public.roles, public.permissions to authenticated;
grant select, update on table public.profiles to authenticated;
grant select, insert, delete on table public.role_permissions to authenticated;

revoke all on function private.current_role_id() from public;
revoke all on function private.has_permission(text) from public;
revoke all on function private.create_employee_profile() from public;
revoke all on function private.prevent_employee_admin_permission() from public;
revoke all on function private.prevent_self_role_change() from public;

grant execute on function private.current_role_id() to authenticated;
grant execute on function private.has_permission(text) to authenticated;

create policy roles_read_authenticated
on public.roles for select to authenticated
using (true);

create policy permissions_read_authenticated
on public.permissions for select to authenticated
using (true);

create policy profiles_read_self_or_admin
on public.profiles for select to authenticated
using (
  user_id = (select auth.uid())
  or (select private.has_permission('employees.manage'))
);

create policy profiles_update_admin
on public.profiles for update to authenticated
using ((select private.has_permission('employees.manage')))
with check ((select private.has_permission('employees.manage')));

create policy role_permissions_read_own_or_admin
on public.role_permissions for select to authenticated
using (
  role_id = (select private.current_role_id())
  or (select private.has_permission('permissions.manage'))
);

create policy role_permissions_insert_employee_permissions
on public.role_permissions for insert to authenticated
with check (
  (select private.has_permission('permissions.manage'))
  and role_id = (
    select role_id from public.roles where role_key = 'employee'
  )
);

create policy role_permissions_delete_employee_permissions
on public.role_permissions for delete to authenticated
using (
  (select private.has_permission('permissions.manage'))
  and role_id = (
    select role_id from public.roles where role_key = 'employee'
  )
);

commit;
