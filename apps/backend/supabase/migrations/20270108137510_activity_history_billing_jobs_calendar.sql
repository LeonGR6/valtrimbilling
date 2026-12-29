begin;

-- Activity History for Packages, Extra / Change Orders, Jobs, prices and the Calendar.
--
-- Saving one thing in the app writes many rows (a Phase with its Lots and Options, a Package with its lines),
-- some of them deleted and written again with the same content. So the triggers do not write the history
-- directly: they leave each row's value before and after in a working table, and when the transaction ends one
-- history event per thing changed is written, with only what is really different.
--
-- The history is best effort: a problem in it is a warning in the database log, and never undoes or blocks
-- what the person was saving.

create unlogged table private.audit_batches (
  tx xid8 not null,
  group_type text not null,
  entity_id bigint not null,
  job_id bigint,
  actor_id uuid,
  primary key (tx, group_type, entity_id)
);

create unlogged table private.audit_batch_items (
  id bigint generated always as identity,
  tx xid8 not null,
  group_type text not null,
  entity_id bigint not null,
  kind text not null,
  item_key text not null,
  parent_kind text,
  parent_key text,
  label text not null default '',
  old_value jsonb,
  new_value jsonb,
  primary key (tx, group_type, entity_id, kind, item_key)
);

alter table private.audit_batches enable row level security;
alter table private.audit_batch_items enable row level security;
revoke all on private.audit_batches, private.audit_batch_items from public, anon, authenticated;

comment on table private.audit_batches is
  'Working rows of the Activity History: one per thing changed in the transaction. Empty between transactions.';

-- Text helpers ---------------------------------------------------------------------------------------------

create function private.audit_money(p_amount numeric)
returns text language sql immutable set search_path = ''
as $$
  select case when p_amount < 0 then '-' else '' end || '$' || to_char(abs(p_amount), 'FM999,999,999,990.00')
$$;

create function private.audit_date(p_date date)
returns text language sql stable set search_path = ''
as $$ select to_char(p_date, 'FMMon FMDD, YYYY') $$;

create function private.audit_count(p_count bigint, p_singular text, p_plural text default null)
returns text language sql immutable set search_path = ''
as $$
  select p_count || ' ' || case when p_count = 1 then p_singular else coalesce(p_plural, p_singular || 's') end
$$;

