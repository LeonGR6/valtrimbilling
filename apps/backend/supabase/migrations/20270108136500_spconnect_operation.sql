-- Hyphen orders for the daily operation: Calendar dates, changes and cancellations, and communities without a Job.
--
-- 1. spconnect_calendar_orders (Admin, Scheduling): the dates the builders ask for.
-- 2. spconnect_order_changes (Admin, Scheduling, Accounting, Draw & Invoice): orders the builder changed or cancelled,
--    with what they touch here: Calendar events and Packages.
-- 3. spconnect_communities_without_job + spconnect_community_link (Admin, Project Management).
-- 4. spconnect_acknowledge: "seen" or "keep ours", so nothing is told twice. A later date or change is told again.
-- Nothing here moves a date, a Package or a price. The Hyphen tables stay closed; nothing about the homeowner.

begin;

create table if not exists valtrim.spconnect_acknowledgements (
  kind text not null check (kind in ('DATE', 'CALENDAR_CHANGE', 'BILLING_CHANGE', 'COMMUNITY')),
  key text not null check (char_length(key) between 1 and 300),
  acknowledged_by uuid references valtrim.app_users (id) on delete set null,
  acknowledged_at timestamptz not null default now(),
  primary key (kind, key)
);

comment on table valtrim.spconnect_acknowledgements is
  'What a person already saw or decided about a Hyphen order. DATE: schedule|date. *_CHANGE: order|last message. COMMUNITY: account|subdivision. Only through functions.';

alter table valtrim.spconnect_acknowledgements enable row level security;
revoke all on valtrim.spconnect_acknowledgements from public, anon, authenticated;

create or replace function private.can_acknowledge_spconnect(p_kind text)
returns boolean
language sql
stable
set search_path = ''
as $$
  select case p_kind
    when 'DATE' then private.has_app_role('ADMIN', 'SCHEDULING')
    when 'CALENDAR_CHANGE' then private.has_app_role('ADMIN', 'SCHEDULING')
    when 'BILLING_CHANGE' then private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')
    when 'COMMUNITY' then private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')
    else false
  end;
$$;

revoke all on function private.can_acknowledge_spconnect(text) from public, anon;
grant execute on function private.can_acknowledge_spconnect(text) to authenticated;

create or replace function valtrim.spconnect_acknowledge(p_kind text, p_keys text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not coalesce(private.can_acknowledge_spconnect(p_kind), false) then
    raise exception 'You do not have permission to do this.' using errcode = '42501';
  end if;
  if coalesce(cardinality(p_keys), 0) not between 1 and 200 then
    raise exception 'Choose between 1 and 200.' using errcode = '23514';
  end if;

  insert into valtrim.spconnect_acknowledgements (kind, key, acknowledged_by)
  select p_kind, wanted.key, (select auth.uid())
  from (select distinct unnest(p_keys) as key) wanted
  on conflict (kind, key) do update
  set acknowledged_by = excluded.acknowledged_by, acknowledged_at = now();
end;
$$;

revoke all on function valtrim.spconnect_acknowledge(text, text[]) from public, anon;
grant execute on function valtrim.spconnect_acknowledge(text, text[]) to authenticated;

-- --- Dates ----------------------------------------------------------------------------------------------

create or replace function valtrim.spconnect_calendar_orders(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'SCHEDULING')) then
    raise exception 'Only Admins and Scheduling can compare the Calendar with Hyphen.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'orders', (
      select coalesce(jsonb_agg(jsonb_build_object(
        'order_id', o.order_id,
        'po_number', o.po_number,
        'order_type', o.order_type,
        'task_name', o.task_name,
        'lot_id', o.lot_id,
        'order_total', o.order_total,
        'start_date', o.start_date,
        'end_date', coalesce(o.end_date, o.start_date),
        'lines', (
          select coalesce(jsonb_agg(l.description order by l.sort_order, l.line_num), '[]'::jsonb)
          from valtrim.spconnect_order_lines l
          where l.environment = o.environment and l.order_id = o.order_id
        )
      ) order by o.order_id), '[]'::jsonb)
      from valtrim.spconnect_orders o
      where o.environment = p_environment
        and o.status = 'OPEN'
        and o.has_original
        and o.lot_id is not null
        and o.start_date is not null
        and coalesce(o.order_total, 0) <> 0
    ),
    'kept', (
      select coalesce(jsonb_agg(seen.key), '[]'::jsonb)
      from valtrim.spconnect_acknowledgements seen
      where seen.kind = 'DATE'
    )
  );
end;
$$;

revoke all on function valtrim.spconnect_calendar_orders(text) from public, anon;
grant execute on function valtrim.spconnect_calendar_orders(text) to authenticated;

-- --- Changes and cancellations ----------------------------------------------------------------------------

