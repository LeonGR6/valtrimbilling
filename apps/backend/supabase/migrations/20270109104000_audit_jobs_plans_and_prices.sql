-- Activity History, block 1: Jobs, Plans & Options and prices (28 Dec 2026).
--
-- One event for each action of a person, not for each row: saving 300 prices is one event that
-- lists the 300 changes. The triggers sit on the tables, so no screen, function or import can
-- skip them. Each one notes how a row was before the transaction and how it is now; when the
-- transaction commits, the notes become events. If the history cannot be written, nothing is saved.
begin;

-- 1. The list of changes of an event with many rows. The screen reads it only when the event opens.
alter table valtrim.audit_events
  add column changes jsonb not null default '[]'::jsonb
    check (jsonb_typeof(changes) = 'array');

comment on column valtrim.audit_events.changes is
  'Each change of an action on many records: label, change, field, before and after.';

-- 2. Notes of the open transaction. Always empty outside of one.
create table private.audit_pending_changes (
  transaction_id xid8 not null default pg_current_xact_id(),
  kind text not null
    check (kind in ('JOB', 'PLAN', 'OPTION', 'PLAN_PRICE', 'OPTION_PRICE', 'PHASE_PRICE')),
  record_id bigint not null,
  old_row jsonb,
  new_row jsonb not null,
  actor_id uuid,
  primary key (transaction_id, kind, record_id)
);

alter table private.audit_pending_changes enable row level security;
revoke all on private.audit_pending_changes from public, anon, authenticated;

comment on table private.audit_pending_changes is
  'First and last version of each row changed in the open transaction, until it becomes audit events.';

-- Arguments: the kind of record, and the column that identifies it. A price is identified by its
-- Plan or Option, because replacing a price closes one row and adds another.
create function private.note_audit_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ignored constant text[] := array['created_at', 'updated_at', 'created_by', 'updated_by'];
  v_new jsonb := to_jsonb(new) - v_ignored;
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) - v_ignored end;
begin
  if v_old is not distinct from v_new then
    return null;
  end if;

  insert into private.audit_pending_changes (kind, record_id, old_row, new_row, actor_id)
  values (tg_argv[0], (v_new ->> tg_argv[1])::bigint, v_old, v_new, (select auth.uid()))
  on conflict (transaction_id, kind, record_id) do update set new_row = excluded.new_row;

  return null;
end;
$$;

revoke all on function private.note_audit_change() from public, anon, authenticated;

create trigger jobs_audit
after insert or update on valtrim.jobs
for each row execute function private.note_audit_change('JOB', 'id');

create trigger plans_audit
after insert or update on valtrim.plans
for each row execute function private.note_audit_change('PLAN', 'id');

create trigger plan_options_audit
after insert or update on valtrim.plan_options
for each row execute function private.note_audit_change('OPTION', 'id');

create trigger plan_prices_audit
after insert or update on valtrim.plan_prices
for each row execute function private.note_audit_change('PLAN_PRICE', 'plan_id');

create trigger option_prices_audit
after insert or update on valtrim.option_prices
for each row execute function private.note_audit_change('OPTION_PRICE', 'option_id');

create trigger phase_price_recalculations_audit
after insert or update on valtrim.phase_price_recalculations
for each row execute function private.note_audit_change('PHASE_PRICE', 'id');

