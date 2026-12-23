-- KB Orders AI (20270107122300): the rules a person confirms, the list with other columns, the facts of a Lot and
-- the views of Ask Valtrim. Needs a copy of production like phase_105. The orders are invented; all is rolled back.
begin;

create extension if not exists pgtap with schema extensions;

select plan(50);

-- ---------------------------------------------------------------- Permissions

select ok(
  not exists (
    select 1 from pg_proc p
    where p.pronamespace in ('valtrim'::regnamespace, 'private'::regnamespace) and p.proname like '%kb\_portal%'
      and has_function_privilege('anon', p.oid, 'execute')
  ),
  'Nobody signed out can call a KB Orders function'
);
select is(
  (select string_agg(p.proname, ', ' order by p.proname) from pg_proc p
   where p.pronamespace = 'private'::regnamespace and p.proname like '%kb\_portal%' and has_function_privilege('authenticated', p.oid, 'execute')),
  'kb_portal_assistant_lots, kb_portal_assistant_orders',
  'The only private functions open to signed-in users are the ones of the Ask Valtrim views'
);
select ok(not has_table_privilege('anon', 'valtrim.kb_home_orders', 'select'), 'Nobody signed out reads the views');

-- --------------------------------------------------------------------- Set up

create temp table who as
select
  (select id from valtrim.app_users u where u.is_active and u.role::text = 'ADMIN' limit 1) as admin_id,
  (select id from valtrim.app_users u where u.is_active and u.role::text <> 'ADMIN'
     and not 'ADMIN' = any (u.extra_roles::text[]) limit 1) as other_id;
grant select on who to public;

create function pg_temp.be_service() returns void language sql as $$
  select set_config('request.jwt.claims', '{"role":"service_role"}', true)
$$;
create function pg_temp.be(p_id uuid) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_id, 'role', 'authenticated')::text, true)
$$;

delete from valtrim.kb_portal_rules;
delete from valtrim.kb_portal_layouts;
delete from valtrim.kb_portal_page_samples;
update valtrim.kb_portal_runs set status = 'FAILED', finished_at = now(), error_code = 'TEST' where status = 'RUNNING';
update valtrim.kb_portal_orders set attention = null where attention is not null;

create temp table picked as
select lot.id as lot_id, lot.job_id, private.spconnect_lot_key(lot.lot_number) as lot_key, price.base_price,
  coalesce((select sum(op.price * lo.quantity) from valtrim.lot_options lo
            join valtrim.option_prices op on op.id = lo.option_price_id where lo.lot_id = lot.id), 0) as options
from valtrim.lots lot
join valtrim.jobs job on job.id = lot.job_id and job.is_active
join valtrim.kb_portal_divisions division on division.builder_id = job.builder_id and division.code = '3022'
join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id
  and setup.options_billing_draw_number = 3 and not setup.separate_hardware_price
join valtrim.plan_prices price on price.id = lot.plan_price_id
where not lot.is_utility_building
  and exists (select 1 from valtrim.lot_options lo where lo.lot_id = lot.id)
  and (select string_agg(percentage::integer::text, '/' order by draw_number)
       from valtrim.billing_draws where setup_version_id = setup.id) = '60/20/20'
order by lot.id limit 1;

insert into valtrim.kb_portal_communities (division, community_id, name, job_id, job_chosen_by, first_read_at)
select '3022', '999001', 'Sample Oaks - 999', job_id, (select admin_id from who), now() - interval '1 day' from picked;

create function pg_temp.draw_cents(p_draw integer) returns bigint language sql as $$
  select (round(base_price * case p_draw when 1 then 0.6 else 0.2 end + case when p_draw = 3 then options else 0 end) * 100)::bigint
  from picked
$$;
create function pg_temp.an_order(p_number text, p_pay text, p_cents bigint, p_more jsonb default '{}') returns jsonb language sql as $$
  select jsonb_build_object(
    'orderNumber', p_number, 'lot', '00' || (select lot_key from picked), 'tract', '12345', 'address', '1 Sample Way',
    'description', 'Sample Draw', 'type', 'Work Order', 'amountCents', p_cents, 'dateSent', '2026-12-01',
    'dateViewed', null, 'currentSequence', '100', 'paySequence', p_pay
  ) || p_more
