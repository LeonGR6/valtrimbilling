-- Activity History, block 4, second part (29 Dec 2026): the Customer Service emails someone sends again, and what people
-- decide in Hyphen Orders and KB Orders. What the app reads by itself from Hyphen, KB Home and Outlook is not recorded.
--
-- As in 20270109110000, a history that fails is a warning in the log and never blocks what the person was saving.
begin;

create function private.audit_change(p_label text, p_before text, p_after text)
returns jsonb language sql immutable set search_path = ''
as $$
  select case when p_before is distinct from p_after
    then jsonb_build_array(jsonb_build_object('label', p_label, 'before', p_before, 'after', p_after)) else '[]'::jsonb end
$$;

create function private.audit_job_name(p_job_id bigint)
returns text language sql stable security definer set search_path = ''
as $$
  select 'Job ' || job.code || coalesce(' · ' || job.community, '') from valtrim.jobs job where job.id = p_job_id
$$;

-- 1. Customer Service: an email sent again by hand. It is marked with who did it, or it is a person's attempt at one that
-- had failed. The first email is already part of the event of the proposal or the visit.
create function private.audit_service_email_resent()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.metadata ? 'resentBy' or exists (
    select 1 from valtrim.service_communications earlier
    where earlier.request_id = new.request_id and earlier.id < new.id
      and earlier.metadata -> 'delivery' ->> 'kind' = new.metadata -> 'delivery' ->> 'kind'
      and earlier.metadata -> 'delivery' ->> 'targetId' = new.metadata -> 'delivery' ->> 'targetId'
  ) then
    perform private.add_activity(new.created_by, 'CUSTOMER_SERVICE', 'SERVICE_EMAIL_RESENT', 'SERVICE_REQUEST',
      new.request_id::text, request.folio,
      format('An email of %s was sent again%s.', request.folio, case when new.status = 'FAILED' then ', but it failed' else '' end),
      private.audit_change('Email', null, coalesce(new.metadata ->> 'subject', initcap(replace(new.communication_type::text, '_', ' '))))
        || private.audit_change('Sent to', null, new.recipient) || private.audit_change('Error', null, new.error_message),
      null, case when new.status = 'FAILED' then 'FAILED' else 'SUCCESS' end)
    from valtrim.service_requests request where request.id = new.request_id;
  end if;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger service_communications_activity_history
after insert on valtrim.service_communications
for each row when (new.created_by is not null and new.channel = 'EMAIL')
execute function private.audit_service_email_resent();

-- 2. Hyphen Orders.
create function private.audit_hyphen_message()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_name text := coalesce('Order ' || new.builder_order_number, 'Order ' || new.order_id::text, 'Message ' || new.id::text);
begin
  perform private.add_activity(new.reviewed_by, 'HYPHEN',
    case when old.reviewed_at is null and new.reviewed_at is not null then 'HYPHEN_MESSAGE_REVIEWED' else 'HYPHEN_MESSAGE_REVIEW_CHANGED' end,
    'HYPHEN_MESSAGE', new.id::text, v_name,
    case when old.reviewed_at is null and new.reviewed_at is not null then format('A message of Hyphen %s was reviewed.', v_name)
      when old.reviewed_at is not null and new.reviewed_at is null then format('A message of Hyphen %s is waiting for review again.', v_name)
      else format('The review note of Hyphen %s was changed.', v_name) end,
    private.audit_change('Reviewed', case when old.reviewed_at is null then 'No' else 'Yes' end, case when new.reviewed_at is null then 'No' else 'Yes' end)
      || private.audit_change('Note', old.review_note, new.review_note));
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger spconnect_messages_activity_history
after update on valtrim.spconnect_messages
for each row when ((old.reviewed_at is null) is distinct from (new.reviewed_at is null)
  or old.review_note is distinct from new.review_note)
execute function private.audit_hyphen_message();

create function private.audit_hyphen_community()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_before text := case when tg_op = 'UPDATE' then private.audit_job_name(old.job_id) end;
  v_after text := private.audit_job_name(new.job_id);
begin
  if new.updated_by is not null and v_before is distinct from v_after then
    perform private.add_activity(new.updated_by, 'HYPHEN', 'HYPHEN_COMMUNITY_LINKED', 'HYPHEN_COMMUNITY',
      new.account_number || '|' || new.subdivision, new.subdivision,
      case when v_after is null then format('Hyphen community %s no longer has a Job.', new.subdivision)
        else format('Hyphen community %s was linked to %s.', new.subdivision, v_after) end,
      private.audit_change('Job', v_before, v_after), new.job_id);
  end if;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger spconnect_subdivision_jobs_activity_history
