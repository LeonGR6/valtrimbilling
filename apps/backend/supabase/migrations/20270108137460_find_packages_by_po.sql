-- Finds the Packages that bill a Builder's Purchase Order, from its number: what the Builder says on the phone.
--
-- The number is looked for in what the app already read:
--   OPTIONS       the Purchase Orders uploaded to the Job: the Package that bills that Option of that Lot (the same
--                 rule that prints the PO on the invoice, functions/_shared/quickbooksOptionPos.ts)
--   CHANGE_ORDER  the PO of an Extra / CO, written on it or matched from a PDF: the Package that invoices it
--   KB_HOME       a KB Home order, one per Lot and Draw: the Package that bills that Draw of that Lot. Only for the
--                 roles that invoice, like kb_portal_package_orders
--
-- Spaces, dashes and capitals do not count. From 5 characters a part of the number is enough; a shorter one must be
-- the whole number, or a Job code would bring every PO that happens to contain it. Nothing is written.

begin;

create function valtrim.find_packages_by_po(p_search text)
returns table (package_id bigint, po_number text, source text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_key text := private.option_code_key(p_search);
  v_like text;
begin
  if not (select private.is_active_user()) then
    raise exception 'You do not have permission to search the Packages.' using errcode = '42501';
  end if;
  if length(v_key) < 2 then
    return;
  end if;
  -- The key only has letters and digits, so it has no wildcard of its own.
  v_like := case when length(v_key) >= 5 then '%' || v_key || '%' else v_key end;

  return query
  with option_orders as (
    select distinct option_line.package_id, line.work_order_no::text as po_number, 'OPTIONS'::text as source
    from valtrim.purchase_order_current_lines line
    join valtrim.package_options option_line
      on option_line.lot_id = line.lot_id
      and (option_line.option_id = line.plan_option_id
        or private.option_code_key(option_line.option_code) = line.option_code_key)
    where private.option_code_key(line.work_order_no) like v_like
  ),
  change_order_numbers as (
    select change_order.id as change_order_id, change_order.po_co_number::text as po_number
    from valtrim.change_orders change_order
    where private.option_code_key(change_order.po_co_number) like v_like
    union
    select line.change_order_id, line.po_number::text
    from valtrim.change_order_lines line
    where private.option_code_key(line.po_number) like v_like
    union
    select matched.change_order_id, matched.po_number::text
    from valtrim.change_order_line_po_matches matched
    where matched.is_best and private.option_code_key(matched.po_number) like v_like
  ),
  change_order_packages as (
    select package.id as package_id, number.po_number, 'CHANGE_ORDER'::text as source
    from change_order_numbers number
    join valtrim.draw_packages package on package.change_order_id = number.change_order_id
  ),
  kb_orders as materialized (
    select kb.order_number, kb.division, kb.community_id, kb.lot_key, draw.draw_number
    from valtrim.kb_portal_orders kb
    join valtrim.kb_portal_communities community
      on community.division = kb.division and community.community_id = kb.community_id and community.job_id is not null
    join private.kb_portal_draws() draw on draw.division = kb.division and draw.pay_sequence = kb.pay_sequence
    where kb.type = 'Work Order'
      and private.option_code_key(kb.order_number) like v_like
      and (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE'))
    order by kb.order_number
    limit 50
  ),
  kb_packages as (
    select draw_line.package_id, kb.order_number as po_number, 'KB_HOME'::text as source
    from kb_orders kb
    -- A Lot number the Job has twice is of no Lot: no order says which one it is for.
    cross join lateral private.kb_portal_lots(kb.division, kb.community_id, kb.lot_key) lot
    join valtrim.package_draws draw_line on draw_line.lot_id = lot.lot_id and draw_line.draw_number = kb.draw_number
    where lot.status <> 'SEVERAL_LOTS'
  ),
  found as (
    select * from option_orders
    union
    select * from change_order_packages
    union
    select * from kb_packages
  )
  select found.package_id, found.po_number, found.source
  from found
  join valtrim.draw_packages package on package.id = found.package_id and package.status <> 'VOIDED'
  order by found.package_id desc, found.po_number
  limit 200;
end;
$$;

revoke all on function valtrim.find_packages_by_po(text) from public, anon;
grant execute on function valtrim.find_packages_by_po(text) to authenticated;

comment on function valtrim.find_packages_by_po(text) is
  'The Packages that bill a Purchase Order number: Options POs, Extra / CO POs and KB Home orders (these for the invoicing roles).';

commit;

notify pgrst, 'reload schema';
