# Authentication and authorization setup

## Request and session flow

1. A user signs in on `/login` through Supabase Auth email/password. There is no public sign-up route.
2. Supabase JS persists and refreshes the browser session.
3. Protected React routes require a signed-in session. This is a navigation guard only; it is not the security boundary.
4. The frontend sends the access token as `Authorization: Bearer <token>` to Express.
5. Express verifies the token with `supabase.auth.getUser(token)`, then loads the user's profile and effective permissions from PostgreSQL.
6. Protected API routes use `requireAuth` and `requirePermission("permission.key")`. Database calls use a request-scoped Supabase client with the same user token, so RLS sees the authenticated user's identity.

The role authority is `public.profiles` joined to `public.roles`, not user-editable Auth metadata or a role value sent by the browser. Permission changes therefore take effect from the database on the next API request.

## Roles, permissions, and RLS

- `auth.users` is managed by Supabase Auth; AutoNexus does not store passwords.
- `public.profiles` maps an Auth user to an application role and active status.
- `public.roles` contains the fixed `admin` and `employee` roles.
- `public.permissions` holds permission keys and the immutable-in-app `admin_only` flag.
- `public.role_permissions` maps permissions to roles. Admin receives the seeded permission set. Employee receives service-record read/create/update plus inventory part/supplier/stock read and stock movement permissions.

The auth, inventory, and service tables have RLS enabled. Anonymous access is revoked. Employees can read their own profile and role mapping, but they have no profile update policy, so they cannot change their own role. Only an authenticated user with `employees.manage` can update profiles. Only an Admin with `permissions.manage` can change Employee permission assignments. A database trigger rejects any attempt to assign an `admin_only` permission to the Employee role, even if the write is attempted outside the app's permission middleware.

The `private.has_permission()` database helper is used by RLS policies and reads the current role's mapping from PostgreSQL. It is `SECURITY DEFINER` with an empty `search_path`, is not in an exposed API schema, and can only be executed by authenticated users.

The inventory migration stores purchase costs in `public.part_costs`, a separate table protected by Admin-only RLS. The inventory valuation RPC and route require an Admin-only permission. There are no revenue, expense, or profit tables or APIs yet. The permission catalog reserves Admin-only keys for those areas. Future financial data must be stored separately from Employee-visible service data and protected with both `requirePermission(...)` and RLS policies using `private.has_permission(...)`. The UI must never be the only control.

Express reserves `/api/financial` behind authentication and the Admin-only `financial.profit.read` permission before any future route modules are mounted. No financial endpoint is mounted in this foundation.

## Supabase project configuration

1. Create a Supabase project and apply `supabase/migrations/20261212000100_auth_rbac.sql` in the SQL Editor before creating Auth users. Then apply `supabase/migrations/20261213000100_inventory_service.sql`. The migrations create roles, permissions, inventory/service tables, secure stock/service functions, and RLS rules.
2. In **Authentication → Settings**, turn off **Allow new users to sign up**. Keep anonymous sign-ins off. Auth invitations from a trusted project administrator remain the account-provisioning path.
3. In **Authentication → URL Configuration**, set the local Site URL to `http://127.0.0.1:5173` and allow that URL as a redirect. Keep email confirmation enabled for invitations.
4. Copy `.env.example` to `.env` and set the same project URL and publishable key in both `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_URL` / `SUPABASE_PUBLISHABLE_KEY`.
5. Never put a Supabase secret key or legacy `service_role` key in Vite variables, browser code, or source control. The current foundation does not require an elevated key.

The publishable key is designed for browser use; the user JWT and RLS policies determine the data access. The API uses that same publishable key with the signed-in user's token for ordinary database requests.

## Secure first Admin setup

The Auth trigger creates every new profile as Employee and ignores role-like user metadata. This is the safe default. To create the first Admin without a public Admin registration flow:

1. With public signups disabled, use the Supabase Dashboard's **Authentication → Users → Add user → Send invitation** action for the intended Admin email.
2. Copy that Auth user's UUID from the Users page.
3. In the Supabase SQL Editor, run the block below after replacing `null` with that UUID. It only promotes an existing Employee profile, refuses to run if an Admin already exists, and stores no password or other credential.

```sql
do $bootstrap$
declare
  target_user_id uuid := null; -- Replace null with the invited Auth user's UUID.
  admin_role_id bigint;
  employee_role_id bigint;
  changed_rows integer;
begin
  if target_user_id is null then
    raise exception 'Set target_user_id to the invited Auth user UUID.';
  end if;

  if exists (
    select 1
    from public.profiles as profile
    join public.roles as role on role.role_id = profile.role_id
    where role.role_key = 'admin' and profile.is_active
  ) then
    raise exception 'An active Admin is already configured.';
  end if;

  select role_id into admin_role_id
  from public.roles where role_key = 'admin';

  select role_id into employee_role_id
  from public.roles where role_key = 'employee';

  update public.profiles
  set role_id = admin_role_id, updated_at = now()
  where user_id = target_user_id and role_id = employee_role_id;

  get diagnostics changed_rows = row_count;
  if changed_rows <> 1 then
    raise exception 'The UUID must identify one existing Employee profile.';
  end if;
end;
$bootstrap$;
```

Run this only from the trusted Supabase SQL Editor as the project owner. Do not add an Admin signup form or accept a role from a public request. Later employee invitations/account-management endpoints are not part of this foundation; if added, they must be server-side Admin API operations with any required elevated credential kept only in a protected backend secret store.