after insert or update on valtrim.spconnect_subdivision_jobs
for each row execute function private.audit_hyphen_community();

create function private.audit_hyphen_account()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_before text := case when tg_op = 'UPDATE' then (select builder.name from valtrim.builders builder where builder.id = old.builder_id) end;
  v_after text := (select builder.name from valtrim.builders builder where builder.id = new.builder_id);
  v_name text := coalesce(new.hyphen_account_name, 'Account ' || new.account_number);
begin
  if new.updated_by is not null and v_before is distinct from v_after then
    perform private.add_activity(new.updated_by, 'HYPHEN', 'HYPHEN_ACCOUNT_LINKED', 'HYPHEN_ACCOUNT', new.account_number, v_name,
      case when v_after is null then format('Hyphen account %s no longer has a Builder.', v_name)
        else format('Hyphen account %s was linked to %s.', v_name, v_after) end,
      private.audit_change('Builder', v_before, v_after));
  end if;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger spconnect_builder_accounts_activity_history
after insert or update on valtrim.spconnect_builder_accounts
for each row execute function private.audit_hyphen_account();

-- What someone marks as seen, or sets aside. Several at once are one event.
create function private.audit_hyphen_seen()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_group record;
begin
  for v_group in
    select row.kind, row.acknowledged_by, count(*) as amount,
      string_agg(coalesce(case row.kind
        when 'DATE' then (
          select 'Job ' || job.code || ' · ' || to_char(split_part(row.key, '|', 2)::date, 'Mon FMDD, YYYY')
          from valtrim.production_schedules schedule
          join valtrim.production_activities activity on activity.id = schedule.activity_id
          join valtrim.jobs job on job.id = activity.job_id
          where schedule.id::text = split_part(row.key, '|', 1))
        when 'COMMUNITY' then split_part(row.key, '|', 2)
        else (
          select 'Order ' || coalesce(hyphen.po_number, hyphen.order_id::text)
          from valtrim.spconnect_orders hyphen where hyphen.order_id::text = split_part(row.key, '|', 1) limit 1)
      end, row.key), ', ' order by row.key) as names
    from (select * from changed_rows limit 200) row
    where row.acknowledged_by is not null
    group by row.kind, row.acknowledged_by
  loop
    perform private.add_activity(v_group.acknowledged_by, 'HYPHEN', 'HYPHEN_MARKED_AS_SEEN', 'HYPHEN_NOTICE', null,
      case v_group.kind when 'DATE' then 'Hyphen dates' when 'COMMUNITY' then 'Hyphen communities' else 'Hyphen order changes' end,
      case v_group.kind
        when 'DATE' then private.audit_count(v_group.amount, 'date', 'dates') || ' of Hyphen set aside: the Calendar keeps its own.'
        when 'COMMUNITY' then private.audit_count(v_group.amount, 'community', 'communities') || ' of Hyphen set aside: no Job for now.'
        when 'CALENDAR_CHANGE' then private.audit_count(v_group.amount, 'order', 'orders') || ' changed in Hyphen marked as seen in the Calendar.'
        else private.audit_count(v_group.amount, 'order', 'orders') || ' changed in Hyphen marked as seen in billing.' end,
      private.audit_change('Marked as seen', null, left(v_group.names, 2000)));
  end loop;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger spconnect_acknowledgements_activity_history_insert
after insert on valtrim.spconnect_acknowledgements referencing new table as changed_rows
for each statement execute function private.audit_hyphen_seen();
create trigger spconnect_acknowledgements_activity_history_update
after update on valtrim.spconnect_acknowledgements referencing new table as changed_rows
for each statement execute function private.audit_hyphen_seen();

create function private.audit_hyphen_dismissal()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.spconnect_extra_dismissals := case when tg_op = 'DELETE' then old else new end;
  v_added boolean := tg_op = 'INSERT';
  v_name text;
  v_job_id bigint;
