-- A Lot is not charged twice for the same work, by a "Specific plan types" rule and by another Extra / CO (a
-- builder's PO). Run it after migration 20270106160000; every row of the last result must have ok = true.
-- Everything happens in a transaction that is rolled back. It needs a live Draw / Options Package that bills
-- two Lots of one Plan. The CO number sequence is put back where it was.

begin;

create temporary table ce_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table ce_out (name text primary key, outcome text) on commit drop;
create temporary table ce_ctx (admin_id uuid, nobody_id uuid, job_id bigint, package_id bigint, plan_id bigint,
  lot_a bigint, lot_b bigint, lot_b_number text, parent_id bigint, same_id bigint, place_id bigint, later_id bigint,
  co_seq_last bigint, co_seq_called boolean) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into ce_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

create function pg_temp.run_as(p_user uuid, p_sql text)
returns text language plpgsql as $$
declare v_result text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin
    execute p_sql into v_result;
    reset role;
    return 'ok:' || coalesce(v_result, '');
  exception when others then
    reset role;
    return 'err:' || sqlstate || ':' || sqlerrm;
  end;
end;
$$;

create function pg_temp.id_of(p_name text)
returns bigint language sql as $$
  select nullif(regexp_replace((select outcome from ce_out where name = p_name), '^ok:', ''), '')::bigint;
$$;

-- An Extra / CO of the Job with one line, made by the Admin: on a Lot, or on a place.
create function pg_temp.make_co(p_label text, p_line jsonb)
returns void language sql as $$
  insert into ce_out select p_label, pg_temp.run_as(admin_id, format(
    $q$select valtrim.create_change_order(p_job_id => %s, p_title => null, p_requested_by => 'Validation 113',
       p_lines => %L::jsonb, p_coverage => %L::jsonb)$q$,
    job_id, jsonb_build_array(p_line),
    case when p_line ? 'lot_id'
      then jsonb_build_object('mode', 'lots', 'lotIds', jsonb_build_array((p_line->>'lot_id')))
      else jsonb_build_object('mode', 'lots', 'lotIds', '[]'::jsonb) end
  )) from ce_ctx;
$$;

-- The sync of the Package, as the Admin, with the Package just created (so a staged choice could apply).
create function pg_temp.sync_package()
returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', admin_id::text, 'role', 'authenticated')::text, true) from ce_ctx;
  select private.sync_package_change_orders(package_id) from ce_ctx;
$$;

-- Whether the rule charges Lot B through the Package.
create function pg_temp.b_charged()
returns boolean language sql as $$
  select exists (
    select 1 from valtrim.change_order_plan_charges charge, ce_ctx
    where charge.package_id = ce_ctx.package_id and charge.source_change_order_id = ce_ctx.parent_id
      and charge.lot_id = ce_ctx.lot_b and charge.released_at is null);
$$;

insert into ce_ctx (admin_id, nobody_id, job_id, package_id, plan_id, lot_a, lot_b, lot_b_number, co_seq_last, co_seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  gen_random_uuid(),
  package.job_id, package.id, pair.plan_id, pair.lot_a, pair.lot_b, pair.lot_b_number,
  (select last_value from valtrim.change_order_number_seq), (select is_called from valtrim.change_order_number_seq)
from valtrim.draw_packages package
join lateral (
  select a.plan_id, a.id as lot_a, b.id as lot_b, b.lot_number as lot_b_number
  from valtrim.lots a
  join valtrim.lots b on b.job_id = a.job_id and b.plan_id = a.plan_id and b.id > a.id
  join valtrim.phases phase_a on phase_a.id = a.phase_id and phase_a.is_active
  join valtrim.phases phase_b on phase_b.id = b.phase_id and phase_b.is_active
  where a.job_id = package.job_id and not a.is_utility_building and not b.is_utility_building
    and exists (select 1 from valtrim.package_draws draw where draw.package_id = package.id and draw.lot_id = a.id)
    and exists (select 1 from valtrim.package_draws draw where draw.package_id = package.id and draw.lot_id = b.id)
  order by a.id limit 1
) pair on true
where package.status <> 'VOIDED' and package.package_type in ('DRAW', 'OPTIONS')
  and not exists (select 1 from valtrim.package_change_order_choices choice where choice.package_id = package.id)
order by package.id desc
limit 1;

select pg_temp.check_that('there is a live Package that bills two Lots of one Plan',
  (select admin_id is not null and lot_b is not null from ce_ctx),
  (select format('job %s package %s plan %s lots %s/%s', job_id, package_id, plan_id, lot_a, lot_b) from ce_ctx));

-- The rule: a "Specific plan types" Extra / CO for the Plan at $25, approved, whose own line is Lot A.
insert into ce_out select 'parent', pg_temp.run_as(admin_id, format(
  $q$select valtrim.create_change_order(
    p_job_id => %s, p_title => null, p_requested_by => 'Validation 113',
    p_lines => %L::jsonb, p_coverage => %L::jsonb, p_plan_rules => %L::jsonb)$q$,
  job_id,
  jsonb_build_array(jsonb_build_object('lot_id', lot_a, 'scope_of_work', 'Plan door', 'amount', 25)),
  jsonb_build_object('mode', 'plans', 'planIds', jsonb_build_array(plan_id::text)),
  jsonb_build_array(jsonb_build_object('plan_id', plan_id, 'scope_of_work', 'Plan door', 'amount', 25))
)) from ce_ctx;
update ce_ctx set parent_id = pg_temp.id_of('parent');
insert into ce_out select 'approve', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'APPROVED')$q$, parent_id)) from ce_ctx;
select pg_temp.check_that('the rule is approved',
  (select outcome from ce_out where name = 'approve') like 'ok:%', (select outcome from ce_out where name = 'approve'));

