-- Activity History, block 3A: Extra / Change Orders (29 Dec 2026).
--
-- One event for each Extra / CO changed in one action: created, edited, moved to another status,
-- scheduled or deleted. Saving one deletes its lines and writes them again, so the triggers keep the
-- first version of every row touched and, when the transaction commits, only what really changed is
-- written. A deleted Extra / CO keeps here what it had: its own status history is deleted with it.
--
-- What a signed-in person changes is not saved if its history fails. Emails are recorded after they
-- are out, so there a history that fails is only a warning in the log.
begin;

-- 1. Notes of the open transaction. Always empty outside of one.
create table private.audit_pending_change_orders (
  transaction_id xid8 not null default pg_current_xact_id(),
  change_order_id bigint not null,
  actor_id uuid,
  primary key (transaction_id, change_order_id)
);

create table private.audit_pending_change_order_rows (
  transaction_id xid8 not null default pg_current_xact_id(),
  change_order_id bigint not null,
  kind text not null check (kind in ('change_orders', 'change_order_lines', 'change_order_plan_rules', 'change_order_events')),
  row_id bigint not null,
  -- Null when the row did not exist before the transaction.
  old_row jsonb,
  primary key (transaction_id, change_order_id, kind, row_id)
);

alter table private.audit_pending_change_orders enable row level security;
alter table private.audit_pending_change_order_rows enable row level security;
revoke all on private.audit_pending_change_orders, private.audit_pending_change_order_rows
  from public, anon, authenticated;

comment on table private.audit_pending_change_orders is
  'The Extra / COs changed in the open transaction, until each one becomes one audit event.';
comment on table private.audit_pending_change_order_rows is
  'The first version of each row of those Extra / COs changed in the open transaction.';

create function private.note_change_order_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_rows jsonb[];
begin
  if tg_op = 'INSERT' then
    select array_agg(to_jsonb(changed)) into v_rows from new_rows changed;
  else
    select array_agg(to_jsonb(changed)) into v_rows from old_rows changed;
  end if;
  if v_rows is null then
    return null;
  end if;

  begin
    insert into private.audit_pending_change_order_rows (change_order_id, kind, row_id, old_row)
    select
      coalesce(item ->> 'change_order_id', item ->> 'id')::bigint,
      tg_table_name,
      -- A rule is known by its Plan.
      coalesce(item ->> 'id', item ->> 'plan_id')::bigint,
      case when tg_op <> 'INSERT' then item end
    from unnest(v_rows) item
    on conflict do nothing;

    insert into private.audit_pending_change_orders (change_order_id, actor_id)
    select distinct coalesce(item ->> 'change_order_id', item ->> 'id')::bigint, (select auth.uid())
    from unnest(v_rows) item
    on conflict do nothing;
  exception when others then
    if (select auth.uid()) is not null then
      raise;
    end if;
    raise warning 'Activity History could not note a change of an Extra / CO: %', sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function private.note_change_order_change() from public, anon, authenticated;

create trigger change_orders_audit_insert after insert on valtrim.change_orders
referencing new table as new_rows for each statement execute function private.note_change_order_change();
create trigger change_orders_audit_update after update on valtrim.change_orders
referencing old table as old_rows for each statement execute function private.note_change_order_change();
create trigger change_orders_audit_delete after delete on valtrim.change_orders
referencing old table as old_rows for each statement execute function private.note_change_order_change();

create trigger change_order_lines_audit_insert after insert on valtrim.change_order_lines
referencing new table as new_rows for each statement execute function private.note_change_order_change();
create trigger change_order_lines_audit_update after update on valtrim.change_order_lines
referencing old table as old_rows for each statement execute function private.note_change_order_change();
create trigger change_order_lines_audit_delete after delete on valtrim.change_order_lines
referencing old table as old_rows for each statement execute function private.note_change_order_change();

