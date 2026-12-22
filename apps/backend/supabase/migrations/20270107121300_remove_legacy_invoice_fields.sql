-- Removes the internal invoicing that QuickBooks replaced.
--
-- valtrim.invoices keeps one row per Package with its amounts (gross, retention, wrap, net): those are used.
-- Its other fields come from the invoicing the app did before QuickBooks and are never set any more: status is
-- DRAFT on every row, invoice_number, invoice_date and due_date are always empty, paid_amount is always 0, and
-- valtrim.invoice_payments is empty. The real invoice (number, dates, balance, payments) is
-- valtrim.quickbooks_invoice_syncs. Features kept picking the old fields up by mistake (Home's Pending
-- collection showed $0.00), so they go:
--
-- 1. The checks that read them always passed (status = 'DRAFT', number and dates empty, nothing paid). They are
--    taken out of the functions that hold them. Each function is read back, the checks are removed by exact
--    patterns, and it is created again; the migration stops (and rolls back) if a pattern is not found exactly
--    as many times as expected. Nothing else in those functions changes.
-- 2. validate_package_status_change (the old status rule of draw_packages) no longer reads the invoice status.
-- 3. draw_package_overview (used by no code) is recreated without the removed columns.
-- 4. The due-date trigger, valtrim.invoice_payments and the old functions issue_invoice, submit_draw_package and
--    recalculate_invoice_payment (revoked and called nowhere) are dropped.
-- 5. The columns, their checks and the type invoice_status are dropped.
-- 6. At the end no function of valtrim or private may still name them.
--
-- draw_packages.status is a different column and stays: 'VOIDED' there marks a voided Package.

begin;

-- Removes `pattern` from `definition` (or puts `replacement` in its place), when it appears exactly `expected`
-- times; otherwise stops naming the function.
create function pg_temp.strip(p_definition text, p_function text, p_pattern text, p_expected integer, p_replacement text default '')
returns text
language plpgsql
as $$
declare
  v_found integer;
begin
  select count(*) into v_found from regexp_matches(p_definition, p_pattern, 'g');
  if v_found <> p_expected then
    raise exception '% holds % match(es) of %, % expected.', p_function, v_found, p_pattern, p_expected;
  end if;
  return regexp_replace(p_definition, p_pattern, p_replacement, 'g');
end;
$$;

do $strip$
declare
  -- The patterns, as they are written in the functions.
  c_select_all constant text := ',\s*invoice\.status as invoice_status,\s*invoice\.invoice_number,\s*invoice\.invoice_date,\s*invoice\.paid_amount';
  c_select_paid constant text := ',\s*invoice\.paid_amount(\s+into\s)';
  c_record_status constant text := '\s+or v_\w+\.invoice_status <> ''DRAFT''';
  c_record_number constant text := '\s+or v_\w+\.invoice_number is not null';
  c_record_date constant text := '\s+or v_\w+\.invoice_date is not null';
  c_record_paid constant text := '\s+or v_\w+\.paid_amount <> 0';
  c_payments_by_package constant text := '\s+or exists \(\s*select 1\s+from valtrim\.invoice_payments payment\s+join valtrim\.invoices invoice on invoice\.id = payment\.invoice_id\s+where invoice\.package_id = p_\w+\s*\)';
  c_payments_by_invoice_record constant text := '\s+or exists \(\s*select 1 from valtrim\.invoice_payments payment\s+where payment\.invoice_id = v_invoice\.id\s*\)';
  c_join_status constant text := '\s+and invoice\.status = ''DRAFT''';
  c_join_number constant text := '\s+and invoice\.invoice_number is null';
  c_join_date constant text := '\s+and invoice\.invoice_date is null';
  c_join_paid constant text := '\s+and invoice\.paid_amount = 0';
  c_join_payments constant text := '\s+and not exists \(\s*select 1 from valtrim\.invoice_payments payment\s+where payment\.invoice_id = invoice\.id\s*\)';
  v_function text;
  v_def text;
