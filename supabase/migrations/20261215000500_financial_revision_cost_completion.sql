begin;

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
    select revision_status into v_revision_status
    from public.financial_transaction_revisions where revision_id = v_revision_id;
  elsif tg_table_name = 'financial_line_taxes' then
    v_revision_id := (select revision_id from public.financial_transaction_lines
      where line_id = case when tg_op = 'DELETE' then old.line_id else new.line_id end);
    select revision_status into v_revision_status
    from public.financial_transaction_revisions where revision_id = v_revision_id;
  elsif tg_table_name = 'financial_revision_taxes' then
    select revision_status into v_revision_status
    from public.financial_transaction_revisions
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

commit;
