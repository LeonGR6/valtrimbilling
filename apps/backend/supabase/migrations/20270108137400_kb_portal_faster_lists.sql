-- KB Orders took longer than the 8 seconds the database gives a page once the PDFs were saved: KB vs Valtrim read the PDF
-- of each Lot by itself, several times. Now the Lots and their PDFs are compared all at once. The answers are the same.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function private.kb_portal_lots(p_division text default null, p_community_id text default null, p_lot_key text default null)
returns table (
  division text, community_id text, community_name text, job_id bigint, job_code text, job_community text,
  lot_key text, lot_id bigint, phase_code text, plan_name text, address text,
  plan_price numeric, options_amount numeric, options_draw integer, expected_total numeric, kb_total numeric,
  difference numeric, draws jsonb, last_sent date, status text
)
language sql
stable
security definer
set search_path = ''
as $$
  with linked as (
    select c.division, c.community_id, c.name, job.id as job_id, job.code, job.community,
      setup.id as setup_id, setup.options_billing_draw_number as options_draw, setup.separate_hardware_price
    from valtrim.kb_portal_communities c
    join valtrim.jobs job on job.id = c.job_id
    left join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
    where (p_division is null or c.division = p_division) and (p_community_id is null or c.community_id = p_community_id)
  ),
  orders as (
    select o.division, o.community_id, o.lot_key, rule.draw_number, o.amount, o.address, o.date_sent
    from valtrim.kb_portal_orders o
    join linked on linked.division = o.division and linked.community_id = o.community_id
    left join private.kb_portal_draws() rule on rule.division = o.division and rule.pay_sequence = o.pay_sequence
    -- An order of the whole community has no Lot to compare.
    where o.type = 'Work Order' and o.gone_at is null and o.lot_key <> '' and (p_lot_key is null or o.lot_key = p_lot_key)
  ),
  kb_lots as (
    select o.division, o.community_id, o.lot_key, sum(o.amount) as total, max(o.address) as address,
      max(o.date_sent) as last_sent, count(*) filter (where o.draw_number is null) as unknown
    from orders o group by 1, 2, 3
  ),
  valtrim_lots as (
    select lot.id, lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, phase.code as phase_code,
      plan.name as plan_name, lot.address, price.base_price,
      coalesce((
        select sum(option_price.price * lot_option.quantity)
        from valtrim.lot_options lot_option
        join valtrim.option_prices option_price on option_price.id = lot_option.option_price_id
        where lot_option.lot_id = lot.id
      ), 0) as options_amount,
      exists (select 1 from valtrim.lot_options lot_option where lot_option.lot_id = lot.id and lot_option.option_price_id is null) as unpriced,
      count(*) over (partition by lot.job_id, private.spconnect_lot_key(lot.lot_number)) as same_number
    from valtrim.lots lot
    join valtrim.phases phase on phase.id = lot.phase_id
    join valtrim.plans plan on plan.id = lot.plan_id
    left join valtrim.plan_prices price on price.id = lot.plan_price_id
    where not lot.is_utility_building
      and lot.job_id in (select linked.job_id from linked)
      and (p_lot_key is null or private.spconnect_lot_key(lot.lot_number) = p_lot_key)
  ),
  repeated as (
    select job_id, lot_key, max(same_number) as lots from valtrim_lots group by 1, 2
  ),
  found as (
    select linked.*, kb.lot_key, kb.total, kb.address as kb_address, kb.last_sent, kb.unknown,
      lot.id as lot_id, lot.phase_code, lot.plan_name, lot.address as lot_address, lot.base_price, lot.options_amount,
      lot.unpriced, coalesce(several.lots, 0) as lots_found, true as ordered
    from linked
    join kb_lots kb on kb.division = linked.division and kb.community_id = linked.community_id
    left join valtrim_lots lot on lot.job_id = linked.job_id and lot.lot_key = kb.lot_key and lot.same_number = 1
    left join repeated several on several.job_id = linked.job_id and several.lot_key = kb.lot_key
    union all
    -- A Job can be two communities of the portal (houses and models): the Lot is shown in the first one.
    select linked.*, lot.lot_key, null, null, null, 0, lot.id, lot.phase_code, lot.plan_name, lot.address, lot.base_price,
      lot.options_amount, lot.unpriced, lot.same_number, false
    from valtrim_lots lot
    join lateral (
      select * from linked l where l.job_id = lot.job_id order by l.division, l.community_id limit 1
    ) linked on true
    where not exists (
      select 1
      from valtrim.kb_portal_orders o
      join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
      where c.job_id = lot.job_id and o.lot_key = lot.lot_key and o.type = 'Work Order' and o.gone_at is null
    )
  ),
  pairs as materialized (select row_number() over () as pair, found.* from found),
  kb_draws as (
    select division, community_id, lot_key, draw_number, sum(amount) as amount, count(*) as orders
    from orders where draw_number is not null group by 1, 2, 3, 4
  ),
  -- All the Lots at once: one by one, each looked through every order.
  per_draw as (
    select amounts.pair,
      jsonb_agg(jsonb_build_object(
        'draw', amounts.draw_number, 'name', amounts.name, 'percentage', amounts.percentage,
        'expected', amounts.expected, 'kb', kb.amount, 'orders', coalesce(kb.orders, 0),
        'options', amounts.draw_number = amounts.options_draw
      ) order by amounts.draw_number) as draws,
      sum(amounts.expected) as expected_total,
      count(*) filter (where kb.orders is null) as missing,
      count(*) filter (where abs(kb.amount - amounts.expected) > 1) as wrong
    from (
      select pairs.pair, pairs.division, pairs.community_id, pairs.lot_key, pairs.options_draw, draw.draw_number, draw.name, draw.percentage,
        round(pairs.base_price * draw.percentage / 100, 2)
          + case when draw.draw_number = pairs.options_draw then pairs.options_amount else 0 end as expected
      from pairs
      join valtrim.billing_draws draw on draw.setup_version_id = pairs.setup_id
    ) amounts
    left join kb_draws kb on kb.division = amounts.division and kb.community_id = amounts.community_id
      and kb.lot_key = amounts.lot_key and kb.draw_number = amounts.draw_number
    group by amounts.pair
  ),
  compared as (
    select pairs.*, per_draw.draws, per_draw.expected_total, per_draw.missing, per_draw.wrong
    from pairs left join per_draw on per_draw.pair = pairs.pair
  )
  select division, community_id, name, job_id, code, community, lot_key, lot_id, phase_code, plan_name,
    coalesce(nullif(kb_address, ''), lot_address), base_price, options_amount, options_draw, expected_total, total,
    -- Only over the Draws that already have an order: a Draw still to come is not a difference.
    (select round(sum((d ->> 'kb')::numeric - (d ->> 'expected')::numeric), 2) from jsonb_array_elements(draws) d where (d ->> 'orders')::integer > 0),
    draws, last_sent,
    case
      when lots_found > 1 then 'SEVERAL_LOTS'
      when lot_id is null then 'NO_LOT'
      when not ordered then 'NOT_ORDERED'
      when unknown > 0 then 'UNKNOWN_ORDER'
      when base_price is null or unpriced or draws is null or options_draw is null or separate_hardware_price then 'NO_PRICE'
      when wrong > 0 then 'DIFFERENT'
      when missing > 0 then 'WAITING'
      else 'MATCHES'
    end
  from compared
