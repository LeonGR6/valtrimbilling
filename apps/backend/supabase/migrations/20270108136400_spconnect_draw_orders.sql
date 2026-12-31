-- The builders' POs from Hyphen next to a Draw Package, for the roles that invoice.
--
-- One Hyphen order is one task of one Lot ("Finish Carpentry"), which is one Draw of our Billing Setup. The page
-- compares them (apps/frontend/.../draw-invoice/utils/hyphenPackageCheck.js); nothing is written from here.
-- No homeowner, notes or anything the comparison does not use.

begin;

create or replace function valtrim.spconnect_draw_orders(p_job_id bigint, p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')) then
    raise exception 'You do not have permission to compare Packages with the Hyphen orders.' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'order_id', o.order_id,
      'po_number', o.po_number,
      'order_type', o.order_type,
      'task_name', o.task_name,
      'lot_id', o.lot_id,
      'order_total', o.order_total,
      'options_total', coalesce(line_totals.options, 0),
      'lines', coalesce(line_totals.descriptions, '[]'::jsonb)
    ) order by o.order_id), '[]'::jsonb)
    from valtrim.spconnect_orders o
    left join lateral (
      select
        sum(l.total) filter (where jsonb_typeof(l.item_options) = 'array' and jsonb_array_length(l.item_options) > 0) as options,
        jsonb_agg(l.description order by l.sort_order, l.line_num) as descriptions
      from valtrim.spconnect_order_lines l
      where l.environment = o.environment and l.order_id = o.order_id
    ) line_totals on true
    where o.environment = p_environment
      and o.job_id = p_job_id
      and o.lot_id is not null
      and o.has_original
      and o.status <> 'CANCELLED'
      and coalesce(o.order_total, 0) <> 0
  );
end;
$$;

revoke all on function valtrim.spconnect_draw_orders(bigint, text) from public, anon;
grant execute on function valtrim.spconnect_draw_orders(bigint, text) to authenticated;

notify pgrst, 'reload schema';

commit;
