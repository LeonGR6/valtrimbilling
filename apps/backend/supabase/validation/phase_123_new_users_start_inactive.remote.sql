-- New accounts start inactive and read nothing; the app's invitation activates them; the users that exist stay as
-- they are. Everything happens in a transaction that is rolled back: no account is left behind and no email is sent.

begin;

create temporary table nu_results (step serial primary key, name text not null, ok boolean not null, detail text) on commit drop;
create temporary table nu_ctx (stranger uuid, invited uuid, before_users text) on commit drop;

create function pg_temp.check_that(p_name text, p_ok boolean, p_detail text default null)
returns void language sql as $$
  insert into nu_results (name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
$$;

-- What a signed-in user is allowed, asked the way the policies do.
create function pg_temp.is_active_as(p_user uuid)
returns boolean language plpgsql as $$
declare v_result boolean;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user::text, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  set local role authenticated;
  select private.is_active_user() into v_result;
  reset role;
  return v_result;
end;
$$;

insert into nu_ctx
select gen_random_uuid(), gen_random_uuid(),
  (select string_agg(id::text || role::text || is_active::text, ',' order by id) from valtrim.app_users);

insert into auth.users (id, email, raw_user_meta_data)
select stranger, 'stranger-' || stranger || '@example.com', '{}'::jsonb from nu_ctx
union all
select invited, 'invited-' || invited || '@example.com', '{"name": "Sample Person"}'::jsonb from nu_ctx;

select pg_temp.check_that('a new account gets its profile, READ_ONLY and inactive',
  (select count(*) = 2 from valtrim.app_users u, nu_ctx c
   where u.id in (c.stranger, c.invited) and u.role = 'READ_ONLY' and not u.is_active));
select pg_temp.check_that('it is not an active user for the policies',
  (select not pg_temp.is_active_as(stranger) from nu_ctx));

-- What users-admin writes after inviting someone.
update valtrim.app_users set role = 'SCHEDULING', is_active = true where id = (select invited from nu_ctx);
select pg_temp.check_that('the invited person is let in', (select pg_temp.is_active_as(invited) from nu_ctx));

-- Setting the password and signing in update auth.users: neither may turn anybody on or off.
update auth.users set last_sign_in_at = now() where id in (select stranger from nu_ctx union all select invited from nu_ctx);
select pg_temp.check_that('signing in changes neither of them',
  (select not pg_temp.is_active_as(stranger) and pg_temp.is_active_as(invited) from nu_ctx));

select pg_temp.check_that('the users that exist are as they were',
  (select before_users is not distinct from (
     select string_agg(u.id::text || u.role::text || u.is_active::text, ',' order by u.id)
     from valtrim.app_users u where u.id not in (c.stranger, c.invited))
   from nu_ctx c));

select step, name, ok, detail from nu_results order by step;

rollback;