$$;

-- With plpgsql its plan is kept from one Lot to the next.
create or replace function private.kb_portal_compare_options(p_lot_id bigint, p_options jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (
  with kb as (
    select upper(btrim(item ->> 'code')) as code, max(item ->> 'name') as name,
      sum((item ->> 'amountCents')::numeric) / 100 as amount, sum((item ->> 'quantity')::numeric) as quantity
    from jsonb_array_elements(p_options) item group by 1
  ),
  ours as (
    select upper(btrim(plan_option.code)) as code, max(plan_option.name) as name,
      sum(price.price * lot_option.quantity) as amount, sum(lot_option.quantity) as quantity, bool_or(price.id is null) as unpriced
    from valtrim.lot_options lot_option
    join valtrim.plan_options plan_option on plan_option.id = lot_option.option_id
    left join valtrim.option_prices price on price.id = lot_option.option_price_id
    where lot_option.lot_id = p_lot_id group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'code', coalesce(kb.code, ours.code), 'name', coalesce(kb.name, ours.name),
    'kb', kb.amount, 'kbQuantity', kb.quantity, 'valtrim', ours.amount, 'valtrimQuantity', ours.quantity,
    'state', case
      when ours.code is null then case when kb.amount = 0 then 'FREE' else 'ONLY_KB' end
      when ours.unpriced then 'NO_PRICE'
      when kb.code is null then case when ours.amount = 0 then 'FREE' else 'ONLY_VALTRIM' end
      -- KB Home rounds to the dollar.
      when abs(kb.amount - ours.amount) <= 1 then 'SAME'
      else 'DIFFERENT'
    end
  ) order by coalesce(kb.code, ours.code)), '[]')
  from kb full join ours on ours.code = kb.code
  );
