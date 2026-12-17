begin;

create or replace function public.complete_financial_upload(p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_document public.financial_documents%rowtype;
  v_existing_job public.financial_processing_jobs%rowtype;
  v_safe_status text;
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
    return jsonb_build_object('documentId', v_document.document_id,
      'status', coalesce(v_safe_status, 'uploaded'), 'alreadyQueued', true);
  end if;

  insert into public.financial_processing_jobs (document_id, idempotency_key)
  values (v_document.document_id, v_document.document_id);
  update public.financial_documents set processing_status = 'queued'
  where document_id = v_document.document_id;
  update public.financial_upload_receipts
  set safe_status = 'processing', updated_at = now()
  where document_id = v_document.document_id;
  return jsonb_build_object('documentId', v_document.document_id, 'status', 'processing',
    'alreadyQueued', false);
end;
$function$;

alter table public.financial_audit_events
  drop constraint if exists financial_audit_events_event_type_check;
alter table public.financial_audit_events
  add constraint financial_audit_events_event_type_check check (event_type in (
    'draft_created', 'draft_updated', 'submitted', 'admin_corrected', 'voided',
    'document_uploaded', 'processing_started', 'processing_completed', 'processing_failed',
    'processing_requeued', 'payment_recorded', 'payment_reversed', 'cost_allocated', 'costing_cutover'
  ));

create or replace function public.retry_financial_document_processing(p_document_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_document public.financial_documents%rowtype;
  v_job public.financial_processing_jobs%rowtype;
begin
  if v_actor is null or not (select private.has_permission('financial.upload.create')) then
    raise exception 'You do not have permission to retry document processing.' using errcode = '42501';
  end if;

  select * into v_document
  from public.financial_documents
  where document_id = p_document_id
    and (uploaded_by = v_actor or (select private.has_permission('financial.documents.admin')))
  for update;
  if not found then
    raise exception 'The document was not found.' using errcode = 'P0002';
  end if;
  if v_document.processing_status not in ('failed', 'admin_exception') then
    raise exception 'Only failed documents can be retried.' using errcode = '55000';
  end if;

  select * into v_job from public.financial_processing_jobs
  where document_id = p_document_id for update;
  if not found or v_job.status not in ('failed', 'exception') then
    raise exception 'The document processing job is not available for retry.' using errcode = '55000';
  end if;

  update public.financial_processing_jobs
  set status = 'queued',
      attempt_count = 0,
      available_at = now(),
      locked_at = null,
      locked_by = null,
      last_error_code = null,
      completed_at = null
  where job_id = v_job.job_id;
  update public.financial_documents
  set processing_status = 'queued', processed_at = null
  where document_id = p_document_id;
  update public.financial_upload_receipts
  set safe_status = 'processing', updated_at = now()
  where document_id = p_document_id;
  insert into public.financial_audit_events (document_id, actor_id, event_type)
  values (p_document_id, v_actor, 'processing_requeued');

  return jsonb_build_object('documentId', p_document_id, 'status', 'processing');
end;
$function$;

revoke all on function public.retry_financial_document_processing(uuid) from public, anon;
grant execute on function public.retry_financial_document_processing(uuid) to authenticated;

commit;
