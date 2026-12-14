-- Valtrim Billing Assistant: a page where an Admin asks questions in plain words and an AI model (Gemini, through
-- the billing-assistant Edge Function) answers them by reading the database.
--
-- The model never gets more than the person asking has: both functions below run as the caller (security invoker),
-- so the table grants and the row level security of the signed-in user decide what a question can read.
--
--   valtrim.assistant_schema()      the tables, views and columns the caller can read, with their comments, the
--                                   table each foreign key points to, and the values of every enum. This is what the
--                                   model is told about the database; it follows every later migration on its own.
--   valtrim.assistant_query(sql)    runs one SELECT written by the model and gives back its rows as JSON. It only
--                                   reads: the transaction is made read only before the query runs (so not even a
--                                   function called by the query can write), the text must be a single SELECT / WITH
--                                   (it is run as a subquery, where nothing can modify data), and functions that
--                                   could change settings, wait or reach files and other schemas are refused by name.
--                                   A wrong query does not fail the call: its error comes back for the model to fix.
--
-- Who may use it: private.can_use_billing_assistant(). Admins only for now; open it to more roles there.

-- 1. Who may use it ---------------------------------------------------------------------------------------------

create or replace function private.can_use_billing_assistant()
returns boolean
language sql
stable
set search_path = ''
as $$
  select private.has_app_role('ADMIN');
$$;

comment on function private.can_use_billing_assistant() is
  'Whether the signed-in user may ask the Valtrim Billing Assistant. Admins only for now.';

revoke all on function private.can_use_billing_assistant() from public, anon;
grant execute on function private.can_use_billing_assistant() to authenticated;

-- 2. What the model is told about the database -------------------------------------------------------------------

create or replace function valtrim.assistant_schema()
returns text
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_tables text;
  v_enums text;
begin
  if not private.can_use_billing_assistant() then
    raise exception 'You do not have permission to use the assistant.' using errcode = '42501';
  end if;

  -- One block per table or view the caller can read: its comment, then its readable columns
  -- ("job_id bigint -> jobs" when the column is a foreign key, "-- comment" when it has one).
  with readable_columns as (
    select
      c.oid as table_oid,
      a.attnum,
      a.attname
        || ' ' || replace(replace(replace(replace(format_type(a.atttypid, a.atttypmod),
             'character varying', 'varchar'), 'timestamp with time zone', 'timestamptz'),
             'valtrim.', ''), 'timestamp without time zone', 'timestamp')
        || coalesce(' -> ' || (
             select target.relname
             from pg_catalog.pg_constraint fk
             join pg_catalog.pg_class target on target.oid = fk.confrelid
             where fk.conrelid = c.oid and fk.contype = 'f' and fk.conkey = array[a.attnum]
             limit 1
           ), '')
        || coalesce(' -- ' || left(regexp_replace(col_description(c.oid, a.attnum), '\s+', ' ', 'g'), 160), '')
        as line
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where n.nspname = 'valtrim'
      and c.relkind in ('r', 'v', 'm')
      and has_column_privilege(c.oid, a.attnum, 'SELECT')
  ),
  readable_tables as (
    select
      c.relname,
      case c.relkind when 'v' then 'view' when 'm' then 'view' else 'table' end as kind,
      left(regexp_replace(obj_description(c.oid, 'pg_class'), '\s+', ' ', 'g'), 400) as about,
      string_agg(rc.line, E'\n  ' order by rc.attnum) as columns
    from readable_columns rc
    join pg_catalog.pg_class c on c.oid = rc.table_oid
    group by c.oid, c.relname, c.relkind
  )
  select string_agg(
           kind || ' ' || relname || coalesce(': ' || about, '') || E'\n  ' || columns,
           E'\n' order by relname)
    into v_tables
  from readable_tables;

  select string_agg(t.typname || ': ' || labels, E'\n' order by t.typname)
    into v_enums
  from pg_catalog.pg_type t
  join pg_catalog.pg_namespace n on n.oid = t.typnamespace
  cross join lateral (
    select string_agg(e.enumlabel, ', ' order by e.enumsortorder) as labels
    from pg_catalog.pg_enum e
    where e.enumtypid = t.oid
  ) as l
  where n.nspname = 'valtrim' and t.typtype = 'e';

  return 'TABLES AND VIEWS (schema valtrim)' || E'\n' || coalesce(v_tables, '(none)')
    || E'\n\nENUM VALUES' || E'\n' || coalesce(v_enums, '(none)');
