# Database migrations

Place ordered, timestamped PostgreSQL migration files in this directory, for example:

```text
YYYYMMDDHHMMSS_short_description.sql
```

`20261212000100_auth_rbac.sql` creates the initial `profiles`, `roles`, `permissions`, and `role_permissions` tables, applies least-privilege grants and RLS policies, and provisions new Auth users as Employees by default.

`20261213000100_inventory_service.sql` adds suppliers, parts, Admin-only part costs, stock movement history, service records, service part lines, inventory/service permissions, RLS policies, and transactional RPCs for stock and service operations. Apply it after the auth/RBAC migration. It inserts no business records.

`20261213000200_customers_vehicles.sql` adds customer and vehicle directories, operational RBAC permissions, nullable links from existing service records, careful legacy backfills, job-card/source identifiers, and document metadata for a future PDF import flow. Apply it after the inventory/service migration through the Supabase SQL Editor or reviewed migration workflow. It does not upload or parse PDFs and inserts no sample business records. See `docs/customers-and-vehicles.md` for the apply steps and API details.

Keep project credentials in environment variables; never add credentials to migration files.
