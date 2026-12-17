begin;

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

commit;