end;
$$;

comment on function valtrim.assistant_schema() is
  'The tables, views, columns (with foreign keys and comments) and enum values the caller can read, for the Valtrim Billing Assistant.';

revoke all on function valtrim.assistant_schema() from public, anon;
grant execute on function valtrim.assistant_schema() to authenticated;

-- 3. One read-only query written by the model --------------------------------------------------------------------

create or replace function valtrim.assistant_query(p_sql text, p_max_rows integer default 200)
returns json
language plpgsql
stable
security invoker
set search_path = valtrim, pg_catalog
as $$
declare
  v_sql text := btrim(coalesce(p_sql, ''));
  v_max integer := least(greatest(coalesce(p_max_rows, 200), 1), 500);
  v_rows json;
  v_count integer;
  v_state text;
  v_message text;
begin
  if not private.can_use_billing_assistant() then
    raise exception 'You do not have permission to use the assistant.' using errcode = '42501';
  end if;

  -- Whatever runs from here on, functions it calls included, cannot write.
  perform set_config('transaction_read_only', 'on', true);

  v_sql := regexp_replace(v_sql, '[\s;]+$', '');
  if v_sql = '' then
    return json_build_object('error', 'The query is empty.');
  end if;
  if length(v_sql) > 20000 then
    return json_build_object('error', 'The query is too long (20,000 characters at most).');
  end if;
  if position(';' in v_sql) > 0 then
    return json_build_object('error', 'Send one statement only, without semicolons.');
  end if;
  if v_sql !~* '^(select|with)\M' then
    return json_build_object('error', 'Only SELECT queries (they may start with WITH) can be run.');
  end if;
  if v_sql ~* '\m(set_config|pg_sleep\w*|dblink\w*|lo_\w+|pg_read\w*|pg_ls_\w+|pg_stat_file|pg_terminate_backend|pg_cancel_backend|pg_advisory\w*|pg_try_advisory\w*|pg_notify|query_to_xml\w*|cursor_to_xml\w*|table_to_xml\w*|schema_to_xml\w*|database_to_xml\w*|pg_reload_conf|pg_rotate_logfile|nextval|setval|txid_current\w*|pg_current_xact_id\w*|pg_export_snapshot|pg_import_system_collations)\M' then
    return json_build_object('error', 'The query uses a function the assistant may not call.');
  end if;
  if v_sql ~* '\m(auth|vault|storage|net|cron|private|extensions|supabase_functions|supabase_migrations|realtime|graphql|graphql_public|pgsodium|pgbouncer|information_schema)"?\s*\.' or v_sql ~* 'u&["'']' then
    return json_build_object('error', 'Only the tables and views of the app (schema valtrim) can be read.');
  end if;

  begin
    execute format(
      'select coalesce(json_agg(r), ''[]''::json), count(*)::integer from ('
        || 'select row_to_json(assistant_row) as r from (select * from (' || E'\n' || '%s' || E'\n'
        || ') as assistant_query limit %s) as assistant_row) as assistant_rows',
      v_sql, v_max + 1)
      into v_rows, v_count;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_message = message_text;
    return json_build_object('error', v_message, 'code', v_state);
  end;

  if v_count > v_max then
    select json_agg(e order by i) into v_rows
    from json_array_elements(v_rows) with ordinality as a(e, i)
    where i <= v_max;
  end if;

  return json_build_object(
    'rows', v_rows,
    'row_count', least(v_count, v_max),
    'truncated', v_count > v_max
  );
end;
$$;

comment on function valtrim.assistant_query(text, integer) is
  'Runs one read-only SELECT written by the Valtrim Billing Assistant with the caller''s own permissions; rows as JSON, or the error.';

revoke all on function valtrim.assistant_query(text, integer) from public, anon;
grant execute on function valtrim.assistant_query(text, integer) to authenticated;