begin
  select 'Order ' || coalesce(hyphen.po_number, hyphen.order_id::text), hyphen.job_id into v_name, v_job_id
  from valtrim.spconnect_orders hyphen where hyphen.environment = v_row.environment and hyphen.order_id = v_row.order_id;
  v_name := coalesce(v_name, 'Order ' || v_row.order_id::text);
  perform private.add_activity(case when v_added then new.dismissed_by end, 'HYPHEN',
    case when v_added then 'HYPHEN_ORDER_DISMISSED' else 'HYPHEN_ORDER_RESTORED' end, 'HYPHEN_ORDER', v_row.order_id::text, v_name,
    format('Hyphen %s %s the orders waiting for an Extra / CO.', v_name, case when v_added then 'was taken out of' else 'is back in' end),
    private.audit_change('Waiting for an Extra / CO', case when v_added then 'Yes' else 'No' end, case when v_added then 'No' else 'Yes' end),
    v_job_id);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger spconnect_extra_dismissals_activity_history
after insert or delete on valtrim.spconnect_extra_dismissals
for each row execute function private.audit_hyphen_dismissal();

-- 3. KB Orders. Orders reviewed together are one event.
create function private.audit_kb_orders_reviewed()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_group record;
begin
  for v_group in
    select after.reviewed_by, count(*) as amount, min(after.order_number) as first_number,
      string_agg(after.order_number, ', ' order by after.order_number) as numbers
    from new_rows after join old_rows before on before.order_number = after.order_number
    where after.reviewed_by is not null and after.reviewed_at is distinct from before.reviewed_at
    group by after.reviewed_by
  loop
    perform private.add_activity(v_group.reviewed_by, 'KB_ORDERS', 'KB_ORDERS_REVIEWED', 'KB_ORDER',
      case when v_group.amount = 1 then v_group.first_number end,
      case when v_group.amount = 1 then 'Order ' || v_group.first_number else private.audit_count(v_group.amount, 'order', 'orders') end,
      private.audit_count(v_group.amount, 'KB Home order', 'KB Home orders') || case when v_group.amount = 1 then ' was reviewed.' else ' were reviewed.' end,
      private.audit_change('Reviewed', null, left(v_group.numbers, 2000)));
  end loop;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_orders_activity_history
after update on valtrim.kb_portal_orders referencing old table as old_rows new table as new_rows
for each statement execute function private.audit_kb_orders_reviewed();

create function private.audit_kb_lot_check()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_row valtrim.kb_portal_lot_checks := case when tg_op = 'DELETE' then old else new end;
  v_name text;
  v_job_id bigint;
begin
  select community.name || ' · Lot ' || v_row.lot_key, community.job_id into v_name, v_job_id
  from valtrim.kb_portal_communities community
  where community.division = v_row.division and community.community_id = v_row.community_id;
  if tg_op = 'UPDATE' and new.difference is not distinct from old.difference and new.note is not distinct from old.note then
    return null; -- Saved again with nothing new.
  end if;
  perform private.add_activity(case when tg_op <> 'DELETE' then new.checked_by end, 'KB_ORDERS',
    case when tg_op = 'DELETE' then 'KB_LOT_UNCHECKED' else 'KB_LOT_CHECKED' end, 'KB_LOT',
    v_row.division || '|' || v_row.community_id || '|' || v_row.lot_key, coalesce(v_name, 'Lot ' || v_row.lot_key),
    format('%s %s.', coalesce(v_name, 'Lot ' || v_row.lot_key),
      case when tg_op = 'DELETE' then 'is no longer checked' else 'was checked against KB Home' end),
    private.audit_change('Difference', case when tg_op <> 'INSERT' then private.audit_money(old.difference) end,
        case when tg_op <> 'DELETE' then private.audit_money(new.difference) end)
      || private.audit_change('Note', case when tg_op <> 'INSERT' then old.note end, case when tg_op <> 'DELETE' then new.note end),
    v_job_id);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_lot_checks_activity_history
after insert or update or delete on valtrim.kb_portal_lot_checks
for each row execute function private.audit_kb_lot_check();

create function private.audit_kb_rule()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.add_activity(case when tg_op = 'INSERT' then new.created_by else new.stopped_by end, 'KB_ORDERS',
    case when tg_op = 'INSERT' then 'KB_RULE_ADDED' else 'KB_RULE_STOPPED' end, 'KB_RULE', new.id::text, new.instruction,
    case when tg_op = 'INSERT' then 'A rule of KB Orders was added.' else 'A rule of KB Orders was stopped.' end,
    private.audit_change('Rule', case when tg_op = 'UPDATE' then new.instruction end, case when tg_op = 'INSERT' then new.instruction end));
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_rules_activity_history_insert
after insert on valtrim.kb_portal_rules
for each row execute function private.audit_kb_rule();
create trigger kb_portal_rules_activity_history_update
after update on valtrim.kb_portal_rules
for each row when (old.stopped_at is null and new.stopped_at is not null)
execute function private.audit_kb_rule();

