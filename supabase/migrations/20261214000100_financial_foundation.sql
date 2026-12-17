begin;

-- Financial permissions are additive. Revenue entry is available to staff;
-- purchase cost, expense, costing, and profit permissions remain Admin-only.
update public.permissions
set admin_only = false,
    description = 'Read permitted service and parts-sale revenue'
where permission_key = 'financial.revenue.read';

insert into public.permissions (permission_key, description, admin_only)
values
  ('financial.revenue.create', 'Create permitted revenue drafts', false),
  ('financial.revenue.update_own', 'Edit own permitted revenue drafts', false),
  ('financial.revenue.submit', 'Submit validated permitted revenue records', false),
  ('financial.upload.create', 'Upload permitted financial documents', false),
  ('financial.upload.read_own', 'View own safe upload receipts', false),
  ('financial.transaction.read_own', 'Read own permitted revenue transactions', false),
  ('financial.payment.read_own', 'Read own permitted sale payment information', false),
  ('financial.payment.record_own', 'Record permitted sale receipts', false),
  ('financial.purchase.read', 'Read supplier purchases and purchase amounts', true),
  ('financial.expense.manage', 'Manage operating expense records', true),
  ('financial.costs.read', 'Read historical inventory costs and COGS', true),
  ('financial.documents.admin', 'Read restricted financial documents and extraction data', true),
  ('financial.transactions.admin', 'Correct, void, and inspect all financial transactions', true),
  ('financial.reports.admin', 'Read complete financial reports', true),
  ('financial.exceptions.admin', 'Review restricted processing exceptions', true)
on conflict (permission_key) do update
set description = excluded.description,
    admin_only = excluded.admin_only;

insert into public.role_permissions (role_id, permission_id)
select role.role_id, permission.permission_id
from public.roles as role
cross join public.permissions as permission
where role.role_key = 'admin'
  and permission.permission_key like 'financial.%'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id)
select role.role_id, permission.permission_id
from public.roles as role
join public.permissions as permission
  on permission.permission_key in (
    'financial.revenue.read',
    'financial.revenue.create',
    'financial.revenue.update_own',
    'financial.revenue.submit',
    'financial.upload.create',
    'financial.upload.read_own',
    'financial.transaction.read_own',
    'financial.payment.read_own',
    'financial.payment.record_own'
  )
where role.role_key = 'employee'
on conflict do nothing;

create table public.financial_transactions (
  transaction_id uuid primary key default gen_random_uuid(),
  transaction_kind text not null check (transaction_kind in (
    'service_sale', 'parts_sale', 'supplier_purchase', 'operating_expense',
    'sales_return', 'sales_credit_note', 'purchase_return', 'purchase_credit_note'
  )),
  source_mode text not null check (source_mode in ('manual', 'document', 'imported')),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'voided')),
  created_by uuid not null references auth.users (id) on delete restrict,
  submitted_by uuid references auth.users (id) on delete restrict,
  original_transaction_id uuid references public.financial_transactions (transaction_id) on delete restrict,
  external_reference text,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  voided_at timestamptz,
  void_reason text,
  constraint financial_transaction_status_time check (
    (status = 'draft' and submitted_at is null and voided_at is null)
    or (status = 'submitted' and submitted_at is not null and voided_at is null)
    or (status = 'voided' and voided_at is not null and length(btrim(coalesce(void_reason, ''))) > 0)
  ),
  constraint financial_return_original_kind check (
    transaction_kind in ('sales_return', 'sales_credit_note', 'purchase_return', 'purchase_credit_note')
    or original_transaction_id is null
  )
);

