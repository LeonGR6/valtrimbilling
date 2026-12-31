-- The page Options: what KB Home has for the Options of each Lot, next to what Hyphen sends.
--
-- KB Orders already compares the PDF of an order with its Lot, Option by Option. Two things were missing to approve from
-- there: what KB Home took back (an Option of an older PDF of the order, or of an order that is gone, that no current
-- order has), and to remember that a person decided to leave one as it is.
--
-- Admins and Scheduling, who owns the Sequence Sheets the Options are saved in. The rest of KB Orders stays with the Admins.
-- Nothing is changed in a Lot here: the page saves the Sequence Sheet with the same function its form uses.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table valtrim.kb_portal_option_seen (
  division text not null,
  community_id text not null,
  lot_key text not null,
  code text not null,
  -- What the person saw of both sides, written by the page. With any other value the Option asks again.
  said text not null check (length(said) between 1 and 200),
  seen_by uuid references valtrim.app_users (id) on delete set null,
  seen_at timestamptz not null default now(),
  primary key (division, community_id, lot_key, code),
  foreign key (division, community_id) references valtrim.kb_portal_communities (division, community_id)
);
create index kb_portal_option_seen_by on valtrim.kb_portal_option_seen (seen_by);
alter table valtrim.kb_portal_option_seen enable row level security;
revoke all on table valtrim.kb_portal_option_seen from public, anon, authenticated;

create function private.require_option_reviewer()
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'Only Admins and Scheduling can review the Options.' using errcode = '42501';
  end if;
end;
$$;

-- Each PDF read of an order that carries the Options of a Valtrim Lot, also of the orders that are gone. `current`: what
-- KB Home orders today. The others are what it ordered before.
create function private.kb_portal_option_versions()
returns table (
  division text, community_id text, lot_key text, lot_id bigint, order_number text, gone_at timestamptz,
  file_id bigint, content jsonb, current boolean, replaced_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select o.division, o.community_id, o.lot_key, lot.id, o.order_number, o.gone_at, file.id, file.content,
    o.gone_at is null and next_file.id is null and not private.kb_portal_file_outdated(o, file),
    next_file.fetched_at
  from valtrim.kb_portal_orders o
  join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
  join valtrim.jobs job on job.id = c.job_id
  join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
  join private.kb_portal_draws() draw on draw.division = o.division and draw.pay_sequence = o.pay_sequence
    and draw.draw_number = setup.options_billing_draw_number
  join lateral (
    -- A repeated Lot number is left out, like in private.kb_portal_option_orders.
    select min(l.id) as id from valtrim.lots l
    where l.job_id = c.job_id and not l.is_utility_building and private.spconnect_lot_key(l.lot_number) = o.lot_key
    having count(*) = 1
  ) lot on true
  join valtrim.kb_portal_order_files file on file.order_number = o.order_number and file.status = 'READ'
  left join lateral (
    select newer.id, newer.fetched_at from valtrim.kb_portal_order_files newer
    where newer.order_number = o.order_number and newer.id > file.id and newer.status = 'READ' order by newer.id limit 1
  ) next_file on true
  where o.type = 'Work Order'
$$;

-- One entry per Lot. `state`: READY (`options` compares both sides), PENDING (a PDF is missing, so nothing is said of it) or
-- GONE (KB Home took back every order with its Options). `before`: the Options KB Home no longer orders.
create function valtrim.kb_portal_option_review()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_option_reviewer();
  return (
    with versions as materialized (
      select * from private.kb_portal_option_versions()
    ),
    active as materialized (
      select (found.order_row).division, (found.order_row).community_id, (found.order_row).lot_key, min(found.lot_id) as lot_id,
        jsonb_agg((found.order_row).order_number order by (found.order_row).order_number) as orders,
        max(coalesce((found.file).fetched_at, (found.order_row).first_seen_at)) as read_at
      from private.kb_portal_option_orders() found group by 1, 2, 3
    ),
    places as (
      select division, community_id, lot_key, lot_id, orders, read_at from active
      union all
      select v.division, v.community_id, v.lot_key, min(v.lot_id), jsonb_agg(distinct v.order_number), max(v.gone_at)
      from versions v
      where not exists (
        select 1 from active a where a.division = v.division and a.community_id = v.community_id and a.lot_key = v.lot_key
      )
      -- An order KB Home moved away from the Options is not one it took back.
      group by 1, 2, 3 having bool_and(v.gone_at is not null)
    ),
    items as materialized (
      select v.division, v.community_id, v.lot_key, v.order_number, v.gone_at, v.replaced_at, v.file_id, v.current,
        upper(btrim(item ->> 'code')) as code, item ->> 'name' as name,
        (item ->> 'quantity')::numeric as quantity, (item ->> 'amountCents')::numeric / 100 as amount
      from versions v cross join lateral jsonb_array_elements(v.content -> 'options') item
    ),
    before as (
      select last.division, last.community_id, last.lot_key, jsonb_agg(jsonb_build_object(
        'code', last.code, 'name', last.name, 'quantity', last.quantity, 'amount', last.amount,
        'orderNumber', last.order_number, 'at', coalesce(last.gone_at, last.replaced_at), 'orderGone', last.gone_at is not null
      ) order by last.code) as list
      from (
        select distinct on (i.division, i.community_id, i.lot_key, i.code) i.*
        from items i
        where not i.current and not exists (
          select 1 from items now where now.current and now.division = i.division and now.community_id = i.community_id
            and now.lot_key = i.lot_key and now.code = i.code
        )
        order by i.division, i.community_id, i.lot_key, i.code, i.file_id desc
      ) last
      group by 1, 2, 3
    ),
    billed as (
      select unit.lot_id, jsonb_agg(distinct jsonb_build_object(
        'code', upper(btrim(unit.option_code)), 'package_id', package.id, 'number', package.package_number, 'phase_id', unit.phase_id
      )) as list
      from valtrim.package_options unit
      join valtrim.draw_packages package on package.id = unit.package_id and package.voided_at is null
      where unit.lot_id in (select places.lot_id from places) group by 1
    ),
    -- The Draw with the Options already on a Package: an Option added now would never be charged.
    billed_draw as (
      select distinct on (cell.lot_id) cell.lot_id,
        jsonb_build_object('package_id', package.id, 'number', package.package_number, 'phase_id', cell.phase_id) as package
      from valtrim.package_draws cell
      join valtrim.draw_packages package on package.id = cell.package_id and package.voided_at is null
      join valtrim.billing_setup_versions setup on setup.id = cell.setup_version_id and setup.options_billing_draw_number = cell.draw_number
      where cell.lot_id in (select places.lot_id from places)
      order by cell.lot_id, package.id desc
    ),
    seen as (
      select s.division, s.community_id, s.lot_key, jsonb_agg(jsonb_build_object(
        'code', s.code, 'said', s.said, 'at', s.seen_at, 'by', person.name
      )) as list
      from valtrim.kb_portal_option_seen s left join valtrim.app_users person on person.id = s.seen_by group by 1, 2, 3
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'division', place.division, 'communityId', place.community_id, 'lotKey', place.lot_key, 'community', c.name,
      'jobId', c.job_id, 'lotId', place.lot_id, 'orders', place.orders, 'readAt', place.read_at,
      'state', coalesce(pdf.data ->> 'state', 'GONE'),
      'options', case when pdf.data ->> 'state' = 'READY' then pdf.data -> 'options' else '[]' end,
      -- With a PDF still missing, what is not there may only not be read yet.
      'before', case when coalesce(pdf.data ->> 'state', 'READY') = 'READY' then coalesce(before.list, '[]') else '[]' end,
      'billed', coalesce(billed.list, '[]'), 'optionsPackage', billed_draw.package, 'seen', coalesce(seen.list, '[]')
    ) order by place.division, place.community_id, place.lot_key), '[]')
    from places place
    join valtrim.kb_portal_communities c on c.division = place.division and c.community_id = place.community_id
    left join private.kb_portal_lot_pdfs() pdf
      on pdf.division = place.division and pdf.community_id = place.community_id and pdf.lot_key = place.lot_key
    left join before on before.division = place.division and before.community_id = place.community_id and before.lot_key = place.lot_key
    left join billed on billed.lot_id = place.lot_id
    left join billed_draw on billed_draw.lot_id = place.lot_id
    left join seen on seen.division = place.division and seen.community_id = place.community_id and seen.lot_key = place.lot_key
  );