create trigger change_order_plan_rules_audit_insert after insert on valtrim.change_order_plan_rules
referencing new table as new_rows for each statement execute function private.note_change_order_change();
create trigger change_order_plan_rules_audit_update after update on valtrim.change_order_plan_rules
referencing old table as old_rows for each statement execute function private.note_change_order_change();
create trigger change_order_plan_rules_audit_delete after delete on valtrim.change_order_plan_rules
referencing old table as old_rows for each statement execute function private.note_change_order_change();

create trigger change_order_events_audit_insert after insert on valtrim.change_order_events
referencing new table as new_rows for each statement execute function private.note_change_order_change();
create trigger change_order_events_audit_update after update on valtrim.change_order_events
referencing old table as old_rows for each statement execute function private.note_change_order_change();
create trigger change_order_events_audit_delete after delete on valtrim.change_order_events
referencing old table as old_rows for each statement execute function private.note_change_order_change();

-- 2. How an event of this module is written.
create function private.add_change_order_audit_event(
  p_actor_id uuid,
  p_action text,
  p_entity_type text,
  p_entity_id text,
  p_entity_label text,
  p_job_id bigint,
  p_summary text,
  p_metadata jsonb,
  p_changes jsonb,
  p_result text default 'SUCCESS'
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into valtrim.audit_events (
    module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata, changes
  )
  select
    'CHANGE_ORDERS', p_action, p_result,
    case when actor.id is null then 'SYSTEM' else 'USER' end,
    actor.id, coalesce(actor.name, 'System'), actor.email, actor.role::text,
    p_entity_type, p_entity_id, left(p_entity_label, 200), p_summary,
    jsonb_strip_nulls(p_metadata || jsonb_build_object(
      'jobCode', job.code, 'community', job.community, 'builderName', builder.name)),
    coalesce(p_changes, '[]'::jsonb)
  from (select p_actor_id as id, p_job_id as job_id) event
  left join valtrim.app_users actor on actor.id = event.id
  left join valtrim.jobs job on job.id = event.job_id
  left join valtrim.builders builder on builder.id = job.builder_id
$$;

revoke all on function private.add_change_order_audit_event(
  uuid, text, text, text, text, bigint, text, jsonb, jsonb, text
) from public, anon, authenticated;

create function private.audit_date_label(p_date text)
returns text
language sql
stable
set search_path = ''
as $$
  select to_char(p_date::date, 'FMMon FMDD, YYYY')
$$;

revoke all on function private.audit_date_label(text) from public, anon, authenticated;

-- 3. The notes of one Extra / CO become one event.
create function private.record_change_order_audit(p_change_order_id bigint, p_actor_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
  v_after jsonb;
  v_order jsonb;
  v_is_new boolean;
  v_is_deleted boolean;
  v_new_status text;
  v_total_after numeric(14,2);
  v_total_before numeric(14,2);
  v_event_kinds text[];
  v_linked boolean;
  v_edited boolean;
  v_changes jsonb;
  v_action text;
  v_what text;
  v_reason text;
  v_package_number text;
  v_job_code text;
begin
  select to_jsonb(change_order) into v_after
  from valtrim.change_orders change_order where change_order.id = p_change_order_id;

  select note.old_row, note.old_row is null
  into v_before, v_is_new
  from private.audit_pending_change_order_rows note
  where note.transaction_id = pg_current_xact_id() and note.change_order_id = p_change_order_id
    and note.kind = 'change_orders';
  v_is_new := coalesce(v_is_new, false);
  v_is_deleted := v_after is null;
  -- Created and deleted in the same transaction: nothing happened.
  if v_is_new and v_is_deleted then
    return;
  end if;
  -- Only its lines or events changed: the header is the same as before.
  if not v_is_new then
    v_before := coalesce(v_before, v_after);
  end if;
  v_order := coalesce(v_after, v_before);

  with notes as (
    select note.kind, note.row_id, note.old_row
    from private.audit_pending_change_order_rows note
    where note.transaction_id = pg_current_xact_id() and note.change_order_id = p_change_order_id
  ),
  line_versions as (
    select note.row_id, false as is_after, note.old_row as line
    from notes note where note.kind = 'change_order_lines' and note.old_row is not null
    union all
    select note.row_id, true, to_jsonb(line)
    from notes note
    join valtrim.change_order_lines line on line.id = note.row_id
    where note.kind = 'change_order_lines'
  ),
  lines as (
    select version.row_id, version.is_after,
      coalesce(version.line ->> 'lot_id', 'place:' || lower(concat_ws('|',
        version.line ->> 'phase_code', version.line ->> 'building', version.line ->> 'location'))) as place_key,
      case when version.line ->> 'lot_id' is not null
        then 'Phase ' || (version.line ->> 'phase_code') || ' · Lot ' || (version.line ->> 'lot_number')
        else version.line ->> 'location' end as place,
      version.line ->> 'scope_of_work' as scope,
      (version.line ->> 'amount')::numeric(14,2) as amount,
      version.line ->> 'po_number' as po_number,
      version.line ->> 'billing_event' as billing_event,
      (version.line ->> 'line_number')::integer as line_number,
      version.line ->> 'linked_at' as linked_at,
      count(*) over (partition by version.row_id) = 2 as in_place
    from line_versions version
  ),
  -- The same line written again is not a change, wherever it is now in the list.
  counted_lines as (
    select line.*, row_number() over (
      partition by line.is_after, line.place_key, line.scope, line.amount, line.po_number, line.billing_event
      order by line.line_number, line.row_id
    ) as copy
    from lines line
  ),
  changed_lines as (
    select line.*
    from counted_lines line
    where not exists (
      select 1 from counted_lines other
      where other.is_after <> line.is_after and other.place_key = line.place_key and other.copy = line.copy
        and other.scope = line.scope and other.amount = line.amount
        and other.po_number is not distinct from line.po_number
        and other.billing_event is not distinct from line.billing_event
    )
  ),
  -- A line updated in place is the same row; one written again is the next one of the same Lot.
  keyed_lines as (
    select line.*, case when line.in_place then 'row:' || line.row_id
      else line.place_key || ':' || row_number() over (
        partition by line.is_after, line.in_place, line.place_key order by line.line_number, line.row_id
      ) end as match_key
    from changed_lines line
  ),
  line_pairs as (
    select old_line as old, new_line as new
    from (select * from keyed_lines where not is_after) old_line
    full join (select * from keyed_lines where is_after) new_line on old_line.match_key = new_line.match_key
  ),
  rule_pairs as (
    select note.old_row as old, to_jsonb(rule) as new, plan.code as plan_code
    from notes note
    left join valtrim.change_order_plan_rules rule
      on rule.change_order_id = p_change_order_id and rule.plan_id = note.row_id
    left join valtrim.plans plan on plan.id = note.row_id
    where note.kind = 'change_order_plan_rules' and (note.old_row is not null or rule.plan_id is not null)
  ),
  event_pairs as (
    select note.old_row as old, to_jsonb(event) as new,
      (select count(*) from valtrim.change_order_event_lots lot where lot.event_id = note.row_id) as line_count
    from notes note
    left join valtrim.change_order_events event on event.id = note.row_id
    where note.kind = 'change_order_events' and (note.old_row is not null or event.id is not null)
  ),
  items as (
    select 1 as section, field.position::bigint as position, 'Extra / CO' as label, field.name as field,
      field.before, field.after
    from (
      values
        (1, 'Status', to_jsonb(initcap(v_before ->> 'status')), to_jsonb(initcap(v_after ->> 'status'))),
        (3, 'Internal number', v_before -> 'internal_number', v_after -> 'internal_number'),
        (4, 'PO / CO #', v_before -> 'po_co_number', v_after -> 'po_co_number'),
        (5, 'Title', v_before -> 'title', v_after -> 'title'),
        (6, 'Job', (select to_jsonb(job.code) from valtrim.jobs job where job.id = (v_before ->> 'job_id')::bigint),
          (select to_jsonb(job.code) from valtrim.jobs job where job.id = (v_after ->> 'job_id')::bigint)),
        (7, 'Requested by', v_before -> 'requested_by', v_after -> 'requested_by'),
        (8, 'Request date', to_jsonb(private.audit_date_label(v_before ->> 'request_date')),
          to_jsonb(private.audit_date_label(v_after ->> 'request_date'))),
        (9, 'Needed by', to_jsonb(private.audit_date_label(v_before ->> 'needed_by_date')),
          to_jsonb(private.audit_date_label(v_after ->> 'needed_by_date')))
    ) field(position, name, before, after)

    -- A line that is new or gone is one row with its amount; one that changed shows each field.
    union all
    select 2, row_number() over (order by coalesce((pair.new).line_number, (pair.old).line_number), field.position),
      coalesce((pair.new).place, (pair.old).place), field.name, field.before, field.after
    from line_pairs pair
    cross join lateral (
      select 1, left(coalesce((pair.new).scope, (pair.old).scope), 200),
        to_jsonb((pair.old).amount), to_jsonb((pair.new).amount)
      where (pair.old).row_id is null or (pair.new).row_id is null
      union all
      select changed.*
      from (
        values
          (1, 'Lot', to_jsonb((pair.old).place), to_jsonb((pair.new).place)),
          (2, 'Scope of work', to_jsonb((pair.old).scope), to_jsonb((pair.new).scope)),
          (3, 'Amount', to_jsonb((pair.old).amount), to_jsonb((pair.new).amount)),
          (4, 'PO number', to_jsonb((pair.old).po_number), to_jsonb((pair.new).po_number)),
          (5, 'Charged with', to_jsonb((pair.old).billing_event), to_jsonb((pair.new).billing_event))
      ) changed(position, name, before, after)
      where (pair.old).row_id is not null and (pair.new).row_id is not null
    ) field(position, name, before, after)

    union all
    select 3, row_number() over (order by pair.plan_code, field.position), 'Every Lot of Plan ' || pair.plan_code,
      field.name, field.before, field.after
    from rule_pairs pair
    cross join lateral (
      values
        (1, 'Scope of work', pair.old -> 'scope_of_work', pair.new -> 'scope_of_work'),
        (2, 'Amount', pair.old -> 'amount', pair.new -> 'amount'),
        (3, 'Charged with', pair.old -> 'billing_event', pair.new -> 'billing_event')
    ) field(position, name, before, after)

    union all
    select 4, row_number() over (
        order by coalesce(pair.new ->> 'scheduled_date', pair.old ->> 'scheduled_date'), field.position),
      'Event' || case when pair.new is null then '' when pair.line_count = 1 then ' · 1 line'
        else ' · ' || pair.line_count || ' lines' end,
      field.name, field.before, field.after
    from event_pairs pair
    cross join lateral (
      values
        (1, 'Date', to_jsonb(private.audit_date_label(pair.old ->> 'scheduled_date')),
          to_jsonb(private.audit_date_label(pair.new ->> 'scheduled_date'))),
        (2, 'Confirmed',
          case when pair.old is not null and pair.new is not null
            then to_jsonb(case when (pair.old ->> 'is_confirmed')::boolean then 'Yes' else 'No' end) end,
          case when pair.old is not null and pair.new is not null
            then to_jsonb(case when (pair.new ->> 'is_confirmed')::boolean then 'Yes' else 'No' end) end)
    ) field(position, name, before, after)
  ),
  shown as (
    select item.section, item.position, item.label, item.field,
      nullif(item.before, 'null') as before, nullif(item.after, 'null') as after
    from items item
    where nullif(item.before, 'null') is distinct from nullif(item.after, 'null')
  )
  select
    (select jsonb_agg(jsonb_build_object(
        'label', shown.label,
        'change', case when shown.before is null then 'ADDED' when shown.after is null then 'DELETED' else 'UPDATED' end,
        'field', shown.field, 'before', shown.before, 'after', shown.after
      ) order by shown.section, shown.position) from shown),
    (select sum(line.amount) from valtrim.change_order_lines line where line.change_order_id = p_change_order_id),
    (select coalesce(sum(line.amount) filter (where line.is_after), 0)
      - coalesce(sum(line.amount) filter (where not line.is_after), 0) from lines line),
    (select array_agg(distinct case when pair.old is null then 'ADDED' when pair.new is null then 'DELETED' else 'UPDATED' end)
      from event_pairs pair where pair.old is null or pair.new is null
        or pair.old - '{updated_at,updated_by}'::text[] <> pair.new - '{updated_at,updated_by}'::text[]),
    (select coalesce(bool_and((pair.old).linked_at is null and (pair.new).linked_at is not null), false) from line_pairs pair),
    exists (select 1 from shown where shown.section in (1, 2, 3))
  into v_changes, v_total_after, v_total_before, v_event_kinds, v_linked, v_edited;

  -- Until here v_total_before is how much the total changed.
  v_total_before := coalesce(v_total_after, 0) - v_total_before;
  if coalesce(v_total_after, 0) <> v_total_before or v_is_new or v_is_deleted then
    v_changes := jsonb_build_array(jsonb_build_object(
      'label', 'Extra / CO', 'change', case when v_is_new then 'ADDED' when v_is_deleted then 'DELETED' else 'UPDATED' end,
      'field', 'Total', 'before', case when not v_is_new then v_total_before end,
      'after', case when not v_is_deleted then coalesce(v_total_after, 0) end
    )) || coalesce(v_changes, '[]'::jsonb);
  end if;

  if v_changes is null and v_event_kinds is null then
    return;
  end if;

  if v_order ->> 'source_package_id' is not null then
    select package.package_number into v_package_number
    from valtrim.draw_packages package where package.id = (v_order ->> 'source_package_id')::bigint;
  end if;
  v_new_status := v_after ->> 'status';

  if v_is_new then
    v_action := 'CHANGE_ORDER_CREATED';
    v_what := case when v_package_number is null then 'was created.'
      else 'was created by Package ' || v_package_number || '.' end;
  elsif v_is_deleted then
    v_action := 'CHANGE_ORDER_DELETED';
    v_what := 'was deleted.';
  elsif v_new_status is distinct from v_before ->> 'status' then
    v_action := case
      when v_new_status = 'APPROVED' then 'CHANGE_ORDER_APPROVED'
      when v_new_status = 'CANCELLED' then 'CHANGE_ORDER_CANCELLED'
      when v_before ->> 'status' = 'APPROVED' then 'CHANGE_ORDER_REOPENED'
      else 'CHANGE_ORDER_STATUS_CHANGED' end;
    v_what := case v_action
      when 'CHANGE_ORDER_APPROVED' then 'was approved.'
      when 'CHANGE_ORDER_CANCELLED' then 'was cancelled.'
      when 'CHANGE_ORDER_REOPENED' then 'was approved and moved back to ' || initcap(v_new_status) || '.'
      else 'moved to ' || initcap(v_new_status) || '.' end;
    select history.note into v_reason
    from valtrim.change_order_status_history history
    where history.change_order_id = p_change_order_id order by history.id desc limit 1;
  elsif v_linked then
    v_action := 'CHANGE_ORDER_LINES_LINKED';
    v_what := 'had lines linked to their Lots, now in the Sequence Sheet.';
  elsif v_edited then
    v_action := 'CHANGE_ORDER_EDITED';
    v_what := 'was edited.';
  elsif v_event_kinds = array['ADDED'] then
    v_action := 'CHANGE_ORDER_SCHEDULED';
    v_what := 'was scheduled.';
  elsif v_event_kinds = array['DELETED'] then
    v_action := 'CHANGE_ORDER_UNSCHEDULED';
    v_what := 'had scheduled work removed.';
  else
    v_action := 'CHANGE_ORDER_SCHEDULE_CHANGED';
    v_what := 'had its scheduled work changed.';
  end if;

  select job.code into v_job_code from valtrim.jobs job where job.id = (v_order ->> 'job_id')::bigint;
  perform private.add_change_order_audit_event(
    p_actor_id, v_action, 'CHANGE_ORDER', p_change_order_id::text, v_order ->> 'change_order_number',
    (v_order ->> 'job_id')::bigint,
    concat_ws(' ', 'Extra / CO', v_order ->> 'change_order_number', 'of Job', v_job_code, v_what),
    jsonb_build_object(
      'title', v_order -> 'title',
      'poCoNumber', v_order -> 'po_co_number',
      'packageNumber', v_package_number,
      'reason', v_reason,
      'notesChanged', case when v_changes is null then true end
    ),
    v_changes
  );
end;
$$;

revoke all on function private.record_change_order_audit(bigint, uuid) from public, anon, authenticated;

create function private.write_change_order_audit_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.record_change_order_audit(new.change_order_id, new.actor_id);
  exception when others then
    if new.actor_id is not null then
      raise;
    end if;
    raise warning 'Activity History could not record a change of Extra / CO %: %', new.change_order_id, sqlerrm;
  end;

  delete from private.audit_pending_change_order_rows note
  where note.transaction_id = new.transaction_id and note.change_order_id = new.change_order_id;
  delete from private.audit_pending_change_orders note
  where note.transaction_id = new.transaction_id and note.change_order_id = new.change_order_id;
  return null;
end;
$$;

revoke all on function private.write_change_order_audit_event() from public, anon, authenticated;

create constraint trigger write_change_order_audit_event
after insert on private.audit_pending_change_orders
deferrable initially deferred
for each row execute function private.write_change_order_audit_event();

-- 4. The PDFs of Purchase Orders.
create function private.audit_change_order_po_file()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_file jsonb := coalesce(v_new, v_old);
  v_job_id bigint := coalesce(v_new ->> 'job_id', v_old ->> 'job_id')::bigint;
begin
  perform private.add_change_order_audit_event(
    (select auth.uid()),
    case tg_op when 'INSERT' then 'CHANGE_ORDER_PO_UPLOADED' when 'DELETE' then 'CHANGE_ORDER_PO_DELETED'
      else 'CHANGE_ORDER_PO_ASSIGNED' end,
    'CHANGE_ORDER_PO', v_file ->> 'id', v_file ->> 'original_name', v_job_id,
    'The Purchase Order PDF ' || (v_file ->> 'original_name') || case tg_op when 'INSERT' then ' was uploaded.'
      when 'DELETE' then ' was deleted.' else ' was assigned to a Job.' end,
    '{}'::jsonb,
    jsonb_build_array(jsonb_build_object(
      'label', v_file ->> 'original_name',
      'change', case tg_op when 'INSERT' then 'ADDED' when 'DELETE' then 'DELETED' else 'UPDATED' end,
      'field', 'Job',
      'before', case when v_old is not null then coalesce(
        (select job.code from valtrim.jobs job where job.id = (v_old ->> 'job_id')::bigint), 'Waiting for its Job') end,
      'after', case when v_new is not null then coalesce(
        (select job.code from valtrim.jobs job where job.id = (v_new ->> 'job_id')::bigint), 'Waiting for its Job') end
    ))
  );
  return null;
exception when others then
  if (select auth.uid()) is not null then
    raise;
  end if;
  raise warning 'Activity History could not record a Purchase Order PDF: %', sqlerrm;
  return null;
end;
$$;

revoke all on function private.audit_change_order_po_file() from public, anon, authenticated;

create trigger change_order_po_files_audit
after insert or delete on valtrim.change_order_po_files
for each row execute function private.audit_change_order_po_file();

-- Reading the PDF updates the row too, and that is not news.
create trigger change_order_po_files_audit_update
after update on valtrim.change_order_po_files
for each row when (old.job_id is distinct from new.job_id)
execute function private.audit_change_order_po_file();

-- 5. The emails: of an approval, to Scheduling, and the list of what is ready to invoice.
create function private.audit_change_order_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email jsonb := to_jsonb(new);
  v_order record;
  v_sent boolean := true;
begin
  if tg_table_name = 'change_order_invoice_emails' then
    v_sent := v_email ->> 'status' = 'SENT';
    perform private.add_change_order_audit_event(
      (v_email ->> 'requested_by')::uuid, 'CHANGE_ORDER_INVOICE_LIST_EMAILED', 'CHANGE_ORDER_EMAIL', v_email ->> 'id',
      'Extras / COs to invoice', null,
      case v_email ->> 'kind' when 'WEEKLY' then 'The weekly list' when 'TEST' then 'A test of the list' else 'The list' end
        || ' of Extras / COs to invoice ' || case v_email ->> 'status' when 'SENT' then 'was emailed.'
          when 'FAILED' then 'could not be emailed.' else 'may not have been emailed.' end,
      '{}'::jsonb,
      jsonb_build_array(
        jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Sent to', 'before', null,
          'after', array_to_string(new.recipients, ', ')),
        jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Extras / COs', 'before', null,
          'after', v_email ->> 'order_count'),
        jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Total', 'before', null,
          'after', v_email -> 'total_amount')
      ) || case when v_email ->> 'error' is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
        'label', 'Email', 'change', 'ADDED', 'field', 'Error', 'before', null, 'after', v_email ->> 'error')) end,
      case when v_sent then 'SUCCESS' else 'FAILED' end
    );
    return null;
  end if;

  select change_order.change_order_number, change_order.job_id, job.code as job_code into v_order
  from valtrim.change_orders change_order join valtrim.jobs job on job.id = change_order.job_id
  where change_order.id = (v_email ->> 'change_order_id')::bigint;

  perform private.add_change_order_audit_event(
    (v_email ->> 'sent_by')::uuid, 'CHANGE_ORDER_EMAILED', 'CHANGE_ORDER', v_email ->> 'change_order_id',
    v_order.change_order_number, v_order.job_id,
    format('%s of Extra / CO %s of Job %s was emailed.',
      case tg_table_name when 'change_order_approval_emails' then 'The approval' else 'The schedule' end,
      v_order.change_order_number, v_order.job_code),
    '{}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Sent to', 'before', null,
        'after', array_to_string(new.recipients, ', ')),
      jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Subject', 'before', null,
        'after', v_email ->> 'subject')
    )
  );
  return null;
