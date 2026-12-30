-- Editing invoices past their due date, against the real database, inside a transaction that is rolled back. Run it
-- after the migration 20270108137570; every row of the last result must have ok = true.
--
-- Every real Package whose invoice is overdue with nothing paid is tried: taking a cell (or an Option) off it and
-- adding a difference line. Then one of them is edited for real, and the other payment states are refused.

begin;

set local lock_timeout = '5s';

create temporary table so_results (step serial primary key, name text not null, ok boolean not null, detail text)
on commit drop;

create function pg_temp.attempt(p_sql text) returns text language plpgsql as $$
declare
  v_result text;
begin
  execute p_sql into v_result;
  return 'ok:' || coalesce(v_result, '');
exception when others then
  return 'err:' || sqlstate || ':' || sqlerrm;
end;
$$;

create temporary table so_packages on commit drop as
select package.id, sync.invoice_number, sync.qbo_state, sync.qbo_balance = sync.qbo_total as nothing_paid,
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1) as actor,
  invoice.net_amount,
  exists (select 1 from valtrim.price_adjustment_lines line where line.package_id = package.id) as price_changes,
  (select count(*) from valtrim.package_draws cell where cell.package_id = package.id) as cells,
  (select count(*) from valtrim.package_options unit where unit.package_id = package.id) as options,
  -- The cells kept: all but the last one, when there is more than one.
  (select jsonb_agg(jsonb_build_object('lot_id', cell.lot_id, 'draw_number', cell.draw_number))
    from (select *, row_number() over (order by draw_number desc, lot_id desc) as position
      from valtrim.package_draws where package_id = package.id) cell
    where cell.position > 1
      or (select count(*) from valtrim.package_draws other where other.package_id = package.id) = 1) as kept,
  coalesce((select jsonb_agg(jsonb_build_object('lot_id', line.lot_id, 'event_type', line.hardware_event_type::text))
    from valtrim.package_hardware_lines line where line.package_id = package.id), '[]') as hardware,
  coalesce((select jsonb_agg(jsonb_build_object('lot_id', unit.lot_id, 'option_id', unit.option_id, 'unit_no', unit.unit_no))
    from (select * from valtrim.package_options where package_id = package.id order by lot_id, option_id, unit_no limit 1) unit
    where (select count(*) from valtrim.package_draws other where other.package_id = package.id) = 1), '[]') as released
from valtrim.draw_packages package
join valtrim.quickbooks_invoice_syncs sync on sync.package_id = package.id and sync.status = 'CREATED'
  and not sync.update_pending
join valtrim.invoices invoice on invoice.package_id = package.id
where package.package_type = 'DRAW' and package.workflow_status = 'AWAITING_PAYMENT'
  and package.quickbooks_status = 'CREATED' and sync.qbo_state in ('OVERDUE', 'PARTIALLY_PAID');

create function pg_temp.edit(p_id bigint, p_dry boolean) returns text language sql as $$
  select pg_temp.attempt(format(
    'select valtrim.edit_invoiced_draw_package(%L, %s, %L::jsonb, %L::jsonb, %L::jsonb, ''validation'', %L, %L)::text',
    actor, id, kept, hardware, released, (select notes from valtrim.draw_packages where draw_packages.id = p_id), p_dry))
  from so_packages where id = p_id;
$$;

create function pg_temp.difference(p_id bigint) returns text language sql as $$
  select pg_temp.attempt(format(
    'select valtrim.set_invoice_difference(%L, %s, ''Validation'', -0.07, null, true)::text', actor, id))
  from so_packages where id = p_id;
$$;

create temporary table so_out on commit drop as
select id, invoice_number, qbo_state, nothing_paid, price_changes, cells, options, net_amount,
  pg_temp.edit(id, true) as edit, pg_temp.difference(id) as difference
from so_packages;

insert into so_results (name, ok, detail)
select 'Invoice ' || invoice_number || ', overdue with nothing paid, can be edited',
  case when price_changes then edit like '%price differences%'
    else edit like 'ok:%' and (substr(edit, 4)::jsonb -> 'next' ->> 'net')::numeric < net_amount end,
  case when edit like 'ok:%' then net_amount || ' -> ' || (substr(edit, 4)::jsonb -> 'next' ->> 'net') else edit end
