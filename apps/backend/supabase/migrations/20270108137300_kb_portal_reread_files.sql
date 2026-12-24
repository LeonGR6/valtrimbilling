-- The PDFs of KB Home that could not be read well are read again from the copy saved here, when the reader learns something
-- new about them: KB Home is not asked for them a second time.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The newest PDF of each order that is to review, with what the list says of the order now. `limit`: what fits in one call.
create function valtrim.kb_portal_files_to_reread(p_after bigint default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'fileId', next.id, 'path', next.storage_path,
      'order', jsonb_build_object('orderNumber', next.order_number, 'lot', next.lot, 'type', next.type, 'amountCents', (next.amount * 100)::bigint)
    ) order by next.id)
    from (
      select file.id, file.storage_path, o.order_number, o.lot, o.type, o.amount
      from valtrim.kb_portal_orders o
      join valtrim.kb_portal_order_files file on file.order_number = o.order_number
      where file.status = 'REVIEW' and file.id > coalesce(p_after, 0)
        and not exists (select 1 from valtrim.kb_portal_order_files newer where newer.order_number = o.order_number and newer.id > file.id)
      order by file.id limit 25
    ) next
  ), '[]');
end;
$$;

-- What the saved PDF says, read again. Only one that was to review: what was read well is never changed.
create function valtrim.reread_kb_portal_file(p_file_id bigint, p_status text, p_content jsonb, p_problems text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_service();
  update valtrim.kb_portal_order_files file
  set status = p_status, content = p_content, problems = coalesce(p_problems, '{}')
  where file.id = p_file_id and file.status = 'REVIEW'
    and (p_status <> 'READ' or p_content ->> 'orderNumber' = file.order_number);
  if not found then
    raise exception 'That PDF is not waiting to be read again.' using errcode = '22023';
  end if;
end;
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

-- The same file, downloaded again and read better, counts as another version.
select pg_temp.patch_function(
  'valtrim.save_kb_portal_file(bigint, text, text, text, bigint, integer, text, jsonb, text[])'::regprocedure,
  E'    v_last.content_sha256 = p_sha256 or (v_last.status = p_status and p_content is not null and v_last.content = p_content)\n',
  E'    v_last.status = p_status and (v_last.content_sha256 = p_sha256 or (p_content is not null and v_last.content = p_content))\n');
-- How many there are, for the page.
select pg_temp.patch_function('valtrim.kb_portal_lot_details()',
  E'    ''automatic'', (select scheduled_files_enabled from valtrim.kb_portal_settings),\n',
  E'    ''automatic'', (select scheduled_files_enabled from valtrim.kb_portal_settings),\n'
  || E'    ''toReread'', (\n      select count(*) from valtrim.kb_portal_order_files file where file.status = ''REVIEW''\n'
  || E'        and not exists (select 1 from valtrim.kb_portal_order_files newer where newer.order_number = file.order_number and newer.id > file.id)\n    ),\n');

revoke all on function valtrim.kb_portal_files_to_reread(bigint), valtrim.reread_kb_portal_file(bigint, text, jsonb, text[])
  from public, anon, authenticated;
grant execute on function valtrim.kb_portal_files_to_reread(bigint) to authenticated;
grant execute on function valtrim.reread_kb_portal_file(bigint, text, jsonb, text[]) to service_role;

notify pgrst, 'reload schema';

commit;