begin
  -- Correcting a draft Package (cancel, transfer): two records, v_target and v_source.
  v_function := 'private.correct_draw_invoice_package(text, bigint, bigint, jsonb, text, text)';
  v_def := pg_get_functiondef(v_function::regprocedure);
  v_def := pg_temp.strip(v_def, v_function, c_select_all, 2);
  v_def := pg_temp.strip(v_def, v_function, c_record_status, 2);
  v_def := pg_temp.strip(v_def, v_function, c_record_number, 2);
  v_def := pg_temp.strip(v_def, v_function, c_record_date, 2);
  v_def := pg_temp.strip(v_def, v_function, c_record_paid, 2);
  v_def := pg_temp.strip(v_def, v_function, c_payments_by_package, 2);
  execute v_def;

  -- Removing a Payment Schedule or a Release from a draft Package.
  foreach v_function in array array['private.delete_package_payment_schedule(bigint)', 'private.delete_package_release(bigint)'] loop
    v_def := pg_get_functiondef(v_function::regprocedure);
    v_def := pg_temp.strip(v_def, v_function, c_select_all, 1);
    v_def := pg_temp.strip(v_def, v_function, c_record_status, 1);
    v_def := pg_temp.strip(v_def, v_function, c_record_number, 1);
    v_def := pg_temp.strip(v_def, v_function, c_record_date, 1);
    v_def := pg_temp.strip(v_def, v_function, c_record_paid, 1);
    execute v_def;
  end loop;

  -- Detaching, voiding and resetting a QuickBooks invoice.
  foreach v_function in array array[
    'valtrim.detach_voided_quickbooks_invoice(bigint, uuid)',
    'valtrim.void_quickbooks_invoice_sync(bigint, uuid)',
    'valtrim.reset_quickbooks_test_invoice(bigint, uuid, text)'
  ] loop
    v_def := pg_get_functiondef(v_function::regprocedure);
    v_def := pg_temp.strip(v_def, v_function, c_select_paid, 1, '\1');
    v_def := pg_temp.strip(v_def, v_function, c_record_paid, 1);
    v_def := pg_temp.strip(v_def, v_function, c_payments_by_package, 1);
    execute v_def;
  end loop;

  -- Editing an invoiced Package and its difference line.
  foreach v_function in array array[
    'valtrim.edit_invoiced_draw_package(uuid, bigint, jsonb, jsonb, jsonb, text, text, boolean, jsonb)',
    'valtrim.set_invoice_difference(uuid, bigint, text, numeric, text, boolean)'
  ] loop
    v_def := pg_get_functiondef(v_function::regprocedure);
    v_def := pg_temp.strip(v_def, v_function, c_record_paid, 1);
    v_def := pg_temp.strip(v_def, v_function, c_payments_by_invoice_record, 1);
    execute v_def;
  end loop;

  -- Whether a draft Draw Package can be recalculated.
  v_function := 'private.draw_package_can_be_recalculated(bigint)';
  v_def := pg_get_functiondef(v_function::regprocedure);
  v_def := pg_temp.strip(v_def, v_function, c_join_status, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_number, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_date, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_paid, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_payments, 1);
  execute v_def;

  -- The guards on the lines of a Package.
  v_function := 'valtrim.reject_package_line_change()';
  v_def := pg_get_functiondef(v_function::regprocedure);
  v_def := pg_temp.strip(v_def, v_function, c_join_status, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_number, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_date, 1);
  v_def := pg_temp.strip(v_def, v_function, c_join_paid, 2);
  v_def := pg_temp.strip(v_def, v_function, c_join_payments, 2);
  execute v_def;

  foreach v_function in array array['valtrim.reject_package_hardware_line_change()', 'valtrim.reject_package_utility_line_change()'] loop
    v_def := pg_get_functiondef(v_function::regprocedure);
    v_def := pg_temp.strip(v_def, v_function, c_join_paid, 1);
    v_def := pg_temp.strip(v_def, v_function, c_join_payments, 1);
    execute v_def;
  end loop;

  -- The values a Release is filled with: the invoice number was always empty (the Release asks QuickBooks).
  v_function := 'private.get_package_release_values(bigint)';
  v_def := pg_get_functiondef(v_function::regprocedure);
  v_def := pg_temp.strip(v_def, v_function, 'select invoice\.invoice_number,\s+invoice\.gross_amount', 1, 'select invoice.gross_amount');
  v_def := pg_temp.strip(v_def, v_function, '\s+''invoice_number'', v_invoice\.invoice_number,', 1);
  execute v_def;
