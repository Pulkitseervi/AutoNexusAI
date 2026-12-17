begin;

create or replace function private.reject_duplicate_submitted_financial_transaction()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_business_date date;
  v_invoice_reference text;
begin
  if new.status <> 'submitted' or old.status = 'submitted' then
    return new;
  end if;

  select revision.business_date, revision.invoice_reference
  into v_business_date, v_invoice_reference
  from public.financial_transaction_revisions as revision
  where revision.transaction_id = new.transaction_id
    and revision.revision_status = 'submitted'
  order by revision.revision_number desc
  limit 1;

  if v_invoice_reference is not null and exists (
    select 1
    from public.financial_transactions as existing
    join lateral (
      select revision.business_date, revision.invoice_reference
      from public.financial_transaction_revisions as revision
      where revision.transaction_id = existing.transaction_id
        and revision.revision_status = 'submitted'
      order by revision.revision_number desc
      limit 1
    ) as existing_revision on true
    where existing.transaction_id <> new.transaction_id
      and existing.status = 'submitted'
      and existing.transaction_kind = new.transaction_kind
      and existing_revision.business_date = v_business_date
      and lower(btrim(existing_revision.invoice_reference)) = lower(btrim(v_invoice_reference))
  ) then
    raise exception 'A submitted financial record already uses this invoice reference and date.'
      using errcode = '23505';
  end if;

  return new;
end;
$function$;

revoke all on function private.reject_duplicate_submitted_financial_transaction()
  from public, anon, authenticated;

create trigger financial_transaction_duplicate_submission_guard
before update of status on public.financial_transactions
for each row
execute function private.reject_duplicate_submitted_financial_transaction();

commit;