end;
$$;

-- p_items: [{ division, communityId, lotKey, code, said }]. Answers how many. p_seen false: they ask again.
create function valtrim.set_kb_portal_options_seen(p_items jsonb, p_seen boolean default true)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  perform private.require_option_reviewer();
  if p_seen is null or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'Choose at least one Option.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 1000 then
    raise exception 'Choose between 1 and 1000 Options.' using errcode = '23514';
  end if;

  if not p_seen then
    delete from valtrim.kb_portal_option_seen s
    using jsonb_to_recordset(p_items) as item(division text, "communityId" text, "lotKey" text, code text)
    where s.division = item.division and s.community_id = item."communityId" and s.lot_key = item."lotKey" and s.code = upper(btrim(item.code));
  else
    insert into valtrim.kb_portal_option_seen as s (division, community_id, lot_key, code, said, seen_by)
    select distinct on (item.division, item."communityId", item."lotKey", upper(btrim(item.code)))
      item.division, item."communityId", item."lotKey", upper(btrim(item.code)), item.said, (select auth.uid())
    from jsonb_to_recordset(p_items) as item(division text, "communityId" text, "lotKey" text, code text, said text)
    on conflict (division, community_id, lot_key, code) do update
    set said = excluded.said, seen_by = excluded.seen_by, seen_at = now();
  end if;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function private.kb_portal_option_versions(), private.require_option_reviewer() from public, anon, authenticated;
revoke all on function valtrim.kb_portal_option_review(), valtrim.set_kb_portal_options_seen(jsonb, boolean) from public, anon;
grant execute on function valtrim.kb_portal_option_review(), valtrim.set_kb_portal_options_seen(jsonb, boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