$$;
-- One read of the community, as the reader does it.
create function pg_temp.read(p_orders jsonb) returns bigint language plpgsql as $$
declare v_run bigint;
begin
  perform pg_temp.be_service();
  v_run := (valtrim.begin_kb_portal_run('3022') ->> 'runId')::bigint;
  perform valtrim.save_kb_portal_orders(v_run, '999001', p_orders);
  perform valtrim.finish_kb_portal_run(v_run);
  perform pg_temp.be((select admin_id from who));
  return v_run;
end;
$$;
create function pg_temp.the_lot() returns jsonb language sql as $$
  select item from jsonb_array_elements(valtrim.kb_portal_lot_list()) as item where item ->> 'communityId' = '999001' and item ->> 'lotKey' = (select lot_key from picked)
$$;
create function pg_temp.to_review() returns text language sql as $$
  select coalesce(string_agg(item ->> 'orderNumber', ',' order by item ->> 'orderNumber'), '')
  from jsonb_array_elements(valtrim.kb_portal_order_list('REVIEW', null, '999001') -> 'orders') as item
$$;
-- Saves a rule and forgets the ones before it.
create function pg_temp.only_rule(p_rule jsonb) returns bigint language plpgsql as $$
begin
  update valtrim.kb_portal_rules set stopped_at = now() where stopped_at is null;
  return valtrim.save_kb_portal_rule('A sample instruction', p_rule);
end;
$$;

-- Draws 1 and 2 are right, Draw 3 is $13 lower.
select pg_temp.read(jsonb_build_array(
  pg_temp.an_order('9990001', '300', pg_temp.draw_cents(1)),
  pg_temp.an_order('9990002', '500', pg_temp.draw_cents(2)),
  pg_temp.an_order('9990003', '880', pg_temp.draw_cents(3) - 1300),
  pg_temp.an_order('9990004', '', 25000, '{"type": "Field PO", "description": "Extra trim"}'),
  pg_temp.an_order('9990005', '', 4000, '{"type": "Customer Service", "description": "Repair door"}')
));

-- ------------------------------------------------------------------ Who may use it

select pg_temp.be((select other_id from who));
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"DRAW"}')$$, '42501', null, 'Only an Admin can try a rule');
select throws_ok($$select valtrim.save_kb_portal_rule('x', '{"kind":"DRAW"}')$$, '42501', null, 'Only an Admin can save a rule');
select throws_ok($$select valtrim.stop_kb_portal_rule(1)$$, '42501', null, 'Only an Admin can stop a rule');
select throws_ok($$select valtrim.kb_portal_lot_facts('3022', '999001', '1')$$, '42501', null, 'Only an Admin can ask about a Lot');
select throws_ok($$select valtrim.kb_portal_rule_context()$$, '42501', null, 'Only an Admin can read the names');
select throws_ok($$select valtrim.save_kb_portal_layout(1, '{}')$$, '42501', null, 'Only an Admin can approve how a page is read');
set local role authenticated;
select is((select count(*) from valtrim.kb_home_orders), 0::bigint, 'Somebody who is not an Admin gets no order from the view');
select is((select count(*) from valtrim.kb_home_lots), 0::bigint, 'Nor a Lot');
reset role;
select pg_temp.be((select admin_id from who));

-- ------------------------------------------------------------------ Rules that are not valid

select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"CHANGE_PRICE","maxDifference":10}')$$, '22023', 'That is not a rule KB Orders knows.', 'No other kind of rule exists');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":251}')$$, '22023', null, 'A large difference is never accepted by a rule');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":"many"}')$$, '22023', null, 'An amount has to be a number');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":10,"communityId":"1"}')$$, '22023', 'Unknown KB Home community.', 'The community has to exist');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":10,"lots":["1"]}')$$, '22023', null, 'Lots need their community');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"NO_REVIEW","events":["CHANGED"],"onlyFields":["amount"]}')$$, '22023', 'A changed amount always has to be reviewed.', 'A changed amount cannot be silenced');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"NO_REVIEW","events":["GONE"]}')$$, '22023', null, 'Nor a Work Order that goes away');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"NO_REVIEW","events":[]}')$$, '22023', null, 'It has to say what happened to the order');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"DRAW","division":"3022","paySequence":"880","drawNumber":1}')$$, '22023', 'Pay Seq 880 of that division already has a Draw.', 'A known Draw cannot be changed');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"DRAW","division":"3022","paySequence":"901","drawNumber":19}')$$, '22023', 'The Jobs of that division have no such Draw.', 'The Draw has to exist');
select throws_ok($$select valtrim.preview_kb_portal_rule('{"kind":"NOTE"}')$$, '22023', null, 'A note needs its words');

