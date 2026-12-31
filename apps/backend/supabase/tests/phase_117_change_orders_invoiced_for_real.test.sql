-- An Extra / CO is invoiced when its invoice exists, not when it has a Package (20270108137520). It needs a database
-- with an approved Extra / CO on a Draft Package; all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

create temp table picked as
select overview.id, overview.invoice_package_id as package_id, overview.invoice_package_number::text as number
from valtrim.change_order_overview overview
join valtrim.draw_packages package on package.id = overview.invoice_package_id
where overview.status = 'APPROVED' and overview.total_amount > 0 and package.workflow_status = 'DRAFT'
order by overview.id limit 1;
create function pg_temp.pending() returns jsonb language sql as $$
  select item from jsonb_array_elements(private.change_orders_to_invoice(current_date) -> 'orders') item
  where (item ->> 'id')::bigint = (select id from picked)
$$;
create function pg_temp.invoiced(p_workflow text, p_quickbooks text, p_environment text) returns boolean language sql as $$
  select private.change_order_package_is_invoiced(jsonb_populate_record(package, jsonb_build_object(
    'workflow_status', p_workflow, 'quickbooks_status', p_quickbooks, 'quickbooks_environment', p_environment)))
  from valtrim.draw_packages package where package.id = (select package_id from picked)
$$;

select is((select count(*) from picked), 1::bigint, 'There is one to try with');
select is(pg_temp.pending() ->> 'packageNumber', (select number from picked), 'On a Draft Package it is still to invoice, and says which Package');
select is((select (r ->> 'count')::int from private.change_orders_to_invoice(current_date) r),
  (select jsonb_array_length(r -> 'orders') from private.change_orders_to_invoice(current_date) r), 'The count is the number of rows');
select is((select (r ->> 'total')::numeric from private.change_orders_to_invoice(current_date) r),
  (select sum((item ->> 'amount')::numeric) from private.change_orders_to_invoice(current_date) r, jsonb_array_elements(r -> 'orders') item), 'The total is their sum');

select ok(not pg_temp.invoiced('DRAFT', 'NOT_CREATED', null), 'A Draft with no invoice is not invoiced');
select ok(not pg_temp.invoiced('DRAFT', 'SYNC_ERROR', 'production'), 'Nor one QuickBooks refused');
select ok(not pg_temp.invoiced('AWAITING_PAYMENT', 'VOIDED', 'production'), 'Nor a voided one');
select ok(not pg_temp.invoiced('AWAITING_PAYMENT', 'CREATED', 'sandbox'), 'Nor a Test one');
select ok(pg_temp.invoiced('AWAITING_PAYMENT', 'CREATED', 'production'), 'A real one is');
select ok(pg_temp.invoiced('AWAITING_PAYMENT', 'NOT_CREATED', null), 'One moved on by hand is');
select ok(pg_temp.invoiced('PAID_CLOSED', 'VOIDED', 'production'), 'A paid one is');

select ok(not exists (
  select 1 from jsonb_array_elements(private.change_orders_to_invoice(current_date) -> 'orders') item
  join valtrim.change_order_overview overview on overview.id = (item ->> 'id')::bigint
  join valtrim.draw_packages package on package.id = overview.invoice_package_id
  where private.change_order_package_is_invoiced(package)), 'None with an invoice is in the list');
select ok(not has_function_privilege('authenticated', 'private.change_order_package_is_invoiced(valtrim.draw_packages)', 'execute'), 'The rule is not called from the app');
select ok(not has_function_privilege('authenticated', 'private.change_orders_to_invoice(date)', 'execute'), 'Nor the list');
select * from finish();
rollback;