create table public.financial_transaction_revisions (
  revision_id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null references public.financial_transactions (transaction_id) on delete restrict,
  revision_number integer not null check (revision_number > 0),
  revision_status text not null default 'draft' check (revision_status in ('draft', 'submitted', 'superseded')),
  business_date date not null,
  currency char(3) not null default 'INR' check (currency = 'INR'),
  invoice_reference text,
  manufacturer_text text,
  model_text text,
  model_year smallint check (model_year between 1900 and 2200),
  vehicle_registration_text text,
  job_card_reference text,
  service_description text,
  customer_reference_text text,
  supplier_id uuid references public.suppliers (supplier_id) on delete restrict,
  supplier_name_snapshot text,
  line_subtotal numeric(14,2) not null default 0 check (line_subtotal >= 0),
  line_discount_total numeric(14,2) not null default 0 check (line_discount_total >= 0),
  invoice_discount_total numeric(14,2) not null default 0 check (invoice_discount_total >= 0),
  taxable_total numeric(14,2) not null default 0 check (taxable_total >= 0),
  cgst_total numeric(14,2) not null default 0 check (cgst_total >= 0),
  sgst_total numeric(14,2) not null default 0 check (sgst_total >= 0),
  utgst_total numeric(14,2) not null default 0 check (utgst_total >= 0),
  igst_total numeric(14,2) not null default 0 check (igst_total >= 0),
  grand_total numeric(14,2) not null default 0 check (grand_total >= 0),
  tax_treatment text not null default 'pending'
    check (tax_treatment in ('taxable', 'exempt', 'nil_rated', 'non_gst', 'pending')),
  input_gst_eligibility text not null default 'not_applicable'
    check (input_gst_eligibility in ('eligible_confirmed', 'ineligible_confirmed', 'pending', 'not_applicable')),
  cost_completeness text not null default 'not_applicable'
    check (cost_completeness in ('complete', 'partial', 'missing', 'not_applicable')),
  extraction_review_id uuid,
  created_by uuid not null references auth.users (id) on delete restrict,
  submitted_by uuid references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  unique (transaction_id, revision_number),
  constraint financial_revision_submitted_time check (
    (revision_status = 'draft' and submitted_at is null)
    or (revision_status <> 'draft' and submitted_at is not null)
  )
);

create table public.financial_transaction_lines (
  line_id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.financial_transaction_revisions (revision_id) on delete restrict,
  line_number integer not null check (line_number > 0),
  line_category text not null check (line_category in ('parts', 'engine_oil', 'accessories', 'labour', 'other')),
  accounting_category_text text,
  description text not null check (length(btrim(description)) between 1 and 500),
  part_id uuid references public.parts (part_id) on delete restrict,
  part_number_snapshot text,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_amount numeric(14,2) not null check (unit_amount >= 0),
  line_discount_amount numeric(14,2) not null default 0 check (line_discount_amount >= 0),
  discount_kind text not null default 'customer' check (discount_kind in ('customer', 'supplier', 'none')),
  invoice_discount_allocation numeric(14,2) not null default 0 check (invoice_discount_allocation >= 0),
  taxable_amount numeric(14,2) not null default 0 check (taxable_amount >= 0),
  source_locator jsonb not null default '{}'::jsonb,
  confidence numeric(5,4) check (confidence between 0 and 1),
  created_at timestamptz not null default now(),
  unique (revision_id, line_number),
  check (line_discount_amount <= round(quantity * unit_amount, 2))
);

-- Purchase costs live in a separate Admin-only relation. RLS is row-based and
-- cannot hide one sensitive column from an employee who can read a revenue line.
create table public.financial_purchase_line_costs (
  line_id uuid primary key references public.financial_transaction_lines (line_id) on delete restrict,
  purchase_unit_cost numeric(14,4) check (purchase_unit_cost is null or purchase_unit_cost >= 0),
  created_at timestamptz not null default now()
);

create table public.financial_line_taxes (
  tax_component_id uuid primary key default gen_random_uuid(),
  line_id uuid not null references public.financial_transaction_lines (line_id) on delete restrict,
  component text not null check (component in ('CGST', 'SGST', 'UTGST', 'IGST')),
  rate_percent numeric(7,4) not null check (rate_percent >= 0 and rate_percent <= 100),
  taxable_base numeric(14,2) not null check (taxable_base >= 0),
  tax_amount numeric(14,2) not null check (tax_amount >= 0),
  input_credit_status text not null default 'pending'
    check (input_credit_status in ('eligible_confirmed', 'ineligible_confirmed', 'pending', 'not_applicable')),
  source_locator jsonb not null default '{}'::jsonb,
  unique (line_id, component)
);