create or replace function valtrim.spconnect_order_changes(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'SCHEDULING', 'ACCOUNTING', 'DRAW_INVOICE')) then
    raise exception 'You do not have permission to read the changes of the Hyphen orders.' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'order_id', o.order_id,
      'last_message_id', o.last_message_id,
      'changed_at', o.last_message_at,
      'po_number', o.po_number,
      'status', o.status,
      'task_name', o.task_name,
      'order_total', o.order_total,
      'original_total', first_order.total,
      'job_id', o.job_id,
      'job_code', job.code,
      'community', job.community,
      'builder_id', job.builder_id,
      'lot_number', lot.lot_number,
      'phase_id', lot.phase_id,
      'events', (
        select coalesce(jsonb_agg(distinct jsonb_build_object('type', stage.stage_type, 'date', schedule.scheduled_date)), '[]'::jsonb)
        from valtrim.production_schedule_lots schedule_lot
        join valtrim.production_schedules schedule on schedule.id = schedule_lot.schedule_id and schedule.is_active
        join valtrim.production_stages stage on stage.id = schedule.stage_id
        join valtrim.production_activities activity on activity.id = stage.activity_id and activity.status = 'ACTIVE'
        where schedule_lot.lot_id = o.lot_id and schedule.variant in ('BASE', 'DIVISION')
      ),
      'packages', (
        select coalesce(jsonb_agg(distinct jsonb_build_object(
          'id', package.id, 'number', package.package_number, 'status', package.workflow_status,
          'event', draw.event_type, 'phase_id', billed.phase_id
        )), '[]'::jsonb)
        from valtrim.package_draws billed
        join valtrim.draw_packages package on package.id = billed.package_id and package.voided_at is null
        join valtrim.billing_draws draw on draw.id = billed.draw_id
        where billed.lot_id = o.lot_id
      ),
      'seen', (
        select coalesce(jsonb_agg(seen.kind), '[]'::jsonb)
        from valtrim.spconnect_acknowledgements seen
        where seen.kind in ('CALENDAR_CHANGE', 'BILLING_CHANGE')
          and seen.key = o.order_id::text || '|' || o.last_message_id::text
      )
    ) order by o.last_message_at desc, o.order_id), '[]'::jsonb)
    from valtrim.spconnect_orders o
    join valtrim.lots lot on lot.id = o.lot_id
    join valtrim.jobs job on job.id = o.job_id
    cross join lateral (
      select min(m.id) as message_id
      from valtrim.spconnect_messages m
      where m.environment = o.environment and m.order_id = o.order_id and m.kind = 'ORDER'
        and lower(coalesce(m.purpose, '')) <> 'cancellation'
    ) original
    cross join lateral (
      select sum(l.total) filter (where l.first_message_id = original.message_id) as total,
        count(*) filter (where l.first_message_id is distinct from original.message_id or l.changed) as later_lines
      from valtrim.spconnect_order_lines l
      where l.environment = o.environment and l.order_id = o.order_id
    ) first_order
    where o.environment = p_environment
      and o.has_original
      and (o.status = 'CANCELLED' or first_order.later_lines > 0)
  );
end;
$$;

revoke all on function valtrim.spconnect_order_changes(text) from public, anon;
grant execute on function valtrim.spconnect_order_changes(text) to authenticated;

-- --- Communities without a Job ------------------------------------------------------------------------------

create or replace function valtrim.spconnect_communities_without_job(p_environment text default 'PROD')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'Only Admins and Project Management can create Jobs from Hyphen.' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(to_jsonb(community) order by community.subdivision), '[]'::jsonb)
    from (
      select o.account_number, o.subdivision, account.builder_id, max(o.hyphen_builder_name) as hyphen_builder_name,
        count(*)::integer as order_count,
        count(distinct o.lot)::integer as lot_count,
        array_agg(distinct o.plan) filter (where o.plan is not null) as plans,
        min(o.start_date) as first_date
      from valtrim.spconnect_orders o
      left join valtrim.spconnect_builder_accounts account on account.account_number = o.account_number
      left join valtrim.spconnect_acknowledgements seen
        on seen.kind = 'COMMUNITY' and seen.key = o.account_number || '|' || o.subdivision
      where o.environment = p_environment
        and o.job_id is null
        and o.has_original
        and o.status <> 'CANCELLED'
        and o.account_number is not null
        and nullif(btrim(o.subdivision), '') is not null
        -- A warranty visit ($0) of an old community does not need a Job.
        and coalesce(o.order_total, 0) <> 0
        and (seen.key is null or o.first_message_at > seen.acknowledged_at)
      group by o.account_number, o.subdivision, account.builder_id
    ) community
  );
end;
$$;

revoke all on function valtrim.spconnect_communities_without_job(text) from public, anon;
grant execute on function valtrim.spconnect_communities_without_job(text) to authenticated;

-- Ties a community that has no Job to one, and its orders to the Lots. An Admin changes one already tied from
-- Hyphen Orders (spconnect_subdivision_job_set).
create or replace function valtrim.spconnect_community_link(p_account_number text, p_subdivision text, p_job_id bigint)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer := 0;
  r record;
begin
  if not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT')) then
    raise exception 'Only Admins and Project Management can tie a Hyphen community to a Job.' using errcode = '42501';
  end if;
  if not exists (
    select 1
    from valtrim.jobs job
    left join valtrim.spconnect_builder_accounts account on account.account_number = p_account_number
    where job.id = p_job_id and job.is_active
      and (account.builder_id is null or account.builder_id = job.builder_id)
  ) then
    raise exception 'Choose an active Job of the same builder.' using errcode = '23514';
  end if;

  update valtrim.spconnect_subdivision_jobs community
  set job_id = p_job_id, updated_by = (select auth.uid()), updated_at = now()
  where community.account_number = p_account_number and community.subdivision = p_subdivision
    and community.job_id is null;
  if not found then
    raise exception 'That Hyphen community already has a Job.' using errcode = '23505';
  end if;

  for r in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    where o.account_number = p_account_number and o.subdivision = p_subdivision
    order by o.last_message_at nulls first, o.order_id
  loop
    perform private.spconnect_link_order(r.environment, r.order_id);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function valtrim.spconnect_community_link(text, text, bigint) from public, anon;
grant execute on function valtrim.spconnect_community_link(text, text, bigint) to authenticated;

notify pgrst, 'reload schema';

commit;
