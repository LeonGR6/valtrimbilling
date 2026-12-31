-- Sequence Sheets from the Hyphen orders, for Scheduling as well as Admins.
--
-- The Hyphen tables stay closed and the rest of Hyphen Orders (orders, messages, replies, Builder and Job choices)
-- stays with Admins. Scheduling owns the Sequence Sheets, so it only gets:
-- 1. spconnect_sheet_orders: what an order says about its Lot, with its lines. No homeowner, no notes, no order total.
-- 2. spconnect_sheet_relink: ties the orders of one Job to its Lots again after Lots were added, or, without a Job,
--    looks again for the Job and Lot of the orders that have none (a Job created after its orders came).

begin;

create or replace function private.can_use_spconnect_sheets()
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.has_app_role('ADMIN', 'SCHEDULING');
$$;

revoke all on function private.can_use_spconnect_sheets() from public, anon;
grant execute on function private.can_use_spconnect_sheets() to authenticated;

create or replace function valtrim.spconnect_sheet_orders(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not private.can_use_spconnect_sheets() then
    raise exception 'Only Admins and Scheduling can read the Hyphen orders of the Sequence Sheets.' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'order_id', o.order_id,
      'po_number', o.po_number,
      'status', o.status,
      'builder_id', account.builder_id,
      'account_number', o.account_number,
      'subdivision', o.subdivision,
      'job_id', o.job_id,
      'lot', o.lot,
      'plan', o.plan,
      'elevation', o.elevation,
      'swing', o.swing,
      'phase', o.phase,
      'address', o.address,
      -- Orders sent together (same day and task) are for one Phase: it is how the page suggests it.
      'issue_date', o.issue_date::date,
      'task_name', o.task_name,
      -- Options of a Package that is not cancelled: the page leaves the Options of that Lot as they are.
      'options_billed', exists (
        select 1
        from valtrim.package_options billed
        join valtrim.draw_packages package on package.id = billed.package_id
        where billed.lot_id = o.lot_id and package.voided_at is null
      ),
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'line_num', l.line_num,
          'description', l.description,
          'quantity', l.quantity,
          'total', l.total,
          'item_options', l.item_options
        ) order by l.sort_order, l.line_num)
        from valtrim.spconnect_order_lines l
        where l.environment = o.environment and l.order_id = o.order_id
      ), '[]'::jsonb)
    ) order by o.order_id), '[]'::jsonb)
    from valtrim.spconnect_orders o
    left join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
    where o.environment = p_environment
      and o.has_original
      and o.status <> 'CANCELLED'
      and nullif(btrim(o.lot), '') is not null
      and nullif(btrim(o.subdivision), '') is not null
  );
end;
$$;

revoke all on function valtrim.spconnect_sheet_orders(text) from public, anon;
grant execute on function valtrim.spconnect_sheet_orders(text) to authenticated;

-- Oldest first, so the newest address wins. A Lot address written by hand is kept (private.spconnect_link_order).
create or replace function valtrim.spconnect_sheet_relink(p_job_id bigint default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r record;
begin
  if not private.can_use_spconnect_sheets() then
    raise exception 'Only Admins and Scheduling can tie Hyphen orders to the Sequence Sheets.' using errcode = '42501';
  end if;

  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    where (p_job_id is not null and o.job_id = p_job_id)
       or (p_job_id is null and o.has_original and o.lot_id is null and o.status <> 'CANCELLED')
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function valtrim.spconnect_sheet_relink(bigint) from public, anon;
grant execute on function valtrim.spconnect_sheet_relink(bigint) to authenticated;

notify pgrst, 'reload schema';

commit;
