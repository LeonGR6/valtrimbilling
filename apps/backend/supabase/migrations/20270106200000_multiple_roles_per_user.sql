-- A user may work in more than one area.
--
-- app_users.role stays the main role: the one the app starts with (its start page and Home) and the one the lists of
-- users show first. The new app_users.extra_roles holds the other roles the person also works as, and every
-- permission check counts them: a Scheduling user with the extra role CHANGE_ORDERS keeps the Calendar and also
-- approves Extras / Change Orders.
--
-- ADMIN, FIELD and READ_ONLY are never extra roles: ADMIN reaches everything already and stays a main role only (so
-- "the last active admin" and the Admin-only checks keep reading role), and FIELD and READ_ONLY add nothing to another
-- role. An Admin has no extra roles. The extra roles are kept sorted, without repeats and without the main role.
--
-- Where the roles are checked:
--   * private.has_app_role, used by the policies and by almost every function, now looks at both columns.
--   * valtrim.edit_invoiced_draw_package and valtrim.set_invoice_difference read app_users.role themselves; their
--     check now looks at the extra roles too.
--   * begin_google_calendar_sync, complete_google_calendar_connection and complete_quickbooks_connection check ADMIN,
--     which is never an extra role, so they stay as they are.
--   * The Extra / Change Order functions and the policies of their PO PDFs name the role CHANGE_ORDERS (added by
--     20270106190000_change_orders_role.sql): next to ADMIN, PROJECT_MANAGEMENT and SCHEDULING where those work, and
--     next to ADMIN where only an Admin worked (approving, creating one already approved, moving an approved one back
--     to Draft, cancelling an approved one). As in 20261212120000_draw_invoice_role.sql, each function is read back
--     with pg_get_functiondef, only its role lists and the messages that name them change, and it is created again;
--     the migration stops (and rolls back) if a function does not hold exactly what it is expected to hold.
--
-- Reading is not touched. Only the service role writes app_users (the users-admin function); a user still cannot
-- change their own row.

begin;

alter table valtrim.app_users
  add column extra_roles valtrim.app_role[] not null default '{}';

comment on column valtrim.app_users.extra_roles is
  'Other roles the user also works as, besides role (the main one). Never ADMIN, FIELD or READ_ONLY, never the main role, no repeats; empty for an Admin.';

-- The extra roles sorted, without repeats, nulls or the main role, whatever was written.
create function private.normalize_app_user_extra_roles()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.extra_roles := coalesce((
    select array_agg(extra.role order by extra.role)
    from (select distinct unnest(new.extra_roles) as role) extra
    where extra.role is not null
      and extra.role <> new.role
  ), '{}');
  return new;
end;
$$;

revoke all on function private.normalize_app_user_extra_roles() from public, anon, authenticated;

create trigger app_users_normalize_extra_roles
  before insert or update of role, extra_roles on valtrim.app_users
  for each row execute function private.normalize_app_user_extra_roles();

alter table valtrim.app_users
  add constraint app_users_extra_roles_allowed check (
    not (extra_roles && array['ADMIN', 'FIELD', 'READ_ONLY']::valtrim.app_role[])
    and not (role = any (extra_roles))
    and (role <> 'ADMIN' or cardinality(extra_roles) = 0)
  );

-- The one check behind the policies and most functions: the main role or any extra role.
create or replace function private.has_app_role(variadic allowed_roles text[])
returns boolean
language sql
stable security definer
set search_path to ''
as $$
  select exists (
    select 1
    from valtrim.app_users u
    where u.id = (select auth.uid())
      and u.is_active
      and (u.role::text = any (allowed_roles) or u.extra_roles::text[] && allowed_roles)
  );
$$;

comment on function private.has_app_role(text[]) is
  'Whether the signed-in user is active and works as one of the roles given, as their main role or as an extra role.';

-- The roles named by one has_app_role call, sorted and joined: 'ADMIN,SCHEDULING'.
create function pg_temp.role_key(p_call text)
returns text
language sql
as $$
  select string_agg(distinct token[1], ',' order by token[1])
  from regexp_matches(p_call, '''([A-Z_]+)''', 'g') as token
$$;

-- role_key of every has_app_role call of a piece of SQL.
create function pg_temp.role_keys(p_source text)
returns text[]
language sql
as $$
  select coalesce(array_agg(pg_temp.role_key(call[1])), '{}')
  from regexp_matches(p_source, '(has_app_role\s*\([^()]*\))', 'g') as call
$$;

create function pg_temp.key_of(p_roles text[])
returns text
language sql
as $$
  select string_agg(distinct role, ',' order by role) from unnest(p_roles) as role
$$;