create function private.audit_kb_community()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_after text := private.audit_job_name(new.job_id);
begin
  perform private.add_activity(new.job_chosen_by, 'KB_ORDERS', 'KB_COMMUNITY_LINKED', 'KB_COMMUNITY',
    new.division || '|' || new.community_id, new.name,
    case when v_after is null then format('KB Home community %s no longer has a Job.', new.name)
      else format('KB Home community %s was linked to %s.', new.name, v_after) end,
    private.audit_change('Job', private.audit_job_name(old.job_id), v_after), new.job_id);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_communities_activity_history
after update on valtrim.kb_portal_communities
for each row when (new.job_chosen_by is not null and old.job_id is distinct from new.job_id)
execute function private.audit_kb_community();

create function private.audit_kb_layout()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.add_activity(new.approved_by, 'KB_ORDERS', 'KB_LAYOUT_APPROVED', 'KB_LAYOUT', new.id::text, 'List of KB Home',
    'How the app reads the list of KB Home was approved.',
    private.audit_change('Columns', case when tg_op = 'UPDATE' then array_to_string(old.columns, ', ') end, array_to_string(new.columns, ', ')));
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_layouts_activity_history
after insert or update on valtrim.kb_portal_layouts
for each row execute function private.audit_kb_layout();

create function private.audit_kb_settings()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_changes jsonb := private.audit_change('Automatic reads', case when old.scheduled_reads_enabled then 'On' else 'Off' end,
      case when new.scheduled_reads_enabled then 'On' else 'Off' end)
    || private.audit_change('Automatic PDFs', case when old.scheduled_files_enabled then 'On' else 'Off' end,
      case when new.scheduled_files_enabled then 'On' else 'Off' end)
    || private.audit_change('Emails', case when old.notices_enabled then 'On' else 'Off' end, case when new.notices_enabled then 'On' else 'Off' end)
    || private.audit_change('Email recipients', nullif(array_to_string(old.notice_recipients, ', '), ''),
      nullif(array_to_string(new.notice_recipients, ', '), ''));
begin
  if v_changes <> '[]'::jsonb then
    perform private.add_activity(new.updated_by, 'KB_ORDERS', 'KB_SETTINGS_CHANGED', 'KB_SETTINGS', null, 'KB Orders',
      'The settings of KB Orders were changed.', v_changes);
  end if;
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_settings_activity_history
after update on valtrim.kb_portal_settings
for each row execute function private.audit_kb_settings();

create function private.audit_kb_notice()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.add_activity(new.requested_by, 'KB_ORDERS', 'KB_NOTICE_EMAILED', 'KB_NOTICE', new.id::text,
    coalesce(nullif(btrim(new.subject), ''), 'KB Orders email'),
    case when new.kind = 'TEST' then 'A test of the KB Orders email ' else 'The KB Orders email ' end
      || case new.status when 'SENT' then 'was sent.' when 'FAILED' then 'could not be sent.' else 'may not have been sent.' end,
    private.audit_change('Sent to', null, array_to_string(new.recipients, ', ')) || private.audit_change('Error', null, new.error),
    null, case when new.status = 'SENT' then 'SUCCESS' else 'FAILED' end);
  return null;
exception when others then
  raise warning 'Activity History: % on % was not recorded: %', tg_op, tg_table_name, sqlerrm;
  return null;
end;
$$;

create trigger kb_portal_notices_activity_history
after update on valtrim.kb_portal_notices
for each row when (old.status = 'SENDING' and new.status in ('SENT', 'FAILED', 'UNCERTAIN'))
execute function private.audit_kb_notice();

revoke all on function
  private.audit_change(text, text, text), private.audit_job_name(bigint), private.audit_service_email_resent(),
  private.audit_hyphen_message(), private.audit_hyphen_community(), private.audit_hyphen_account(), private.audit_hyphen_seen(),
  private.audit_hyphen_dismissal(), private.audit_kb_orders_reviewed(), private.audit_kb_lot_check(), private.audit_kb_rule(),
  private.audit_kb_community(), private.audit_kb_layout(), private.audit_kb_settings(), private.audit_kb_notice()
  from public, anon, authenticated;

commit;
