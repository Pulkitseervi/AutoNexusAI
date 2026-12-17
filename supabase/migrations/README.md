# Database migrations

Place ordered, timestamped PostgreSQL migration files in this directory, for example:

```text
YYYYMMDDHHMMSS_short_description.sql
```

`20261212000100_auth_rbac.sql` creates the initial `profiles`, `roles`, `permissions`, and `role_permissions` tables, applies least-privilege grants and RLS policies, and provisions new Auth users as Employees by default.

`20261213000100_inventory_service.sql` adds suppliers, parts, Admin-only part costs, stock movement history, service records, service part lines, inventory/service permissions, RLS policies, and transactional RPCs for stock and service operations. Apply it after the auth/RBAC migration. It inserts no business records.

`20261213000200_customers_vehicles.sql` adds customer and vehicle directories, operational RBAC permissions, nullable links from existing service records, careful legacy backfills, job-card/source identifiers, and document metadata for a future PDF import flow. Apply it after the inventory/service migration through the Supabase SQL Editor or reviewed migration workflow. It does not upload or parse PDFs and inserts no sample business records. See `docs/customers-and-vehicles.md` for the apply steps and API details.

`20261214000100_financial_foundation.sql` adds financial records, GST and tax structure, private upload documents, extraction review drafts, audit history, costing, payment, and inventory subledger tables. It applies least-privilege grants and RLS policies.

`20261214000200_financial_workflows.sql` adds validated upload intake, processing job RPCs, document review, draft and submit workflows, costing, payments, reports, document downloads, and append-only financial safeguards.

`20261215000100_financial_duplicate_submission_guard.sql` blocks submission of a second transaction with the same kind, business date, and invoice reference.

`20261215000200_financial_document_worker_status.sql` adds a worker-only heartbeat and a permission-checked status RPC so the scanner can distinguish an offline worker from an unavailable AI provider.

`20261215000300_financial_processing_retry.sql` adds an audited retry for terminally failed processing jobs and ensures retries remain limited to the document owner or an Admin.

`20261215000400_financial_report_payment_join.sql` fixes the Admin report's payment-allocation join so transaction IDs are unambiguous.

`20261215000500_financial_revision_cost_completion.sql` permits the submission workflow to update only the calculated cost-completeness field after a revision is submitted.

`20261215000600_financial_revision_cost_completion_guard.sql` scopes the revision-status immutability check to revision rows, avoiding invalid field access on other guarded tables.

Keep project credentials in environment variables; never add credentials to migration files.