insert into ce_out select 'preview-free', pg_temp.run_as(admin_id, format(
  $q$select string_agg(lot_id::text || ':' || coalesce(charged_change_order_id::text, '-'), ',')
     from valtrim.package_change_order_preview(%s, array[%s]::bigint[])$q$, job_id, lot_b)) from ce_ctx;
select pg_temp.check_that('with nothing else on Lot B, Create Package lists it as free',
  (select outcome from ce_out where name = 'preview-free') = 'ok:' || (select lot_b from ce_ctx) || ':-',
  (select outcome from ce_out where name = 'preview-free'));

-- Another Extra / CO (a builder's PO) charges Lot B for the same $25.
select pg_temp.make_co('same', (select jsonb_build_object('lot_id', lot_b, 'scope_of_work', 'From the PO', 'amount', 25) from ce_ctx));
update ce_ctx set same_id = pg_temp.id_of('same');

insert into ce_out select 'preview-charged', pg_temp.run_as(admin_id, format(
  $q$select string_agg(lot_id::text || ':' || coalesce(charged_change_order_number, '-'), ',')
     from valtrim.package_change_order_preview(%s, array[%s]::bigint[])$q$, job_id, lot_b)) from ce_ctx;
select pg_temp.check_that('Create Package says which Extra / CO already charges Lot B',
  (select outcome from ce_out where name = 'preview-charged')
    = 'ok:' || (select lot_b from ce_ctx) || ':' || (select change_order_number from valtrim.change_orders where id = (select same_id from ce_ctx)),
  (select outcome from ce_out where name = 'preview-charged'));

select pg_temp.check_that('one cent either way is the same amount; fifty cents is not',
  private.change_order_lot_charged_by((select lot_b from ce_ctx), 25.01, (select parent_id from ce_ctx)) = (select same_id from ce_ctx)
  and private.change_order_lot_charged_by((select lot_b from ce_ctx), 24.99, (select parent_id from ce_ctx)) = (select same_id from ce_ctx)
  and private.change_order_lot_charged_by((select lot_b from ce_ctx), 25.50, (select parent_id from ce_ctx)) is null);

select pg_temp.check_that('the rule itself is left out (its own line on Lot A), but counts for anyone else',
  private.change_order_lot_charged_by((select lot_a from ce_ctx), 25, (select parent_id from ce_ctx)) is null
  and private.change_order_lot_charged_by((select lot_a from ce_ctx), 25, null) = (select parent_id from ce_ctx));

-- Without a choice of Lots, the Package does not charge Lot B again.
select pg_temp.sync_package();
select pg_temp.check_that('a Package with no choice does not charge a Lot already charged for the same amount',
  not pg_temp.b_charged()
  and not exists (select 1 from valtrim.change_orders where source_change_order_id = (select parent_id from ce_ctx)
                  and source_package_id = (select package_id from ce_ctx) and status <> 'CANCELLED'));

-- With a choice that ticks Lot B, the person's choice wins.
insert into valtrim.package_change_order_choices (package_id, lot_ids) select package_id, array[lot_b] from ce_ctx;
select pg_temp.sync_package();
select pg_temp.check_that('a Package whose choice ticks Lot B charges it anyway',
  pg_temp.b_charged());

-- Without the choice again, the charge already made stays.
delete from valtrim.package_change_order_choices where package_id = (select package_id from ce_ctx);
select pg_temp.sync_package();
select pg_temp.check_that('a charge already made stays when the Package syncs again',
  pg_temp.b_charged());

-- A cancelled Extra / CO charges nothing.
insert into ce_out select 'cancel', pg_temp.run_as(admin_id, format(
  $q$select valtrim.set_change_order_status(%s, 'CANCELLED', 'Validation 113')$q$, same_id)) from ce_ctx;
select pg_temp.check_that('a cancelled Extra / CO does not count',
  (select outcome from ce_out where name = 'cancel') like 'ok:%'
  and private.change_order_lot_charged_by((select lot_b from ce_ctx), 25, (select parent_id from ce_ctx)) is null,
  (select outcome from ce_out where name = 'cancel'));

-- A line without a Lot named "Lot <n>" (a PO that came before the Sequence Sheet had the Lot) counts.
select pg_temp.make_co('place', (select jsonb_build_object('location', 'Lot ' || lot_b_number, 'scope_of_work', 'From the PO', 'amount', 25) from ce_ctx));
update ce_ctx set place_id = pg_temp.id_of('place');
select pg_temp.check_that('a line "Lot <n>" without a Lot counts for that Lot',
  private.change_order_lot_charged_by((select lot_b from ce_ctx), 25, (select parent_id from ce_ctx)) = (select place_id from ce_ctx),
  (select outcome from ce_out where name = 'place'));
select pg_temp.check_that('a line of another Lot number does not',
  private.change_order_lot_charged_by((select lot_a from ce_ctx), 25, (select parent_id from ce_ctx)) is null);

-- Who can read what.
select pg_temp.check_that('signed-in users read the preview; nobody calls the helper directly',
  has_function_privilege('authenticated', 'valtrim.package_change_order_preview(bigint, bigint[])', 'execute')
  and not has_function_privilege('anon', 'valtrim.package_change_order_preview(bigint, bigint[])', 'execute')
  and not has_function_privilege('authenticated', 'private.change_order_lot_charged_by(bigint, numeric, bigint)', 'execute')
  and not has_function_privilege('anon', 'private.change_order_lot_charged_by(bigint, numeric, bigint)', 'execute'));
select pg_temp.check_that('someone who is not a user cannot read the preview',
  pg_temp.run_as((select nobody_id from ce_ctx), format(
    $q$select count(*) from valtrim.package_change_order_preview(%s, array[%s]::bigint[])$q$,
    (select job_id from ce_ctx), (select lot_b from ce_ctx))) like 'err:42501:%');

select setval('valtrim.change_order_number_seq', co_seq_last, co_seq_called) from ce_ctx;
select pg_temp.check_that('the CO number sequence is back where it was',
  (select last_value from valtrim.change_order_number_seq) = (select co_seq_last from ce_ctx));

select step, name, ok, detail from ce_results order by step;

rollback;