create table public.financial_revision_taxes (
  revision_tax_id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.financial_transaction_revisions (revision_id) on delete restrict,
  component text not null check (component in ('CGST', 'SGST', 'UTGST', 'IGST')),
  rate_percent numeric(7,4) not null check (rate_percent >= 0 and rate_percent <= 100),
  taxable_base numeric(14,2) not null check (taxable_base >= 0),
  tax_amount numeric(14,2) not null check (tax_amount >= 0),
  input_credit_status text not null default 'pending'
    check (input_credit_status in ('eligible_confirmed', 'ineligible_confirmed', 'pending', 'not_applicable')),
  source_locator jsonb not null default '{}'::jsonb,
  unique (revision_id, component)
);

create table public.financial_documents (
  document_id uuid primary key default gen_random_uuid(),
  uploaded_by uuid not null references auth.users (id) on delete restrict,
  original_filename text not null,
  storage_bucket text not null default 'financial-documents' check (storage_bucket = 'financial-documents'),
  storage_object_path text not null unique,
  mime_type text not null check (mime_type in (
    'application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel'
  )),
  file_extension text not null check (file_extension in ('pdf', 'xlsx', 'xls')),
  byte_size bigint not null check (byte_size between 1 and 52428800),
  sha256_checksum text not null check (sha256_checksum ~ '^[0-9a-f]{64}$'),
  document_classification text not null default 'unknown' check (document_classification in (
    'unknown', 'job_card', 'daily_workshop_report', 'sales_invoice', 'sales_report',
    'supplier_invoice', 'expense_bill', 'credit_note', 'return_document', 'other'
  )),
  classification_confidence numeric(5,4) check (classification_confidence between 0 and 1),
  processing_status text not null default 'queued' check (processing_status in (
    'queued', 'processing', 'needs_review', 'submitted', 'admin_exception', 'failed', 'duplicate'
  )),
  restricted boolean not null default false,
  duplicate_of_document_id uuid references public.financial_documents (document_id) on delete restrict,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (uploaded_by, sha256_checksum)
);