-- The same SQL with every has_app_role call that names exactly p_old now naming p_new.
create function pg_temp.swap_roles(p_source text, p_old text[], p_new text[])
returns text
language plpgsql
as $$
declare
  v_result text := p_source;
  v_call text[];
  v_list text;
begin
  select string_agg(quote_literal(new_roles.role), ', ' order by new_roles.position)
  into v_list
  from unnest(p_new) with ordinality as new_roles(role, position);

  for v_call in
    select call
    from regexp_matches(p_source, '(has_app_role\s*\([^()]*\))', 'g') as call
  loop
    if pg_temp.role_key(v_call[1]) = pg_temp.key_of(p_old) then
      v_result := replace(v_result, v_call[1], 'has_app_role(' || v_list || ')');
    end if;
  end loop;

  return v_result;
end;
$$;

do $roles$
declare
  v_writers constant text[] := array['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING'];
  v_writers_now constant text[] := array['ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING', 'CHANGE_ORDERS'];
  v_approvers constant text[] := array['ADMIN'];
  v_approvers_now constant text[] := array['ADMIN', 'CHANGE_ORDERS'];
  v_target record;
  v_swap record;
  v_text record;
  v_oid oid;
  v_count integer;
  v_definition text;
  v_changed text;
  v_keys text[];
  v_comment record;
  v_new_comment text;
  v_policy record;
  v_using text;
  v_check text;
