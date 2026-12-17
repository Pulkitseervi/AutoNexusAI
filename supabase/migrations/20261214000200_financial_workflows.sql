begin;

create or replace function public.create_financial_upload_intake(
  p_idempotency_key uuid,
  p_original_filename text,
  p_mime_type text,
  p_byte_size bigint,
  p_sha256_checksum text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_extension text;
  v_document_id uuid;
  v_receipt_id uuid;
  v_path text;
  v_status text;
  v_digest text;
  v_previous_digest text;
  v_existing_document uuid;
begin
  if v_actor is null or not (select private.has_permission('financial.upload.create')) then
    raise exception 'You do not have permission to upload financial documents.' using errcode = '42501';
  end if;
  if p_idempotency_key is null or p_original_filename is null
    or length(btrim(p_original_filename)) not between 1 and 255
    or p_original_filename ~ '[\\/]'
    or p_byte_size not between 1 and 52428800
    or p_sha256_checksum !~ '^[0-9a-f]{64}$' then
    raise exception 'The upload details are not valid.' using errcode = '22023';
  end if;
  v_extension := lower(split_part(p_original_filename, '.', -1));
  if not (
    (v_extension = 'pdf' and p_mime_type = 'application/pdf')
    or (v_extension = 'xlsx' and p_mime_type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    or (v_extension = 'xls' and p_mime_type = 'application/vnd.ms-excel')
  ) then
    raise exception 'The file type is not supported.' using errcode = '22023';
  end if;

  v_digest := md5(p_original_filename || p_mime_type || p_byte_size::text || p_sha256_checksum);
  insert into public.financial_idempotency_keys (actor_id, operation_name, idempotency_key, request_digest)
  values (v_actor, 'create_upload', p_idempotency_key, v_digest)
  on conflict do nothing;
  if not found then
    select request_digest, result_id into v_previous_digest, v_existing_document
    from public.financial_idempotency_keys
    where actor_id = v_actor and operation_name = 'create_upload' and idempotency_key = p_idempotency_key;
    if v_previous_digest <> v_digest then
      raise exception 'The idempotency key was already used for different upload data.' using errcode = '22023';
    end if;
    if v_existing_document is not null then
      select r.receipt_id, d.storage_object_path, r.safe_status into v_receipt_id, v_path, v_status
      from public.financial_documents d join public.financial_upload_receipts r using (document_id)
      where d.document_id = v_existing_document and d.uploaded_by = v_actor;
      return jsonb_build_object('documentId', v_existing_document, 'receiptId', v_receipt_id,
        'objectPath', v_path, 'status', coalesce(v_status, 'uploaded'), 'alreadyExists', true);
    end if;
    raise exception 'The upload is already being created.' using errcode = '55000';
  end if;

  select document_id into v_existing_document
  from public.financial_documents
  where uploaded_by = v_actor and sha256_checksum = lower(p_sha256_checksum)
  limit 1;
  if v_existing_document is not null then
    select r.receipt_id, d.storage_object_path, r.safe_status into v_receipt_id, v_path, v_status
    from public.financial_documents d join public.financial_upload_receipts r using (document_id)
    where d.document_id = v_existing_document;
    update public.financial_idempotency_keys set result_id = v_existing_document
    where actor_id = v_actor and operation_name = 'create_upload' and idempotency_key = p_idempotency_key;
    return jsonb_build_object('documentId', v_existing_document, 'receiptId', v_receipt_id,
      'objectPath', v_path, 'status', coalesce(v_status, 'uploaded'), 'alreadyExists', true);
  end if;

  v_document_id := gen_random_uuid();
  v_path := v_actor::text || '/' || v_document_id::text || '.' || v_extension;
  insert into public.financial_documents (
    document_id, uploaded_by, original_filename, storage_object_path, mime_type,
    file_extension, byte_size, sha256_checksum, restricted
  ) values (
    v_document_id, v_actor, p_original_filename, v_path, p_mime_type,
    v_extension, p_byte_size, lower(p_sha256_checksum), true
  );
  insert into public.financial_upload_receipts (document_id, owner_id)
  values (v_document_id, v_actor) returning receipt_id into v_receipt_id;
  update public.financial_idempotency_keys set result_id = v_document_id
  where actor_id = v_actor and operation_name = 'create_upload' and idempotency_key = p_idempotency_key;
  insert into public.financial_audit_events (document_id, actor_id, event_type)
  values (v_document_id, v_actor, 'document_uploaded');
  return jsonb_build_object('documentId', v_document_id, 'receiptId', v_receipt_id,
    'objectPath', v_path, 'status', 'uploaded', 'alreadyExists', false);
end;
$function$;

create or replace function public.complete_financial_upload(p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_document public.financial_documents%rowtype;
  v_safe_status text;
  v_existing_job public.financial_processing_jobs%rowtype;
begin
  if v_actor is null or not (select private.has_permission('financial.upload.create')) then
    raise exception 'You do not have permission to complete this upload.' using errcode = '42501';
  end if;
  select * into v_document from public.financial_documents
  where document_id = p_document_id and uploaded_by = v_actor for update;
  if not found then raise exception 'Upload was not found.' using errcode = 'P0002'; end if;
  if not exists (select 1 from storage.objects o
    where o.bucket_id = v_document.storage_bucket and o.name = v_document.storage_object_path) then
    raise exception 'The uploaded file could not be verified.' using errcode = '22023';
  end if;
  select * into v_existing_job from public.financial_processing_jobs
  where document_id = v_document.document_id for update;
  if found then
    select safe_status into v_safe_status from public.financial_upload_receipts
    where document_id = v_document.document_id;
    return jsonb_build_object('documentId', v_document.document_id, 'status', coalesce(v_safe_status, 'uploaded'),
      'alreadyQueued', true);
  end if;
  insert into public.financial_processing_jobs (document_id, idempotency_key)
  values (v_document.document_id, v_document.document_id)
  on conflict (idempotency_key) do nothing;
  update public.financial_documents set processing_status = 'queued' where document_id = v_document.document_id;
  update public.financial_upload_receipts set safe_status = 'processing', updated_at = now()
  where document_id = v_document.document_id;
  select safe_status into v_safe_status from public.financial_upload_receipts where document_id = v_document.document_id;
  return jsonb_build_object('documentId', v_document.document_id, 'status', v_safe_status);
end;
$function$;

create or replace function public.claim_financial_processing_job(p_worker_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_job public.financial_processing_jobs%rowtype;
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Worker access is required.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_worker_id, ''))) not between 1 and 120 then
    raise exception 'Worker identity is required.' using errcode = '22023';
  end if;
  select * into v_job from public.financial_processing_jobs
  where status in ('queued', 'retry') and available_at <= now() and attempt_count < max_attempts
  order by available_at, created_at for update skip locked limit 1;
  if not found then return null; end if;
  update public.financial_processing_jobs
  set status = 'processing', attempt_count = attempt_count + 1,
      locked_at = now(), locked_by = p_worker_id
  where job_id = v_job.job_id returning * into v_job;
  update public.financial_documents set processing_status = 'processing' where document_id = v_job.document_id;
  insert into public.financial_audit_events (document_id, event_type, details)
  values (v_job.document_id, 'processing_started', jsonb_build_object('attempt', v_job.attempt_count));
  return jsonb_build_object('jobId', v_job.job_id, 'documentId', v_job.document_id,
    'attempt', v_job.attempt_count, 'storageBucket', 'financial-documents');
end;
$function$;

create or replace function public.save_financial_draft(
  p_transaction_id uuid,
  p_operation_key uuid,
  p_header jsonb,
  p_lines jsonb,
  p_revision_taxes jsonb default '[]'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := coalesce((select auth.uid()), nullif(p_header ->> 'actorId', '')::uuid);
  v_kind text := p_header ->> 'transactionKind';
  v_source text := coalesce(p_header ->> 'sourceMode', 'manual');
  v_transaction_id uuid := p_transaction_id;
  v_revision_id uuid;
  v_revision_number integer;
  v_document_id uuid;
  v_invoice_discount numeric(14,2) := coalesce((p_header ->> 'invoiceDiscountTotal')::numeric, 0);
  v_subtotal numeric(14,2) := 0;
  v_line_discounts numeric(14,2) := 0;
  v_taxable numeric(14,2) := 0;
  v_cgst numeric(14,2) := 0;
  v_sgst numeric(14,2) := 0;
  v_utgst numeric(14,2) := 0;
  v_igst numeric(14,2) := 0;
  v_total numeric(14,2) := 0;
  v_taxable_base numeric(14,2);
  v_tax_amount numeric(14,2);
  v_rate numeric(7,4);
  v_qty numeric(14,3);
  v_unit numeric(14,2);
  v_discount numeric(14,2);
  v_net numeric(14,2);
  v_alloc numeric(14,2);
  v_allocated numeric(14,2) := 0;
  v_net_sum numeric(14,2);
  v_line_count integer;
  v_index integer := 0;
  v_line_id uuid;
  v_purchase_unit_cost numeric(14,4);
  v_key_digest text;
  v_previous_digest text;
  v_existing_revision uuid;
  v_actor_is_admin boolean;
  v_is_worker boolean := (select auth.role()) = 'service_role';
  v_row record;
  v_json_line jsonb;
  v_json_tax jsonb;
  v_tax_treatment text := coalesce(p_header ->> 'taxTreatment', 'pending');
  v_input_gst text := coalesce(p_header ->> 'inputGstEligibility', 'not_applicable');
begin
  if v_actor is null then raise exception 'Authentication is required.' using errcode = '42501'; end if;
  v_actor_is_admin := (select private.has_permission('financial.transactions.admin')) or v_is_worker;
  if v_kind is null or v_kind not in ('service_sale', 'parts_sale', 'supplier_purchase', 'operating_expense',
      'sales_return', 'sales_credit_note', 'purchase_return', 'purchase_credit_note') then
    raise exception 'Transaction type is not supported.' using errcode = '22023';
  end if;
  if v_is_worker and (v_kind not in ('supplier_purchase','operating_expense','purchase_credit_note','purchase_return')
      or v_source <> 'document' or nullif(p_header ->> 'documentId','') is null) then
    raise exception 'Restricted worker transactions must reference a private document.' using errcode = '42501';
  end if;
  if not v_actor_is_admin and (
      v_kind not in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note')
      or not (select private.has_permission('financial.revenue.create'))) then
    raise exception 'You do not have permission to create this financial record.' using errcode = '42501';
  end if;
  if v_source not in ('manual', 'document', 'imported') or p_operation_key is null
      or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 1
      or jsonb_array_length(p_lines) > 500 or jsonb_typeof(p_revision_taxes) <> 'array'
      or jsonb_array_length(p_revision_taxes) > 20 then
    raise exception 'The financial record is incomplete or invalid.' using errcode = '22023';
  end if;
  if v_tax_treatment not in ('taxable', 'exempt', 'nil_rated', 'non_gst', 'pending')
    or v_input_gst not in ('eligible_confirmed', 'ineligible_confirmed', 'pending', 'not_applicable') then
    raise exception 'Tax information is not valid.' using errcode = '22023';
  end if;

  v_key_digest := md5(coalesce(p_header, '{}'::jsonb)::text || p_lines::text || p_revision_taxes::text || coalesce(p_transaction_id::text, 'new'));
  insert into public.financial_idempotency_keys (actor_id, operation_name, idempotency_key, request_digest)
  values (v_actor, 'save_financial_draft', p_operation_key, v_key_digest)
  on conflict do nothing;
  if not found then
    select request_digest, result_id into v_previous_digest, v_existing_revision
    from public.financial_idempotency_keys
    where actor_id = v_actor and operation_name = 'save_financial_draft' and idempotency_key = p_operation_key;
    if v_previous_digest <> v_key_digest then
      raise exception 'The idempotency key was already used for different financial data.' using errcode = '22023';
    end if;
    if v_existing_revision is not null then
      return jsonb_build_object('revisionId', v_existing_revision,
        'transactionId', (select transaction_id from public.financial_transaction_revisions where revision_id = v_existing_revision));
    end if;
    raise exception 'The financial record is already being saved.' using errcode = '55000';
  end if;

  if v_transaction_id is null then
    insert into public.financial_transactions (transaction_kind, source_mode, created_by, original_transaction_id, external_reference)
    values (v_kind, v_source, v_actor, nullif(p_header ->> 'originalTransactionId', '')::uuid,
      nullif(btrim(p_header ->> 'invoiceReference'), ''))
    returning transaction_id into v_transaction_id;
  else
    perform 1 from public.financial_transactions where transaction_id = v_transaction_id for update;
    if not found then raise exception 'Financial record was not found.' using errcode = 'P0002'; end if;
    if not v_actor_is_admin and not exists (select 1 from public.financial_transactions t
      where t.transaction_id = v_transaction_id and t.created_by = v_actor
        and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note')
        and t.status = 'draft'
        and (select private.has_permission('financial.revenue.update_own'))) then
      raise exception 'This record cannot be edited.' using errcode = '42501';
    end if;
    if v_actor_is_admin and not exists (select 1 from public.financial_transactions t where t.transaction_id = v_transaction_id) then
      raise exception 'Financial record was not found.' using errcode = 'P0002';
    end if;
    if (select transaction_kind from public.financial_transactions where transaction_id = v_transaction_id) <> v_kind then
      raise exception 'Transaction type cannot be changed.' using errcode = '22023';
    end if;
    update public.financial_transactions set source_mode = v_source,
      external_reference = nullif(btrim(p_header ->> 'invoiceReference'), '')
    where transaction_id = v_transaction_id and status = 'draft';
  end if;

  if p_header ? 'documentId' and nullif(p_header ->> 'documentId', '') is not null then
    v_document_id := (p_header ->> 'documentId')::uuid;
    if v_is_worker and not exists (select 1 from public.financial_documents d where d.document_id = v_document_id
      and d.uploaded_by = v_actor and d.restricted and
      ((v_kind = 'supplier_purchase' and d.document_classification = 'supplier_invoice')
        or (v_kind = 'operating_expense' and d.document_classification = 'expense_bill')
        or (v_kind in ('purchase_return','purchase_credit_note') and d.document_classification in ('credit_note','return_document')))) then
      raise exception 'Restricted document processing is not valid for this record.' using errcode = '42501';
    elsif not v_is_worker and not exists (select 1 from public.financial_documents d where d.document_id = v_document_id
      and not d.restricted and d.document_classification in ('job_card', 'daily_workshop_report', 'sales_invoice', 'sales_report')
      and (v_actor_is_admin or d.uploaded_by = v_actor)) then
      raise exception 'The source document is not available for this record.' using errcode = '42501';
    end if;
  end if;

  select coalesce(max(revision_number), 0) + 1 into v_revision_number
  from public.financial_transaction_revisions where transaction_id = v_transaction_id;
  update public.financial_transaction_revisions set revision_status = 'superseded', submitted_at = now()
  where transaction_id = v_transaction_id and revision_status = 'draft';
  insert into public.financial_transaction_revisions (
    transaction_id, revision_number, business_date, invoice_reference,
    manufacturer_text, model_text, model_year, vehicle_registration_text,
    job_card_reference, service_description, customer_reference_text,
    supplier_id, supplier_name_snapshot, invoice_discount_total,
    tax_treatment, input_gst_eligibility, created_by
  ) values (
    v_transaction_id, v_revision_number, (p_header ->> 'businessDate')::date,
    nullif(btrim(p_header ->> 'invoiceReference'), ''),
    nullif(btrim(p_header ->> 'manufacturer'), ''), nullif(btrim(p_header ->> 'model'), ''),
    nullif(p_header ->> 'modelYear', '')::smallint,
    nullif(btrim(p_header ->> 'vehicleRegistration'), ''),
    nullif(btrim(p_header ->> 'jobCardReference'), ''),
    nullif(btrim(p_header ->> 'serviceDescription'), ''),
    nullif(btrim(p_header ->> 'customerReference'), ''),
    nullif(p_header ->> 'supplierId', '')::uuid,
    nullif(btrim(p_header ->> 'supplierName'), ''), v_invoice_discount,
    v_tax_treatment, v_input_gst, v_actor
  ) returning revision_id into v_revision_id;

  for v_json_line in select value from jsonb_array_elements(p_lines)
  loop
    v_index := v_index + 1;
    v_qty := (v_json_line ->> 'quantity')::numeric;
    v_unit := (v_json_line ->> 'unitAmount')::numeric;
    v_discount := coalesce((v_json_line ->> 'lineDiscountAmount')::numeric, 0);
    v_net := round(v_qty * v_unit, 2) - v_discount;
    if v_qty <= 0 or v_unit < 0 or v_discount < 0 or v_net < 0
      or nullif(btrim(v_json_line ->> 'description'), '') is null
      or v_json_line ->> 'category' not in ('parts', 'engine_oil', 'accessories', 'labour', 'other')
      or coalesce(v_json_line ->> 'discountKind', 'none') not in ('customer', 'supplier', 'none')
      or (not v_actor_is_admin and coalesce(v_json_line ->> 'discountKind', 'none') = 'supplier') then
      raise exception 'A transaction line is incomplete or invalid.' using errcode = '22023';
    end if;
    insert into public.financial_transaction_lines (
      revision_id, line_number, line_category, accounting_category_text, description,
      part_id, part_number_snapshot, quantity, unit_amount, line_discount_amount,
      discount_kind, source_locator, confidence
    ) values (
      v_revision_id, v_index, v_json_line ->> 'category',
      nullif(btrim(v_json_line ->> 'accountingCategory'), ''), btrim(v_json_line ->> 'description'),
      nullif(v_json_line ->> 'partId', '')::uuid,
      nullif(btrim(v_json_line ->> 'partNumber'), ''), v_qty, v_unit, v_discount,
      coalesce(v_json_line ->> 'discountKind', 'none'),
      coalesce(v_json_line -> 'sourceLocator', '{}'::jsonb),
      nullif(v_json_line ->> 'confidence', '')::numeric
    ) returning line_id into v_line_id;
    if v_actor_is_admin and v_kind = 'supplier_purchase' then
      insert into public.financial_purchase_line_costs (line_id, purchase_unit_cost)
      values (v_line_id, nullif(v_json_line ->> 'purchaseUnitCost', '')::numeric);
    end if;
    v_subtotal := v_subtotal + round(v_qty * v_unit, 2);
    v_line_discounts := v_line_discounts + v_discount;
  end loop;

  v_net_sum := v_subtotal - v_line_discounts;
  if v_invoice_discount < 0 or v_invoice_discount > v_net_sum then
    raise exception 'Invoice discount exceeds the line amount.' using errcode = '22023';
  end if;
  select count(*) into v_line_count from public.financial_transaction_lines where revision_id = v_revision_id;
  for v_row in select line_id, line_number, round(quantity * unit_amount, 2) - line_discount_amount as net
    from public.financial_transaction_lines where revision_id = v_revision_id order by line_number
  loop
    if v_row.line_number = v_line_count then
      v_alloc := v_invoice_discount - v_allocated;
    elsif v_net_sum > 0 then
      v_alloc := round(v_invoice_discount * v_row.net / v_net_sum, 2);
    else
      v_alloc := 0;
    end if;
    v_allocated := v_allocated + v_alloc;
    update public.financial_transaction_lines
    set invoice_discount_allocation = v_alloc, taxable_amount = v_row.net - v_alloc
    where line_id = v_row.line_id;
  end loop;
  select coalesce(sum(taxable_amount), 0) into v_taxable
  from public.financial_transaction_lines where revision_id = v_revision_id;

  for v_row in select line_id, line_number, taxable_amount from public.financial_transaction_lines where revision_id = v_revision_id
  loop
    select x.value into v_json_line from jsonb_array_elements(p_lines) with ordinality as x(value, ord)
    where x.ord = v_row.line_number;
    if jsonb_typeof(coalesce(v_json_line -> 'taxes', '[]'::jsonb)) <> 'array' then
      raise exception 'Line tax components are not valid.' using errcode = '22023';
    end if;
    for v_json_tax in select value from jsonb_array_elements(coalesce(v_json_line -> 'taxes', '[]'::jsonb))
    loop
      v_rate := (v_json_tax ->> 'ratePercent')::numeric;
      v_taxable_base := (v_json_tax ->> 'taxableBase')::numeric;
      v_tax_amount := (v_json_tax ->> 'taxAmount')::numeric;
      if v_json_tax ->> 'component' not in ('CGST', 'SGST', 'UTGST', 'IGST')
        or v_rate < 0 or v_rate > 100 or v_taxable_base <> v_row.taxable_amount
        or v_tax_amount < 0 or abs(v_tax_amount - round(v_taxable_base * v_rate / 100, 2)) > 0.02 then
        raise exception 'A line tax amount does not reconcile.' using errcode = '22023';
      end if;
      insert into public.financial_line_taxes (line_id, component, rate_percent, taxable_base, tax_amount, source_locator)
      values (v_row.line_id, v_json_tax ->> 'component', v_rate, v_taxable_base, v_tax_amount,
        coalesce(v_json_tax -> 'sourceLocator', '{}'::jsonb));
    end loop;
  end loop;

  for v_json_tax in select value from jsonb_array_elements(p_revision_taxes)
  loop
    v_rate := (v_json_tax ->> 'ratePercent')::numeric;
    v_taxable_base := (v_json_tax ->> 'taxableBase')::numeric;
    v_tax_amount := (v_json_tax ->> 'taxAmount')::numeric;
    if v_json_tax ->> 'component' not in ('CGST', 'SGST', 'UTGST', 'IGST')
      or v_rate < 0 or v_rate > 100 or v_taxable_base <> v_taxable
      or v_tax_amount < 0 or abs(v_tax_amount - round(v_taxable_base * v_rate / 100, 2)) > 0.02 then
      raise exception 'An invoice tax amount does not reconcile.' using errcode = '22023';
    end if;
    insert into public.financial_revision_taxes (revision_id, component, rate_percent, taxable_base, tax_amount, source_locator)
    values (v_revision_id, v_json_tax ->> 'component', v_rate, v_taxable_base, v_tax_amount,
      coalesce(v_json_tax -> 'sourceLocator', '{}'::jsonb));
  end loop;

  select coalesce(sum(tax_amount) filter (where component = 'CGST'), 0),
    coalesce(sum(tax_amount) filter (where component = 'SGST'), 0),
    coalesce(sum(tax_amount) filter (where component = 'UTGST'), 0),
    coalesce(sum(tax_amount) filter (where component = 'IGST'), 0)
  into v_cgst, v_sgst, v_utgst, v_igst
  from (
    select tax_amount, component from public.financial_line_taxes t
      join public.financial_transaction_lines l using (line_id) where l.revision_id = v_revision_id
    union all
    select tax_amount, component from public.financial_revision_taxes where revision_id = v_revision_id
  ) as taxes;
  v_total := v_taxable + v_cgst + v_sgst + v_utgst + v_igst;
  update public.financial_transaction_revisions set
    line_subtotal = v_subtotal, line_discount_total = v_line_discounts,
    taxable_total = v_taxable, cgst_total = v_cgst, sgst_total = v_sgst,
    utgst_total = v_utgst, igst_total = v_igst, grand_total = v_total
  where revision_id = v_revision_id;

  if v_document_id is not null then
    insert into public.financial_transaction_documents (revision_id, document_id, document_role)
    values (v_revision_id, v_document_id, 'source');
    update public.financial_transaction_revisions set extraction_review_id = v_document_id where revision_id = v_revision_id;
  end if;
  update public.financial_idempotency_keys set result_id = v_revision_id
  where actor_id = v_actor and operation_name = 'save_financial_draft' and idempotency_key = p_operation_key;
  insert into public.financial_audit_events (transaction_id, revision_id, document_id, actor_id, event_type)
  values (v_transaction_id, v_revision_id, v_document_id, v_actor,
    case when exists (select 1 from public.financial_transaction_revisions r
      where r.transaction_id = v_transaction_id and r.revision_status = 'submitted')
      then 'draft_updated' else 'draft_created' end);
  return jsonb_build_object('transactionId', v_transaction_id, 'revisionId', v_revision_id);
end;
$function$;

create or replace function public.submit_financial_revision(p_revision_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_is_worker boolean := (select auth.role()) = 'service_role';
  v_revision public.financial_transaction_revisions%rowtype;
  v_transaction public.financial_transactions%rowtype;
  v_cutover date;
  v_line record;
  v_layer record;
  v_balance numeric(14,3);
  v_needed numeric(14,3);
  v_taken numeric(14,3);
  v_cost numeric(14,2);
  v_movement_id uuid;
  v_cost_layer_id uuid;
  v_original_revision uuid;
  v_previous_revision uuid;
  v_had_previous boolean := false;
  v_original_quantity numeric(14,3);
  v_already_returned numeric(14,3);
  v_return_cost numeric(14,4);
  v_return_extended numeric(14,2);
  v_purchase_unit_cost numeric(14,4);
  v_cost_status text := 'complete';
  v_line_count integer;
  v_tax_count integer;
begin
  select * into v_revision from public.financial_transaction_revisions
  where revision_id = p_revision_id for update;
  if not found then raise exception 'Financial draft was not found.' using errcode = 'P0002'; end if;
  select * into v_transaction from public.financial_transactions
  where transaction_id = v_revision.transaction_id for update;
  if not found then raise exception 'Financial record was not found.' using errcode = 'P0002'; end if;
  if v_is_worker then
    if v_transaction.transaction_kind not in ('supplier_purchase', 'operating_expense', 'purchase_credit_note', 'purchase_return')
      or not exists (select 1 from public.financial_transaction_documents td
        join public.financial_documents d using (document_id)
        where td.revision_id = p_revision_id and d.restricted and d.uploaded_by = v_revision.created_by
          and ((v_transaction.transaction_kind = 'supplier_purchase' and d.document_classification = 'supplier_invoice')
            or (v_transaction.transaction_kind = 'operating_expense' and d.document_classification = 'expense_bill')
            or (v_transaction.transaction_kind in ('purchase_credit_note','purchase_return') and d.document_classification in ('credit_note','return_document')))) then
      raise exception 'Restricted document processing is not valid for this record.' using errcode = '42501';
    end if;
  elsif not (select private.has_permission('financial.transactions.admin')) then
    if v_transaction.created_by <> v_actor
      or v_transaction.transaction_kind not in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note')
      or not (select private.has_permission('financial.revenue.submit')) then
      raise exception 'You do not have permission to submit this record.' using errcode = '42501';
    end if;
  end if;
  if v_revision.revision_status <> 'draft' then
    raise exception 'Only a draft revision can be submitted.' using errcode = '55000';
  end if;
  if v_transaction.status = 'voided' then raise exception 'A voided record cannot be submitted.' using errcode = '55000'; end if;
  select count(*) into v_line_count from public.financial_transaction_lines where revision_id = p_revision_id;
  select (select count(*) from public.financial_line_taxes t join public.financial_transaction_lines l using (line_id) where l.revision_id = p_revision_id)
    + (select count(*) from public.financial_revision_taxes where revision_id = p_revision_id) into v_tax_count;
  if v_line_count = 0 or v_revision.tax_treatment = 'pending' then
    raise exception 'Complete the transaction lines and tax treatment before submission.' using errcode = '22023';
  end if;
  if v_revision.tax_treatment = 'taxable' and v_tax_count = 0 then
    raise exception 'Taxable records require their recorded GST components.' using errcode = '22023';
  end if;
  if v_revision.tax_treatment in ('exempt', 'nil_rated', 'non_gst') and v_tax_count > 0
    and exists (select 1 from public.financial_line_taxes t join public.financial_transaction_lines l using (line_id)
      where l.revision_id = p_revision_id and t.tax_amount > 0) then
    raise exception 'Tax components conflict with the selected tax treatment.' using errcode = '22023';
  end if;
  if v_revision.tax_treatment in ('exempt', 'nil_rated', 'non_gst')
    and exists (select 1 from public.financial_revision_taxes t
      where t.revision_id = p_revision_id and t.tax_amount > 0) then
    raise exception 'Tax components conflict with the selected tax treatment.' using errcode = '22023';
  end if;
  if exists (select 1 from public.financial_line_taxes t join public.financial_transaction_lines l using (line_id)
    where l.revision_id = p_revision_id and t.taxable_base <> l.taxable_amount)
    or exists (select 1 from public.financial_revision_taxes t where t.revision_id = p_revision_id and t.taxable_base <> v_revision.taxable_total) then
    raise exception 'Taxable bases do not reconcile with the financial lines.' using errcode = '22023';
  end if;
  if v_transaction.transaction_kind in ('sales_return','sales_credit_note')
    and v_transaction.original_transaction_id is not null
    and not exists (select 1 from public.financial_transactions original
      where original.transaction_id = v_transaction.original_transaction_id and original.status = 'submitted'
        and original.transaction_kind in ('service_sale','parts_sale')) then
    raise exception 'The original sale reference is invalid.' using errcode = '22023';
  end if;
  if v_transaction.transaction_kind in ('purchase_return','purchase_credit_note')
    and v_transaction.original_transaction_id is not null
    and not exists (select 1 from public.financial_transactions original
      where original.transaction_id = v_transaction.original_transaction_id and original.status = 'submitted'
        and original.transaction_kind = 'supplier_purchase') then
    raise exception 'The original purchase reference is invalid.' using errcode = '22023';
  end if;

  select revision_id into v_previous_revision from public.financial_transaction_revisions
  where transaction_id = v_transaction.transaction_id and revision_status = 'submitted'
  order by revision_number desc limit 1;
  v_had_previous := found;

  -- Admin corrections are append-only. If they change stock quantities or
  -- part identities, require a separate audited inventory adjustment instead
  -- of silently rewriting previously allocated FIFO history.
  if v_had_previous and (exists (select 1 from public.financial_transaction_lines old_line
    where old_line.revision_id = v_previous_revision
      and old_line.line_category in ('parts','engine_oil','accessories')
      and not exists (select 1 from public.financial_transaction_lines n
        where n.revision_id = p_revision_id and n.line_number = old_line.line_number
          and n.part_id is not distinct from old_line.part_id and n.quantity = old_line.quantity
          and (v_transaction.transaction_kind <> 'supplier_purchase'
            or (select purchase_unit_cost from public.financial_purchase_line_costs where line_id = n.line_id)
              is not distinct from
              (select purchase_unit_cost from public.financial_purchase_line_costs where line_id = old_line.line_id))) )
    or exists (select 1 from public.financial_transaction_lines new_line
      where new_line.revision_id = p_revision_id and new_line.line_category in ('parts','engine_oil','accessories')
        and not exists (select 1 from public.financial_transaction_lines old_line
          where old_line.revision_id = v_previous_revision and old_line.line_number = new_line.line_number
            and old_line.part_id is not distinct from new_line.part_id and old_line.quantity = new_line.quantity
            and (v_transaction.transaction_kind <> 'supplier_purchase'
              or (select purchase_unit_cost from public.financial_purchase_line_costs where line_id = old_line.line_id)
                is not distinct from
                (select purchase_unit_cost from public.financial_purchase_line_costs where line_id = new_line.line_id))))) then
    raise exception 'Stock-affecting corrections require a separate inventory adjustment.' using errcode = '55000';
  end if;

  update public.financial_transaction_revisions set revision_status = 'submitted',
    submitted_by = case when v_is_worker then null else v_actor end,
    submitted_at = now()
  where revision_id = p_revision_id;

  select costing_start_date into v_cutover from public.financial_costing_settings where singleton;
  if v_had_previous and v_transaction.transaction_kind in ('service_sale','parts_sale','sales_return') then
    select cost_completeness into v_cost_status from public.financial_transaction_revisions where revision_id = v_previous_revision;
    for v_line in select current_line.* from public.financial_transaction_lines current_line
      where current_line.revision_id = p_revision_id and current_line.line_category in ('parts','engine_oil','accessories')
    loop
      insert into public.financial_cost_allocations (
        sale_line_id, cost_layer_id, movement_id, quantity, unit_cost, extended_cost, reversal_of_allocation_id
      )
      select v_line.line_id, old_allocation.cost_layer_id, old_allocation.movement_id,
        old_allocation.quantity, old_allocation.unit_cost, old_allocation.extended_cost,
        old_allocation.reversal_of_allocation_id
      from public.financial_transaction_lines old_line
      join public.financial_cost_allocations old_allocation on old_allocation.sale_line_id = old_line.line_id
      where old_line.revision_id = v_previous_revision and old_line.line_number = v_line.line_number
        and old_line.part_id is not distinct from v_line.part_id and old_line.quantity = v_line.quantity;
      if exists (select 1 from public.financial_cost_allocations a
        where a.sale_line_id = v_line.line_id and (a.extended_cost is null or a.reversal_of_allocation_id is not null)) then
        v_cost_status := 'partial';
      end if;
    end loop;
    update public.financial_transaction_revisions set cost_completeness = v_cost_status where revision_id = p_revision_id;
  end if;
  if v_transaction.transaction_kind = 'supplier_purchase' and v_had_previous then
    select cost_completeness into v_cost_status from public.financial_transaction_revisions where revision_id = v_previous_revision;
    update public.financial_transaction_revisions set cost_completeness = v_cost_status where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind = 'supplier_purchase' then
    for v_line in select * from public.financial_transaction_lines where revision_id = p_revision_id order by line_number
    loop
      select purchase_unit_cost into v_purchase_unit_cost
      from public.financial_purchase_line_costs where line_id = v_line.line_id;
      if v_line.part_id is null or v_line.line_category not in ('parts','engine_oil','accessories') then
        v_cost_status := 'partial';
        continue;
      end if;
      insert into public.financial_inventory_balances (part_id, quantity_on_hand)
      values (v_line.part_id, 0) on conflict (part_id) do nothing;
      update public.financial_inventory_balances
      set quantity_on_hand = quantity_on_hand + v_line.quantity, updated_at = now()
      where part_id = v_line.part_id returning quantity_on_hand into v_balance;
      v_movement_id := gen_random_uuid();
      insert into public.financial_inventory_movements (
        movement_id, part_id, movement_kind, quantity_change, transaction_id, revision_id,
        line_id, operation_key, created_by
      ) values (v_movement_id, v_line.part_id, 'purchase_receipt', v_line.quantity,
        v_transaction.transaction_id, p_revision_id, v_line.line_id, gen_random_uuid(), v_revision.created_by);
      insert into public.financial_cost_layers (
        part_id, source_revision_id, source_line_id, source_movement_id, layer_kind,
        quantity_received, quantity_remaining, unit_cost, input_gst_eligibility, cost_basis_status
      ) values (
        v_line.part_id, p_revision_id, v_line.line_id, v_movement_id, 'purchase',
        v_line.quantity, v_line.quantity, v_purchase_unit_cost,
        v_revision.input_gst_eligibility,
        case when v_purchase_unit_cost is null then 'missing' else 'actual' end
      );
      if v_purchase_unit_cost is null or v_revision.input_gst_eligibility = 'pending' then v_cost_status := 'partial'; end if;
    end loop;
    update public.financial_transaction_revisions set cost_completeness = v_cost_status where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind = 'purchase_return'
    and v_transaction.original_transaction_id is not null then
    select r.revision_id into v_original_revision
    from public.financial_transactions t join public.financial_transaction_revisions r using (transaction_id)
    where t.transaction_id = v_transaction.original_transaction_id and t.status = 'submitted'
      and r.revision_status = 'submitted' order by r.revision_number desc limit 1;
    for v_line in select * from public.financial_transaction_lines where revision_id = p_revision_id order by line_number
    loop
      if v_line.part_id is null or v_line.line_category not in ('parts','engine_oil','accessories') then
        v_cost_status := 'partial';
        continue;
      end if;
      v_needed := v_line.quantity;
      for v_layer in select * from public.financial_cost_layers
        where source_revision_id in (select revision_id from public.financial_transaction_revisions
          where transaction_id = v_transaction.original_transaction_id)
          and part_id = v_line.part_id and quantity_remaining > 0
        order by created_at, cost_layer_id for update
      loop
        exit when v_needed <= 0;
        v_taken := least(v_needed, v_layer.quantity_remaining);
        update public.financial_cost_layers set quantity_remaining = quantity_remaining - v_taken
        where cost_layer_id = v_layer.cost_layer_id;
        update public.financial_inventory_balances set quantity_on_hand = quantity_on_hand - v_taken, updated_at = now()
        where part_id = v_line.part_id and quantity_on_hand >= v_taken;
        if not found then raise exception 'The financial stock balance cannot be returned safely.' using errcode = '55000'; end if;
        v_movement_id := gen_random_uuid();
        insert into public.financial_inventory_movements (
          part_id, movement_kind, quantity_change, transaction_id, revision_id, line_id,
          operation_key, created_by
        ) values (v_line.part_id, 'adjustment', -v_taken, v_transaction.transaction_id,
          p_revision_id, v_line.line_id, gen_random_uuid(), v_revision.created_by);
        v_needed := v_needed - v_taken;
      end loop;
      if v_needed > 0 then raise exception 'Purchase return quantity exceeds remaining inventory from the original invoice.' using errcode = '55000'; end if;
    end loop;
    update public.financial_transaction_revisions set cost_completeness = v_cost_status where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind = 'purchase_return' and v_transaction.original_transaction_id is null then
    update public.financial_transaction_revisions set cost_completeness = 'partial' where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind = 'purchase_credit_note' then
    -- Credit notes change the supplier balance, but their inventory-versus-COGS
    -- allocation requires a verified supplier credit allocation workflow.
    update public.financial_transaction_revisions set cost_completeness = 'partial' where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind in ('service_sale','parts_sale') and not v_had_previous then
    if v_cutover is null or v_revision.business_date < v_cutover then
      v_cost_status := 'missing';
    else
      for v_line in select * from public.financial_transaction_lines where revision_id = p_revision_id order by line_number
      loop
        if v_line.line_category not in ('parts','engine_oil','accessories') then continue; end if;
        if v_line.part_id is null then v_cost_status := 'partial'; continue; end if;
        insert into public.financial_inventory_balances (part_id, quantity_on_hand)
        values (v_line.part_id, 0) on conflict (part_id) do nothing;
        select quantity_on_hand into v_balance from public.financial_inventory_balances
        where part_id = v_line.part_id for update;
        if v_balance < v_line.quantity then
          raise exception 'Insufficient verified financial stock for this sale.' using errcode = '55000';
        end if;
        update public.financial_inventory_balances set quantity_on_hand = quantity_on_hand - v_line.quantity, updated_at = now()
        where part_id = v_line.part_id;
        v_movement_id := gen_random_uuid();
        insert into public.financial_inventory_movements (
          movement_id, part_id, movement_kind, quantity_change, transaction_id, revision_id,
          line_id, operation_key, created_by
        ) values (v_movement_id, v_line.part_id, 'sale', -v_line.quantity,
          v_transaction.transaction_id, p_revision_id, v_line.line_id, gen_random_uuid(), v_revision.created_by);
        v_needed := v_line.quantity;
        for v_layer in select * from public.financial_cost_layers
          where part_id = v_line.part_id and quantity_remaining > 0
          order by created_at, cost_layer_id for update
        loop
          exit when v_needed <= 0;
          v_taken := least(v_needed, v_layer.quantity_remaining);
          v_cost := case when v_layer.unit_cost is null then null else round(v_taken * v_layer.unit_cost, 2) end;
          insert into public.financial_cost_allocations (
            sale_line_id, cost_layer_id, movement_id, quantity, unit_cost, extended_cost
          ) values (v_line.line_id, v_layer.cost_layer_id, v_movement_id,
            v_taken, v_layer.unit_cost, v_cost);
          update public.financial_cost_layers set quantity_remaining = quantity_remaining - v_taken
          where cost_layer_id = v_layer.cost_layer_id;
          if v_layer.cost_basis_status in ('estimated','missing') or v_layer.input_gst_eligibility = 'pending' then v_cost_status := 'partial'; end if;
          v_needed := v_needed - v_taken;
        end loop;
        if v_needed > 0 then
          raise exception 'Insufficient FIFO cost-layer quantity for this sale.' using errcode = '55000';
        end if;
      end loop;
    end if;
    update public.financial_transaction_revisions set cost_completeness = v_cost_status where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind = 'sales_return' and not v_had_previous
    and v_transaction.original_transaction_id is not null then
    select r.revision_id into v_original_revision
    from public.financial_transactions t join public.financial_transaction_revisions r using (transaction_id)
    where t.transaction_id = v_transaction.original_transaction_id and t.status = 'submitted'
      and r.revision_status = 'submitted' order by r.revision_number desc limit 1;
    for v_line in select * from public.financial_transaction_lines where revision_id = p_revision_id order by line_number
    loop
      if v_line.line_category not in ('parts','engine_oil','accessories') then continue; end if;
      if v_line.part_id is null then v_cost_status := 'partial'; continue; end if;
      select coalesce(sum(original_line.quantity),0) into v_original_quantity
      from public.financial_transaction_lines original_line
      where original_line.revision_id = v_original_revision and original_line.part_id = v_line.part_id;
      select coalesce(sum(return_line.quantity),0) into v_already_returned
      from (
        select distinct on (return_tx.transaction_id) return_revision.revision_id
        from public.financial_transactions return_tx
        join public.financial_transaction_revisions return_revision using (transaction_id)
        where return_tx.original_transaction_id = v_transaction.original_transaction_id
          and return_tx.transaction_kind = 'sales_return' and return_tx.status = 'submitted'
          and return_revision.revision_status = 'submitted' and return_revision.revision_id <> p_revision_id
        order by return_tx.transaction_id, return_revision.revision_number desc
      ) returned_revisions
      join public.financial_transaction_lines return_line using (revision_id)
      where return_line.part_id = v_line.part_id;
      if v_line.quantity + v_already_returned > v_original_quantity then
        raise exception 'Returned quantity exceeds the original sold quantity.' using errcode = '22023';
      end if;
      insert into public.financial_inventory_balances (part_id, quantity_on_hand)
      values (v_line.part_id, 0) on conflict (part_id) do nothing;
      update public.financial_inventory_balances set quantity_on_hand = quantity_on_hand + v_line.quantity, updated_at = now()
      where part_id = v_line.part_id;
      v_movement_id := gen_random_uuid();
      insert into public.financial_inventory_movements (
        movement_id, part_id, movement_kind, quantity_change, transaction_id, revision_id,
        line_id, operation_key, created_by
      ) values (v_movement_id, v_line.part_id, 'return', v_line.quantity,
        v_transaction.transaction_id, p_revision_id, v_line.line_id, gen_random_uuid(), v_revision.created_by);
      select case when sum(a.quantity) > 0 then sum(a.extended_cost) / sum(a.quantity) else null end
      into v_return_cost
      from public.financial_cost_allocations a
      join public.financial_transaction_lines original_line on original_line.line_id = a.sale_line_id
      where original_line.revision_id = v_original_revision and original_line.part_id = v_line.part_id
        and a.reversal_of_allocation_id is null;
      v_needed := v_line.quantity;
      v_return_extended := 0;
      for v_layer in select a.cost_allocation_id, a.cost_layer_id, a.quantity, a.unit_cost, a.extended_cost,
          a.quantity - coalesce((select sum(reversal.quantity) from public.financial_cost_allocations reversal
            where reversal.reversal_of_allocation_id = a.cost_allocation_id),0) as remaining_quantity
        from public.financial_cost_allocations a
        join public.financial_transaction_lines original_line on original_line.line_id = a.sale_line_id
        where original_line.revision_id = v_original_revision and original_line.part_id = v_line.part_id
          and a.reversal_of_allocation_id is null
        order by a.created_at, a.cost_allocation_id for update of a
      loop
        exit when v_needed <= 0;
        v_taken := least(v_needed, v_layer.remaining_quantity);
        if v_taken <= 0 or v_layer.unit_cost is null then continue; end if;
        v_cost := round(v_taken * v_layer.unit_cost, 2);
        insert into public.financial_cost_allocations (
          sale_line_id, cost_layer_id, movement_id, quantity, unit_cost, extended_cost, reversal_of_allocation_id
        ) values (v_line.line_id, v_layer.cost_layer_id, v_movement_id,
          v_taken, v_layer.unit_cost, v_cost, v_layer.cost_allocation_id);
        v_return_extended := v_return_extended + v_cost;
        v_needed := v_needed - v_taken;
      end loop;
      if v_needed > 0 then v_cost_status := 'partial'; end if;
      if v_line.quantity > 0 and v_return_extended > 0 then
        v_return_cost := round(v_return_extended / v_line.quantity, 4);
      end if;
      insert into public.financial_cost_layers (
        part_id, source_revision_id, source_line_id, source_movement_id, layer_kind,
        quantity_received, quantity_remaining, unit_cost, input_gst_eligibility, cost_basis_status
      ) values (
        v_line.part_id, p_revision_id, v_line.line_id, v_movement_id, 'return',
        v_line.quantity, v_line.quantity, v_return_cost,
        case when v_return_cost is null then 'pending' else 'not_applicable' end,
        case when v_return_cost is null then 'missing' else 'actual' end
      );
      if v_return_cost is null then v_cost_status := 'partial'; end if;
    end loop;
    update public.financial_transaction_revisions set cost_completeness = v_cost_status where revision_id = p_revision_id;
  elsif v_transaction.transaction_kind = 'sales_return' and v_transaction.original_transaction_id is null then
    update public.financial_transaction_revisions set cost_completeness = 'missing' where revision_id = p_revision_id;
  end if;

  update public.financial_transactions set status = 'submitted',
    submitted_by = case when v_is_worker then null else v_actor end, submitted_at = now()
  where transaction_id = v_transaction.transaction_id;
  update public.financial_review_drafts rd set draft_status = 'submitted', updated_at = now()
  where rd.document_id in (select document_id from public.financial_transaction_documents where revision_id = p_revision_id);
  update public.financial_documents d set processing_status = 'submitted'
  where d.document_id in (select document_id from public.financial_transaction_documents where revision_id = p_revision_id);
  update public.financial_upload_receipts r set safe_status = 'submitted', updated_at = now()
  where r.document_id in (select document_id from public.financial_transaction_documents where revision_id = p_revision_id);
  insert into public.financial_audit_events (transaction_id, revision_id, actor_id, event_type, reason, details)
  values (v_transaction.transaction_id, p_revision_id, v_actor,
    case when not v_is_worker and (select private.has_permission('financial.transactions.admin'))
      and exists (select 1 from public.financial_transaction_revisions old
        where old.transaction_id = v_transaction.transaction_id and old.revision_id <> p_revision_id
          and old.revision_status = 'submitted') then 'admin_corrected' else 'submitted' end,
    nullif(btrim(coalesce(p_reason, '')), ''),
    case when v_is_worker then jsonb_build_object('submitted_by', 'restricted_document_worker') else '{}'::jsonb end);
  return jsonb_build_object('transactionId', v_transaction.transaction_id, 'revisionId', p_revision_id, 'status', 'submitted');
end;
$function$;

create or replace function public.void_financial_transaction(p_transaction_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_transaction public.financial_transactions%rowtype;
  v_movement public.financial_inventory_movements%rowtype;
  v_layer public.financial_cost_layers%rowtype;
  v_new_movement uuid;
begin
  if not (select private.has_permission('financial.transactions.admin')) then
    raise exception 'Admin access is required to void a submitted record.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then raise exception 'A void reason is required.' using errcode = '22023'; end if;
  select * into v_transaction from public.financial_transactions
  where transaction_id = p_transaction_id and status = 'submitted' for update;
  if not found then raise exception 'Only a submitted record can be voided.' using errcode = '55000'; end if;
  if exists (select 1 from public.financial_transactions t where t.original_transaction_id = p_transaction_id and t.status = 'submitted'
    and t.transaction_kind in ('sales_return','purchase_return')) then
    raise exception 'Void the linked return first.' using errcode = '55000';
  end if;
  if v_transaction.transaction_kind in ('service_sale','parts_sale') then
    for v_movement in select * from public.financial_inventory_movements
      where transaction_id = p_transaction_id and movement_kind in ('sale','consumption') and quantity_change < 0
    loop
      v_new_movement := gen_random_uuid();
      update public.financial_inventory_balances set quantity_on_hand = quantity_on_hand + abs(v_movement.quantity_change), updated_at = now()
      where part_id = v_movement.part_id;
      insert into public.financial_inventory_movements (
        part_id, movement_kind, quantity_change, transaction_id, revision_id, line_id,
        source_stock_movement_id, operation_key, created_by
      ) values (v_movement.part_id, 'adjustment', abs(v_movement.quantity_change), p_transaction_id,
        v_movement.revision_id, v_movement.line_id, v_movement.source_stock_movement_id,
        gen_random_uuid(), v_actor) returning movement_id into v_new_movement;
      for v_layer in
        select distinct on (a.cost_layer_id) layer.*
        from public.financial_cost_allocations a
        join public.financial_cost_layers layer using (cost_layer_id)
        where a.movement_id = v_movement.movement_id and a.reversal_of_allocation_id is null
          and a.sale_line_id = v_movement.line_id
        order by a.cost_layer_id, a.created_at
      loop
        update public.financial_cost_layers set quantity_remaining = quantity_remaining + (
          select coalesce(sum(a.quantity),0) from public.financial_cost_allocations a
          where a.movement_id = v_movement.movement_id and a.cost_layer_id = v_layer.cost_layer_id
            and a.reversal_of_allocation_id is null and a.sale_line_id = v_movement.line_id
        ) where cost_layer_id = v_layer.cost_layer_id;
      end loop;
    end loop;
  elsif v_transaction.transaction_kind in ('supplier_purchase','sales_return') then
    for v_layer in select * from public.financial_cost_layers
      where source_revision_id in (select revision_id from public.financial_transaction_revisions where transaction_id = p_transaction_id)
    loop
      if v_layer.quantity_remaining <> v_layer.quantity_received then
        raise exception 'Inventory from this record has already been consumed; record a return or adjustment instead.' using errcode = '55000';
      end if;
      update public.financial_inventory_balances set quantity_on_hand = quantity_on_hand - v_layer.quantity_remaining, updated_at = now()
      where part_id = v_layer.part_id and quantity_on_hand >= v_layer.quantity_remaining;
      if not found then raise exception 'The financial stock balance cannot be reversed safely.' using errcode = '55000'; end if;
      v_new_movement := gen_random_uuid();
      insert into public.financial_inventory_movements (
        part_id, movement_kind, quantity_change, transaction_id, revision_id, line_id,
        operation_key, created_by
      ) values (v_layer.part_id, 'adjustment', -v_layer.quantity_remaining,
        p_transaction_id, v_layer.source_revision_id, v_layer.source_line_id,
        gen_random_uuid(), v_actor);
      update public.financial_cost_layers set quantity_remaining = 0 where cost_layer_id = v_layer.cost_layer_id;
    end loop;
  end if;
  update public.financial_transactions set status = 'voided', voided_at = now(), void_reason = btrim(p_reason)
  where transaction_id = p_transaction_id;
  insert into public.financial_audit_events (transaction_id, actor_id, event_type, reason)
  values (p_transaction_id, v_actor, 'voided', btrim(p_reason));
  return jsonb_build_object('transactionId', p_transaction_id, 'status', 'voided');
end;
$function$;

create or replace function public.record_financial_payment(
  p_transaction_id uuid,
  p_idempotency_key uuid,
  p_amount numeric,
  p_payment_kind text,
  p_payment_method text,
  p_paid_at timestamptz,
  p_reference_text text default null,
  p_reverses_payment_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_transaction public.financial_transactions%rowtype;
  v_latest_revision public.financial_transaction_revisions%rowtype;
  v_digest text;
  v_previous_digest text;
  v_existing_payment uuid;
  v_payment_id uuid;
  v_settled numeric(14,2);
  v_reversed numeric(14,2);
  v_original_amount numeric(14,2);
  v_is_admin boolean;
begin
  if v_actor is null or p_idempotency_key is null or p_amount is null or p_amount <= 0
    or p_payment_kind not in ('receipt','supplier_payment','refund','reversal')
    or p_payment_method not in ('cash','upi','card','bank_transfer','other')
    or p_paid_at is null then
    raise exception 'Payment details are not valid.' using errcode = '22023';
  end if;
  v_is_admin := (select private.has_permission('financial.transactions.admin'));
  select * into v_transaction from public.financial_transactions
  where transaction_id = p_transaction_id for update;
  if not found or v_transaction.status <> 'submitted' then
    raise exception 'A submitted financial transaction is required.' using errcode = 'P0002';
  end if;
  select * into v_latest_revision from public.financial_transaction_revisions
  where transaction_id = p_transaction_id and revision_status = 'submitted'
  order by revision_number desc limit 1;
  if v_latest_revision.revision_id is null then raise exception 'A submitted financial revision is required.' using errcode = 'P0002'; end if;
  if not v_is_admin then
    if p_payment_kind <> 'receipt' or v_transaction.created_by <> v_actor
      or v_transaction.transaction_kind not in ('service_sale','parts_sale','sales_return','sales_credit_note')
      or not (select private.has_permission('financial.payment.record_own')) then
      raise exception 'You do not have permission to record this payment.' using errcode = '42501';
    end if;
  end if;
  if p_payment_kind = 'receipt' and v_transaction.transaction_kind not in ('service_sale','parts_sale','sales_return','sales_credit_note') then
    raise exception 'Customer receipts must reference a submitted sale.' using errcode = '22023';
  end if;
  if p_payment_kind = 'supplier_payment' and (not v_is_admin
      or v_transaction.transaction_kind not in ('supplier_purchase','operating_expense')) then
    raise exception 'Supplier payments must reference a purchase or expense.' using errcode = '42501';
  end if;
  if p_payment_kind in ('receipt','supplier_payment') and p_reverses_payment_id is not null then
    raise exception 'A new payment cannot reverse another payment.' using errcode = '22023';
  end if;
  if p_payment_kind <> 'receipt' and (p_reverses_payment_id is null or not v_is_admin) then
    raise exception 'Admin must reference the payment being refunded or reversed.' using errcode = '42501';
  end if;

  v_digest := md5(p_transaction_id::text || p_amount::text || p_payment_kind || p_payment_method || p_paid_at::text || coalesce(p_reverses_payment_id::text,''));
  insert into public.financial_idempotency_keys (actor_id, operation_name, idempotency_key, request_digest)
  values (v_actor, 'record_payment', p_idempotency_key, v_digest)
  on conflict do nothing;
  if not found then
    select request_digest, result_id into v_previous_digest, v_existing_payment
    from public.financial_idempotency_keys where actor_id = v_actor and operation_name = 'record_payment'
      and idempotency_key = p_idempotency_key;
    if v_previous_digest <> v_digest then raise exception 'The payment idempotency key has different data.' using errcode = '22023'; end if;
    if v_existing_payment is not null then return jsonb_build_object('paymentId', v_existing_payment, 'status', 'recorded'); end if;
    raise exception 'The payment is already being recorded.' using errcode = '55000';
  end if;

  if p_payment_kind in ('receipt','supplier_payment') then
    select coalesce(sum(case
      when p.payment_kind = 'receipt' then a.allocated_amount
      when p.payment_kind in ('refund','reversal') and original_payment.payment_kind = 'receipt' then -a.allocated_amount
      else 0 end),0)
    into v_settled from public.financial_payments p
    join public.financial_payment_allocations a using (payment_id)
    left join public.financial_payments original_payment on original_payment.payment_id = p.reverses_payment_id
    where a.transaction_id = p_transaction_id;
    if p_payment_kind = 'receipt' and p_amount > greatest(0, v_latest_revision.grand_total - v_settled) then
      raise exception 'The payment exceeds the remaining balance.' using errcode = '22023';
    end if;
    if p_payment_kind = 'supplier_payment' then
      select coalesce(sum(case
        when p.payment_kind = 'supplier_payment' then a.allocated_amount
        when p.payment_kind in ('refund','reversal') and original_payment.payment_kind = 'supplier_payment' then -a.allocated_amount
        else 0 end),0)
      into v_settled from public.financial_payments p
      join public.financial_payment_allocations a using (payment_id)
      left join public.financial_payments original_payment on original_payment.payment_id = p.reverses_payment_id
      where a.transaction_id = p_transaction_id;
      if p_amount > greatest(0, v_latest_revision.grand_total - v_settled) then
        raise exception 'The supplier payment exceeds the remaining balance.' using errcode = '22023';
      end if;
    end if;
  else
    select amount into v_original_amount from public.financial_payments
    where payment_id = p_reverses_payment_id and transaction_id = p_transaction_id
      and payment_kind in ('receipt','supplier_payment');
    if not found then raise exception 'The referenced receipt was not found.' using errcode = 'P0002'; end if;
    select coalesce(sum(amount),0) into v_reversed from public.financial_payments
    where reverses_payment_id = p_reverses_payment_id and payment_kind in ('refund','reversal');
    if p_amount > v_original_amount - v_reversed then
      raise exception 'The refund exceeds the unreversed receipt amount.' using errcode = '22023';
    end if;
  end if;

  insert into public.financial_payments (
    payment_kind, payment_method, amount, paid_at, reference_text,
    transaction_id, reverses_payment_id, created_by, idempotency_key
  ) values (
    p_payment_kind, p_payment_method, p_amount, p_paid_at,
    nullif(btrim(coalesce(p_reference_text,'')), ''), p_transaction_id,
    p_reverses_payment_id, v_actor, p_idempotency_key
  ) returning payment_id into v_payment_id;
  insert into public.financial_payment_allocations (payment_id, transaction_id, allocated_amount)
  values (v_payment_id, p_transaction_id, p_amount);
  update public.financial_idempotency_keys set result_id = v_payment_id
  where actor_id = v_actor and operation_name = 'record_payment' and idempotency_key = p_idempotency_key;
  insert into public.financial_audit_events (transaction_id, actor_id, event_type, details)
  values (p_transaction_id, v_actor,
    case when p_payment_kind = 'receipt' then 'payment_recorded' else 'payment_reversed' end,
    jsonb_build_object('paymentId', v_payment_id, 'paymentKind', p_payment_kind));
  return jsonb_build_object('paymentId', v_payment_id, 'status', 'recorded');
end;
$function$;

create or replace function public.get_employee_revenue_report(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  if not (select private.has_permission('financial.revenue.read')) then
    raise exception 'Revenue report access is required.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Choose a valid date range of up to one year.' using errcode = '22023';
  end if;
  with latest as (
    select distinct on (t.transaction_id) t.transaction_id, t.transaction_kind, r.revision_id, r.business_date
    from public.financial_transactions t join public.financial_transaction_revisions r using (transaction_id)
    where t.status = 'submitted' and r.revision_status = 'submitted' and r.business_date between p_from and p_to
      and t.transaction_kind in ('service_sale', 'parts_sale', 'sales_return', 'sales_credit_note')
    order by t.transaction_id, r.revision_number desc
  ), revenue as (
    select l.transaction_kind, line.line_category, l.business_date,
      case when l.transaction_kind in ('sales_return', 'sales_credit_note') then -line.taxable_amount else line.taxable_amount end as signed_amount
    from latest l join public.financial_transaction_lines line using (revision_id)
  ), categories as (
    select line_category, sum(signed_amount) as amount from revenue group by line_category
  ), days as (
    select business_date, sum(signed_amount) as amount from revenue group by business_date
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'revenue', coalesce((select sum(signed_amount) from revenue),0),
    'byCategory', coalesce((select jsonb_object_agg(line_category, amount) from categories), '{}'::jsonb),
    'dailyRevenue', coalesce((select jsonb_agg(jsonb_build_object('date', business_date, 'revenue', amount) order by business_date) from days), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$;

create or replace function public.get_admin_financial_report(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  if not (select private.has_permission('financial.reports.admin')) then
    raise exception 'Admin financial reporting access is required.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then
    raise exception 'Choose a valid date range.' using errcode = '22023';
  end if;
  with latest as (
    select distinct on (t.transaction_id) t.transaction_id, t.transaction_kind, r.revision_id,
      r.business_date, r.grand_total, r.taxable_total, r.cgst_total, r.sgst_total,
      r.utgst_total, r.igst_total, r.input_gst_eligibility, r.cost_completeness
    from public.financial_transactions t join public.financial_transaction_revisions r using (transaction_id)
    where t.status = 'submitted' and r.revision_status = 'submitted' and r.business_date between p_from and p_to
    order by t.transaction_id, r.revision_number desc
  ), rev_lines as (
    select l.transaction_id, l.transaction_kind, l.revision_id, l.business_date, l.grand_total,
      l.taxable_total, line.line_id, line.line_category, line.taxable_amount
    from latest l left join public.financial_transaction_lines line using (revision_id)
  ), category_totals as (
    select line_category,
      sum(case when transaction_kind in ('sales_return','sales_credit_note') then -taxable_amount
        when transaction_kind in ('service_sale','parts_sale') then taxable_amount else 0 end) as amount
    from rev_lines group by line_category
  ), revenue_days as (
    select business_date,
      sum(case when transaction_kind in ('sales_return','sales_credit_note') then -taxable_amount
        when transaction_kind in ('service_sale','parts_sale') then taxable_amount else 0 end) as amount
    from rev_lines group by business_date
  ), latest_open as (
    select distinct on (t.transaction_id) t.transaction_id, t.transaction_kind,
      r.business_date, r.grand_total
    from public.financial_transactions t
    join public.financial_transaction_revisions r using (transaction_id)
    where t.status = 'submitted' and r.revision_status = 'submitted' and r.business_date <= p_to
    order by t.transaction_id, r.revision_number desc
  ), sums as (
    select
      coalesce(sum(case when transaction_kind in ('service_sale', 'parts_sale') then taxable_total
        when transaction_kind in ('sales_return', 'sales_credit_note') then -taxable_total else 0 end),0) as revenue,
      coalesce(sum(case when transaction_kind = 'supplier_purchase' then taxable_total
        when transaction_kind in ('purchase_return', 'purchase_credit_note') then -taxable_total else 0 end),0) as purchase_net,
      coalesce(sum(case when transaction_kind = 'supplier_purchase' then grand_total
        when transaction_kind in ('purchase_return', 'purchase_credit_note') then -grand_total else 0 end),0) as purchase_gross,
      coalesce(sum(case when transaction_kind = 'operating_expense'
        then case when input_gst_eligibility = 'eligible_confirmed' then taxable_total else grand_total end
        else 0 end),0) as expense_total
    from latest
  ), cost_data as (
    select coalesce(sum(case when a.reversal_of_allocation_id is null then a.extended_cost else -a.extended_cost end),0) as cogs,
      bool_or(layer.cost_basis_status in ('estimated','missing') or layer.input_gst_eligibility = 'pending'
        or a.extended_cost is null) as cost_uncertain
    from public.financial_cost_allocations a join public.financial_cost_layers layer using (cost_layer_id)
    join public.financial_transaction_lines line on line.line_id = a.sale_line_id
    join latest r on r.revision_id = line.revision_id
    where r.transaction_kind in ('service_sale','parts_sale','sales_return','sales_credit_note')
  ), missing_cost as (
    select count(*) as missing_count from rev_lines r
    where r.transaction_kind in ('service_sale','parts_sale') and r.line_category in ('parts','engine_oil','accessories')
      and (r.line_id is null or not exists (select 1 from public.financial_cost_allocations a
        where a.sale_line_id = r.line_id and a.extended_cost is not null))
  ), expense_tax_status as (
    select bool_or(r.input_gst_eligibility = 'pending') as uncertain
    from latest r where r.transaction_kind = 'operating_expense'
  ), cost_adjustment_status as (
    select bool_or(r.transaction_kind = 'purchase_credit_note'
      or (r.transaction_kind = 'purchase_return' and r.cost_completeness in ('partial','missing'))
      or (r.transaction_kind = 'sales_return' and r.cost_completeness in ('partial','missing'))) as uncertain
    from latest r
  ), collection_data as (
    select coalesce(sum(case
      when p.payment_kind = 'receipt' and t.transaction_kind in ('service_sale','parts_sale','sales_return','sales_credit_note') then a.allocated_amount
      when p.payment_kind in ('refund','reversal') and original_payment.payment_kind = 'receipt' then -a.allocated_amount
      else 0 end),0) as received
    from public.financial_payments p join public.financial_payment_allocations a using (payment_id)
    join public.financial_transactions t on t.transaction_id = a.transaction_id
    left join public.financial_payments original_payment on original_payment.payment_id = p.reverses_payment_id
    where p.paid_at::date between p_from and p_to
  ), outstanding_data as (
    select coalesce(sum(case when r.transaction_kind in ('sales_return','sales_credit_note') then -r.grand_total else r.grand_total end
      - coalesce(payments.net_paid,0)),0) as outstanding
    from latest_open r left join lateral (
      select sum(case
        when p.payment_kind = 'receipt' then a.allocated_amount
        when p.payment_kind in ('refund','reversal') and original_payment.payment_kind = 'receipt' then -a.allocated_amount
        else 0 end) as net_paid
      from public.financial_payments p join public.financial_payment_allocations a using (payment_id)
      left join public.financial_payments original_payment on original_payment.payment_id = p.reverses_payment_id
      where a.transaction_id = r.transaction_id and p.paid_at < (p_to + 1)::timestamptz
    ) payments on true
    where r.transaction_kind in ('service_sale','parts_sale','sales_return','sales_credit_note')
  ), supplier_outstanding_data as (
    select coalesce(sum(case
      when r.transaction_kind in ('supplier_purchase','operating_expense') then r.grand_total
      when r.transaction_kind in ('purchase_return','purchase_credit_note') then -r.grand_total
      else 0 end - coalesce(payments.net_paid,0)),0) as outstanding
    from latest_open r left join lateral (
      select sum(case
        when p.payment_kind = 'supplier_payment' then a.allocated_amount
        when p.payment_kind in ('refund','reversal') and original_payment.payment_kind = 'supplier_payment' then -a.allocated_amount
        else 0 end) as net_paid
      from public.financial_payments p join public.financial_payment_allocations a using (payment_id)
      left join public.financial_payments original_payment on original_payment.payment_id = p.reverses_payment_id
      where a.transaction_id = r.transaction_id and p.paid_at < (p_to + 1)::timestamptz
    ) payments on true
    where r.transaction_kind in ('supplier_purchase','operating_expense','purchase_return','purchase_credit_note')
  ), valuation as (
    select coalesce(sum(layer.quantity_remaining * layer.unit_cost),0) as known_value,
      bool_or(layer.cost_basis_status in ('estimated','missing') or layer.input_gst_eligibility = 'pending'
        or layer.unit_cost is null) as uncertain
    from public.financial_cost_layers layer where layer.quantity_remaining > 0
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'revenue', sums.revenue,
    'revenueByCategory', coalesce((select jsonb_object_agg(line_category, amount) from category_totals), '{}'::jsonb),
    'dailyRevenue', coalesce((select jsonb_agg(jsonb_build_object('date', business_date, 'revenue', amount) order by business_date) from revenue_days), '[]'::jsonb),
    'purchaseNet', sums.purchase_net,
    'purchaseGross', sums.purchase_gross,
    'cogs', cost_data.cogs,
    'grossProfit', case when missing_cost.missing_count = 0 and not coalesce(cost_data.cost_uncertain,false)
        and not coalesce(cost_adjustment_status.uncertain,false)
      then sums.revenue - cost_data.cogs else null end,
    'operatingExpenses', sums.expense_total,
    'operationalNetProfit', case when missing_cost.missing_count = 0
        and not coalesce(cost_data.cost_uncertain,false) and not coalesce(expense_tax_status.uncertain,false)
        and not coalesce(cost_adjustment_status.uncertain,false)
      then sums.revenue - cost_data.cogs - sums.expense_total else null end,
    'paymentsReceived', collection_data.received,
    'outstanding', outstanding_data.outstanding,
    'supplierOutstanding', supplier_outstanding_data.outstanding,
    'inventoryKnownValue', valuation.known_value,
    'inventoryValueComplete', not coalesce(valuation.uncertain,false),
    'profitComplete', missing_cost.missing_count = 0 and not coalesce(cost_data.cost_uncertain,false)
      and not coalesce(expense_tax_status.uncertain,false) and not coalesce(cost_adjustment_status.uncertain,false),
    'costAdjustmentPending', coalesce(cost_adjustment_status.uncertain,false),
    'missingCostLines', missing_cost.missing_count,
    'note', 'Operational net profit is a management measure and is not statutory accounting profit.'
  ) into v_result
  from sums cross join cost_data cross join missing_cost cross join expense_tax_status cross join cost_adjustment_status
    cross join collection_data cross join outstanding_data cross join supplier_outstanding_data cross join valuation;
  return v_result;
end;
$function$;

create or replace function public.get_financial_document_download_path(p_document_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare v_path text;
begin
  select d.storage_object_path into v_path from public.financial_documents d
  where d.document_id = p_document_id
    and (select private.has_permission('financial.documents.admin'));
  return v_path;
end;
$function$;

create or replace function public.set_financial_costing_cutover(
  p_cutover_date date,
  p_operation_key uuid,
  p_opening_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_line jsonb;
  v_part_id uuid;
  v_quantity numeric(14,3);
  v_unit_cost numeric(14,4);
  v_eligibility text;
  v_movement uuid;
  v_digest text;
  v_old_digest text;
  v_result uuid;
begin
  if not (select private.has_permission('financial.costs.read')) then
    raise exception 'Admin costing access is required.' using errcode = '42501';
  end if;
  if p_cutover_date is null or p_operation_key is null or jsonb_typeof(p_opening_lines) <> 'array'
    or jsonb_array_length(p_opening_lines) > 10000 then
    raise exception 'The verified opening inventory details are not valid.' using errcode = '22023';
  end if;
  v_digest := md5(p_cutover_date::text || p_opening_lines::text);
  insert into public.financial_idempotency_keys (actor_id, operation_name, idempotency_key, request_digest)
  values (v_actor, 'costing_cutover', p_operation_key, v_digest) on conflict do nothing;
  if not found then
    select request_digest, result_id into v_old_digest, v_result from public.financial_idempotency_keys
    where actor_id = v_actor and operation_name = 'costing_cutover' and idempotency_key = p_operation_key;
    if v_old_digest <> v_digest then raise exception 'The cutover operation key has different data.' using errcode = '22023'; end if;
    if v_result is not null then return jsonb_build_object('cutoverDate', p_cutover_date, 'status', 'recorded'); end if;
    raise exception 'The costing cutover is already in progress.' using errcode = '55000';
  end if;
  if exists (select 1 from public.financial_costing_settings where singleton and costing_start_date is not null)
    or exists (select 1 from public.financial_inventory_movements) then
    raise exception 'A costing cutover has already been recorded.' using errcode = '55000';
  end if;

  for v_line in select value from jsonb_array_elements(p_opening_lines)
  loop
    v_part_id := (v_line ->> 'partId')::uuid;
    v_quantity := (v_line ->> 'quantity')::numeric;
    v_unit_cost := (v_line ->> 'unitCost')::numeric;
    v_eligibility := v_line ->> 'inputGstEligibility';
    if v_part_id is null or v_quantity <= 0 or v_unit_cost < 0
      or v_eligibility not in ('eligible_confirmed','ineligible_confirmed','pending','not_applicable') then
      raise exception 'Each opening item needs a verified part, quantity, cost and GST input status.' using errcode = '22023';
    end if;
    if exists (select 1 from public.financial_inventory_balances where part_id = v_part_id) then
      raise exception 'Opening inventory contains a duplicate part.' using errcode = '23505';
    end if;
    insert into public.financial_inventory_balances (part_id, quantity_on_hand) values (v_part_id, v_quantity);
    v_movement := gen_random_uuid();
    insert into public.financial_inventory_movements (
      movement_id, part_id, movement_kind, quantity_change, operation_key, created_by
    ) values (v_movement, v_part_id, 'opening', v_quantity, gen_random_uuid(), v_actor);
    insert into public.financial_cost_layers (
      part_id, source_movement_id, layer_kind, quantity_received, quantity_remaining,
      unit_cost, input_gst_eligibility, cost_basis_status
    ) values (
      v_part_id, v_movement, 'opening', v_quantity, v_quantity,
      v_unit_cost, v_eligibility, 'opening_verified'
    );
  end loop;
  update public.financial_costing_settings set costing_start_date = p_cutover_date,
    cutover_verified_by = v_actor, cutover_verified_at = now(), updated_at = now()
  where singleton;
  update public.financial_idempotency_keys set result_id = gen_random_uuid()
  where actor_id = v_actor and operation_name = 'costing_cutover' and idempotency_key = p_operation_key
  returning result_id into v_result;
  insert into public.financial_audit_events (actor_id, event_type, reason, details)
  values (v_actor, 'costing_cutover', 'Verified financial inventory cutover.',
    jsonb_build_object('cutoverDate', p_cutover_date, 'openingItemCount', jsonb_array_length(p_opening_lines)));
  return jsonb_build_object('cutoverDate', p_cutover_date, 'status', 'recorded');
end;
$function$;

-- Worker-side part matching is an exact part-number lookup only. A miss remains
-- unresolved for Admin review; names and vehicle fitment are never inferred.
create or replace function public.find_financial_part_by_number(p_part_number text)
returns uuid
language sql
stable
security definer
set search_path = ''
as $function$
  select part_id from public.parts
  where is_active and lower(part_number) = lower(btrim(coalesce(p_part_number, '')))
  order by part_id limit 1
$function$;

create or replace function private.enforce_financial_history_immutability()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_revision_status text;
  v_revision_id uuid;
begin
  if tg_table_name in ('financial_audit_events','financial_payments','financial_payment_allocations',
      'financial_inventory_movements','financial_cost_allocations','financial_purchase_line_costs') then
    raise exception 'Financial history is append-only.' using errcode = '55000';
  end if;
  if tg_table_name = 'financial_transactions' then
    if tg_op = 'DELETE' then raise exception 'Financial transactions cannot be deleted.' using errcode = '55000'; end if;
    if old.transaction_kind is distinct from new.transaction_kind
      or old.created_by is distinct from new.created_by
      or old.source_mode is distinct from new.source_mode
      or old.original_transaction_id is distinct from new.original_transaction_id then
      raise exception 'Financial transaction identity is immutable.' using errcode = '55000';
    end if;
    return new;
  elsif tg_table_name = 'financial_documents' then
    if tg_op = 'DELETE' then raise exception 'Financial documents cannot be deleted.' using errcode = '55000'; end if;
    if old.uploaded_by is distinct from new.uploaded_by
      or old.original_filename is distinct from new.original_filename
      or old.storage_object_path is distinct from new.storage_object_path
      or old.sha256_checksum is distinct from new.sha256_checksum then
      raise exception 'Financial document identity is immutable.' using errcode = '55000';
    end if;
    return new;
  elsif tg_table_name = 'financial_transaction_revisions' then
    v_revision_status := old.revision_status;
  elsif tg_table_name = 'financial_transaction_lines' then
    v_revision_id := case when tg_op = 'DELETE' then old.revision_id else new.revision_id end;
    select revision_status into v_revision_status from public.financial_transaction_revisions where revision_id = v_revision_id;
  elsif tg_table_name = 'financial_line_taxes' then
    v_revision_id := (select revision_id from public.financial_transaction_lines
      where line_id = case when tg_op = 'DELETE' then old.line_id else new.line_id end);
    select revision_status into v_revision_status from public.financial_transaction_revisions where revision_id = v_revision_id;
  elsif tg_table_name = 'financial_revision_taxes' then
    select revision_status into v_revision_status from public.financial_transaction_revisions
      where revision_id = case when tg_op = 'DELETE' then old.revision_id else new.revision_id end;
  elsif tg_table_name = 'financial_cost_layers' then
    if tg_op = 'DELETE' then raise exception 'Historical cost layers cannot be deleted.' using errcode = '55000'; end if;
    if old.part_id is distinct from new.part_id
      or old.source_revision_id is distinct from new.source_revision_id
      or old.source_line_id is distinct from new.source_line_id
      or old.source_movement_id is distinct from new.source_movement_id
      or old.quantity_received is distinct from new.quantity_received
      or old.unit_cost is distinct from new.unit_cost then
      raise exception 'Historical cost layer values are immutable.' using errcode = '55000';
    end if;
    return new;
  end if;
  if tg_table_name = 'financial_transaction_revisions' then
    if old.revision_status = 'submitted'
      and new.revision_status = old.revision_status
      and old.cost_completeness is distinct from new.cost_completeness
      and (to_jsonb(old) - 'cost_completeness') is not distinct from (to_jsonb(new) - 'cost_completeness') then
      return new;
    end if;
  end if;
  if v_revision_status is distinct from 'draft' then
    raise exception 'Submitted financial revisions and lines are immutable.' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

create trigger financial_transaction_identity_guard
before update or delete on public.financial_transactions
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_document_identity_guard
before update or delete on public.financial_documents
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_revision_immutability_guard
before update or delete on public.financial_transaction_revisions
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_line_immutability_guard
before update or delete on public.financial_transaction_lines
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_purchase_line_costs_append_only_guard
before update or delete on public.financial_purchase_line_costs
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_line_tax_immutability_guard
before update or delete on public.financial_line_taxes
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_revision_tax_immutability_guard
before update or delete on public.financial_revision_taxes
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_cost_layer_immutability_guard
before update or delete on public.financial_cost_layers
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_audit_append_only_guard
before update or delete on public.financial_audit_events
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_payments_append_only_guard
before update or delete on public.financial_payments
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_payment_allocations_append_only_guard
before update or delete on public.financial_payment_allocations
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_inventory_movements_append_only_guard
before update or delete on public.financial_inventory_movements
for each row execute function private.enforce_financial_history_immutability();
create trigger financial_cost_allocations_append_only_guard
before update or delete on public.financial_cost_allocations
for each row execute function private.enforce_financial_history_immutability();

revoke all on function public.create_financial_upload_intake(uuid, text, text, bigint, text) from public, anon;
revoke all on function public.complete_financial_upload(uuid) from public, anon;
revoke all on function public.claim_financial_processing_job(text) from public, anon, authenticated;
revoke all on function public.save_financial_draft(uuid, uuid, jsonb, jsonb, jsonb) from public, anon;
revoke all on function public.submit_financial_revision(uuid, text) from public, anon;
revoke all on function public.void_financial_transaction(uuid, text) from public, anon;
revoke all on function public.record_financial_payment(uuid, uuid, numeric, text, text, timestamptz, text, uuid) from public, anon;
revoke all on function public.get_employee_revenue_report(date, date) from public, anon;
revoke all on function public.get_admin_financial_report(date, date) from public, anon;
revoke all on function public.get_financial_document_download_path(uuid) from public, anon;
revoke all on function public.set_financial_costing_cutover(date, uuid, jsonb) from public, anon;
revoke all on function public.find_financial_part_by_number(text) from public, anon, authenticated;
revoke all on function private.enforce_financial_history_immutability() from public, anon, authenticated;
grant execute on function public.create_financial_upload_intake(uuid, text, text, bigint, text) to authenticated;
grant execute on function public.complete_financial_upload(uuid) to authenticated;
grant execute on function public.claim_financial_processing_job(text) to service_role;
grant execute on function public.save_financial_draft(uuid, uuid, jsonb, jsonb, jsonb) to authenticated, service_role;
grant execute on function public.submit_financial_revision(uuid, text) to authenticated, service_role;
grant execute on function public.void_financial_transaction(uuid, text) to authenticated;
grant execute on function public.record_financial_payment(uuid, uuid, numeric, text, text, timestamptz, text, uuid) to authenticated;
grant execute on function public.get_employee_revenue_report(date, date) to authenticated;
grant execute on function public.get_admin_financial_report(date, date) to authenticated;
grant execute on function public.get_financial_document_download_path(uuid) to authenticated;
grant execute on function public.set_financial_costing_cutover(date, uuid, jsonb) to authenticated;
grant execute on function public.find_financial_part_by_number(text) to service_role;

commit;