exception when others then
  raise warning 'Activity History could not record an Extra / CO email: %', sqlerrm;
  return null;
end;
$$;

revoke all on function private.audit_change_order_email() from public, anon, authenticated;

create trigger change_order_approval_emails_audit
after insert on valtrim.change_order_approval_emails
for each row execute function private.audit_change_order_email();

create trigger change_order_event_emails_audit
after insert on valtrim.change_order_event_emails
for each row execute function private.audit_change_order_email();

create trigger change_order_invoice_emails_audit
after update on valtrim.change_order_invoice_emails
for each row when (old.finished_at is null and new.finished_at is not null)
execute function private.audit_change_order_email();

create function private.audit_change_order_email_settings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.add_change_order_audit_event(
    (select auth.uid()), 'CHANGE_ORDER_INVOICE_LIST_CONFIGURED', 'CHANGE_ORDER_EMAIL', null, 'Extras / COs to invoice', null,
    'The weekly email of Extras / COs to invoice was changed.', '{}'::jsonb,
    (select jsonb_agg(jsonb_build_object('label', 'Weekly email', 'change', 'UPDATED',
        'field', field.name, 'before', field.before, 'after', field.after) order by field.position)
      from (
        values
          (1, 'Sending', case when old.enabled then 'On' else 'Off' end, case when new.enabled then 'On' else 'Off' end),
          (2, 'Sent to', nullif(array_to_string(old.recipients, ', '), ''), nullif(array_to_string(new.recipients, ', '), '')),
          (3, 'Day', (array['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])[old.weekday],
            (array['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])[new.weekday])
      ) field(position, name, before, after)
      where field.before is distinct from field.after)
  );
  return null;
end;
$$;

revoke all on function private.audit_change_order_email_settings() from public, anon, authenticated;

create trigger change_order_invoice_email_settings_audit
after update on valtrim.change_order_invoice_email_settings
for each row when (old.enabled is distinct from new.enabled or old.recipients is distinct from new.recipients
  or old.weekday is distinct from new.weekday)
execute function private.audit_change_order_email_settings();

commit;