begin
  create temporary table role_swaps (schema_name text, function_name text, old_roles text[], new_roles text[])
    on commit drop;
  create temporary table text_swaps (schema_name text, function_name text, old_text text, new_text text)
    on commit drop;

  -- Where Project Management and Scheduling work with Extras / COs, CHANGE_ORDERS works too.
  insert into role_swaps
  select 'private', name, v_writers, v_writers_now
  from unnest(array[
    'assign_change_order_po_file',
    'create_change_order',
    'delete_change_order',
    'delete_change_order_po_file',
    'peek_change_order_number',
    'register_change_order_po_file',
    'require_change_order_event_writer',
    'set_change_order_po_co_number',
    'set_change_order_status',
    'update_change_order'
  ]) as name;

  -- What only an Admin did: approve, create one already approved, move an approved one back to Draft, cancel an
  -- approved one, and read what moving it back changes.
  insert into role_swaps
  select 'private', name, v_approvers, v_approvers_now
  from unnest(array['change_order_reopen_preview', 'create_change_order', 'set_change_order_status']) as name;

  insert into text_swaps values
    ('private', 'create_change_order',
     'Only an Admin approves a Change Order',
     'Only an Admin or an Extra / Change Orders user approves a Change Order'),
    ('private', 'set_change_order_status',
     'Only an Admin approves a Change Order, moves an approved one back to Draft or cancels it',
     'Only an Admin or an Extra / Change Orders user approves a Change Order, moves an approved one back to Draft or cancels it'),
    ('private', 'change_order_reopen_preview',
     'Only an Admin moves an approved Change Order back to Draft',
     'Only an Admin or an Extra / Change Orders user moves an approved Change Order back to Draft'),
    ('private', 'require_change_order_event_writer',
     'Only an Admin, Project Management or Scheduling can schedule Change Order events',
     'Only an Admin, Project Management, Scheduling or Extra / Change Orders can schedule Change Order events'),
    -- The two functions of Draw & Invoice that read the role themselves.
    ('valtrim', 'edit_invoiced_draw_package',
     'and actor.role::text in (''ADMIN'', ''ACCOUNTING'', ''DRAW_INVOICE'')',
     'and (actor.role::text in (''ADMIN'', ''ACCOUNTING'', ''DRAW_INVOICE'')
        or actor.extra_roles::text[] && array[''ACCOUNTING'', ''DRAW_INVOICE''])'),
    ('valtrim', 'set_invoice_difference',
     'and actor.role::text in (''ADMIN'', ''ACCOUNTING'', ''DRAW_INVOICE'')',
     'and (actor.role::text in (''ADMIN'', ''ACCOUNTING'', ''DRAW_INVOICE'')
        or actor.extra_roles::text[] && array[''ACCOUNTING'', ''DRAW_INVOICE''])');

  for v_target in
    select distinct schema_name, function_name
    from (
      select schema_name, function_name from role_swaps
      union all
      select schema_name, function_name from text_swaps
    ) targets
    order by 1, 2
  loop
    select count(*), min(p.oid)
    into v_count, v_oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = v_target.schema_name
      and p.proname = v_target.function_name;

    if v_count <> 1 then
      raise exception '%.% was expected to be one function, and % are', v_target.schema_name, v_target.function_name, v_count;
    end if;

    v_definition := pg_get_functiondef(v_oid);
    v_changed := v_definition;

    for v_swap in
      select * from role_swaps
      where schema_name = v_target.schema_name and function_name = v_target.function_name
    loop
      if not pg_temp.key_of(v_swap.old_roles) = any (pg_temp.role_keys(v_changed)) then
        raise exception '%.% does not name % in a has_app_role call',
          v_target.schema_name, v_target.function_name, v_swap.old_roles;
      end if;
      v_changed := pg_temp.swap_roles(v_changed, v_swap.old_roles, v_swap.new_roles);
    end loop;

    for v_text in
      select * from text_swaps
      where schema_name = v_target.schema_name and function_name = v_target.function_name
    loop
      v_count := (char_length(v_changed) - char_length(replace(v_changed, v_text.old_text, ''))) / char_length(v_text.old_text);
      if v_count <> 1 then
        raise exception '%.% holds % times, not once: %',
          v_target.schema_name, v_target.function_name, v_count, v_text.old_text;
      end if;
      v_changed := replace(v_changed, v_text.old_text, v_text.new_text);
    end loop;

    execute v_changed;

    -- Read back: every list was swapped and none of the old ones is left.
    v_keys := pg_temp.role_keys(pg_get_functiondef(v_oid));
    for v_swap in
      select * from role_swaps
      where schema_name = v_target.schema_name and function_name = v_target.function_name
    loop
      if pg_temp.key_of(v_swap.old_roles) = any (v_keys) or not pg_temp.key_of(v_swap.new_roles) = any (v_keys) then
        raise exception '%.% does not name % after the change (it names %)',
          v_target.schema_name, v_target.function_name, v_swap.new_roles, v_keys;
      end if;
    end loop;
    for v_text in
      select * from text_swaps
      where schema_name = v_target.schema_name and function_name = v_target.function_name
    loop
      if position(v_text.new_text in pg_get_functiondef(v_oid)) = 0 then
        raise exception '%.% does not hold the new text after the change', v_target.schema_name, v_target.function_name;
      end if;
    end loop;
  end loop;

  -- The comments of the functions, and of their public wrappers, say who may call them.
  for v_comment in
    select p.oid, obj_description(p.oid, 'pg_proc') as comment
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('valtrim', 'private')
      and p.proname in (select function_name from role_swaps)
      and obj_description(p.oid, 'pg_proc') is not null
  loop
    v_new_comment := replace(replace(replace(
      v_comment.comment,
      'ADMIN, PROJECT_MANAGEMENT and SCHEDULING', 'ADMIN, PROJECT_MANAGEMENT, SCHEDULING and CHANGE_ORDERS'),
      'only ADMIN can create it already approved', 'only ADMIN and CHANGE_ORDERS can create it already approved'),
      'which is ADMIN only', 'which is ADMIN and CHANGE_ORDERS only');

    if v_new_comment <> v_comment.comment then
      execute format('comment on function %s is %L', v_comment.oid::regprocedure, v_new_comment);
    end if;
  end loop;

  -- The PO PDFs of the Extras / COs: whoever works with them uploads and deletes them.
  for v_policy in
    select policy.policyname, policy.qual, policy.with_check
    from pg_policies policy
    where policy.schemaname = 'storage'
      and policy.tablename = 'objects'
      and policy.policyname in ('change_order_pos_objects_insert', 'change_order_pos_objects_delete')
  loop
    v_using := case when v_policy.qual is null then null
      else pg_temp.swap_roles(v_policy.qual, v_writers, v_writers_now) end;
    v_check := case when v_policy.with_check is null then null
      else pg_temp.swap_roles(v_policy.with_check, v_writers, v_writers_now) end;

    if v_using is not distinct from v_policy.qual and v_check is not distinct from v_policy.with_check then
      raise exception 'Policy % on storage.objects does not name %', v_policy.policyname, v_writers;
    end if;

    execute format(
      'alter policy %I on storage.objects%s%s',
      v_policy.policyname,
      case when v_using is null then '' else format(' using (%s)', v_using) end,
      case when v_check is null then '' else format(' with check (%s)', v_check) end
    );
  end loop;

  select count(*)
  into v_count
  from pg_policies policy
  where policy.schemaname = 'storage'
    and policy.tablename = 'objects'
    and policy.policyname in ('change_order_pos_objects_insert', 'change_order_pos_objects_delete')
    and pg_temp.key_of(v_writers_now) = any (pg_temp.role_keys(coalesce(policy.qual, '') || coalesce(policy.with_check, '')))
    and not pg_temp.key_of(v_writers) = any (pg_temp.role_keys(coalesce(policy.qual, '') || coalesce(policy.with_check, '')));

  if v_count <> 2 then
    raise exception 'The two policies of the Change Order PO PDFs do not name % after the change', v_writers_now;
  end if;
end;
$roles$;

commit;
