-- Package numbers have no zeros in front (20270108137530). It needs a database with Packages; all is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

select ok((select count(*) from valtrim.draw_packages) > 0, 'There are Packages to look at');
select is((select count(*) from valtrim.draw_packages where package_number !~ '^[A-Z]{2}-[1-9]\d*$'), 0::bigint, 'No Package has zeros in front');
select is((select count(*) from valtrim.price_adjustment_lines where source_package_number ~ '^[A-Z]{2}-0'), 0::bigint, 'Nor a price adjustment line');
select is((select count(*) from valtrim.package_price_differences where package_number ~ '^[A-Z]{2}-0'), 0::bigint, 'Nor a price difference');
select is((select count(*) from valtrim.phase_price_recalculation_packages where package_number ~ '^[A-Z]{2}-0'), 0::bigint, 'Nor a price recalculation');
select is((select count(*) from valtrim.package_price_differences difference
  join valtrim.draw_packages package on package.id = difference.package_id
  where package.package_number <> difference.package_number), 0::bigint, 'The copies say the number of their Package');

select ok((select column_default from information_schema.columns
  where table_schema = 'valtrim' and table_name = 'draw_packages' and column_name = 'package_number') !~ 'lpad', 'A new one has none');
select is((select count(*) from pg_proc function join pg_namespace space on space.oid = function.pronamespace
  where space.nspname in ('valtrim', 'private') and function.prosrc ~ 'lpad\(nextval\(''valtrim.draw_package_number_seq'), 0::bigint, 'Whatever its kind');
select is((select count(*) from pg_trigger where tgenabled = 'D' and not tgisinternal
  and tgrelid in ('valtrim.draw_packages'::regclass, 'valtrim.price_adjustment_lines'::regclass)), 0::bigint, 'No trigger was left off');
select ok(not has_function_privilege('anon', 'private.create_change_order_package(bigint,text)', 'execute'), 'The functions keep who may call them');
select * from finish();
rollback;
