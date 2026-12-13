# Inventory and service API

## Apply the database migrations

Apply `supabase/migrations/20261212000100_auth_rbac.sql` first, then apply
`supabase/migrations/20261213000100_inventory_service.sql` in the Supabase SQL
Editor or through the project's normal migration workflow. These files are
migrations only; the application does not apply SQL to a Supabase project at
startup. No business records are seeded.

The second migration adds Employees' inventory read and stock movement
permissions. Admin receives the full inventory permission set. Employees can
read part and supplier details, view movement history, and record permitted
movements. Purchase costs and valuation are in an Admin-only table/function.

## Data model and stock integrity

- `suppliers` stores supplier contact details.
- `parts` stores the SKU, category, compatible vehicle models, supplier, selling
  price, available quantity, and minimum stock level.
- `part_costs` stores purchase prices separately under Admin-only RLS.
- `stock_movements` is an append-only signed-quantity ledger with reason, actor,
  timestamp, optional service link, and idempotency key.
- `service_records` stores customer, vehicle, service details, and workflow
  status. `service_parts` associates each service with part quantities.
- Private idempotency tables prevent retried stock and service operations from
  running twice.

Stock-changing operations run in PostgreSQL functions and a single database
transaction. The functions check the signed balance before decrementing stock,
lock/update part rows atomically, and write the corresponding movement in the
same transaction. Only those functions can write service status, service parts,
stock quantities, or movement history through the app's database role.

Initial stock can be entered once, before any other movement. Receipts and
returns increase stock; damage and separate sales decrease it. Corrections
require Admin permission. Service records start as drafts, so selecting parts
does not reserve or deduct stock until confirmation. Editing a confirmed service
applies only the quantity difference and records any use or restoration. A
confirmed service cancellation restores its current part quantities and records
the reason.

Every write request must supply a UUID `operationKey`. A client retry must reuse
the same key and payload. Reusing a key for a different operation is rejected.

## Express endpoints

All endpoints below require a Supabase bearer token; the route's permission is
checked by Express and repeated inside security-definer database functions.

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/inventory/parts` | `inventory.parts.read` | List active parts; optional `search` and `category` filters |
| `POST /api/inventory/parts` | `inventory.parts.manage` | Create a part and its Admin-only purchase cost |
| `PATCH /api/inventory/parts/:partId` | `inventory.parts.manage` | Update part details and purchase cost |
| `GET /api/inventory/suppliers` | `inventory.suppliers.read` | List active suppliers |
| `POST /api/inventory/suppliers` | `inventory.suppliers.manage` | Create a supplier |
| `PATCH /api/inventory/suppliers/:supplierId` | `inventory.suppliers.manage` | Update supplier details |
| `GET /api/inventory/stock-movements` | `inventory.stock.read` | Read movement history; optional `partId`, `movementType`, `limit` |
| `POST /api/inventory/stock-movements` | `inventory.stock.move` | Record initial stock, receipt, sale, damage, return, or correction |
| `GET /api/inventory/valuation` | `inventory.valuation.read` | Return Admin-only purchase costs and stock valuation |
| `GET /api/services` | `service_records.read` | List recent services with their selected parts |
| `POST /api/services` | `service_records.create` | Create a draft service with part lines |
| `PATCH /api/services/:serviceId` | `service_records.update` | Edit service details and part quantities |
| `POST /api/services/:serviceId/confirm` | `service_records.update` | Confirm service and deduct parts atomically |
| `POST /api/services/:serviceId/cancel` | `service_records.update` | Cancel service and restore stock if it was confirmed |
| `GET /api/analytics/dashboard` | `service_records.read`, `inventory.parts.read`, `inventory.stock.read`, `customers.read`, `vehicles.read` | Read role-scoped operational dashboard analytics |

Stock movement request fields are `partId`, `movementType`, `reason`, and
`operationKey`. For `initial_stock`, `received`, `returned`, `damaged`, and
`separate_sale`, pass a positive `quantity`; the server applies the direction
defined by the movement type. Admin corrections use a signed `quantityChange`.
Employees cannot make corrections.

Service create and edit bodies include `operationKey`, customer and vehicle
fields, `serviceDescription`, and `parts` as `{ partId, quantity }` entries.
Confirm requests include `operationKey`; cancel requests include `operationKey`
and a required `reason`.

The responsive inventory, service, and dashboard interfaces use the endpoints
above. Financial sales/profit reporting, supplier deletion, and service deletion
are not provided. Customer and vehicle directories are documented in
`docs/customers-and-vehicles.md`.