create table public.financial_upload_receipts (
  receipt_id uuid primary key default gen_random_uuid(),
  document_id uuid not null unique references public.financial_documents (document_id) on delete restrict,
  owner_id uuid not null references auth.users (id) on delete restrict,
  safe_status text not null default 'uploaded' check (safe_status in (
    'uploaded', 'processing', 'review_required', 'submitted', 'could_not_process', 'admin_action_required'
  )),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.financial_transaction_documents (
  revision_id uuid not null references public.financial_transaction_revisions (revision_id) on delete restrict,
  document_id uuid not null references public.financial_documents (document_id) on delete restrict,
  document_role text not null default 'source' check (document_role in ('source', 'supporting', 'credit_reference')),
  created_at timestamptz not null default now(),
  primary key (revision_id, document_id)
);

create table public.financial_processing_jobs (
  job_id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.financial_documents (document_id) on delete restrict,
  idempotency_key uuid not null unique,
  status text not null default 'queued' check (status in ('queued', 'processing', 'retry', 'complete', 'exception', 'failed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 4 check (max_attempts between 1 and 10),
  available_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  last_error_code text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);

create table public.financial_extraction_runs (
  extraction_run_id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.financial_documents (document_id) on delete restrict,
  attempt_number integer not null check (attempt_number > 0),
  processor_name text not null,
  processor_version text,
  classification text not null,
  raw_extracted_json jsonb not null default '{}'::jsonb,
  validation_json jsonb not null default '{}'::jsonb,
  safe_error_code text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (document_id, attempt_number)
);

create table public.financial_review_drafts (
  review_draft_id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.financial_documents (document_id) on delete restrict,
  owner_id uuid not null references auth.users (id) on delete restrict,
  draft_status text not null default 'ready' check (draft_status in ('ready', 'editing', 'submitted', 'discarded')),
  safe_payload jsonb not null,
  validation_issues jsonb not null default '[]'::jsonb,
  missing_fields text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.financial_idempotency_keys (
  actor_id uuid not null references auth.users (id) on delete restrict,
  operation_name text not null,
  idempotency_key uuid not null,
  request_digest text not null,
  result_id uuid,
  created_at timestamptz not null default now(),
  primary key (actor_id, operation_name, idempotency_key)
);

create table public.financial_audit_events (
  audit_event_id uuid primary key default gen_random_uuid(),
  transaction_id uuid references public.financial_transactions (transaction_id) on delete restrict,
  revision_id uuid references public.financial_transaction_revisions (revision_id) on delete restrict,
  document_id uuid references public.financial_documents (document_id) on delete restrict,
  actor_id uuid references auth.users (id) on delete restrict,
  event_type text not null check (event_type in (
    'draft_created', 'draft_updated', 'submitted', 'admin_corrected', 'voided',
    'document_uploaded', 'processing_started', 'processing_completed', 'processing_failed',
    'payment_recorded', 'payment_reversed', 'cost_allocated', 'costing_cutover'
  )),
  reason text,
  details jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

-- A separate financial quantity/cost subledger avoids changing the HiRise
-- operational quantity stored in public.parts.available_quantity.
create table public.financial_costing_settings (
  singleton boolean primary key default true check (singleton),
  costing_method text not null default 'fifo' check (costing_method in ('fifo', 'weighted_average')),
  costing_start_date date,
  cutover_verified_by uuid references auth.users (id) on delete restrict,
  cutover_verified_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((costing_start_date is null and cutover_verified_by is null and cutover_verified_at is null)
      or (costing_start_date is not null and cutover_verified_by is not null and cutover_verified_at is not null))
);
insert into public.financial_costing_settings (singleton) values (true);

create table public.financial_inventory_balances (
  part_id uuid primary key references public.parts (part_id) on delete restrict,
  quantity_on_hand numeric(14,3) not null default 0 check (quantity_on_hand >= 0),
  updated_at timestamptz not null default now()
);

create table public.financial_inventory_movements (
  movement_id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.parts (part_id) on delete restrict,
  movement_kind text not null check (movement_kind in ('opening', 'purchase_receipt', 'sale', 'consumption', 'return', 'adjustment')),
  quantity_change numeric(14,3) not null check (quantity_change <> 0),
  transaction_id uuid references public.financial_transactions (transaction_id) on delete restrict,
  revision_id uuid references public.financial_transaction_revisions (revision_id) on delete restrict,
  line_id uuid references public.financial_transaction_lines (line_id) on delete restrict,
  source_stock_movement_id uuid references public.stock_movements (movement_id) on delete restrict,
  operation_key uuid not null unique,
  created_by uuid references auth.users (id) on delete restrict,
  created_at timestamptz not null default now()
);

create table public.financial_cost_layers (
  cost_layer_id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.parts (part_id) on delete restrict,
  source_revision_id uuid references public.financial_transaction_revisions (revision_id) on delete restrict,
  source_line_id uuid references public.financial_transaction_lines (line_id) on delete restrict,
  source_movement_id uuid not null references public.financial_inventory_movements (movement_id) on delete restrict,
  layer_kind text not null check (layer_kind in ('purchase', 'opening', 'return', 'adjustment')),
  quantity_received numeric(14,3) not null check (quantity_received > 0),
  quantity_remaining numeric(14,3) not null check (quantity_remaining >= 0 and quantity_remaining <= quantity_received),
  unit_cost numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  input_gst_eligibility text not null check (input_gst_eligibility in ('eligible_confirmed', 'ineligible_confirmed', 'pending', 'not_applicable')),
  cost_basis_status text not null check (cost_basis_status in ('actual', 'opening_verified', 'estimated', 'missing')),
  created_at timestamptz not null default now()
);

create table public.financial_cost_allocations (
  cost_allocation_id uuid primary key default gen_random_uuid(),
  sale_line_id uuid not null references public.financial_transaction_lines (line_id) on delete restrict,
  cost_layer_id uuid not null references public.financial_cost_layers (cost_layer_id) on delete restrict,
  movement_id uuid not null references public.financial_inventory_movements (movement_id) on delete restrict,
  quantity numeric(14,3) not null check (quantity > 0),
  unit_cost numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  extended_cost numeric(14,2) check (extended_cost is null or extended_cost >= 0),
  reversal_of_allocation_id uuid references public.financial_cost_allocations (cost_allocation_id) on delete restrict,
  created_at timestamptz not null default now()
);

create table public.financial_payments (
  payment_id uuid primary key default gen_random_uuid(),
  payment_kind text not null check (payment_kind in ('receipt', 'supplier_payment', 'refund', 'reversal')),
  payment_method text not null check (payment_method in ('cash', 'upi', 'card', 'bank_transfer', 'other')),
  amount numeric(14,2) not null check (amount > 0),
  currency char(3) not null default 'INR' check (currency = 'INR'),
  paid_at timestamptz not null,
  reference_text text,
  transaction_id uuid not null references public.financial_transactions (transaction_id) on delete restrict,
  reverses_payment_id uuid references public.financial_payments (payment_id) on delete restrict,
  created_by uuid not null references auth.users (id) on delete restrict,
  idempotency_key uuid not null unique,
  created_at timestamptz not null default now(),
  check ((payment_kind in ('receipt', 'supplier_payment') and reverses_payment_id is null)
      or (payment_kind in ('refund', 'reversal') and reverses_payment_id is not null))
);

create table public.financial_payment_allocations (
  payment_allocation_id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.financial_payments (payment_id) on delete restrict,
  transaction_id uuid not null references public.financial_transactions (transaction_id) on delete restrict,
  allocated_amount numeric(14,2) not null check (allocated_amount > 0),
  created_at timestamptz not null default now(),
  unique (payment_id, transaction_id)
);

create index financial_transactions_owner_status_idx on public.financial_transactions (created_by, status, created_at desc);
create index financial_transactions_kind_status_idx on public.financial_transactions (transaction_kind, status);
create index financial_transactions_original_idx on public.financial_transactions (original_transaction_id);
create index financial_revisions_date_status_idx on public.financial_transaction_revisions (business_date, revision_status);
create index financial_lines_revision_idx on public.financial_transaction_lines (revision_id, line_number);
create index financial_revision_taxes_revision_idx on public.financial_revision_taxes (revision_id);
create index financial_lines_part_idx on public.financial_transaction_lines (part_id) where part_id is not null;
create index financial_documents_checksum_idx on public.financial_documents (sha256_checksum);
create index financial_documents_status_idx on public.financial_documents (processing_status, created_at);
create index financial_documents_owner_idx on public.financial_documents (uploaded_by, created_at desc);
create index financial_jobs_ready_idx on public.financial_processing_jobs (available_at, created_at) where status in ('queued', 'retry');
create index financial_review_owner_idx on public.financial_review_drafts (owner_id, draft_status, created_at desc);
create index financial_audit_transaction_idx on public.financial_audit_events (transaction_id, occurred_at);
create index financial_audit_document_idx on public.financial_audit_events (document_id, occurred_at);
create index financial_cost_layers_fifo_idx on public.financial_cost_layers (part_id, created_at, cost_layer_id) where quantity_remaining > 0;
create index financial_cost_allocations_line_idx on public.financial_cost_allocations (sale_line_id);
create index financial_payments_transaction_idx on public.financial_payments (transaction_id, paid_at);
create index financial_payment_allocations_transaction_idx on public.financial_payment_allocations (transaction_id);

-- Private bucket: staff may upload only to a path bound to their own intake
-- receipt and may never read, list, replace, or delete financial documents.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('financial-documents', 'financial-documents', false, 52428800,
  array['application/pdf', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.ms-excel'])
on conflict (id) do update set public = false, file_size_limit = 52428800,
  allowed_mime_types = excluded.allowed_mime_types;

alter table public.financial_transactions enable row level security;
alter table public.financial_transaction_revisions enable row level security;
alter table public.financial_transaction_lines enable row level security;
alter table public.financial_purchase_line_costs enable row level security;
alter table public.financial_line_taxes enable row level security;
alter table public.financial_revision_taxes enable row level security;
alter table public.financial_documents enable row level security;
alter table public.financial_upload_receipts enable row level security;
alter table public.financial_transaction_documents enable row level security;
alter table public.financial_processing_jobs enable row level security;
alter table public.financial_extraction_runs enable row level security;
alter table public.financial_review_drafts enable row level security;
alter table public.financial_idempotency_keys enable row level security;
alter table public.financial_audit_events enable row level security;
alter table public.financial_costing_settings enable row level security;
alter table public.financial_inventory_balances enable row level security;
alter table public.financial_inventory_movements enable row level security;
alter table public.financial_cost_layers enable row level security;
alter table public.financial_cost_allocations enable row level security;
alter table public.financial_payments enable row level security;
alter table public.financial_payment_allocations enable row level security;

revoke all on public.financial_transactions, public.financial_transaction_revisions,
  public.financial_transaction_lines, public.financial_line_taxes, public.financial_documents,
  public.financial_purchase_line_costs,
  public.financial_revision_taxes,
  public.financial_upload_receipts, public.financial_transaction_documents,
  public.financial_processing_jobs, public.financial_extraction_runs, public.financial_review_drafts,
  public.financial_idempotency_keys, public.financial_audit_events, public.financial_costing_settings,
  public.financial_inventory_balances, public.financial_inventory_movements, public.financial_cost_layers,
  public.financial_cost_allocations, public.financial_payments, public.financial_payment_allocations
from anon, authenticated;

grant select on public.financial_transactions, public.financial_transaction_revisions,
  public.financial_transaction_lines, public.financial_line_taxes, public.financial_documents,
  public.financial_purchase_line_costs,
  public.financial_revision_taxes,
  public.financial_upload_receipts, public.financial_transaction_documents,
  public.financial_processing_jobs, public.financial_extraction_runs, public.financial_review_drafts,
  public.financial_audit_events, public.financial_costing_settings, public.financial_inventory_balances,
  public.financial_inventory_movements, public.financial_cost_layers, public.financial_cost_allocations,
  public.financial_payments, public.financial_payment_allocations to authenticated;

create or replace function private.can_upload_financial_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (select auth.uid()) is not null
    and (storage.foldername(object_name))[1] = (select auth.uid())::text
    and (select private.has_permission('financial.upload.create'))
    and exists (select 1 from public.financial_documents d
      where d.storage_bucket = 'financial-documents'
        and d.storage_object_path = object_name
        and d.uploaded_by = (select auth.uid()));
$function$;

create or replace function private.can_read_financial_object(object_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (select private.has_permission('financial.documents.admin'))
    or exists (select 1 from public.financial_documents d
      where d.storage_bucket = 'financial-documents'
        and d.storage_object_path = object_name
        and d.uploaded_by = (select auth.uid())
        and not d.restricted
        and d.document_classification in ('job_card', 'daily_workshop_report', 'sales_invoice', 'sales_report')
        and (select private.has_permission('financial.transaction.read_own')));
$function$;

create or replace function private.is_employee_revenue_document(target_document_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (select 1 from public.financial_documents d
    where d.document_id = target_document_id
      and d.uploaded_by = (select auth.uid())
      and not d.restricted
      and d.document_classification in ('job_card', 'daily_workshop_report', 'sales_invoice', 'sales_report'));
$function$;

revoke all on function private.can_upload_financial_object(text) from public, anon;
revoke all on function private.can_read_financial_object(text) from public, anon;
revoke all on function private.is_employee_revenue_document(uuid) from public, anon;
grant execute on function private.can_upload_financial_object(text) to authenticated;
grant execute on function private.can_read_financial_object(text) to authenticated;
grant execute on function private.is_employee_revenue_document(uuid) to authenticated;

create policy financial_transactions_admin_read on public.financial_transactions
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_transactions_employee_revenue_read on public.financial_transactions
for select to authenticated using (
  created_by = (select auth.uid())
  and transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note')
  and (select private.has_permission('financial.transaction.read_own'))
);
create policy financial_revisions_admin_read on public.financial_transaction_revisions
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_revisions_employee_revenue_read on public.financial_transaction_revisions
for select to authenticated using (
  exists (select 1 from public.financial_transactions t
    where t.transaction_id = financial_transaction_revisions.transaction_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.transaction.read_own'))
);
create policy financial_lines_admin_read on public.financial_transaction_lines
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_lines_employee_revenue_read on public.financial_transaction_lines
for select to authenticated using (
  exists (select 1 from public.financial_transaction_revisions r
    join public.financial_transactions t using (transaction_id)
    where r.revision_id = financial_transaction_lines.revision_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.transaction.read_own'))
);
create policy financial_purchase_line_costs_admin_read on public.financial_purchase_line_costs
for select to authenticated using ((select private.has_permission('financial.costs.read')));
create policy financial_taxes_admin_read on public.financial_line_taxes
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_taxes_employee_revenue_read on public.financial_line_taxes
for select to authenticated using (
  exists (select 1 from public.financial_transaction_lines l
    join public.financial_transaction_revisions r using (revision_id)
    join public.financial_transactions t using (transaction_id)
    where l.line_id = financial_line_taxes.line_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.transaction.read_own'))
);
create policy financial_revision_taxes_admin_read on public.financial_revision_taxes
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_revision_taxes_employee_revenue_read on public.financial_revision_taxes
for select to authenticated using (
  exists (select 1 from public.financial_transaction_revisions r
    join public.financial_transactions t using (transaction_id)
    where r.revision_id = financial_revision_taxes.revision_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.transaction.read_own'))
);
create policy financial_documents_admin_read on public.financial_documents
for select to authenticated using ((select private.has_permission('financial.documents.admin')));
create policy financial_receipts_admin_read on public.financial_upload_receipts
for select to authenticated using ((select private.has_permission('financial.documents.admin')));
create policy financial_receipts_owner_read on public.financial_upload_receipts
for select to authenticated using (owner_id = (select auth.uid()) and (select private.has_permission('financial.upload.read_own')));
create policy financial_links_admin_read on public.financial_transaction_documents
for select to authenticated using ((select private.has_permission('financial.documents.admin')));
create policy financial_links_employee_revenue_read on public.financial_transaction_documents
for select to authenticated using (
  exists (select 1 from public.financial_transaction_revisions r
    join public.financial_transactions t using (transaction_id)
    where r.revision_id = financial_transaction_documents.revision_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.is_employee_revenue_document(document_id))
  and (select private.has_permission('financial.transaction.read_own'))
);
create policy financial_jobs_admin_read on public.financial_processing_jobs
for select to authenticated using ((select private.has_permission('financial.exceptions.admin')));
create policy financial_extractions_admin_read on public.financial_extraction_runs
for select to authenticated using ((select private.has_permission('financial.documents.admin')));
create policy financial_review_admin_read on public.financial_review_drafts
for select to authenticated using ((select private.has_permission('financial.documents.admin')));
create policy financial_review_owner_revenue_read on public.financial_review_drafts
for select to authenticated using (
  owner_id = (select auth.uid())
  and (select private.has_permission('financial.upload.read_own'))
  and (select private.is_employee_revenue_document(document_id))
);
create policy financial_costing_admin_read on public.financial_costing_settings
for select to authenticated using ((select private.has_permission('financial.costs.read')));
create policy financial_balance_admin_read on public.financial_inventory_balances
for select to authenticated using ((select private.has_permission('financial.costs.read')));
create policy financial_movements_admin_read on public.financial_inventory_movements
for select to authenticated using ((select private.has_permission('financial.costs.read')));
create policy financial_layers_admin_read on public.financial_cost_layers
for select to authenticated using ((select private.has_permission('financial.costs.read')));
create policy financial_allocations_admin_read on public.financial_cost_allocations
for select to authenticated using ((select private.has_permission('financial.costs.read')));
create policy financial_payments_admin_read on public.financial_payments
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_payments_employee_revenue_read on public.financial_payments
for select to authenticated using (
  exists (select 1 from public.financial_transactions t
    where t.transaction_id = financial_payments.transaction_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.payment.read_own'))
);
create policy financial_payment_allocations_admin_read on public.financial_payment_allocations
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_payment_allocations_employee_read on public.financial_payment_allocations
for select to authenticated using (
  exists (select 1 from public.financial_payments p
    join public.financial_transactions t using (transaction_id)
    where p.payment_id = financial_payment_allocations.payment_id
      and p.payment_kind in ('receipt','refund','reversal')
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.payment.read_own'))
);
create policy financial_audit_admin_read on public.financial_audit_events
for select to authenticated using ((select private.has_permission('financial.transactions.admin')));
create policy financial_audit_employee_own_read on public.financial_audit_events
for select to authenticated using (
  actor_id = (select auth.uid())
  and transaction_id is not null
  and exists (select 1 from public.financial_transactions t
    where t.transaction_id = financial_audit_events.transaction_id
      and t.created_by = (select auth.uid())
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note'))
  and (select private.has_permission('financial.transaction.read_own'))
);

create policy financial_upload_storage_insert on storage.objects
for insert to authenticated with check (
  bucket_id = 'financial-documents' and (select private.can_upload_financial_object(name))
);
create policy financial_storage_admin_read on storage.objects
for select to authenticated using (
  bucket_id = 'financial-documents'
  and (select private.has_permission('financial.documents.admin'))
);
create policy financial_storage_revenue_read on storage.objects
for select to authenticated using (
  bucket_id = 'financial-documents'
  and (select private.can_read_financial_object(name))
);
commit;