-- 3. A Job keeps ids; the history shows names.
create function private.audit_job_value(p_field text, p_value jsonb)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_value is null or p_value = 'null'::jsonb then 'null'::jsonb
    when p_field = 'builder_id' then coalesce((
      select to_jsonb(builder.name) from valtrim.builders builder
      where builder.id = (p_value #>> '{}')::bigint), p_value)
    when p_field = 'superintendent_id' then coalesce((
      select to_jsonb(contact.name) from valtrim.builder_contacts contact
      where contact.id = (p_value #>> '{}')::bigint), p_value)
    when p_field = 'billing_setup_version_id' then coalesce((
      select to_jsonb('Version ' || version.version_number) from valtrim.billing_setup_versions version
      where version.id = (p_value #>> '{}')::bigint), p_value)
    when p_field in (
      'supervisor_id', 'estimator_id', 'job_coordinator_id', 'purchasing_id', 'scheduling_id',
      'options_coordinator_id', 'project_manager_id'
    ) then coalesce((
      select to_jsonb(person.name) from valtrim.people person
      where person.id = (p_value #>> '{}')::bigint), p_value)
    else p_value
  end
$$;

revoke all on function private.audit_job_value(text, jsonb) from public, anon, authenticated;

-- "2 Plans", "1 Option"; null when there are none, so concat_ws skips it.
create function private.audit_count(p_count bigint, p_noun text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_count > 0
    then p_count || ' ' || p_noun || case when p_count = 1 then '' else 's' end
  end
$$;

revoke all on function private.audit_count(bigint, text) from public, anon, authenticated;

create function private.add_job_audit_event(
  p_correlation_id uuid,
  p_actor_id uuid,
  p_module text,
  p_action text,
  p_job_id bigint,
  p_summary text,
  p_previous_values jsonb default '{}'::jsonb,
  p_new_values jsonb default '{}'::jsonb,
  p_metadata jsonb default '{}'::jsonb,
  p_changes jsonb default '[]'::jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into valtrim.audit_events (
    correlation_id, module, action, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, previous_values, new_values, metadata, changes
  )
  select
    p_correlation_id, p_module, p_action,
    case when actor.id is null then 'SYSTEM' else 'USER' end,
    actor.id, coalesce(actor.name, 'System'), actor.email, actor.role::text,
    'JOB', job.id::text, left(job.code || ' · ' || job.community, 200),
    format(p_summary, left(job.code || ' · ' || job.community, 200)),
    p_previous_values, p_new_values,
    p_metadata || jsonb_build_object('builderName', builder.name, 'jobCode', job.code),
    p_changes
  from valtrim.jobs job
  join valtrim.builders builder on builder.id = job.builder_id
  left join valtrim.app_users actor on actor.id = p_actor_id
  where job.id = p_job_id
$$;

revoke all on function private.add_job_audit_event(
  uuid, uuid, text, text, bigint, text, jsonb, jsonb, jsonb, jsonb
) from public, anon, authenticated;

-- 4. At commit, the first note of the transaction writes the events of all of them.
create function private.write_pending_audit_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_correlation_id uuid := gen_random_uuid();
  v_row record;
  v_previous jsonb;
  v_next jsonb;
  v_fields text[];
  v_action text;
  v_reason text;
begin
  -- Looked up by its whole key: another note of this transaction may have written everything.
  if not exists (
    select 1 from private.audit_pending_changes pending
    where pending.transaction_id = new.transaction_id
      and pending.kind = new.kind
      and pending.record_id = new.record_id
  ) then
    return null;
  end if;

  -- Jobs: one event each ----------------------------------------------------------------------

  for v_row in
    select pending.record_id, pending.actor_id, pending.old_row, pending.new_row
    from private.audit_pending_changes pending
    where pending.transaction_id = new.transaction_id and pending.kind = 'JOB'
    order by pending.record_id
  loop
    select
      coalesce(jsonb_object_agg(field.shown, private.audit_job_value(field.key, v_row.old_row -> field.key))
        filter (where v_row.old_row is not null), '{}'::jsonb),
      coalesce(jsonb_object_agg(field.shown, private.audit_job_value(field.key, field.value)), '{}'::jsonb),
      coalesce(array_agg(field.shown order by field.shown), '{}')
    into v_previous, v_next, v_fields
    from (
      select entry.key, entry.value, regexp_replace(entry.key, '_id$', '') as shown
      from jsonb_each(v_row.new_row) entry
      where entry.key not in ('id', 'superintendent_type', 'notes')
        and entry.value is distinct from coalesce(v_row.old_row -> entry.key, 'null'::jsonb)
    ) field;

    continue when cardinality(v_fields) = 0
      and v_row.old_row -> 'notes' is not distinct from v_row.new_row -> 'notes';

    v_reason := null;
    if v_row.old_row is null then
      v_action := 'JOB_CREATED';
    elsif (v_row.old_row ->> 'is_active')::boolean and not (v_row.new_row ->> 'is_active')::boolean then
      v_action := 'JOB_DEACTIVATED';
    elsif not (v_row.old_row ->> 'is_active')::boolean and (v_row.new_row ->> 'is_active')::boolean then
      v_action := 'JOB_REACTIVATED';
    elsif v_fields = array['billing_setup_version'] then
      v_action := 'JOB_BILLING_SETUP_CHANGED';
      select change.reason into v_reason
      from valtrim.job_billing_setup_changes change
      where change.job_id = v_row.record_id and change.changed_at = now()
      order by change.id desc
      limit 1;
    else
      v_action := 'JOB_UPDATED';
    end if;

    perform private.add_job_audit_event(
      v_correlation_id, v_row.actor_id, 'JOBS', v_action, v_row.record_id,
      case v_action
        when 'JOB_CREATED' then 'Job %s was created.'
        when 'JOB_DEACTIVATED' then 'Job %s was deactivated.'
        when 'JOB_REACTIVATED' then 'Job %s was reactivated.'
        when 'JOB_BILLING_SETUP_CHANGED' then 'The Builder Setup of Job %s was changed.'
        else 'Job %s was updated.'
      end,
      v_previous, v_next,
      jsonb_strip_nulls(jsonb_build_object(
        'changedFields', to_jsonb(v_fields),
        'reason', v_reason,
        'notesChanged', case when v_row.old_row is not null
          and v_row.old_row -> 'notes' is distinct from v_row.new_row -> 'notes' then true end
      ))
    );
  end loop;

  -- Plans & Options: one event for each Job ----------------------------------------------------
  -- A record that was deleted before and still is does not count: when another Plan takes its
  -- code, the database renames it, and nobody sees that Plan.

  for v_row in
    with records as (
      select pending.kind, pending.actor_id, pending.old_row, pending.new_row,
        plan.job_id, plan.display_order as plan_order, pending.record_id,
        case pending.kind
          when 'PLAN' then 'Plan '
          else 'Plan ' || plan.code || ' · Option '
        end || case when (pending.old_row ->> 'is_active')::boolean
          then pending.old_row ->> 'code' else pending.new_row ->> 'code' end as label,
        case
          when pending.old_row is null then 'ADDED'
          when not (pending.old_row ->> 'is_active')::boolean then 'RESTORED'
          when not (pending.new_row ->> 'is_active')::boolean then 'DELETED'
          else 'UPDATED'
        end as change,
        coalesce(pending.new_row ->> 'description', pending.new_row ->> 'name') as new_text,
        coalesce(pending.old_row ->> 'description', pending.old_row ->> 'name') as old_text
      from private.audit_pending_changes pending
      join valtrim.plans plan
        on plan.id = case pending.kind when 'PLAN' then pending.record_id
          else (pending.new_row ->> 'plan_id')::bigint end
      where pending.transaction_id = new.transaction_id
        and pending.kind in ('PLAN', 'OPTION')
        and (coalesce((pending.old_row ->> 'is_active')::boolean, false)
          or (pending.new_row ->> 'is_active')::boolean)
    ), items as (
      select record.*, field.name as field, field.before, field.after, field.position
      from records record
      cross join lateral (
        values
          (1, 'Code', record.old_row ->> 'code', record.new_row ->> 'code'),
          (2, case record.kind when 'PLAN' then 'Name' else 'Description' end, record.old_text, record.new_text)
      ) field(position, name, before, after)
      where (record.change = 'UPDATED' and field.before is distinct from field.after)
        or (record.change <> 'UPDATED' and field.position = 2)
    )
    select item.job_id,
      (array_agg(item.actor_id))[1] as actor_id,
      array_agg(distinct item.change) as kinds,
      jsonb_agg(jsonb_build_object(
        'label', item.label,
        'change', item.change,
        'field', item.field,
        'before', case when item.change in ('UPDATED', 'DELETED') then item.before end,
        'after', case when item.change <> 'DELETED' then item.after end
      ) order by item.plan_order, item.kind desc, item.record_id, item.position) as changes,
      concat_ws(', ',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'PLAN' and item.change = 'ADDED'), 'Plan') || ' added',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'PLAN' and item.change = 'RESTORED'), 'Plan') || ' restored',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'PLAN' and item.change = 'UPDATED'), 'Plan') || ' updated',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'PLAN' and item.change = 'DELETED'), 'Plan') || ' deleted',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'OPTION' and item.change = 'ADDED'), 'Option') || ' added',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'OPTION' and item.change = 'RESTORED'), 'Option') || ' restored',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'OPTION' and item.change = 'UPDATED'), 'Option') || ' updated',
        private.audit_count(count(distinct item.record_id) filter (where item.kind = 'OPTION' and item.change = 'DELETED'), 'Option') || ' deleted'
      ) as summary
    from items item
    group by item.job_id
    order by item.job_id
  loop
    perform private.add_job_audit_event(
      v_correlation_id, v_row.actor_id, 'PLANS',
      case when cardinality(v_row.kinds) = 1 then 'PLANS_OPTIONS_' || v_row.kinds[1] else 'PLANS_OPTIONS_CHANGED' end,
      v_row.job_id, v_row.summary || ' in Job %s.', p_changes => v_row.changes
    );
  end loop;

  -- A new order of the Plans, as the two lists.
  for v_row in
    select plan.job_id,
      (array_agg(pending.actor_id) filter (where pending.record_id is not null))[1] as actor_id,
      jsonb_agg(plan.code order by coalesce((pending.old_row ->> 'display_order')::integer, plan.display_order)) as previous_order,
      jsonb_agg(plan.code order by plan.display_order) as new_order
    from valtrim.plans plan
    left join private.audit_pending_changes pending
      on pending.transaction_id = new.transaction_id
      and pending.kind = 'PLAN'
      and pending.record_id = plan.id
      and pending.old_row -> 'display_order' is distinct from pending.new_row -> 'display_order'
      and pending.old_row is not null
    where plan.is_active
      and plan.job_id in (
        select (moved.new_row ->> 'job_id')::bigint
        from private.audit_pending_changes moved
        where moved.transaction_id = new.transaction_id
          and moved.kind = 'PLAN'
          and moved.old_row is not null
          and moved.old_row -> 'display_order' is distinct from moved.new_row -> 'display_order'
      )
    group by plan.job_id
  loop
    continue when v_row.previous_order = v_row.new_order;
    perform private.add_job_audit_event(
      v_correlation_id, v_row.actor_id, 'PLANS', 'PLANS_REORDERED', v_row.job_id,
      'The Plans of Job %s were put in another order.',
      jsonb_build_object('plan_order', v_row.previous_order),
      jsonb_build_object('plan_order', v_row.new_order)
    );
  end loop;

  -- Prices: one event for each Job --------------------------------------------------------------

  for v_row in
    with prices as (
      select pending.kind, pending.record_id, pending.actor_id, pending.old_row, pending.new_row,
        plan.job_id, plan.display_order as plan_order,
        'Plan ' || plan.code || coalesce(' · Option ' || option.code, '') as label
      from private.audit_pending_changes pending
      left join valtrim.plan_options option
        on pending.kind = 'OPTION_PRICE' and option.id = pending.record_id
      join valtrim.plans plan
        on plan.id = case pending.kind when 'PLAN_PRICE' then pending.record_id else option.plan_id end
      where pending.transaction_id = new.transaction_id
        and pending.kind in ('PLAN_PRICE', 'OPTION_PRICE')
    ), items as (
      select price.*, field.name as field, field.before, field.after, field.position
      from prices price
      cross join lateral (
        select 1 as position, 'Plan price' as name, price.old_row -> 'base_price' as before, price.new_row -> 'base_price' as after
        where price.kind = 'PLAN_PRICE'
        union all
        select 2, 'Hardware price', price.old_row -> 'hardware_price', price.new_row -> 'hardware_price'
        where price.kind = 'PLAN_PRICE'
        union all
        select 3, 'Option price',
          case when (price.old_row ->> 'is_not_applicable')::boolean then '"NA"'::jsonb else price.old_row -> 'price' end,
          case when (price.new_row ->> 'is_not_applicable')::boolean then '"NA"'::jsonb else price.new_row -> 'price' end
        where price.kind = 'OPTION_PRICE'
      ) field
      where coalesce(field.before, 'null'::jsonb) <> coalesce(field.after, 'null'::jsonb)
    )
    select item.job_id,
      (array_agg(item.actor_id))[1] as actor_id,
      count(*) as total,
      min(item.label) as label,
      jsonb_agg(jsonb_build_object(
        'label', item.label,
        'change', case when coalesce(item.before, 'null'::jsonb) = 'null'::jsonb then 'ADDED' else 'UPDATED' end,
        'field', item.field,
        'before', item.before,
        'after', item.after
      ) order by item.plan_order, item.kind desc, item.record_id, item.position) as changes
    from items item
    group by item.job_id
    order by item.job_id
  loop
    perform private.add_job_audit_event(
      v_correlation_id, v_row.actor_id, 'PRICING', 'PRICES_CHANGED', v_row.job_id,
      private.audit_count(v_row.total, 'price')
        || case when v_row.total = 1 then ' was' else ' were' end || ' changed'
        || case when exists (
          select 1 from valtrim.price_list_imports list
          where list.job_id = v_row.job_id and list.applied_at = now()
        ) then ' from a price list' else '' end
        || ' in Job %s.',
      p_changes => v_row.changes
    );
  end loop;

  -- Current prices given to Lots that already had one ---------------------------------------------

  for v_row in
    select pending.actor_id, recalculation.id, recalculation.job_id, recalculation.reason,
      recalculation.lot_count, recalculation.option_count,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'label', 'Phase ' || line.phase_code || ' · Lot ' || line.lot_number || ' · Plan ' || line.plan_code
            || coalesce(' · Option ' || line.option_code, ''),
          'change', 'UPDATED',
          'field', field.name,
          'before', field.before,
          'after', field.after
        ) order by line.id, field.position)
        from valtrim.phase_price_recalculation_lines line
        cross join lateral (
          values
            (1, case when line.option_id is null then 'Plan price' else 'Option price' end, line.previous_amount, line.new_amount),
            (2, 'Hardware price', line.previous_hardware_amount, line.new_hardware_amount)
        ) field(position, name, before, after)
        where line.recalculation_id = recalculation.id
          and field.before is distinct from field.after
      ), '[]'::jsonb) as changes
    from private.audit_pending_changes pending
    join valtrim.phase_price_recalculations recalculation on recalculation.id = pending.record_id
    where pending.transaction_id = new.transaction_id and pending.kind = 'PHASE_PRICE'
    order by recalculation.id
  loop
    perform private.add_job_audit_event(
      v_correlation_id, v_row.actor_id, 'PRICING', 'PHASE_PRICES_UPDATED', v_row.job_id,
      'Current prices were given to ' || coalesce(concat_ws(' and ',
        private.audit_count(v_row.lot_count, 'Lot'),
        private.audit_count(v_row.option_count, 'Option')), 'the Lots') || ' of Job %s.',
      p_metadata => jsonb_strip_nulls(jsonb_build_object('reason', v_row.reason)),
      p_changes => v_row.changes
    );
  end loop;

  delete from private.audit_pending_changes pending
  where pending.transaction_id = new.transaction_id;

  return null;
end;
$$;

revoke all on function private.write_pending_audit_events() from public, anon, authenticated;

create constraint trigger write_pending_audit_events
after insert on private.audit_pending_changes
deferrable initially deferred
for each row execute function private.write_pending_audit_events();

notify pgrst, 'reload schema';

commit;