end;
$strip$;

-- The old status rule of draw_packages, without the invoice status (its INVOICED and PAID steps are not used:
-- a Package's state is workflow_status).
create or replace function valtrim.validate_package_status_change()
returns trigger
language plpgsql
set search_path to 'valtrim', 'pg_catalog'
as $$
begin
  if new.status is not distinct from old.status then
    return new;
  end if;

  if not (
    (old.status = 'DRAFT' and new.status in ('READY', 'VOIDED'))
    or (old.status = 'READY' and new.status in ('DRAFT', 'INVOICED', 'VOIDED'))
    or (old.status = 'INVOICED' and new.status in ('SUBMITTED', 'VOIDED'))
    or (old.status = 'SUBMITTED' and new.status in ('PAID', 'VOIDED'))
  ) then
    raise exception 'Transicion de package no permitida: % -> %', old.status, new.status;
  end if;

  if new.status = 'READY' and not exists (
    select 1 from package_draws where package_id = new.id
  ) then
    raise exception 'Un package sin lineas no puede marcarse READY';
  end if;

  if new.status = 'SUBMITTED' then
    if new.submitted_at is null or new.submitted_by is null then
      raise exception 'Submitted date y user son obligatorios';
    end if;
    if exists (
      select 1 from package_documents
      where package_id = new.id and is_required
        and status not in ('COMPLETE', 'WAIVED')
    ) then
      raise exception 'Todos los documentos requeridos deben estar completos o waived';
    end if;
  end if;

  return new;
end;
$$;

-- The Package overview, without the removed columns.
drop view valtrim.draw_package_overview;

create view valtrim.draw_package_overview with (security_invoker = true) as
select
  package.id,
  package.package_number,
  package.package_date,
  package.status,
  package.builder_id,
  builder.name as builder_name,
  package.job_id,
  job.code as job_code,
  package.phase_id,
  phase.code as phase_code,
  invoice.id as invoice_id,
  invoice.gross_amount,
  invoice.retention_amount,
  invoice.wrap_amount,
  invoice.net_amount,
  count(distinct package_draw.lot_id) as lot_count,
  count(*) as line_count
from valtrim.draw_packages package
join valtrim.builders builder on builder.id = package.builder_id
join valtrim.jobs job on job.id = package.job_id
join valtrim.phases phase on phase.id = package.phase_id
join valtrim.invoices invoice on invoice.package_id = package.id
left join valtrim.package_draws package_draw on package_draw.package_id = package.id
group by package.id, builder.name, job.code, phase.code, invoice.id;

revoke all on table valtrim.draw_package_overview from public, anon, authenticated;
grant all on table valtrim.draw_package_overview to service_role;

-- The due date, the internal payments and the old invoicing functions.
drop trigger invoices_prepare on valtrim.invoices;
drop function valtrim.prepare_invoice();
drop table valtrim.invoice_payments;
drop function valtrim.recalculate_invoice_payment();
drop function valtrim.issue_invoice(bigint, text, date, uuid);
drop function valtrim.submit_draw_package(bigint, uuid);

-- The columns and their checks.
alter table valtrim.invoices
  drop constraint invoices_check1,
  drop constraint invoices_check,
  drop column status,
  drop column invoice_number,
  drop column invoice_date,
  drop column due_date,
  drop column paid_amount;

drop type valtrim.invoice_status;

comment on table valtrim.invoices is
  'The amounts of each Package (gross, retention, wrap, net). The invoice itself (number, dates, balance, payments) is valtrim.quickbooks_invoice_syncs.';

-- Nothing may still name what was removed.
do $check$
declare
  v_left text;
begin
  select string_agg(n.nspname || '.' || p.proname, ', ' order by p.proname)
  into v_left
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('valtrim', 'private')
    and p.prokind = 'f'
    and pg_get_functiondef(p.oid) ~ '(invoice_payments|invoice_status|\minvoice\.(status|invoice_number|invoice_date|due_date|paid_amount)\M|v_invoice\.paid_amount|\.paid_amount <> 0)';
  if v_left is not null then
    raise exception 'These functions still name the removed invoice fields: %', v_left;
  end if;
end;
$check$;

commit;
