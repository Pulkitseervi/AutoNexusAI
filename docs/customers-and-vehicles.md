# Customers and vehicles

## Apply the migration

Apply the migrations in this order using the Supabase SQL Editor (or the normal
reviewed migration workflow):

1. `supabase/migrations/20261212000100_auth_rbac.sql`
2. `supabase/migrations/20261213000100_inventory_service.sql`
3. `supabase/migrations/20261213000200_customers_vehicles.sql`

Open the third file, copy its complete SQL into a new Supabase SQL Editor query,
review the target project, and run it. The application does not apply the
migration at startup. It inserts no sample customers, vehicles, parts, or
services. Existing service records are retained.

## Data model and legacy links

- `customers` assigns each customer an internal UUID, stores contact details,
  and has optional source-system identifiers.
- `vehicles` belongs to one customer and stores registration, manufacturer,
  model, year, chassis/engine numbers, category, registration date, and optional
  source-system identifiers. Manufacturer, model, and category are free text;
  no vehicle catalogue is assumed.
- `service_records.customer_id` and `service_records.vehicle_id` are nullable
  foreign keys. Existing customer/vehicle snapshot columns remain in place so
  older service clients continue to work.
- `job_card_reference`, `source_system`, and `source_reference` on service
  records preserve identifiers needed by a later importer. Backfill links a
  customer only when a normalized mobile/name pair occurs on one legacy
  service record. Repeated pairs may represent different people, so they remain
  unlinked for manual review. A vehicle is linked only when its registration
  resolves to one customer. Ambiguous or missing identifiers stay unlinked.
- Registration matching ignores case, whitespace, and hyphens while retaining
  the entered registration format for display. Conflicting manufacturer, model,
  and model-year snapshots are left null independently and recorded in
  `vehicles.backfill_conflicts`; the vehicle profile and edit form surface
  fields that need manual verification.
- `service_record_documents` stores private PDF object metadata and parser
  state for a future import flow. This migration does not upload files, create a
  Storage bucket, or parse PDFs; a later secure upload/parser API and Storage
  policies are required before using it.

Unique indexes prevent duplicate registrations after case, whitespace, and
hyphen normalization, and duplicate non-empty chassis numbers. Source-system/
reference pairs are unique when provided. Existing service/customer/vehicle
links are retained when service snapshots are edited, preserving the customer
associated with the service at the time. Changing a vehicle's current owner
does not rewrite historical service links, and its vehicle profile continues
to show all service records linked to that vehicle. New service records can
link to a unique customer and that customer's vehicle by registration. Saving a
customer only attaches a legacy service when its matching name/mobile pair
occurs once; saving a vehicle attaches matching unlinked records for its
current owner.

## Permissions and RLS

The migration adds `customers.read`, `customers.manage`, `vehicles.read`, and
`vehicles.manage` as operational permissions for Admin and Employee. Database
functions check manage permissions, Express routes check permissions, and RLS
protects customer, vehicle, and document metadata. These endpoints return no
purchase-cost, valuation, revenue, expense, or profit fields.

## API endpoints

All routes require a Supabase bearer token.

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/customers?search=&limit=&offset=` | `customers.read` | Search/list customers by name or mobile number |
| `POST /api/customers` | `customers.manage` | Create a customer |
| `GET /api/customers/:customerId` | `customers.read`, `service_records.read` | Customer profile, vehicles, and complete linked service history |
| `PATCH /api/customers/:customerId` | `customers.manage` | Update customer details |
| `GET /api/vehicles?search=&customerId=&limit=&offset=` | `vehicles.read` | Search/list vehicles, optionally by customer |
| `POST /api/vehicles` | `vehicles.manage`, `vehicles.read`, `customers.read` | Register a vehicle |
| `GET /api/vehicles/:vehicleId` | `vehicles.read`, `service_records.read` | Vehicle, owner, and complete linked service history |
| `PATCH /api/vehicles/:vehicleId` | `vehicles.manage`, `vehicles.read`, `customers.read` | Update vehicle details |

Customer and vehicle detail histories include service status, dates, job-card
reference when present, description, and spare parts when recorded. Only
authenticated users with the relevant operational permissions can access them.