from so_out where qbo_state = 'OVERDUE' and nothing_paid order by invoice_number;

insert into so_results (name, ok, detail)
select 'Their difference line can be changed', count(*) > 0 and bool_and(difference like 'ok:%'),
  count(*) || ' tried; ' || coalesce(string_agg(invoice_number || ' ' || difference, '; ') filter (where difference not like 'ok:%'), 'none refused')
from so_out where qbo_state = 'OVERDUE' and nothing_paid;

insert into so_results (name, ok, detail)
select 'An invoice with a partial payment is still refused, for both',
  count(*) > 0 and bool_and(edit like 'err:23514:%payment or credit%' and difference like 'err:23514:%payment or credit%'),
  count(*) || ' tried'
from so_out where qbo_state = 'PARTIALLY_PAID';

-- The other states, on one of the overdue ones, with the balance equal to the total so only the state decides.
create function pg_temp.with_state(p_id bigint, p_state text) returns text language plpgsql as $$
declare
  v_out text;
begin
  begin
    update valtrim.quickbooks_invoice_syncs set qbo_state = p_state where package_id = p_id;
    v_out := pg_temp.edit(p_id, true);
    raise exception 'undo' using errcode = 'P0009';
  exception when sqlstate 'P0009' then
    return v_out;
  end;
end;
$$;

create temporary table so_one on commit drop as
select id from so_out where qbo_state = 'OVERDUE' and nothing_paid and not price_changes and cells > 1
order by cells, id limit 1;

insert into so_results (name, ok, detail)
select state || ' is still refused', out like 'err:23514:%payment or credit%', left(out, 160)
from so_one, unnest(array['PARTIALLY_PAID', 'PAID', 'CLOSED', 'VOIDED', 'DELETED']) as state,
  lateral (select pg_temp.with_state(so_one.id, state) as out) tried;

-- One for real (rolled back at the end), up to telling QuickBooks.
create temporary table so_real on commit drop as select id, pg_temp.edit(id, false) as edit from so_one;

insert into so_results (name, ok, detail)
select 'The real edit lowers the invoice and waits for QuickBooks, with the same invoice number',
  edit like 'ok:%' and sync.update_pending and sync.invoice_number = package.invoice_number
    and invoice.net_amount < package.net_amount,
  package.net_amount || ' -> ' || invoice.net_amount || case when edit like 'ok:%' then '' else ' ' || edit end
from so_real
join so_packages package using (id)
join valtrim.quickbooks_invoice_syncs sync on sync.package_id = so_real.id
join valtrim.invoices invoice on invoice.package_id = so_real.id;

-- In two statements: one that also read the row would still see it as it was before the function changed it.
create temporary table so_done on commit drop as
select so_real.id, pg_temp.attempt(format(
  'select valtrim.complete_quickbooks_invoice_update(%s, ''9'', %s, (select payload from valtrim.quickbooks_invoice_syncs where package_id = %s))::text',
  so_real.id, invoice.net_amount, so_real.id)) as done
from so_real join valtrim.invoices invoice on invoice.package_id = so_real.id;

insert into so_results (name, ok, detail)
select 'QuickBooks answering completes it, still overdue and with nothing paid',
  done like 'ok:%' and not sync.update_pending and sync.qbo_balance = invoice.net_amount
    and sync.qbo_total = invoice.net_amount and sync.qbo_state = 'OVERDUE',
  done || ', total ' || sync.qbo_total || ', balance ' || sync.qbo_balance || ', ' || sync.qbo_state
from so_done join valtrim.quickbooks_invoice_syncs sync on sync.package_id = so_done.id
join valtrim.invoices invoice on invoice.package_id = so_done.id;

insert into so_results (name, ok)
select 'Only the service role can run them', bool_and(
  not has_function_privilege('authenticated', oid, 'execute') and not has_function_privilege('anon', oid, 'execute')
  and has_function_privilege('service_role', oid, 'execute'))
from pg_proc where oid in (
  'valtrim.edit_invoiced_draw_package(uuid, bigint, jsonb, jsonb, jsonb, text, text, boolean, jsonb)'::regprocedure,
  'valtrim.set_invoice_difference(uuid, bigint, text, numeric, text, boolean)'::regprocedure);

select step, name, ok, detail from so_results order by step;

rollback;