end;
$$;

-- What the PDFs of one Lot say (see kb_portal_lot_pdf), from what was already gathered of it.
create function private.kb_portal_pdf_says(
  p_lot_id bigint, p_missing jsonb, p_content jsonb, p_base numeric, p_read_at timestamptz, p_options jsonb, p_our_base numeric
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lot valtrim.lots;
  v_plan text;
  v_plan_code text;
  v_plan_elevation text;
  v_options jsonb := p_options;
  v_our_base numeric := p_our_base;
  v_alone numeric;
  v_kb_numbers text[];
  v_our_numbers text[];
  v_elevation text;
  v_address text;
begin
  if p_content is null then
    return jsonb_build_object('state', 'PENDING', 'missing', p_missing);
  end if;
  if p_missing = '[]' then
    v_options := private.kb_portal_compare_options(p_lot_id, v_options);
    select sum((item ->> 'valtrim')::numeric) into v_alone from jsonb_array_elements(v_options) item where item ->> 'state' = 'ONLY_VALTRIM';
    if v_alone > 1 and abs(p_base - v_our_base - v_alone) <= 1.5 then
      select jsonb_agg(case when item ->> 'state' = 'ONLY_VALTRIM' then item || '{"state": "IN_BASE"}' else item end order by position)
      into v_options from jsonb_array_elements(v_options) with ordinality as list(item, position);
      v_our_base := v_our_base + v_alone;
    end if;
  end if;

  select * into v_lot from valtrim.lots where id = p_lot_id;
  select plan.name, plan.code into v_plan, v_plan_code from valtrim.plans plan where plan.id = v_lot.plan_id;
  -- "150.2140-D" and "1719-224 Elev B" already say the elevation; "1923" and "3A1-1" do not.
  v_plan_elevation := coalesce(
    substring(upper(v_plan) from '(?:[-. ]|ELEV\.? ?|ELEVATION )([A-Z])$'), substring(upper(v_plan_code) from '(?:[-. ]|ELEV\.? ?)([A-Z])$')
  );
  v_elevation := p_content ->> 'elevation';
  v_address := p_content ->> 'address';
  -- The model is a number both write in their own way: "2140-150" and "150.2140-D". The shorter number is the series,
  -- which many models share.
  select array_agg(m[1] order by length(m[1]) desc, at) into v_kb_numbers from regexp_matches(coalesce(p_content ->> 'plan', ''), '(\d{3,})', 'g') with ordinality as found(m, at);
  select array_agg(m[1]) into v_our_numbers from regexp_matches(concat_ws(' ', v_plan, v_plan_code), '(\d{3,})', 'g') m;

  return jsonb_build_object(
    'state', case when p_missing = '[]' then 'READY' else 'PENDING' end,
    'missing', p_missing,
    'readAt', p_read_at,
    'lotId', v_lot.id,
    -- With several orders missing one, the base is not whole either.
    'base', case when p_missing = '[]' then jsonb_build_object('kb', p_base, 'valtrim', v_our_base, 'state', case
      when v_our_base is null then 'UNKNOWN' when abs(p_base - v_our_base) <= 1 then 'SAME' else 'DIFFERENT' end) end,
    'options', case when p_missing = '[]' then v_options end,
    'plan', jsonb_build_object('kb', p_content ->> 'plan', 'valtrim', v_plan, 'state', case
      when v_kb_numbers is null or v_our_numbers is null then 'UNKNOWN'
      when v_kb_numbers[1] = any (v_our_numbers) then 'SAME'
      else 'DIFFERENT' end),
    -- EMPTY is offered to be filled. A DIFFERENT value of the Lot itself can be changed for the one of KB Home, one by one;
    -- an Elevation that is part of the Plan cannot: then the Plan is what may be wrong (`ofPlan`).
    'elevation', jsonb_build_object('kb', v_elevation, 'valtrim', coalesce(v_lot.elevation, v_plan_elevation),
      'ofPlan', v_lot.elevation is null and v_plan_elevation is not null, 'state', case
      when v_elevation is null then 'NONE'
      when v_lot.elevation is not null then case when v_lot.elevation = v_elevation then 'SAME' else 'DIFFERENT' end
      when v_plan_elevation is not null then case when v_plan_elevation = v_elevation then 'IN_PLAN' else 'DIFFERENT' end
      else 'EMPTY' end),
    'address', jsonb_build_object('kb', v_address, 'valtrim', v_lot.address, 'state', case
      when v_address is null then 'NONE'
      when v_lot.address is null then 'EMPTY'
      when private.spconnect_words(v_lot.address) = private.spconnect_words(v_address) then 'SAME'
      else 'DIFFERENT' end),
    'orientation', p_content ->> 'orientation',
    'colorScheme', p_content ->> 'colorScheme'
  );
end;
$$;

-- The Lots that have an order with Options, with what their PDFs say.
create function private.kb_portal_lot_pdfs(p_division text default null, p_community_id text default null, p_lot_key text default null)
returns table (division text, community_id text, lot_key text, lot_id bigint, data jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with found as materialized (
    select (o.order_row).division, (o.order_row).community_id, (o.order_row).lot_key, (o.order_row).order_number,
      o.lot_id, o.usable, (o.file).id as file_id, (o.file).content, (o.file).checked_at
    from private.kb_portal_option_orders(p_division, p_community_id, p_lot_key) o
  ),
  gathered as (
    select f.division, f.community_id, f.lot_key, min(f.lot_id) as lot_id,
      coalesce(jsonb_agg(f.order_number order by f.order_number) filter (where not f.usable), '[]') as missing,
      -- The house is the one of the newest PDF; the money is the sum of all of them.
      (array_agg(f.content order by f.file_id desc) filter (where f.usable))[1] as content,
      sum((f.content ->> 'baseCents')::numeric) filter (where f.usable) / 100 as base,
      min(f.checked_at) filter (where f.usable) as read_at
    from found f group by 1, 2, 3
  ),
  options as (
    select f.division, f.community_id, f.lot_key, jsonb_agg(item) as list
    from found f cross join lateral jsonb_array_elements(f.content -> 'options') item
    where f.usable group by 1, 2, 3
  ),
  -- What the Draw is without the Options.
  ours as (
    select lot.division, lot.community_id, lot.lot_key, min((draw ->> 'expected')::numeric - lot.options_amount) as base
    from private.kb_portal_lots(p_division, p_community_id, p_lot_key) lot
    cross join lateral jsonb_array_elements(lot.draws) draw
    where (draw ->> 'options')::boolean and lot.lot_id is not null group by 1, 2, 3
  )
  select g.division, g.community_id, g.lot_key, g.lot_id,
    private.kb_portal_pdf_says(g.lot_id, g.missing, g.content, g.base, g.read_at, coalesce(options.list, '[]'), ours.base)
  from gathered g
  left join options on options.division = g.division and options.community_id = g.community_id and options.lot_key = g.lot_key
  left join ours on ours.division = g.division and ours.community_id = g.community_id and ours.lot_key = g.lot_key
$$;

create or replace function private.kb_portal_lot_pdf(p_division text, p_community_id text, p_lot_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_division is null or p_community_id is null or p_lot_key is null then
    return null;
  end if;
  return (select pdf.data from private.kb_portal_lot_pdfs(p_division, p_community_id, p_lot_key) pdf);
end;
$$;

-- The base and the Options that are not the same, by what the PDFs of the Lot say; '[]' when they are, or there is no PDF.
create function private.kb_portal_money_of(p_pdf jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    case when p_pdf #>> '{base,state}' = 'DIFFERENT' then jsonb_build_array((p_pdf -> 'base') || '{"code": "Base house"}') else '[]' end
    || coalesce((
      select jsonb_agg(item order by position)
      from jsonb_array_elements(case when p_pdf ->> 'state' = 'READY' then p_pdf -> 'options' else '[]' end) with ordinality as list(item, position)
      where item ->> 'state' not in ('SAME', 'FREE', 'IN_BASE')
    ), '[]'), '[]')
$$;

create or replace function private.kb_portal_money_differences(p_division text, p_community_id text, p_lot_key text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select private.kb_portal_money_of(private.kb_portal_lot_pdf(p_division, p_community_id, p_lot_key))
$$;

create function pg_temp.patch_function(p_signature regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_definition text := pg_catalog.pg_get_functiondef(p_signature);
begin
  if (length(v_definition) - length(replace(v_definition, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'Cannot patch %: "%" is not there once.', p_signature, left(p_old, 60);
  end if;
  execute replace(v_definition, p_old, p_new);
end;
$$;

-- The page, the emails and Houses: every PDF read once.
select pg_temp.patch_function('valtrim.kb_portal_lot_list()',
  E'    cross join lateral (\n      select case when lot.lot_id is not null then private.kb_portal_money_differences(lot.division, lot.community_id, lot.lot_key) else ''[]'' end as differences\n    ) money\n',
  E'    left join private.kb_portal_lot_pdfs() pdf\n      on pdf.division = lot.division and pdf.community_id = lot.community_id and pdf.lot_key = lot.lot_key and pdf.lot_id = lot.lot_id\n'
  || E'    cross join lateral (select private.kb_portal_money_of(pdf.data) as differences offset 0) money\n');
select pg_temp.patch_function('private.kb_portal_matters()',
  E'  cross join lateral (\n    select case when lot.lot_id is not null then private.kb_portal_money_differences(lot.division, lot.community_id, lot.lot_key) else ''[]'' end as differences\n  ) money\n',
  E'  left join private.kb_portal_lot_pdfs() pdf\n    on pdf.division = lot.division and pdf.community_id = lot.community_id and pdf.lot_key = lot.lot_key and pdf.lot_id = lot.lot_id\n'
  || E'  cross join lateral (select private.kb_portal_money_of(pdf.data) as differences offset 0) money\n');
select pg_temp.patch_function('valtrim.kb_portal_lot_details()',
  '''pdf'', private.kb_portal_lot_pdf(lot.division, lot.community_id, lot.lot_key)', '''pdf'', pdf.data');
select pg_temp.patch_function('valtrim.kb_portal_lot_details()',
  E'      join valtrim.jobs job on job.id = c.job_id\n',
  E'      join valtrim.jobs job on job.id = c.job_id\n'
  || E'      left join private.kb_portal_lot_pdfs() pdf\n        on pdf.division = lot.division and pdf.community_id = lot.community_id and pdf.lot_key = lot.lot_key\n');

revoke all on function
  private.kb_portal_pdf_says(bigint, jsonb, jsonb, numeric, timestamptz, jsonb, numeric),
  private.kb_portal_lot_pdfs(text, text, text), private.kb_portal_money_of(jsonb)
from public, anon, authenticated;

notify pgrst, 'reload schema';

commit;