-- Leaves rows for the event of this transaction. Each row: entity (id of the thing), job, kind, key, parent (as
-- 'kind:key'), label, old, new. `old` or `new` is null when the thing did not exist, or no longer does. In a value, a key
-- that starts with "_" is for the code and is not shown. The first `old` and the last `new` are the ones kept.
create function private.stage_audit(p_group_type text, p_rows jsonb, p_actor_id uuid default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tx xid8 := pg_current_xact_id();
  v_actor_id uuid := coalesce((select auth.uid()), p_actor_id);
begin
  if p_rows is null or jsonb_array_length(p_rows) = 0 then
    return;
  end if;

  insert into private.audit_batch_items as item (
    tx, group_type, entity_id, kind, item_key, parent_kind, parent_key, label, old_value, new_value
  )
  select v_tx, p_group_type, staged.entity, staged.kind, staged.key, nullif(split_part(staged.parent, ':', 1), ''),
    nullif(split_part(staged.parent, ':', 2), ''), coalesce(staged.label, ''),
    nullif(staged.old, 'null'::jsonb), nullif(staged.new, 'null'::jsonb)
  from jsonb_to_recordset(p_rows) staged(
    entity bigint, kind text, key text, parent text, label text, old jsonb, new jsonb
  )
  where nullif(staged.old, 'null'::jsonb) is distinct from nullif(staged.new, 'null'::jsonb)
  on conflict (tx, group_type, entity_id, kind, item_key) do update
  set new_value = excluded.new_value,
      -- The name to show is the one it had: saving a Phase gives its Lots another one for a moment.
      label = case when item.old_value is null then excluded.label else item.label end;

  insert into private.audit_batches as batch (tx, group_type, entity_id, job_id, actor_id)
  select v_tx, p_group_type, staged.entity, max(staged.job), v_actor_id
  from jsonb_to_recordset(p_rows) staged(entity bigint, job bigint, old jsonb, new jsonb)
  where nullif(staged.old, 'null'::jsonb) is distinct from nullif(staged.new, 'null'::jsonb)
  group by staged.entity
  on conflict (tx, group_type, entity_id) do update
  set actor_id = coalesce(batch.actor_id, excluded.actor_id),
      job_id = coalesce(batch.job_id, excluded.job_id)
  where batch.actor_id is null or batch.job_id is null;
end;
$$;

-- The changes of an event, as the page lists them: [{label, before, after}], in the order of the kinds given.
-- What was added or removed is one line with everything it had, its price too; what changed is one line per value.
create function private.audit_changes(
  p_tx xid8, p_group_type text, p_entity_id bigint, p_kinds text[]
)
returns table (label text, before text, after text, sort_order bigint)
language sql
stable
security definer
set search_path = ''
-- The working table has no statistics, so with thousands of rows the planner would compare each with every other.
set enable_nestloop = off
as $$
  with staged as materialized (
    select item.* from private.audit_batch_items item
    where item.tx = p_tx and item.group_type = p_group_type and item.entity_id = p_entity_id
      and item.kind = any(p_kinds)
      and item.old_value is distinct from item.new_value
  ), items as (
    select item.id, item.label, array_position(p_kinds, item.kind) as kind_order,
      item.old_value || case when item.new_value is null then coalesce(price.old_value, '{}') else '{}' end as old_value,
      item.new_value || case when item.old_value is null then coalesce(price.new_value, '{}') else '{}' end as new_value
    from staged item
    left join staged parent on parent.kind = item.parent_kind and parent.item_key = item.parent_key
      and (parent.old_value is null) <> (parent.new_value is null)
    left join staged price on price.kind = item.kind || '_price' and price.item_key = item.item_key
    -- The parts of something added or removed whole are told by it.
    where parent.id is null
  ), lines as (
    select item.kind_order, item.label as item_label, item.id, '' as value_label,
      (select string_agg(value.key || ': ' || value.value, ' · ' order by value.key)
        from jsonb_each_text(item.old_value) value
        where left(value.key, 1) <> '_' and value.value is not null) as before,
      (select string_agg(value.key || ': ' || value.value, ' · ' order by value.key)
        from jsonb_each_text(item.new_value) value
        where left(value.key, 1) <> '_' and value.value is not null) as after
    from items item
    where item.label <> '' and (item.old_value is null or item.new_value is null)
    union all
    select item.kind_order, item.label, item.id, value.key,
      item.old_value ->> value.key, item.new_value ->> value.key
    from items item
    cross join lateral (
      select jsonb_object_keys(coalesce(item.old_value, '{}') || coalesce(item.new_value, '{}')) as key
    ) value
    where (item.label = '' or (item.old_value is not null and item.new_value is not null))
      and left(value.key, 1) <> '_'
      and (item.old_value ->> value.key) is distinct from (item.new_value ->> value.key)
  )
  select concat_ws(' – ', nullif(line.item_label, ''), nullif(line.value_label, '')),
    line.before, line.after,
    row_number() over (
      order by line.kind_order, length(line.item_label), line.item_label, line.id, line.value_label
    )
  from lines line
$$;

-- What an event says --------------------------------------------------------------------------------------------
-- One function per kind of thing. Each returns the event, or null when what was left has nothing to tell.

create type private.audit_description as (
  module text,
  action text,
  result text,
  entity_type text,
  label text,
  summary text,
  kinds text[],
  extra jsonb
);

create function private.audit_item(
  p_batch private.audit_batches, p_kind text, out old_value jsonb, out new_value jsonb
)
language sql stable security definer set search_path = ''
as $$
  select item.old_value, item.new_value
  from private.audit_batch_items item
  where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
    and item.kind = p_kind and item.old_value is distinct from item.new_value
  order by item.id desc
  limit 1
$$;

create function private.audit_item_count(p_batch private.audit_batches, p_kind text, p_change text)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select count(*)
  from private.audit_batch_items item
  where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
    and item.kind = p_kind and item.old_value is distinct from item.new_value
    and p_change = case
      when item.old_value is null then 'added'
      when item.new_value is null then 'removed'
      else 'changed'
    end
$$;

create function private.describe_package_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_package record;
  v_invoice record;
  v_correction record;
  v_current record;
  v_name text;
  v_invoice_name text;
begin
  select * into v_package from private.audit_item(p_batch, 'package');
  select * into v_invoice from private.audit_item(p_batch, 'invoice');
  select * into v_correction from private.audit_item(p_batch, 'correction');
  select package.package_number, change_order.change_order_number, invoice.net_amount
  into v_current
  from valtrim.draw_packages package
  left join valtrim.change_orders change_order on change_order.id = package.change_order_id
  left join valtrim.invoices invoice on invoice.package_id = package.id
  where package.id = p_batch.entity_id;

  v_event.module := 'BILLING';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'DRAW_PACKAGE';
  v_event.kinds := array['package', 'invoice', 'total', 'correction', 'cell', 'submission'];
  v_event.label := coalesce(v_current.package_number, v_package.old_value ->> '_number', 'Package');
  v_event.extra := jsonb_strip_nulls(jsonb_build_object('changeOrderNumber', v_current.change_order_number));
  v_name := format('Package %s of %s', v_event.label, p_job_text)
    || coalesce(' (' || v_current.change_order_number || ')', '');
  v_invoice_name := format('QuickBooks invoice %s of package %s of %s',
    coalesce(v_invoice.new_value ->> 'Invoice number', v_invoice.old_value ->> 'Invoice number', ''),
    v_event.label, p_job_text);

  if v_package.old_value is not null
     and (v_package.new_value is null
       or (v_package.new_value ->> '_voided' = 'true' and v_package.old_value ->> '_voided' = 'false')) then
    v_event.action := 'PACKAGE_DELETED';
    v_event.summary := v_name || ' was deleted.';
    v_event.kinds := array['package'];

  elsif v_package.old_value is null and v_package.new_value is not null then
    v_event.action := 'PACKAGE_CREATED';
    v_event.summary := v_name || ' was created' || coalesce(' for ' || private.audit_money(v_current.net_amount), '') || '.';

  elsif v_invoice.new_value ->> '_status' = 'CREATED'
     and v_invoice.old_value ->> '_status' is distinct from 'CREATED' then
    v_event.action := 'INVOICE_CREATED';
    v_event.summary := v_invoice_name || ' was created.';

  elsif v_invoice.new_value ->> '_status' = 'FAILED'
     and v_invoice.old_value ->> '_status' is distinct from 'FAILED' then
    v_event.action := 'INVOICE_CREATED';
    v_event.result := 'FAILED';
    v_event.summary := format('The QuickBooks invoice of package %s of %s could not be created.',
      v_event.label, p_job_text);

  elsif v_invoice.new_value ->> '_status' = 'VOIDED' and v_invoice.old_value ->> '_status' = 'CREATED' then
    v_event.action := 'INVOICE_VOIDED';
    v_event.summary := v_invoice_name || ' was voided.';

  elsif v_invoice.new_value ->> '_state' in ('VOIDED', 'DELETED')
     and coalesce(v_invoice.old_value ->> '_state', '') not in ('VOIDED', 'DELETED') then
    v_event.action := 'INVOICE_VOIDED';
    v_event.summary := v_invoice_name || format(' was %s in QuickBooks.', lower(v_invoice.new_value ->> '_state'));

  elsif v_package.new_value ->> '_workflow' is distinct from v_package.old_value ->> '_workflow' then
    if v_package.new_value ->> '_workflow' = 'PAID_CLOSED' then
      v_event.action := 'PACKAGE_PAID';
      v_event.summary := v_name || case
        when v_package.new_value ->> '_paid_in_quickbooks' = 'true'
          then ' is Paid / Closed: its invoice was paid in QuickBooks.'
        else ' was marked as Paid / Closed.'
      end;
    elsif v_package.new_value ->> '_workflow' = 'DRAFT' then
      v_event.action := 'PACKAGE_BACK_TO_DRAFT';
      v_event.summary := v_name || ' went back to Draft.';
    else
      v_event.action := 'PACKAGE_STATUS_CHANGED';
      v_event.summary := format('%s went from %s to %s.', v_name,
        v_package.old_value ->> 'Status', v_package.new_value ->> 'Status');
    end if;

  elsif private.audit_item_count(p_batch, 'submission', 'added') > 0 then
    v_event.action := 'PACKAGE_SENT';
    v_event.summary := v_name || ' was sent by email.';

  elsif v_correction.new_value is not null then
    if v_correction.new_value ->> '_action' = 'INVOICE_DIFFERENCE' then
      v_event.action := 'INVOICE_DIFFERENCE_CHANGED';
      v_event.summary := format('The difference line of the invoice of package %s of %s was changed.',
        v_event.label, p_job_text);
    else
      v_event.action := 'PACKAGE_EDITED';
      v_event.summary := v_name || case
        when v_correction.new_value ->> '_action' = 'RECALCULATE' then ' was recalculated with the current prices.'
        else ' was edited.'
      end;
    end if;

  elsif v_invoice.new_value ->> '_state' = 'PARTIALLY_PAID'
     and v_invoice.old_value ->> '_state' is distinct from 'PARTIALLY_PAID' then
    v_event.action := 'INVOICE_PARTIALLY_PAID';
    v_event.summary := v_invoice_name || ' has a partial payment.';

  elsif v_invoice.new_value ->> '_updated' is distinct from v_invoice.old_value ->> '_updated'
     and v_invoice.new_value ->> '_status' = 'CREATED' then
    v_event.action := 'INVOICE_UPDATED';
    v_event.summary := v_invoice_name || ' was updated with the changes of its package.';

  else
    -- An invoice being created, one that only became overdue, and other steps nobody took.
    return null;
  end if;
  return v_event;
end;
$$;

create function private.describe_change_order_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_order record;
  v_number text;
  v_name text;
  v_before numeric;
  v_after numeric;
begin
  select * into v_order from private.audit_item(p_batch, 'order');
  select change_order.change_order_number into v_number
  from valtrim.change_orders change_order where change_order.id = p_batch.entity_id;

  select coalesce(sum(line.amount), 0) into v_after
  from valtrim.change_order_lines line where line.change_order_id = p_batch.entity_id;
  select v_after
    - coalesce(sum((item.new_value ->> '_amount')::numeric), 0)
    + coalesce(sum((item.old_value ->> '_amount')::numeric), 0)
  into v_before
  from private.audit_batch_items item
  where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
    and item.kind = 'line';

  v_event.module := 'CHANGE_ORDERS';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'CHANGE_ORDER';
  v_event.kinds := array['order', 'line', 'rule'];
  v_event.label := coalesce(v_number, v_order.old_value ->> '_number', 'Extra / CO');
  v_name := format('%s of %s', v_event.label, p_job_text);

  if v_order.old_value is not null and v_order.new_value is null then
    v_event.action := 'CHANGE_ORDER_DELETED';
    v_event.summary := format('%s was deleted. Its total was %s.', v_name, private.audit_money(v_before));
  elsif v_order.old_value is null and v_order.new_value is not null then
    v_event.action := 'CHANGE_ORDER_CREATED';
    v_event.summary := format('%s was created for %s.', v_name, private.audit_money(v_after));
  elsif v_order.new_value ->> '_status' is distinct from v_order.old_value ->> '_status' then
    v_event.action := case v_order.new_value ->> '_status'
      when 'APPROVED' then 'CHANGE_ORDER_APPROVED'
      when 'CANCELLED' then 'CHANGE_ORDER_CANCELLED'
      when 'DRAFT' then 'CHANGE_ORDER_BACK_TO_DRAFT'
      else 'CHANGE_ORDER_SENT_FOR_APPROVAL'
    end;
    v_event.summary := v_name || case v_order.new_value ->> '_status'
      when 'APPROVED' then format(' was approved for %s.', private.audit_money(v_after))
      when 'CANCELLED' then ' was cancelled.'
      when 'DRAFT' then ' went back to Draft.'
      else ' was sent for approval.'
    end;
  else
    v_event.action := 'CHANGE_ORDER_UPDATED';
    v_event.summary := v_name || case
      when v_before <> v_after then format(' was updated: its total went from %s to %s.',
        private.audit_money(v_before), private.audit_money(v_after))
      else ' was updated.'
    end;
  end if;
  return v_event;
end;
$$;

create function private.describe_job_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_job record;
begin
  select * into v_job from private.audit_item(p_batch, 'job');
  v_event.module := 'JOBS';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'JOB';
  v_event.kinds := array['job'];
  v_event.label := coalesce('Job ' || (v_job.old_value ->> 'Job'), p_job_text);
  v_event.action := case
    when v_job.old_value is null then 'JOB_CREATED'
    when v_job.new_value is null
      or (v_job.old_value ->> '_active' = 'true' and v_job.new_value ->> '_active' = 'false') then 'JOB_DELETED'
    when v_job.old_value ->> '_active' = 'false' and v_job.new_value ->> '_active' = 'true' then 'JOB_REACTIVATED'
    else 'JOB_UPDATED'
  end;
  if v_event.action = 'JOB_CREATED' then
    v_event.label := p_job_text;
  end if;
  v_event.summary := format('%s was %s.', v_event.label, lower(split_part(v_event.action, '_', 2)));
  return v_event;
end;
$$;

create function private.describe_phase_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_phase record;
  v_code text;
  v_parts text[] := array[]::text[];
  v_change text;
  v_count bigint;
begin
  select * into v_phase from private.audit_item(p_batch, 'phase');
  select phase.code into v_code from valtrim.phases phase where phase.id = p_batch.entity_id;
  v_code := coalesce(v_code, v_phase.old_value ->> 'Phase', '?');

  foreach v_change in array array['added', 'removed', 'changed'] loop
    v_count := private.audit_item_count(p_batch, 'lot', v_change);
    if v_count > 0 then
      v_parts := v_parts || (private.audit_count(v_count, 'Lot') || ' ' || v_change);
    end if;
  end loop;

  -- Options of the Lots that stayed: those of a Lot added or removed come with it.
  select count(distinct item.parent_key) into v_count
  from private.audit_batch_items item
  where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
    and item.kind = 'lot_option' and item.old_value is distinct from item.new_value
    and not exists (
      select 1 from private.audit_batch_items lot
      where lot.tx = item.tx and lot.group_type = item.group_type and lot.entity_id = item.entity_id
        and lot.kind = 'lot' and lot.item_key = item.parent_key
        and (lot.old_value is null) <> (lot.new_value is null)
    );
  if v_count > 0 then
    v_parts := v_parts || ('Options changed in ' || private.audit_count(v_count, 'Lot'));
  end if;

  v_event.module := 'JOBS';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'PHASE';
  v_event.kinds := array['phase', 'lot', 'lot_option'];
  v_event.label := format('Phase %s · %s', v_code, p_job_text);
  v_event.action := case
    when v_phase.old_value is null and v_phase.new_value is not null then 'PHASE_CREATED'
    when v_phase.old_value is not null and v_phase.new_value is null then 'PHASE_DELETED'
    else 'PHASE_UPDATED'
  end;
  v_event.summary := format('Phase %s of %s was %s', v_code, p_job_text,
      lower(split_part(v_event.action, '_', 2)))
    || case when cardinality(v_parts) > 0 then ': ' || array_to_string(v_parts, ', ') else '' end || '.';
  return v_event;
end;
$$;

create function private.describe_pricing_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = '' set enable_nestloop = off
as $$
declare
  v_event private.audit_description;
  v_parts text[];
  v_prices_changed boolean;
begin
  with staged as materialized (
    select item.kind, item.item_key,
      case when item.old_value is null then 'added' when item.new_value is null then 'removed' else 'changed' end as change
    from private.audit_batch_items item
    where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
      and item.old_value is distinct from item.new_value
  ), counted as (
    select item.kind, item.change, count(*) as amount
    from staged item
    -- The first price of a new Plan or Option is part of adding it.
    left join staged owner on item.kind = owner.kind || '_price' and owner.item_key = item.item_key
      and owner.change = 'added' and item.change = 'added'
    where owner.kind is null
    group by item.kind, item.change
  )
  select array_agg(private.audit_count(counted.amount, named.noun) || ' ' || named.verb order by named.sort_order),
    coalesce(bool_or(counted.change = 'changed' and counted.kind like '%\_price'), false)
  into v_parts, v_prices_changed
  from counted
  join (values
    (1, 'plan', 'added', 'Plan', 'added'),
    (2, 'plan', 'removed', 'Plan', 'removed'),
    (3, 'option', 'added', 'Option', 'added'),
    (4, 'option', 'removed', 'Option', 'removed'),
    (5, 'plan_price', 'changed', 'Plan price', 'changed'),
    (6, 'option_price', 'changed', 'Option price', 'changed'),
    (7, 'plan_price', 'added', 'Plan price', 'set'),
    (8, 'option_price', 'added', 'Option price', 'set'),
    (9, 'plan', 'changed', 'Plan', 'edited'),
    (10, 'option', 'changed', 'Option', 'edited')
  ) named(sort_order, kind, change, noun, verb) on named.kind = counted.kind and named.change = counted.change;

  v_event.module := 'PRICING';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'JOB_PRICING';
  v_event.kinds := array['plan', 'plan_price', 'option', 'option_price'];
  v_event.label := p_job_text;
  v_event.action := case when v_prices_changed then 'PRICES_CHANGED' else 'PLANS_OPTIONS_CHANGED' end;
  v_event.summary := p_job_text || ': ' || array_to_string(v_parts, ', ') || '.';
  return v_event;
end;
$$;

create function private.describe_calendar_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_activity record;
  v_code text;
  v_name text;
  v_dates text;
  v_moved text;
begin
  select * into v_activity from private.audit_item(p_batch, 'activity');
  select phase.code into v_code
  from valtrim.production_activities activity
  join valtrim.phases phase on phase.id = activity.phase_id
  where activity.id = p_batch.entity_id;
  v_name := format('Phase %s of %s', coalesce(v_code, '?'), p_job_text);

  select string_agg(item.label || ' ' || (item.new_value ->> 'Date'), ', ' order by item.id)
      filter (where item.old_value is null),
    string_agg(format('%s from %s to %s', item.label, coalesce(item.old_value ->> 'Date', 'no date'),
        coalesce(item.new_value ->> 'Date', 'no date')), ', ' order by item.id)
      filter (where item.old_value is not null and item.new_value is not null
        and item.old_value ->> 'Date' is distinct from item.new_value ->> 'Date')
  into v_dates, v_moved
  from private.audit_batch_items item
  where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
    and item.kind = 'schedule';

  v_event.module := 'CALENDAR';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'PRODUCTION_ACTIVITY';
  v_event.kinds := array['schedule', 'activity', 'activity_lot'];
  v_event.label := format('Phase %s · %s', coalesce(v_code, '?'), p_job_text);
  if v_activity.old_value is null and v_activity.new_value is not null then
    v_event.action := 'CALENDAR_EVENT_CREATED';
    v_event.summary := v_name || ' was added to the Calendar' || coalesce(': ' || v_dates, '') || '.';
  elsif v_activity.new_value ->> '_status' = 'CANCELLED' and v_activity.old_value ->> '_status' <> 'CANCELLED'
     or (v_activity.old_value is not null and v_activity.new_value is null) then
    v_event.action := 'CALENDAR_EVENT_DELETED';
    select string_agg(
        case stage.stage_type when 'SHUTTER' then 'Shutter' else stage.stage_type::text end
          || ' ' || private.audit_date(schedule.scheduled_date), ', '
        order by schedule.scheduled_date, schedule.id)
    into v_dates
    from valtrim.production_schedules schedule
    join valtrim.production_stages stage on stage.id = schedule.stage_id
    where stage.activity_id = p_batch.entity_id and schedule.is_active
      and schedule.variant in ('BASE', 'DIVISION') and schedule.scheduled_date is not null;
    v_event.summary := v_name || ' was removed from the Calendar' || coalesce('. It had ' || v_dates, '') || '.';
  elsif v_moved is not null then
    v_event.action := 'CALENDAR_DATE_CHANGED';
    v_event.summary := format('%s moved: %s.', v_name, v_moved);
  else
    v_event.action := 'CALENDAR_EVENT_UPDATED';
    v_event.summary := v_name || ' was updated in the Calendar.';
  end if;
  return v_event;
end;
$$;

create function private.describe_change_order_event_audit(p_batch private.audit_batches, p_job_text text)
returns private.audit_description
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_event private.audit_description;
  v_item record;
  v_name text;
begin
  select * into v_item from private.audit_item(p_batch, 'change_order_event');
  v_event.module := 'CALENDAR';
  v_event.result := 'SUCCESS';
  v_event.entity_type := 'CHANGE_ORDER_EVENT';
  v_event.kinds := array['change_order_event'];
  v_event.label := coalesce(v_item.new_value ->> '_number', v_item.old_value ->> '_number', 'Extra / CO');
  v_name := format('%s of %s', v_event.label, p_job_text);
  if v_item.old_value is null then
    v_event.action := 'CALENDAR_EVENT_CREATED';
    v_event.summary := format('%s was added to the Calendar: %s.', v_name, v_item.new_value ->> 'Date');
  elsif v_item.new_value is null then
    v_event.action := 'CALENDAR_EVENT_DELETED';
    v_event.summary := format('%s was removed from the Calendar.', v_name);
  elsif v_item.new_value ->> 'Date' is distinct from v_item.old_value ->> 'Date' then
    v_event.action := 'CALENDAR_DATE_CHANGED';
    v_event.summary := format('%s moved from %s to %s.', v_name,
      v_item.old_value ->> 'Date', v_item.new_value ->> 'Date');
  else
    v_event.action := 'CALENDAR_EVENT_UPDATED';
    v_event.summary := v_name || ' was updated in the Calendar.';
  end if;
  return v_event;
end;
$$;

-- Writing the event --------------------------------------------------------------------------------------------

create function private.write_audit_batch(p_batch private.audit_batches)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- A price list can change thousands of prices: the event says how many, and lists the first ones.
  c_max_changes constant integer := 60;
  v_event private.audit_description;
  v_job record;
  v_job_text text;
  v_actor record;
  v_changes jsonb;
  v_change_count bigint;
  v_notes_changed boolean;
begin
  if not exists (
    select 1 from private.audit_batch_items item
    where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id
      and item.old_value is distinct from item.new_value
  ) then
    return;
  end if;

  select job.id, job.code, job.community, builder.name as builder_name
  into v_job
  from valtrim.jobs job
  join valtrim.builders builder on builder.id = job.builder_id
  where job.id = p_batch.job_id;
  v_job_text := coalesce('Job ' || v_job.code, 'a deleted Job');

  v_event := case p_batch.group_type
    when 'PACKAGE' then private.describe_package_audit(p_batch, v_job_text)
    when 'CHANGE_ORDER' then private.describe_change_order_audit(p_batch, v_job_text)
    when 'JOB' then private.describe_job_audit(p_batch, v_job_text)
    when 'PHASE' then private.describe_phase_audit(p_batch, v_job_text)
    when 'PRICING' then private.describe_pricing_audit(p_batch, v_job_text)
    when 'RECALCULATION' then (
      'PRICING', 'PRICES_APPLIED', 'SUCCESS', 'JOB_PRICING', v_job_text,
      format('The current prices of %s were applied to its Lots.', v_job_text),
      array['recalculation'], null
    )::private.audit_description
    when 'CALENDAR' then private.describe_calendar_audit(p_batch, v_job_text)
    when 'CHANGE_ORDER_EVENT' then private.describe_change_order_event_audit(p_batch, v_job_text)
  end;
  if v_event.action is null or v_event.summary is null then
    return;
  end if;

  select count(*),
    coalesce(jsonb_agg(jsonb_build_object(
      'label', left(change.label, 200), 'before', left(change.before, 500), 'after', left(change.after, 500)
    ) order by change.sort_order) filter (where change.sort_order <= c_max_changes), '[]'::jsonb)
  into v_change_count, v_changes
  from private.audit_changes(p_batch.tx, p_batch.group_type, p_batch.entity_id, v_event.kinds) change;

  select coalesce(bool_or(item.old_value ->> '_notes' is distinct from item.new_value ->> '_notes'), false)
  into v_notes_changed
  from private.audit_batch_items item
  where item.tx = p_batch.tx and item.group_type = p_batch.group_type and item.entity_id = p_batch.entity_id;

  -- Only something nobody could notice was left, for example the order of a list.
  if v_change_count = 0 and not v_notes_changed and v_event.action like '%\_UPDATED'
     and v_event.action <> 'INVOICE_UPDATED' then
    return;
  end if;

  select app_user.id, app_user.name, app_user.email, app_user.role::text as role
  into v_actor
  from valtrim.app_users app_user
  where app_user.id = p_batch.actor_id;

  insert into valtrim.audit_events (
    module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata
  )
  values (
    v_event.module, v_event.action, v_event.result,
    case when v_actor.id is null then 'SYSTEM' else 'USER' end,
    v_actor.id, coalesce(v_actor.name, 'System'), v_actor.email, v_actor.role,
    v_event.entity_type, p_batch.entity_id::text, left(v_event.label, 200), v_event.summary,
    jsonb_strip_nulls(jsonb_build_object(
      'jobId', v_job.id,
      'jobCode', v_job.code,
      'community', v_job.community,
      'builderName', v_job.builder_name,
      'notesChanged', case when v_notes_changed then true end,
      'moreChanges', nullif(greatest(v_change_count - c_max_changes, 0), 0)
    ) || coalesce(v_event.extra, '{}'::jsonb)) || jsonb_build_object('changes', v_changes)
  );
end;
$$;

create function private.flush_audit_batch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_batch private.audit_batches;
begin
  begin
    delete from private.audit_batches batch
    where batch.tx = new.tx and batch.group_type = new.group_type and batch.entity_id = new.entity_id
    returning batch.* into v_batch;
    if v_batch.tx is null then
      return null;
    end if;
    perform private.write_audit_batch(v_batch);
  exception when others then
    raise warning 'Activity History: % % was not recorded: %', new.group_type, new.entity_id, sqlerrm;
    delete from private.audit_batches batch
    where batch.tx = new.tx and batch.group_type = new.group_type and batch.entity_id = new.entity_id;
  end;
  delete from private.audit_batch_items item
  where item.tx = new.tx and item.group_type = new.group_type and item.entity_id = new.entity_id;
  return null;
end;
$$;

create constraint trigger audit_batches_flush
after insert on private.audit_batches
deferrable initially deferred
for each row execute function private.flush_audit_batch();

-- What each table leaves for its event ------------------------------------------------------------------------

-- Packages.
create function private.audit_package_value(p_package valtrim.draw_packages)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_package.id is null then null else jsonb_build_object(
    'Status', case
      when p_package.status = 'VOIDED' then 'Deleted'
      when p_package.workflow_status in ('DRAFT', 'READY_TO_SUBMIT') then 'Draft'
      when p_package.workflow_status = 'AWAITING_PAYMENT' then 'Awaiting payment'
      else 'Paid / Closed'
    end,
    'Reason', p_package.void_reason,
    '_workflow', case p_package.workflow_status when 'READY_TO_SUBMIT' then 'DRAFT' else p_package.workflow_status::text end,
    '_voided', p_package.status = 'VOIDED',
    '_paid_in_quickbooks', p_package.paid_via_quickbooks,
    '_number', p_package.package_number
  ) end
$$;

create function private.stage_package_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.draw_packages := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('PACKAGE', jsonb_build_array(jsonb_build_object(
    'entity', v_row.id, 'job', v_row.job_id, 'kind', 'package', 'key', v_row.id,
    'old', case when tg_op <> 'INSERT' then private.audit_package_value(old) end,
    'new', case when tg_op <> 'DELETE' then private.audit_package_value(new) end
  )), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.voided_at is distinct from old.voided_at then new.voided_by
    when tg_op = 'UPDATE' and new.status_changed_at is distinct from old.status_changed_at then new.status_changed_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger draw_packages_activity_history
after insert or update or delete on valtrim.draw_packages
for each row execute function private.stage_package_audit();

create function private.audit_quickbooks_invoice_value(p_sync valtrim.quickbooks_invoice_syncs)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_sync.package_id is null then null else jsonb_build_object(
    'Invoice number', coalesce(p_sync.qbo_doc_number, p_sync.invoice_number),
    'Invoice total', private.audit_money(p_sync.total_amount),
    'Difference line', private.audit_money(p_sync.difference_amount),
    'Difference reason', p_sync.difference_reason,
    'Error', case when p_sync.status = 'FAILED' then p_sync.error end,
    '_status', p_sync.status,
    '_state', p_sync.qbo_state,
    '_updated', p_sync.updated_in_quickbooks_at
  ) end
$$;

create function private.stage_quickbooks_invoice_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.quickbooks_invoice_syncs := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('PACKAGE', jsonb_build_array(jsonb_build_object(
    'entity', v_row.package_id,
    'job', (select package.job_id from valtrim.draw_packages package where package.id = v_row.package_id),
    'kind', 'invoice', 'key', v_row.package_id,
    -- An error is told when it happens, not when it goes away.
    'old', case when tg_op <> 'INSERT' then private.audit_quickbooks_invoice_value(old) - 'Error' end,
    'new', case when tg_op <> 'DELETE' then private.audit_quickbooks_invoice_value(new) end
  )), case
    when tg_op = 'UPDATE' and new.status = 'VOIDED' then new.voided_by
    when tg_op = 'UPDATE' and new.status is distinct from old.status then new.created_by
    when tg_op = 'UPDATE' and new.difference_at is distinct from old.difference_at then new.difference_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger quickbooks_invoice_syncs_activity_history
after insert or update or delete on valtrim.quickbooks_invoice_syncs
for each row execute function private.stage_quickbooks_invoice_audit();

create function private.stage_package_total_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.stage_audit('PACKAGE', jsonb_build_array(jsonb_build_object(
    'entity', new.package_id,
    'job', (select package.job_id from valtrim.draw_packages package where package.id = new.package_id),
    'kind', 'total', 'key', new.package_id,
    'old', case when tg_op = 'UPDATE' then jsonb_build_object('Total', private.audit_money(old.net_amount)) end,
    'new', jsonb_build_object('Total', private.audit_money(new.net_amount))
  )));
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger invoices_activity_history
after insert or update of net_amount on valtrim.invoices
for each row execute function private.stage_package_total_audit();

create function private.stage_package_correction_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_job_id bigint;
begin
  select package.job_id into v_job_id from valtrim.draw_packages package where package.id = new.package_id;
  perform private.stage_audit('PACKAGE', (
    select jsonb_agg(staged.value)
    from (
      select jsonb_build_object(
        'entity', new.package_id, 'job', v_job_id, 'kind', 'correction', 'key', new.id,
        'new', jsonb_build_object(
          'Reason', new.reason,
          'Moved to package', other.package_number,
          '_action', new.action
        )
      ) as value
      from (select 1) one
      left join valtrim.draw_packages other on other.id = new.other_package_id
      union all
      -- Draws taken out of the Package or put in it.
      select jsonb_build_object(
        'entity', new.package_id, 'job', v_job_id, 'kind', 'cell',
        'key', concat_ws(':', new.id, cell.side, cell.sort_order),
        'label', 'Lot ' || coalesce(cell.value ->> 'lot_number', lot.lot_number, '?'),
        cell.side, jsonb_build_object('Draw', cell.value ->> 'draw_number')
      )
      from (
        select 'old' as side, ordinality as sort_order, value
        from jsonb_array_elements(coalesce(new.removed_cells, '[]'::jsonb)) with ordinality
        union all
        select 'new', ordinality, value
        from jsonb_array_elements(coalesce(new.added_cells, '[]'::jsonb)) with ordinality
      ) cell
      left join valtrim.lots lot on lot.id = (cell.value ->> 'lot_id')::bigint
      where cell.value ? 'draw_number'
      union all
      select jsonb_build_object(
        'entity', new.package_id, 'job', v_job_id, 'kind', 'cell',
        'key', concat_ws(':', new.id, 'option', option.side, option.sort_order),
        'label', 'Lot ' || coalesce(option.value ->> 'lot_number', '?'),
        option.side, jsonb_build_object('Option', option.value ->> 'option_code')
      )
      from (
        select 'old' as side, ordinality as sort_order, value
        from jsonb_array_elements(coalesce(new.next_details -> 'released_options', '[]'::jsonb)) with ordinality
        union all
        select 'new', ordinality, value
        from jsonb_array_elements(coalesce(new.next_details -> 'added_options', '[]'::jsonb)) with ordinality
      ) option
      where option.value ? 'option_code'
    ) staged
  ), new.changed_by);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger draw_package_corrections_activity_history
after insert on valtrim.draw_package_corrections
for each row execute function private.stage_package_correction_audit();

create function private.stage_package_submission_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.stage_audit('PACKAGE', jsonb_build_array(jsonb_build_object(
    'entity', new.package_id,
    'job', (select package.job_id from valtrim.draw_packages package where package.id = new.package_id),
    'kind', 'submission', 'key', new.id,
    'new', jsonb_build_object('Sent to', new.destination, 'Subject', new.subject)
  )), new.sent_by);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger package_submissions_activity_history
after insert on valtrim.package_submissions
for each row execute function private.stage_package_submission_audit();

-- Extra / Change Orders.
create function private.audit_change_order_value(p_order valtrim.change_orders)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_order.id is null then null else jsonb_build_object(
    'Status', case p_order.status
      when 'DRAFT' then 'Draft' when 'PENDING' then 'Pending' when 'APPROVED' then 'Approved' else 'Cancelled'
    end,
    'PO / CO #', p_order.po_co_number,
    'Internal number', p_order.internal_number,
    'Requested by', p_order.requested_by,
    'Request date', private.audit_date(p_order.request_date),
    'Needed by', private.audit_date(p_order.needed_by_date),
    'Reason', p_order.cancel_reason,
    '_status', p_order.status,
    '_number', p_order.change_order_number
  ) end
$$;

create function private.stage_change_order_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.change_orders := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('CHANGE_ORDER', jsonb_build_array(jsonb_build_object(
    'entity', v_row.id, 'job', v_row.job_id, 'kind', 'order', 'key', v_row.id,
    'old', case when tg_op <> 'INSERT' then private.audit_change_order_value(old) end,
    'new', case when tg_op <> 'DELETE' then private.audit_change_order_value(new) end
  )), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.updated_by is distinct from old.updated_by then new.updated_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger change_orders_activity_history
after insert or update or delete on valtrim.change_orders
for each row execute function private.stage_change_order_audit();

-- Saving an Extra / CO deletes its lines and writes them again, so a line is known by its number. A line written
-- for "Lot 12" that was later tied to the real Lot is still the same line.
create function private.audit_change_order_line_value(p_line valtrim.change_order_lines)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_line.id is null then null else jsonb_build_object(
    'Place', coalesce(p_line.linked_from_location, p_line.location, 'Lot ' || p_line.lot_number),
    'Scope of work', p_line.scope_of_work,
    'Amount', private.audit_money(p_line.amount),
    'PO', p_line.po_number,
    '_amount', p_line.amount
  ) end
$$;

create function private.stage_change_order_line_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.change_order_lines := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('CHANGE_ORDER', jsonb_build_array(jsonb_build_object(
    'entity', v_row.change_order_id, 'job', v_row.job_id, 'kind', 'line',
    'key', v_row.line_number, 'label', 'Line ' || v_row.line_number,
    'old', case when tg_op <> 'INSERT' then private.audit_change_order_line_value(old) end,
    'new', case when tg_op <> 'DELETE' then private.audit_change_order_line_value(new) end
  )));
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger change_order_lines_activity_history
after insert or update or delete on valtrim.change_order_lines
for each row execute function private.stage_change_order_line_audit();

create function private.stage_change_order_rule_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.change_order_plan_rules := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('CHANGE_ORDER', jsonb_build_array(jsonb_build_object(
    'entity', v_row.change_order_id, 'job', v_row.job_id, 'kind', 'rule', 'key', v_row.plan_id,
    'label', 'Plan ' || coalesce((select plan.code from valtrim.plans plan where plan.id = v_row.plan_id), '?'),
    'old', case when tg_op <> 'INSERT' then jsonb_build_object(
      'Scope of work', old.scope_of_work, 'Amount per Lot', private.audit_money(old.amount)) end,
    'new', case when tg_op <> 'DELETE' then jsonb_build_object(
      'Scope of work', new.scope_of_work, 'Amount per Lot', private.audit_money(new.amount)) end
  )));
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger change_order_plan_rules_activity_history
after insert or update or delete on valtrim.change_order_plan_rules
for each row execute function private.stage_change_order_rule_audit();

create function private.stage_change_order_event_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.change_order_events := case when tg_op = 'DELETE' then old else new end;
  v_number text := (
    select change_order.change_order_number
    from valtrim.change_orders change_order where change_order.id = v_row.change_order_id
  );
begin
  perform private.stage_audit('CHANGE_ORDER_EVENT', jsonb_build_array(jsonb_build_object(
    'entity', v_row.id, 'job', v_row.job_id, 'kind', 'change_order_event', 'key', v_row.id,
    'old', case when tg_op <> 'INSERT' then jsonb_build_object(
      'Date', private.audit_date(old.scheduled_date),
      'Confirmed', case when old.is_confirmed then 'Yes' else 'No' end,
      '_notes', md5(old.note), '_number', v_number) end,
    'new', case when tg_op <> 'DELETE' then jsonb_build_object(
      'Date', private.audit_date(new.scheduled_date),
      'Confirmed', case when new.is_confirmed then 'Yes' else 'No' end,
      '_notes', md5(new.note), '_number', v_number) end
  )), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.updated_by is distinct from old.updated_by then new.updated_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger change_order_events_activity_history
after insert or update or delete on valtrim.change_order_events
for each row execute function private.stage_change_order_event_audit();

-- Jobs, Phases and Lots.
create function private.audit_job_value(p_job valtrim.jobs)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_job.id is null then null else jsonb_build_object(
    'Job', p_job.code,
    'Builder', (select builder.name from valtrim.builders builder where builder.id = p_job.builder_id),
    'Community', p_job.community,
    'Status', initcap(replace(p_job.status, '_', ' ')),
    'Sequence Sheet name', p_job.sequence_sheet_name,
    'Billing setup', (
      select 'Version ' || version.version_number
      from valtrim.billing_setup_versions version where version.id = p_job.billing_setup_version_id
    ),
    'Superintendent', (
      select contact.name from valtrim.builder_contacts contact where contact.id = p_job.superintendent_id
    ),
    'Supervisor', (select person.name from valtrim.people person where person.id = p_job.supervisor_id),
    'Estimator', (select person.name from valtrim.people person where person.id = p_job.estimator_id),
    'Job coordinator', (select person.name from valtrim.people person where person.id = p_job.job_coordinator_id),
    'Purchasing', (select person.name from valtrim.people person where person.id = p_job.purchasing_id),
    'Scheduling', (select person.name from valtrim.people person where person.id = p_job.scheduling_id),
    'Options coordinator', (
      select person.name from valtrim.people person where person.id = p_job.options_coordinator_id
    ),
    'Project manager', (select person.name from valtrim.people person where person.id = p_job.project_manager_id),
    '_active', p_job.is_active,
    '_notes', md5(p_job.notes)
  ) end
$$;

create function private.stage_job_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.jobs := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('JOB', jsonb_build_array(jsonb_build_object(
    'entity', v_row.id, 'job', v_row.id, 'kind', 'job', 'key', v_row.id,
    'old', case when tg_op <> 'INSERT' then private.audit_job_value(old) end,
    'new', case when tg_op <> 'DELETE' then private.audit_job_value(new) end
  )), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.updated_by is distinct from old.updated_by then new.updated_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger jobs_activity_history
after insert or update or delete on valtrim.jobs
for each row execute function private.stage_job_audit();

create function private.audit_phase_value(p_phase valtrim.phases)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_phase.is_active then jsonb_build_object(
    'Phase', p_phase.code, 'Building', p_phase.building, '_notes', md5(p_phase.notes)
  ) end
$$;

create function private.stage_phase_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.phases := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('PHASE', jsonb_build_array(jsonb_build_object(
    'entity', v_row.id, 'job', v_row.job_id, 'kind', 'phase', 'key', v_row.id,
    'old', case when tg_op <> 'INSERT' then private.audit_phase_value(old) end,
    'new', case when tg_op <> 'DELETE' then private.audit_phase_value(new) end
  )), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.updated_by is distinct from old.updated_by then new.updated_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger phases_activity_history
after insert or update or delete on valtrim.phases
for each row execute function private.stage_phase_audit();

-- From here on the tables are written many rows at a time, so the triggers run once per statement.

create function private.audit_lot_value(p_lot valtrim.lots)
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'Lot', p_lot.lot_number,
    'Plan', (select plan.code from valtrim.plans plan where plan.id = p_lot.plan_id),
    'Reverse', case when p_lot.is_reverse then 'Yes' else 'No' end,
    'Elevation', p_lot.elevation,
    'Address', p_lot.address,
    'Utility', p_lot.utility_name,
    '_notes', md5(p_lot.notes)
  )
$$;

create function private.stage_lot_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', lot.phase_id, 'job', lot.job_id, 'kind', 'lot', 'key', lot.id, 'label', 'Lot ' || lot.lot_number,
      'new', private.audit_lot_value(jsonb_populate_record(null::valtrim.lots, to_jsonb(lot)))))
    into v_rows from new_rows lot;
  elsif tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object(
      'entity', lot.phase_id, 'job', lot.job_id, 'kind', 'lot', 'key', lot.id, 'label', 'Lot ' || lot.lot_number,
      'old', private.audit_lot_value(jsonb_populate_record(null::valtrim.lots, to_jsonb(lot)))))
    into v_rows from old_rows lot;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', lot.phase_id, 'job', lot.job_id, 'kind', 'lot', 'key', lot.id, 'label', 'Lot ' || previous.lot_number,
      'old', private.audit_lot_value(jsonb_populate_record(null::valtrim.lots, to_jsonb(previous))), 'new', private.audit_lot_value(jsonb_populate_record(null::valtrim.lots, to_jsonb(lot)))))
    into v_rows
    from new_rows lot
    join old_rows previous on previous.id = lot.id
    where (previous.lot_number, previous.plan_id, previous.is_reverse, previous.elevation, previous.address,
        previous.utility_name, previous.notes)
      is distinct from (lot.lot_number, lot.plan_id, lot.is_reverse, lot.elevation, lot.address,
        lot.utility_name, lot.notes);
  end if;
  perform private.stage_audit('PHASE', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger lots_activity_history_insert
after insert on valtrim.lots referencing new table as new_rows
for each statement execute function private.stage_lot_audit();
create trigger lots_activity_history_update
after update on valtrim.lots referencing old table as old_rows new table as new_rows
for each statement execute function private.stage_lot_audit();
create trigger lots_activity_history_delete
after delete on valtrim.lots referencing old table as old_rows
for each statement execute function private.stage_lot_audit();

create function private.stage_lot_option_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  -- When a Lot is deleted its Options go with it, and the Lot says it.
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', lot.phase_id, 'job', lot.job_id, 'kind', 'lot_option',
      'key', selected.lot_id || ':' || selected.option_id, 'parent', 'lot:' || lot.id,
      'label', 'Lot ' || lot.lot_number || ' – Option ' || option.code,
      'new', jsonb_build_object('Quantity', selected.quantity)))
    into v_rows
    from new_rows selected
    join valtrim.lots lot on lot.id = selected.lot_id
    join valtrim.plan_options option on option.id = selected.option_id;
  elsif tg_op = 'DELETE' then
    select jsonb_agg(jsonb_build_object(
      'entity', lot.phase_id, 'job', lot.job_id, 'kind', 'lot_option',
      'key', selected.lot_id || ':' || selected.option_id, 'parent', 'lot:' || lot.id,
      'label', 'Lot ' || lot.lot_number || ' – Option ' || option.code,
      'old', jsonb_build_object('Quantity', selected.quantity)))
    into v_rows
    from old_rows selected
    join valtrim.lots lot on lot.id = selected.lot_id
    join valtrim.plan_options option on option.id = selected.option_id;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', lot.phase_id, 'job', lot.job_id, 'kind', 'lot_option',
      'key', selected.lot_id || ':' || selected.option_id, 'parent', 'lot:' || lot.id,
      'label', 'Lot ' || lot.lot_number || ' – Option ' || option.code,
      'old', jsonb_build_object('Quantity', previous.quantity),
      'new', jsonb_build_object('Quantity', selected.quantity)))
    into v_rows
    from new_rows selected
    join old_rows previous on previous.lot_id = selected.lot_id and previous.option_id = selected.option_id
    join valtrim.lots lot on lot.id = selected.lot_id
    join valtrim.plan_options option on option.id = selected.option_id
    where previous.quantity is distinct from selected.quantity;
  end if;
  perform private.stage_audit('PHASE', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger lot_options_activity_history_insert
after insert on valtrim.lot_options referencing new table as new_rows
for each statement execute function private.stage_lot_option_audit();
create trigger lot_options_activity_history_update
after update on valtrim.lot_options referencing old table as old_rows new table as new_rows
for each statement execute function private.stage_lot_option_audit();
create trigger lot_options_activity_history_delete
after delete on valtrim.lot_options referencing old table as old_rows
for each statement execute function private.stage_lot_option_audit();

-- Plans, Options and prices.
create function private.stage_plan_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'plan', 'key', plan.id, 'label', 'Plan ' || plan.code,
      'new', jsonb_build_object('Name', plan.name)))
    into v_rows from new_rows plan where plan.is_active;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'plan', 'key', plan.id,
      -- The code of a deleted Plan is freed, so the one to show is the one it had.
      'label', 'Plan ' || case when plan.is_active then plan.code else previous.code end,
      'old', case when previous.is_active then jsonb_build_object('Code', previous.code, 'Name', previous.name) end,
      'new', case when plan.is_active then jsonb_build_object('Code', plan.code, 'Name', plan.name) end))
    into v_rows
    from new_rows plan
    join old_rows previous on previous.id = plan.id
    where (previous.code, previous.name, previous.is_active) is distinct from (plan.code, plan.name, plan.is_active);
  end if;
  perform private.stage_audit('PRICING', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger plans_activity_history_insert
after insert on valtrim.plans referencing new table as new_rows
for each statement execute function private.stage_plan_audit();
create trigger plans_activity_history_update
after update on valtrim.plans referencing old table as old_rows new table as new_rows
for each statement execute function private.stage_plan_audit();

create function private.stage_plan_option_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'option', 'key', option.id, 'parent', 'plan:' || plan.id,
      'label', format('Option %s (Plan %s)', option.code, plan.code),
      'new', jsonb_build_object('Name', option.name)))
    into v_rows
    from new_rows option
    join valtrim.plans plan on plan.id = option.plan_id
    where option.is_active;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'option', 'key', option.id,
      'label', format('Option %s (Plan %s)', case when option.is_active then option.code else previous.code end, plan.code),
      'old', case when previous.is_active then jsonb_build_object('Code', previous.code, 'Name', previous.name) end,
      'new', case when option.is_active then jsonb_build_object('Code', option.code, 'Name', option.name) end))
    into v_rows
    from new_rows option
    join old_rows previous on previous.id = option.id
    join valtrim.plans plan on plan.id = option.plan_id
    where (previous.code, previous.name, previous.is_active)
      is distinct from (option.code, option.name, option.is_active);
  end if;
  perform private.stage_audit('PRICING', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger plan_options_activity_history_insert
after insert on valtrim.plan_options referencing new table as new_rows
for each statement execute function private.stage_plan_option_audit();
create trigger plan_options_activity_history_update
after update on valtrim.plan_options referencing old table as old_rows new table as new_rows
for each statement execute function private.stage_plan_option_audit();

-- A price change closes the price in use and writes the new one, or corrects it when both are of the same day.
create function private.stage_plan_price_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'plan_price', 'key', plan.id,
      'parent', 'plan:' || plan.id, 'label', 'Plan ' || plan.code,
      'old', (
        select jsonb_build_object('Price', private.audit_money(previous.base_price),
          'Hardware price', private.audit_money(previous.hardware_price))
        from valtrim.plan_prices previous
        where previous.plan_id = plan.id and previous.effective_from < price.effective_from
        order by previous.effective_from desc limit 1
      ),
      'new', jsonb_build_object('Price', private.audit_money(price.base_price),
        'Hardware price', private.audit_money(price.hardware_price))))
    into v_rows
    from (select distinct on (row.plan_id) row.* from new_rows row order by row.plan_id, row.effective_from desc) price
    join valtrim.plans plan on plan.id = price.plan_id;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'plan_price', 'key', plan.id,
      'parent', 'plan:' || plan.id, 'label', 'Plan ' || plan.code,
      'old', jsonb_build_object('Price', private.audit_money(previous.base_price),
        'Hardware price', private.audit_money(previous.hardware_price)),
      'new', jsonb_build_object('Price', private.audit_money(price.base_price),
        'Hardware price', private.audit_money(price.hardware_price))))
    into v_rows
    from new_rows price
    join old_rows previous on previous.id = price.id
    join valtrim.plans plan on plan.id = price.plan_id
    where (previous.base_price, previous.hardware_price) is distinct from (price.base_price, price.hardware_price);
  end if;
  perform private.stage_audit('PRICING', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger plan_prices_activity_history_insert
after insert on valtrim.plan_prices referencing new table as new_rows
for each statement execute function private.stage_plan_price_audit();
create trigger plan_prices_activity_history_update
after update on valtrim.plan_prices referencing old table as old_rows new table as new_rows
for each statement execute function private.stage_plan_price_audit();

create function private.stage_option_price_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'option_price', 'key', option.id,
      'parent', 'option:' || option.id, 'label', format('Option %s (Plan %s)', option.code, plan.code),
      'old', (
        select jsonb_build_object('Price', case
          when previous.is_not_applicable then 'N/A' else private.audit_money(previous.price) end)
        from valtrim.option_prices previous
        where previous.option_id = option.id and previous.effective_from < price.effective_from
        order by previous.effective_from desc limit 1
      ),
      'new', jsonb_build_object('Price', case
        when price.is_not_applicable then 'N/A' else private.audit_money(price.price) end)))
    into v_rows
    from (
      select distinct on (row.option_id) row.* from new_rows row order by row.option_id, row.effective_from desc
    ) price
    join valtrim.plan_options option on option.id = price.option_id
    join valtrim.plans plan on plan.id = option.plan_id;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', plan.job_id, 'job', plan.job_id, 'kind', 'option_price', 'key', option.id,
      'parent', 'option:' || option.id, 'label', format('Option %s (Plan %s)', option.code, plan.code),
      'old', jsonb_build_object('Price', case
        when previous.is_not_applicable then 'N/A' else private.audit_money(previous.price) end),
      'new', jsonb_build_object('Price', case
        when price.is_not_applicable then 'N/A' else private.audit_money(price.price) end)))
    into v_rows
    from new_rows price
    join old_rows previous on previous.id = price.id
    join valtrim.plan_options option on option.id = price.option_id
    join valtrim.plans plan on plan.id = option.plan_id
    where (previous.price, previous.is_not_applicable) is distinct from (price.price, price.is_not_applicable);
  end if;
  perform private.stage_audit('PRICING', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger option_prices_activity_history_insert
after insert on valtrim.option_prices referencing new table as new_rows
for each statement execute function private.stage_option_price_audit();
create trigger option_prices_activity_history_update
after update on valtrim.option_prices referencing old table as old_rows new table as new_rows
for each statement execute function private.stage_option_price_audit();

create function private.stage_price_recalculation_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.stage_audit('RECALCULATION', jsonb_build_array(jsonb_build_object(
    'entity', new.job_id, 'job', new.job_id, 'kind', 'recalculation', 'key', new.id,
    'new', jsonb_build_object('Lots', new.lot_count, 'Options', new.option_count, 'Reason', new.reason)
  )), new.created_by);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger phase_price_recalculations_activity_history
after insert on valtrim.phase_price_recalculations
for each row execute function private.stage_price_recalculation_audit();

-- Calendar.
create function private.audit_activity_value(p_activity valtrim.production_activities)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_activity.id is null then null else jsonb_build_object(
    'Supervisor', p_activity.supervisor_name,
    'Superintendent', p_activity.superintendent_name,
    '_status', p_activity.status,
    '_notes', md5(p_activity.notes)
  ) end
$$;

create function private.stage_production_activity_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.production_activities := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('CALENDAR', jsonb_build_array(jsonb_build_object(
    'entity', v_row.id, 'job', v_row.job_id, 'kind', 'activity', 'key', v_row.id,
    'old', case when tg_op <> 'INSERT' then private.audit_activity_value(old) end,
    'new', case when tg_op <> 'DELETE' then private.audit_activity_value(new) end
  )), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.updated_by is distinct from old.updated_by then new.updated_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger production_activities_activity_history
after insert or update or delete on valtrim.production_activities
for each row execute function private.stage_production_activity_audit();

create function private.audit_schedule_value(p_schedule valtrim.production_schedules)
returns jsonb language sql stable set search_path = ''
as $$
  select case when p_schedule.is_active then jsonb_build_object(
    'Date', private.audit_date(p_schedule.scheduled_date),
    'Date set by', case p_schedule.date_owner
      when 'SUPERVISOR' then 'Supervisor'
      when 'JOBSITE_SUPERINTENDENT' then 'Superintendent'
      when 'TENTATIVE' then 'Tentative'
    end,
    'Confirmed', case when p_schedule.is_confirmed then 'Yes' else 'No' end,
    '_notes', md5(p_schedule.note)
  ) end
$$;

create function private.stage_production_schedule_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.production_schedules := case when tg_op = 'DELETE' then old else new end;
begin
  perform private.stage_audit('CALENDAR', (
    select jsonb_build_array(jsonb_build_object(
      'entity', activity.id, 'job', activity.job_id, 'kind', 'schedule', 'key', v_row.id,
      'label', case stage.stage_type when 'SHUTTER' then 'Shutter' else stage.stage_type::text end
        || case v_row.variant
          when 'BASE' then ''
          when 'DIVISION' then ' division'
          else ' ' || lower(replace(v_row.variant::text, '_', ' '))
        end,
      'old', case when tg_op <> 'INSERT' then private.audit_schedule_value(old) end,
      'new', case when tg_op <> 'DELETE' then private.audit_schedule_value(new) end
    ))
    from valtrim.production_stages stage
    join valtrim.production_activities activity on activity.id = stage.activity_id
    where stage.id = v_row.stage_id
  ), case
    when tg_op = 'INSERT' then new.created_by
    when tg_op = 'UPDATE' and new.updated_by is distinct from old.updated_by then new.updated_by
  end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger production_schedules_activity_history
after insert or update or delete on valtrim.production_schedules
for each row execute function private.stage_production_schedule_audit();

create function private.stage_production_activity_lot_audit()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_rows jsonb;
begin
  if tg_op = 'INSERT' then
    select jsonb_agg(jsonb_build_object(
      'entity', activity.id, 'job', activity.job_id, 'kind', 'activity_lot', 'key', lot.id,
      'parent', 'activity:' || activity.id, 'label', 'Lot ' || lot.lot_number,
      'new', jsonb_build_object('In the event', 'Yes')))
    into v_rows
    from new_rows line
    join valtrim.production_activities activity on activity.id = line.activity_id
    join valtrim.lots lot on lot.id = line.lot_id;
  else
    select jsonb_agg(jsonb_build_object(
      'entity', activity.id, 'job', activity.job_id, 'kind', 'activity_lot', 'key', lot.id,
      'parent', 'activity:' || activity.id, 'label', 'Lot ' || lot.lot_number,
      'old', jsonb_build_object('In the event', 'Yes')))
    into v_rows
    from old_rows line
    join valtrim.production_activities activity on activity.id = line.activity_id
    join valtrim.lots lot on lot.id = line.lot_id;
  end if;
  perform private.stage_audit('CALENDAR', v_rows);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger production_activity_lots_activity_history_insert
after insert on valtrim.production_activity_lots referencing new table as new_rows
for each statement execute function private.stage_production_activity_lot_audit();
create trigger production_activity_lots_activity_history_delete
after delete on valtrim.production_activity_lots referencing old table as old_rows
for each statement execute function private.stage_production_activity_lot_audit();

-- Nobody calls these by hand: only the triggers do.
do $$
declare
  v_function regprocedure;
begin
  for v_function in
    select function_record.oid::regprocedure
    from pg_proc function_record
    where function_record.pronamespace = 'private'::regnamespace
      and (function_record.proname in (
          'stage_audit', 'audit_changes', 'audit_item', 'audit_item_count', 'write_audit_batch', 'flush_audit_batch',
          'audit_money', 'audit_date', 'audit_count', 'audit_package_value', 'audit_quickbooks_invoice_value',
          'audit_change_order_value', 'audit_change_order_line_value', 'audit_job_value', 'audit_phase_value',
          'audit_lot_value', 'audit_activity_value', 'audit_schedule_value')
        or function_record.proname ~ '^(stage|describe)_.*_audit$')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', v_function);
  end loop;
end;
$$;

commit;
