begin;

-- An Extra / CO counted as invoiced as soon as it had a Package, even a Draft whose invoice nobody created, so it was
-- left out of the email of what is still to invoice. Now it is invoiced once there is an invoice: in QuickBooks (neither a Test nor a voided one counts), or outside the app, when the Package was moved on from Draft by hand.
-- The same rule as `invoiceStateOf` in the frontend.
create function private.change_order_package_is_invoiced(p_package valtrim.draw_packages)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case
    when p_package.workflow_status = 'PAID_CLOSED' then true
    when p_package.quickbooks_status = 'VOIDED' then false
    when p_package.quickbooks_status = 'CREATED' then p_package.quickbooks_environment is distinct from 'sandbox'
    else p_package.workflow_status <> 'DRAFT'
  end
$$;

revoke all on function private.change_order_package_is_invoiced(valtrim.draw_packages) from public, anon, authenticated;

-- As in 20270108137470, with the ones whose Package has no invoice yet (`packageNumber` says which Package).
create or replace function private.change_orders_to_invoice(p_today date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with line_dates as (
    select line.change_order_id,
      coalesce(
        (select max(event.scheduled_date)
         from valtrim.change_order_event_lots link
         join valtrim.change_order_events event on event.id = link.event_id
         where link.line_id = line.id),
        line.billing_event_date
      ) as work_date
    from valtrim.change_order_lines line
  ),
  dates as (
    select change_order_id, max(work_date) as last_date, bool_and(work_date is not null) as all_dated
    from line_dates group by change_order_id
  ),
  pending as (
    select overview.id, overview.change_order_number, overview.po_co_number, overview.builder_name, overview.job_code,
      overview.community, overview.total_amount,
      (change_order.approved_at at time zone 'America/Los_Angeles')::date as approved_on,
      case when dates.all_dated then dates.last_date end as work_date,
      case
        when not coalesce(dates.all_dated, false) then 'NO_DATE'
        when dates.last_date <= p_today then 'DONE'
        else 'SCHEDULED'
      end as state,
      overview.invoice_package_number
    from valtrim.change_order_overview overview
    join valtrim.change_orders change_order on change_order.id = overview.id
    left join dates on dates.change_order_id = overview.id
    left join valtrim.draw_packages package on package.id = overview.invoice_package_id
    where overview.status = 'APPROVED' and overview.total_amount > 0
      and (package.id is null or not private.change_order_package_is_invoiced(package))
  )
  select jsonb_build_object(
    'count', count(*),
    'total', coalesce(sum(total_amount), 0),
    'orders', coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'number', change_order_number, 'poCoNumber', po_co_number, 'builder', builder_name, 'jobCode', job_code,
      'community', community, 'amount', total_amount, 'approvedOn', approved_on, 'daysApproved', p_today - approved_on,
      'workDate', work_date, 'state', state,
      'packageNumber', invoice_package_number
    ) order by builder_name, job_code, approved_on, id), '[]')
  )
  from pending
$$;

commit;
