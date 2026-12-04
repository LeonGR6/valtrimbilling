-- An approved Extra / Change Order can go back to Draft, so it can be corrected and approved again.
--
-- Only an Admin does it (as approving), with a reason that stays in its history. It is refused while what
-- the approval started cannot simply be undone:
--   * an invoice Package (CP-) that is not voided holds it: that Package is voided first, as for cancelling;
--   * a Package made it for the Plan rules of another Extra / CO: that Package is what changes;
--   * Packages already charged Lots with its own Plan rules: those Packages are voided first.
-- What it does: the approval date and who approved are cleared (the history keeps both), its events of
-- its own on the Production Calendar are deleted (as when it is cancelled), and it leaves the list of
-- approved Extras / COs waiting for an event. Emails already sent are not called back.
--
-- valtrim.change_order_reopen_preview(id) tells the page, before asking, what stops it and what it changes.

-- 1. The move ---------------------------------------------------------------------------------------------

create or replace function private.change_order_transition_allowed(
  p_from valtrim.change_order_status,
  p_to valtrim.change_order_status
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select (p_from, p_to) in (
    ('DRAFT', 'PENDING'),
    ('DRAFT', 'APPROVED'),
    ('DRAFT', 'CANCELLED'),
    ('PENDING', 'DRAFT'),
    ('PENDING', 'APPROVED'),
    ('PENDING', 'CANCELLED'),
    ('APPROVED', 'DRAFT'),
    ('APPROVED', 'CANCELLED')
  );
$$;

-- 2. What stops it, as the sentences the person reads ------------------------------------------------------

create function private.change_order_reopen_blockers(p_change_order_id bigint)
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select array_remove(array[
    (select format('Invoice Package %s holds it: void that Package first.', package.package_number)
     from valtrim.draw_packages package
     where package.id = private.change_order_invoice_package(p_change_order_id)),
    (select format(
       'Package %s made it to charge the Plan rules of %s: change that Package instead.',
       coalesce(package.package_number, '#' || change_order.source_package_id::text),
       coalesce(parent.change_order_number, 'another Extra / CO'))
     from valtrim.change_orders change_order
     left join valtrim.draw_packages package on package.id = change_order.source_package_id
     left join valtrim.change_orders parent on parent.id = change_order.source_change_order_id
     where change_order.id = p_change_order_id
       and change_order.source_package_id is not null),
    (select format(
       'Packages already charged Lots with its Plan rules (%s): void those Packages first.',
       string_agg(distinct coalesce(child.change_order_number, '') || ' in Package '
         || coalesce(package.package_number, '#' || charge.package_id::text), ', '))
     from valtrim.change_order_plan_charges charge
     left join valtrim.change_orders child on child.id = charge.change_order_id
     left join valtrim.draw_packages package on package.id = charge.package_id
     where charge.source_change_order_id = p_change_order_id
       and charge.released_at is null
     having count(*) > 0)
  ], null);
$$;

revoke all on function private.change_order_reopen_blockers(bigint) from public, anon, authenticated;

-- 3. The guard of every change to a Change Order: the same refusals, whatever path the change takes -------

create or replace function private.guard_change_order_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_blockers text[];
begin
  if new.change_order_number is distinct from old.change_order_number then
    raise exception 'The number of a Change Order cannot change'
      using errcode = '23514';
  end if;

  if row(new.source_change_order_id, new.source_package_id)
     is distinct from row(old.source_change_order_id, old.source_package_id) then
    raise exception 'Where a Change Order came from cannot change'
      using errcode = '23514';
  end if;

  if new.status is distinct from old.status
     and not private.change_order_transition_allowed(old.status, new.status) then
    raise exception 'A % Change Order cannot become %', old.status, new.status
      using errcode = '23514';
  end if;

  if old.status in ('APPROVED', 'CANCELLED')
     and row(
       new.internal_number, new.title, new.builder_id, new.job_id, new.requested_by,
       new.request_date, new.needed_by_date, new.coverage
     ) is distinct from row(
       old.internal_number, old.title, old.builder_id, old.job_id, old.requested_by,
       old.request_date, old.needed_by_date, old.coverage
     ) then
    raise exception 'An approved or cancelled Change Order cannot be edited'
      using errcode = '23514';
  end if;

  -- A Change Order with an invoice Package that stands is cancelled only after that Package is voided.
  if new.status = 'CANCELLED' and old.status is distinct from 'CANCELLED'
     and private.change_order_invoice_package(new.id) is not null then
    raise exception 'Void the invoice Package % of this Change Order before cancelling it',
      (select package.package_number from valtrim.draw_packages package
       where package.id = private.change_order_invoice_package(new.id))
      using errcode = '23514';
  end if;

  -- An approved one goes back to Draft only when nothing the approval started stands in the way.
  if old.status = 'APPROVED' and new.status = 'DRAFT' then
    v_blockers := private.change_order_reopen_blockers(new.id);
    if cardinality(v_blockers) > 0 then
      raise exception '%', v_blockers[1] using errcode = '23514';
    end if;
  end if;

  -- A "Specific plan types" Change Order is approved with its Scope and Amount by Plan: they are what the
  -- Lots that come later are charged with.
  if new.status = 'APPROVED' and old.status is distinct from 'APPROVED'
     and new.source_change_order_id is null
     and coalesce(new.coverage->>'mode', 'lots') = 'plans'
     and not exists (
       select 1 from valtrim.change_order_plan_rules rule where rule.change_order_id = new.id
     ) then
    raise exception 'Write the Scope and Amount of each Plan before approving this Change Order'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

-- 4. Moving it: the reason is asked, and the approval is cleared ------------------------------------------

create or replace function private.set_change_order_status(
  p_change_order_id bigint,
  p_status valtrim.change_order_status,
  p_note text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := (select auth.uid());
  v_current valtrim.change_order_status;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_reopening boolean;
begin
  if v_actor_id is null
     or not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING')) then
    raise exception 'You do not have permission to change the status of a Change Order'
      using errcode = '42501';
  end if;
  if p_status is null then
    raise exception 'Select a status' using errcode = '23514';
  end if;

  select change_order.status
  into v_current
  from valtrim.change_orders change_order
  where change_order.id = p_change_order_id
  for update;
  if not found then
    raise exception 'The Change Order no longer exists' using errcode = 'P0002';
  end if;
  if p_status = v_current then
    raise exception 'The Change Order is already %', v_current using errcode = '23514';
  end if;
  if not private.change_order_transition_allowed(v_current, p_status) then
    raise exception 'A % Change Order cannot become %', v_current, p_status
      using errcode = '23514';
  end if;
  if (p_status = 'APPROVED' or v_current = 'APPROVED')
     and not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an Admin approves a Change Order, moves an approved one back to Draft or cancels it'
      using errcode = '42501';
  end if;

  v_reopening := v_current = 'APPROVED' and p_status = 'DRAFT';
  if p_status = 'CANCELLED' and v_note is null then
    raise exception 'Write the reason for cancelling' using errcode = '23514';
  end if;
  if v_reopening and v_note is null then
    raise exception 'Write the reason for moving it back to Draft' using errcode = '23514';
  end if;
  if char_length(v_note) > 500 then
    raise exception 'The reason must contain 500 characters or fewer' using errcode = '23514';
  end if;

  -- The reason of a move that is not a cancellation goes to the history through this setting.
  perform set_config('valtrim.change_order_status_note', case when v_reopening then v_note else '' end, true);

  update valtrim.change_orders
  set status = p_status,
      approved_at = case
        when p_status = 'APPROVED' then now()
        when v_reopening then null
        else approved_at
      end,
      approved_by = case
        when p_status = 'APPROVED' then v_actor_id
        when v_reopening then null
        else approved_by
      end,
      cancelled_at = case when p_status = 'CANCELLED' then now() else cancelled_at end,
      cancelled_by = case when p_status = 'CANCELLED' then v_actor_id else cancelled_by end,
      cancel_reason = case when p_status = 'CANCELLED' then v_note else cancel_reason end,
      updated_by = v_actor_id
  where id = p_change_order_id;

  perform set_config('valtrim.change_order_status_note', '', true);
end;
$$;

create or replace function private.record_change_order_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into valtrim.change_order_status_history (
      change_order_id, previous_status, new_status, changed_by
    ) values (new.id, null, new.status, (select auth.uid()));
  elsif new.status is distinct from old.status then
    insert into valtrim.change_order_status_history (
      change_order_id, previous_status, new_status, note, changed_by
    ) values (
      new.id, old.status, new.status,
      case
        when new.status = 'CANCELLED' then new.cancel_reason
        else nullif(current_setting('valtrim.change_order_status_note', true), '')
      end,
      (select auth.uid())
    );
  end if;
  return null;
end;
$$;

-- 5. Its own events leave the Calendar, as when it is cancelled --------------------------------------------

create trigger change_orders_drop_events_when_reopened
after update of status on valtrim.change_orders
for each row
when (old.status = 'APPROVED' and new.status = 'DRAFT')
execute function private.drop_cancelled_change_order_events();

-- 6. What the page shows before asking --------------------------------------------------------------------

create function private.change_order_reopen_preview(p_change_order_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_status valtrim.change_order_status;
  v_result jsonb;
begin
  if (select auth.uid()) is null or not (select private.has_app_role('ADMIN')) then
    raise exception 'Only an Admin moves an approved Change Order back to Draft' using errcode = '42501';
  end if;

  select change_order.status into v_status
  from valtrim.change_orders change_order
  where change_order.id = p_change_order_id;
  if not found then
    raise exception 'The Change Order no longer exists' using errcode = 'P0002';
  end if;

  select jsonb_build_object(
    'status', v_status,
    'blockers', to_jsonb(coalesce(private.change_order_reopen_blockers(p_change_order_id), '{}'::text[])),
    'approved_at', change_order.approved_at,
    'approved_by', approver.name,
    'line_count', (select count(*) from valtrim.change_order_lines line where line.change_order_id = change_order.id),
    'plan_rule_count', (select count(*) from valtrim.change_order_plan_rules rule where rule.change_order_id = change_order.id),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'scheduled_date', event.scheduled_date,
        'is_confirmed', event.is_confirmed,
        'lot_count', (select count(*) from valtrim.change_order_event_lots event_lot where event_lot.event_id = event.id)
      ) order by event.scheduled_date, event.id)
      from valtrim.change_order_events event
      where event.change_order_id = change_order.id
    ), '[]'::jsonb),
    'approval_emails', (select count(*) from valtrim.change_order_approval_emails sent where sent.change_order_id = change_order.id),
    'last_approval_email_at', (select max(sent.sent_at) from valtrim.change_order_approval_emails sent where sent.change_order_id = change_order.id),
    'event_emails', (select count(*) from valtrim.change_order_event_emails sent where sent.change_order_id = change_order.id),
    'last_event_email_at', (select max(sent.sent_at) from valtrim.change_order_event_emails sent where sent.change_order_id = change_order.id),
    'charged_with_events', (
      select count(*) from valtrim.change_order_lines line
      where line.change_order_id = change_order.id and line.billing_event is not null
    )
  )
  into v_result
  from valtrim.change_orders change_order
  left join valtrim.app_users approver on approver.id = change_order.approved_by
  where change_order.id = p_change_order_id;

  return v_result;
end;
$$;

revoke all on function private.change_order_reopen_preview(bigint) from public, anon, authenticated;

create function valtrim.change_order_reopen_preview(p_change_order_id bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select private.change_order_reopen_preview(p_change_order_id);
$$;

-- The wrapper runs as the caller: it needs the private function, which checks the role itself.
revoke all on function valtrim.change_order_reopen_preview(bigint) from public, anon;
grant execute on function private.change_order_reopen_preview(bigint) to authenticated;
grant execute on function valtrim.change_order_reopen_preview(bigint) to authenticated;

notify pgrst, 'reload schema';