-- ------------------------------------------------------------------ Accepting a difference

select is(pg_temp.the_lot() ->> 'status', 'DIFFERENT', 'The Lot starts as a difference');
select is(
  (valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":15,"communityId":"999001"}') ->> 'count')::integer, 1,
  'The preview counts the Lot the rule would accept'
);
select is(valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":10,"communityId":"999001"}') ->> 'count', '0', 'A smaller amount accepts none');
select is(valtrim.preview_kb_portal_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":15,"communityId":"999001","direction":"KB_HIGHER"}') ->> 'count', '0', 'Nor the other direction');
select is(pg_temp.the_lot() ->> 'rule', null, 'A preview does nothing');
select pg_temp.only_rule('{"kind":"ACCEPT_DIFFERENCE","maxDifference":15,"communityId":"999001","secret":"x"}');
select is(pg_temp.the_lot() ->> 'rule', 'A sample instruction', 'Once saved, the Lot says which instruction accepts it');
select is(pg_temp.the_lot() ->> 'status', 'DIFFERENT', 'And it still says it is different');
select ok((select not rule ? 'secret' from valtrim.kb_portal_rules where stopped_at is null), 'What a rule does not need is not kept');
select throws_ok($$select valtrim.save_kb_portal_rule('Again', '{"kind":"ACCEPT_DIFFERENCE","maxDifference":15,"communityId":"999001"}')$$, '22023', 'There is already a rule like this one.', 'The same rule is not saved twice');
select ok((select checked from valtrim.kb_home_lots where community = 'Sample Oaks - 999' and lot_number = (select lot_key from picked)), 'Ask Valtrim sees it as looked into');
select valtrim.stop_kb_portal_rule((select max(id) from valtrim.kb_portal_rules));
select is(pg_temp.the_lot() ->> 'rule', null, 'Stopping the rule brings the difference back');

-- ------------------------------------------------------------------ Orders that need no review

select is(pg_temp.to_review(), '9990001,9990002,9990003,9990004,9990005', 'Every new order waits for review');
select pg_temp.only_rule('{"kind":"NO_REVIEW","events":["NEW","CHANGED"],"types":["Customer Service"],"communityId":"999001"}');
select is(pg_temp.to_review(), '9990001,9990002,9990003,9990004', 'A rule takes care of the Customer Service ones');
select valtrim.review_kb_portal_orders(array['9990001', '9990002', '9990003', '9990004', '9990005']);

-- Only the address of 1 changes; address and amount of 2; the amount of the Customer Service order too.
select pg_temp.read(jsonb_build_array(
  pg_temp.an_order('9990001', '300', pg_temp.draw_cents(1), '{"address": "2 Sample Way"}'),
  pg_temp.an_order('9990002', '500', pg_temp.draw_cents(2) + 100, '{"address": "2 Sample Way"}'),
  pg_temp.an_order('9990003', '880', pg_temp.draw_cents(3) - 1300, '{"description": "Other words", "address": "2 Sample Way"}'),
  pg_temp.an_order('9990004', '', 25000, '{"type": "Field PO", "description": "Extra trim"}'),
  pg_temp.an_order('9990005', '', 9000, '{"type": "Customer Service", "description": "Repair door"}')
));
update valtrim.kb_portal_order_changes set changed_at = now() + interval '1 second' where run_id = (select max(id) from valtrim.kb_portal_runs);
select is(pg_temp.to_review(), '9990001,9990002,9990003,9990005', 'The amount that changed is reviewed even when a rule covers the order');
select pg_temp.only_rule('{"kind":"NO_REVIEW","events":["CHANGED"],"onlyFields":["address"]}');
select is(pg_temp.to_review(), '9990002,9990003,9990005', 'A rule for the address leaves every other change to review');

-- ------------------------------------------------------------------ Notes and Draws

select pg_temp.only_rule('{"kind":"NOTE","note":"Ask for the PO","contains":"REPAIR","maxAmount":100}');
select is(
  (select string_agg(item ->> 'orderNumber', ',') from jsonb_array_elements(valtrim.kb_portal_order_list('ALL', null, '999001') -> 'orders') as item where item -> 'notes' ->> 0 = 'Ask for the PO'),
  '9990005', 'The note is shown next to the orders that fit'
);
select pg_temp.read(jsonb_build_array(
  pg_temp.an_order('9990001', '300', pg_temp.draw_cents(1)), pg_temp.an_order('9990002', '500', pg_temp.draw_cents(2)),
  pg_temp.an_order('9990003', '901', pg_temp.draw_cents(3))
));
select is(pg_temp.the_lot() ->> 'status', 'UNKNOWN_ORDER', 'A new Pay Seq is an unknown order');
select is((valtrim.preview_kb_portal_rule('{"kind":"DRAW","division":"3022","paySequence":"901","drawNumber":3}') ->> 'count')::integer, 1, 'The preview counts its orders');
select pg_temp.only_rule('{"kind":"DRAW","division":"3022","paySequence":"901","drawNumber":3}');
select is(pg_temp.the_lot() ->> 'status', 'MATCHES', 'With the rule it is Draw 3 and the Lot matches');

-- ------------------------------------------------------------------ The facts of a Lot

select is(
  valtrim.kb_portal_lot_facts('3022', '999001', (select lot_key from picked)) #>> '{lot,status}', 'MATCHES',
  'The facts have the comparison'
);
select ok(
  (select jsonb_array_length(facts -> 'orders') = 5 and jsonb_array_length(facts -> 'options') > 0
     and jsonb_array_length(facts #> '{orders,0,changes}') > 0
   from valtrim.kb_portal_lot_facts('3022', '999001', (select lot_key from picked)) as facts),
  'And the orders with their changes, and the Options'
);

-- ------------------------------------------------------------------ The list with other columns

select pg_temp.be_service();
create temp table opened as select (valtrim.begin_kb_portal_run('3022') ->> 'runId')::bigint as id;
grant select on opened to public;
select valtrim.save_kb_portal_page_sample(
  (select id from opened), array['Order No.', 'Subdivision', 'Homesite', 'Tract', 'Address', 'Details', 'Kind', 'Total', 'Issued', 'Seen', 'Seq', 'Pay'],
  (select jsonb_agg(jsonb_build_array(o.order_number, 'Sample Oaks - 999', o.lot, o.tract, o.address, o.description, o.type, to_char(o.amount, 'FM$999,990.00'), to_char(o.date_sent, 'MM/DD/YY'), '', o.current_sequence, o.pay_sequence))
   from valtrim.kb_portal_orders o where o.community_id = '999001' and o.gone_at is null)
);
select valtrim.fail_kb_portal_community((select id from opened), '999001', 'PORTAL_CHANGED', 'The columns are different');
select valtrim.finish_kb_portal_run((select id from opened), 'PORTAL_CHANGED', 'The columns are different');
select pg_temp.be((select admin_id from who));

create function pg_temp.the_page() returns bigint language sql as $$ select (valtrim.kb_portal_changed_page() ->> 'id')::bigint $$;
create temp table reading as select '{"orderNumber":0,"community":1,"lot":2,"tract":3,"address":4,"description":5,"type":6,"amount":7,"dateSent":8,"dateViewed":9,"currentSequence":10,"paySequence":11}'::jsonb as fields;
grant select on reading to public;

select isnt(valtrim.kb_portal_overview() ->> 'changedPage', null, 'The page says KB Home changed its list');
select is((select valtrim.check_kb_portal_layout(pg_temp.the_page(), fields) ->> 'ok' from reading), 'true', 'The right reading gives the values already saved');
select is(
  (select valtrim.check_kb_portal_layout(pg_temp.the_page(), fields || '{"currentSequence":11,"paySequence":10}') ->> 'ok' from reading), 'false',
  'Two columns that look alike cannot be swapped'
);
select is((select valtrim.check_kb_portal_layout(pg_temp.the_page(), fields - 'amount') -> 'problems' ->> 0 from reading), 'No column has the amount.', 'Every field that matters is needed');
select throws_ok($$select valtrim.save_kb_portal_layout(pg_temp.the_page(), (select fields || '{"amount":8,"dateSent":7}' from reading))$$, '22023', null, 'A wrong reading cannot be approved');
select valtrim.save_kb_portal_layout(pg_temp.the_page(), (select fields from reading));
select is(valtrim.kb_portal_overview() ->> 'changedPage', null, 'Once approved there is nothing left to solve');
select pg_temp.be_service();
select is((select valtrim.begin_kb_portal_run('3022') #>> '{layouts,0,fields}')::jsonb, (select fields from reading), 'And the next read gets it');

select * from finish();
rollback;
