-- The Package of an Extra / CO made by "Generate package" and undone when its dialog closes with nothing done.
-- The frontend calls cancel_draw_invoice_package on it: a Package with nothing on it is VOIDED and the Extra / CO
-- is free to be invoiced again; one already in QuickBooks is kept (23514), and the frontend then leaves it.
-- Everything happens in a transaction that is rolled back, and the Package number sequence is put back. It needs an
-- active Admin and an approved Extra / CO with a total above zero and no Package yet.

begin;

create temporary table pu_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table pu_ctx (admin_id uuid, co_id bigint, seq_last bigint, seq_called boolean, first_id bigint, second_id bigint) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into pu_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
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

insert into pu_ctx (admin_id, co_id, seq_last, seq_called)
select
  (select id from valtrim.app_users where role = 'ADMIN' and is_active order by created_at limit 1),
  (select overview.id from valtrim.change_order_overview overview
   where overview.status = 'APPROVED' and overview.invoice_package_id is null and overview.total_amount > 0
   order by overview.id limit 1),
  (select last_value from valtrim.draw_package_number_seq),
  (select is_called from valtrim.draw_package_number_seq);

update pu_ctx set first_id = nullif(regexp_replace(pg_temp.run_as(admin_id, format(
  'select valtrim.create_change_order_package(%s)::text', co_id)), '^ok:', ''), '')::bigint;
select pg_temp.check_that('the click makes the Package of the Extra / CO',
  (select private.change_order_invoice_package(co_id) = first_id from pu_ctx),
  (select first_id::text from pu_ctx));

select pg_temp.check_that('closed with nothing done, it is undone',
  (select pg_temp.run_as(admin_id, format(
    $q$select valtrim.cancel_draw_invoice_package(%s, 'Generate package closed with nothing generated')::text$q$, first_id))
   from pu_ctx) like 'ok:%');
select pg_temp.check_that('the undone Package is VOIDED and the Extra / CO has no Package again',
  (select status = 'VOIDED' from valtrim.draw_packages where id = (select first_id from pu_ctx))
  and (select private.change_order_invoice_package(co_id) is null from pu_ctx));

update pu_ctx set second_id = nullif(regexp_replace(pg_temp.run_as(admin_id, format(
  'select valtrim.create_change_order_package(%s)::text', co_id)), '^ok:', ''), '')::bigint;
select pg_temp.check_that('the Extra / CO can get its Package again', (select second_id is not null from pu_ctx));

-- Its invoice went to QuickBooks: the database keeps it, and the frontend leaves it as it is.
update valtrim.draw_packages set quickbooks_status = 'CREATED', quickbooks_reference = 'validation-122'
where id = (select second_id from pu_ctx);
select pg_temp.check_that('one with its QuickBooks invoice is kept (23514)',
  (select pg_temp.run_as(admin_id, format(
    $q$select valtrim.cancel_draw_invoice_package(%s, 'Generate package closed with nothing generated')::text$q$, second_id))
   from pu_ctx) like 'err:23514:%');

select setval('valtrim.draw_package_number_seq', seq_last, seq_called) from pu_ctx;
select pg_temp.check_that('the Package number sequence is back where it was',
  (select last_value from valtrim.draw_package_number_seq) = (select seq_last from pu_ctx));

select step, name, ok, detail from pu_results order by step;

rollback;
