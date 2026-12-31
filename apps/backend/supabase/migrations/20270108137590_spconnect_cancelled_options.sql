-- Hyphen changes: tells which Options the builder cancelled, also on orders older than the connection.
--
-- A builder cancels an Option by sending its line again in negative: "+1 Option" and "-1 Option", same total. Until
-- now a change was only told when its original Order was here, so a change to an older order was kept but never told.
-- Only told: nothing here changes a Lot, a Package or a price.

begin;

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
      -- Null when the original Order never came: what it was worth is not known.
      'original_total', first_order.total,
      'job_id', o.job_id,
      'job_code', job.code,
      'community', job.community,
      'builder_id', job.builder_id,
      'lot_number', lot.lot_number,
      'phase_id', lot.phase_id,
      'cancelled_options', cancelled.options,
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
    -- The Options a later message took back whole: its lines add up to nothing, in quantity and in money.
    cross join lateral (
      select coalesce(jsonb_agg(jsonb_build_object(
        'description', gone.description,
        'code', gone.code,
        'on_lot', exists (
          select 1
          from valtrim.lot_options chosen
          join valtrim.plan_options option on option.id = chosen.option_id
          where chosen.lot_id = o.lot_id and upper(option.code) = upper(gone.code)
        ),
        'packages', (
          select coalesce(jsonb_agg(distinct jsonb_build_object(
            'id', package.id, 'number', package.package_number, 'status', package.workflow_status, 'phase_id', billed.phase_id
          )), '[]'::jsonb)
          from valtrim.package_options billed
          join valtrim.draw_packages package on package.id = billed.package_id and package.voided_at is null
          where billed.lot_id = o.lot_id and upper(billed.option_code) = upper(gone.code)
        )
      ) order by gone.first_line), '[]'::jsonb) as options
      from (
        select l.description, min(l.sort_order) as first_line,
          -- "CODE_CODE: name" (Trumark). Other builders write only the name.
          substring(l.description from '^([^_:[:space:]]+)_\1:') as code
        from valtrim.spconnect_order_lines l
        where l.environment = o.environment and l.order_id = o.order_id and l.description is not null
        group by l.sku, l.description
        having sum(l.quantity) = 0 and coalesce(sum(l.total), 0) = 0
          and bool_or(l.quantity < 0 and l.first_message_id is distinct from original.message_id)
      ) gone
    ) cancelled
    where o.environment = p_environment
      and (
        o.status = 'CANCELLED'
        or (o.has_original and first_order.later_lines > 0)
        -- Without the original Order every line looks new: only a change of the lines counts, not a new date or a note.
        or (not o.has_original and first_order.later_lines > 0 and (
          jsonb_array_length(cancelled.options) > 0
          or exists (
            select 1 from valtrim.spconnect_messages m
            where m.environment = o.environment and m.order_id = o.order_id and m.kind = 'CHANGE_ORDER'
              and m.payload #>> '{header,changeType}' ilike 'ChangeIn%'
          )
        ))
      )
  );
end;
$$;

revoke all on function valtrim.spconnect_order_changes(text) from public, anon;
grant execute on function valtrim.spconnect_order_changes(text) to authenticated;

commit;
