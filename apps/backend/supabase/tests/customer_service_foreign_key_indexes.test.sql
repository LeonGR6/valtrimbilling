begin;
create extension if not exists pgtap with schema extensions;
select no_plan();

-- Finding 6 (8 Dec 2026): the two Customer Service foreign keys that every request delete
-- and every Outlook connection removal check have an index led by their column.

select has_index('valtrim', 'service_requests', 'service_requests_duplicate_of_idx',
  array['duplicate_of_request_id'], 'A request''s duplicate mark has an index');
select has_index('valtrim', 'service_request_imports', 'service_request_imports_source_connection_idx',
  array['source_connection_id'], 'An email import''s Outlook connection has an index');

-- No Customer Service foreign key other than the "who created or changed it" columns,
-- whose users are deactivated and never deleted, lacks an index led by its columns.
select is_empty($$
  select constraint_row.conrelid::regclass::text || ' ' || constraint_row.conname
  from pg_constraint constraint_row
  where constraint_row.contype = 'f'
    and constraint_row.connamespace = 'valtrim'::regnamespace
    and constraint_row.conrelid::regclass::text in ('valtrim.service_requests', 'valtrim.service_request_imports')
    and constraint_row.confrelid <> 'valtrim.app_users'::regclass
    and not exists (
      select 1 from pg_index index_row
      where index_row.indrelid = constraint_row.conrelid
        and (index_row.indkey::int2[])[0:cardinality(constraint_row.conkey) - 1] @> constraint_row.conkey
        and (index_row.indkey::int2[])[0:cardinality(constraint_row.conkey) - 1] <@ constraint_row.conkey
    )
$$, 'Requests and email imports have no unindexed foreign key besides who created or changed them');

select * from finish();
rollback;
