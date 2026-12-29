-- Activity History, block 2B: the Packages of Draw & Invoice (29 Dec 2026).
--
-- One event for each Package a person changes in one action: it was created, corrected, cancelled,
-- moved to another status, or a document was saved or removed. The triggers note how the Package was
-- before; when the transaction commits, the note becomes one event with everything that changed.
-- If the history cannot be written, the change is not saved.
--
-- What the QuickBooks functions do (they have no signed-in person) is NOT recorded here: it is
-- block 2C, because an invoice that already exists in QuickBooks cannot be undone.
begin;

-- 1. Notes of the open transaction. Always empty outside of one.
create table private.audit_pending_packages (
  transaction_id xid8 not null default pg_current_xact_id(),
  package_id bigint not null,
  actor_id uuid not null,
  is_new boolean not null default false,
  old_status text,
  old_workflow_status text,
  old_gross numeric(14,2),
  old_net numeric(14,2),
  correction_id bigint,
  documents jsonb not null default '[]'::jsonb,
  primary key (transaction_id, package_id)
);

alter table private.audit_pending_packages enable row level security;
revoke all on private.audit_pending_packages from public, anon, authenticated;

comment on table private.audit_pending_packages is
  'How each Package was before the open transaction, until it becomes one audit event.';

create function private.note_package_audit(p_note private.audit_pending_packages)
returns void
language sql
security definer
set search_path = ''
as $$
  -- The first version of each value is the one from before the transaction.
  insert into private.audit_pending_packages as pending (
    package_id, actor_id, is_new, old_status, old_workflow_status, old_gross, old_net, correction_id, documents
  )
  values (
    p_note.package_id, p_note.actor_id, coalesce(p_note.is_new, false), p_note.old_status,
    p_note.old_workflow_status, p_note.old_gross, p_note.old_net, p_note.correction_id,
    coalesce(p_note.documents, '[]'::jsonb)
  )
  on conflict (transaction_id, package_id) do update set
    old_status = coalesce(pending.old_status, excluded.old_status),
    old_workflow_status = coalesce(pending.old_workflow_status, excluded.old_workflow_status),
    old_gross = coalesce(pending.old_gross, excluded.old_gross),
    old_net = coalesce(pending.old_net, excluded.old_net),
    correction_id = coalesce(excluded.correction_id, pending.correction_id),
    documents = pending.documents || excluded.documents
  -- The invoice is added up again for each Lot; only the first time has something to note.
  where excluded.correction_id is not null
    or excluded.documents <> '[]'::jsonb
    or (pending.old_workflow_status is null and excluded.old_workflow_status is not null)
    or (pending.old_net is null and excluded.old_net is not null)
$$;

revoke all on function private.note_package_audit(private.audit_pending_packages) from public, anon, authenticated;

create function private.note_package_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note private.audit_pending_packages;
  v_old_file bigint;
  v_new_file bigint;
begin
  v_note.actor_id := (select auth.uid());
  if v_note.actor_id is null then
    return null;
  end if;

  if tg_table_name = 'draw_packages' then
    v_note.package_id := new.id;
    if tg_op = 'INSERT' then
      v_note.is_new := true;
    else
      v_note.old_status := old.status::text;
      v_note.old_workflow_status := old.workflow_status::text;
    end if;

  elsif tg_table_name = 'invoices' then
    v_note.package_id := new.package_id;
    v_note.old_gross := old.gross_amount;
    v_note.old_net := old.net_amount;

  elsif tg_table_name = 'draw_package_corrections' then
    v_note.correction_id := new.id;
    -- Moving Lots changes two Packages: each one gets its event.
    if new.other_package_id is not null then
      v_note.package_id := new.other_package_id;
      perform private.note_package_audit(v_note);
    end if;
    v_note.package_id := new.package_id;

  else
    if tg_op <> 'INSERT' then v_old_file := old.file_id; end if;
    if tg_op <> 'DELETE' then v_new_file := new.file_id; end if;
    if v_old_file is not distinct from v_new_file then
      return null;
    end if;
    v_note.package_id := case when tg_op = 'DELETE' then old.package_id else new.package_id end;
    v_note.documents := jsonb_build_array(jsonb_build_object(
      'label', case when tg_op = 'DELETE' then old.label else new.label end,
      'field', initcap(replace(
        case when tg_op = 'DELETE' then old.document_type::text else new.document_type::text end, '_', ' ')),
      'change', case when v_old_file is null then 'ADDED' when v_new_file is null then 'DELETED' else 'UPDATED' end,
      'before', case when v_old_file is not null then 'Saved before' end,
      'after', (select file.original_filename from valtrim.stored_files file where file.id = v_new_file)
    ));
  end if;

  perform private.note_package_audit(v_note);
  return null;
end;
$$;

revoke all on function private.note_package_change() from public, anon, authenticated;

create trigger draw_packages_audit_insert
after insert on valtrim.draw_packages
for each row execute function private.note_package_change();

create trigger draw_packages_audit_update
after update of status, workflow_status on valtrim.draw_packages
for each row when (old.status is distinct from new.status or old.workflow_status is distinct from new.workflow_status)
execute function private.note_package_change();

create trigger invoices_audit
after update on valtrim.invoices
for each row when (old.gross_amount is distinct from new.gross_amount or old.net_amount is distinct from new.net_amount)
execute function private.note_package_change();

create trigger draw_package_corrections_audit
after insert on valtrim.draw_package_corrections
for each row execute function private.note_package_change();

create trigger package_documents_audit
after insert or update or delete on valtrim.package_documents
for each row execute function private.note_package_change();

-- 2. The words of the Draw & Invoice screen.
create function private.package_status_label(p_status text, p_workflow_status text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when p_status = 'VOIDED' then 'Cancelled'
    when p_workflow_status = 'AWAITING_PAYMENT' then 'Awaiting payment'
    when p_workflow_status = 'PAID_CLOSED' then 'Paid / Closed'
    else 'Draft'
  end
$$;

revoke all on function private.package_status_label(text, text) from public, anon, authenticated;

create function private.add_package_audit_event(
  p_package_id bigint,
  p_actor_id uuid,
  p_action text,
  p_summary text,
  p_metadata jsonb,
  p_changes jsonb
)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into valtrim.audit_events (
    module, action, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata, changes
  )
  select
    'PACKAGES', p_action,
    case when actor.id is null then 'SYSTEM' else 'USER' end,
    actor.id, coalesce(actor.name, 'System'), actor.email, actor.role::text,
    'PACKAGE', package.id::text, package.package_number, p_summary,
    jsonb_strip_nulls(p_metadata) || jsonb_build_object(
      'packageNumber', package.package_number,
      'jobCode', job.code,
      'community', job.community,
      'builderName', builder.name
    ),
    p_changes
  from valtrim.draw_packages package
  join valtrim.jobs job on job.id = package.job_id
  join valtrim.builders builder on builder.id = package.builder_id
  left join valtrim.app_users actor on actor.id = p_actor_id
  where package.id = p_package_id
$$;

revoke all on function private.add_package_audit_event(bigint, uuid, text, text, jsonb, jsonb)
  from public, anon, authenticated;

-- 3. At commit, each note writes the event of its Package.
create function private.write_package_audit_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note private.audit_pending_packages;
  v_package record;
  v_correction valtrim.draw_package_corrections;
  v_other_number text;
  v_action text;
  v_summary text;
  v_changes jsonb;
begin
  delete from private.audit_pending_packages pending
  where pending.transaction_id = new.transaction_id and pending.package_id = new.package_id
  returning pending.* into v_note;
  if not found then
    return null;
  end if;

  select package.id, package.package_number, package.package_type, package.status::text as status,
    package.workflow_status::text as workflow_status, job.code as job_code,
    invoice.gross_amount, invoice.net_amount
  into v_package
  from valtrim.draw_packages package
  join valtrim.jobs job on job.id = package.job_id
  left join valtrim.invoices invoice on invoice.package_id = package.id
  where package.id = v_note.package_id;
  if not found then
    return null;
  end if;

  if v_note.correction_id is not null then
    select correction.* into v_correction
    from valtrim.draw_package_corrections correction where correction.id = v_note.correction_id;

    select other.package_number into v_other_number
    from valtrim.draw_packages other
    where other.id = case when v_correction.package_id = v_note.package_id
      then v_correction.other_package_id else v_correction.package_id end;
  end if;

  with items as (
    -- What it bills and its status.
    select 1 as section, 1::bigint as position, 'Package' as label, field.name as field,
      case when v_note.is_new then 'ADDED' else 'UPDATED' end as change, field.before, field.after
    from (
      values
        ('Gross amount', case when not v_note.is_new then to_jsonb(coalesce(v_note.old_gross, v_package.gross_amount)) end,
          to_jsonb(v_package.gross_amount)),
        ('Net amount', case when not v_note.is_new then to_jsonb(coalesce(v_note.old_net, v_package.net_amount)) end,
          to_jsonb(v_package.net_amount)),
        ('Status', case when not v_note.is_new then to_jsonb(private.package_status_label(
            coalesce(v_note.old_status, v_package.status), coalesce(v_note.old_workflow_status, v_package.workflow_status))) end,
          to_jsonb(private.package_status_label(v_package.status, v_package.workflow_status)))
    ) field(name, before, after)
    where field.before is distinct from field.after

    union all
    select 2, row_number() over (), document.value ->> 'label', document.value ->> 'field',
      document.value ->> 'change', document.value -> 'before', document.value -> 'after'
    from jsonb_array_elements(v_note.documents) document

    -- What a new Package bills.
    union all
    select 3, row_number() over (order by line.phase_code, line.draw_number, line.lot_number, line.kind),
      'Phase ' || line.phase_code || ' · Lot ' || line.lot_number, line.field, 'ADDED', null, to_jsonb(line.net)
    from (
      select 1 as kind, draw.phase_code::text, draw.lot_number::text, draw.draw_number,
        'Draw ' || draw.draw_number as field, draw.net_amount::numeric(14,2) as net
      from valtrim.package_draws draw where draw.package_id = v_note.package_id
      union all
      select 2, hardware.phase_code, hardware.lot_number, null,
        'Hardware at ' || hardware.hardware_event_type, hardware.net_amount
      from valtrim.package_hardware_lines hardware where hardware.package_id = v_note.package_id
      union all
      select 3, utility.phase_code, utility.lot_number, null,
        'Utility Building at ' || utility.utility_event_type, utility.net_amount
      from valtrim.package_utility_lines utility where utility.package_id = v_note.package_id
      union all
      select 4, option.phase_code, option.lot_number, null, 'Option ' || option.option_code,
        option.option_price * option.quantity - option.retention_amount - option.wrap_amount
      from valtrim.package_options option
      where option.package_id = v_note.package_id and option.draw_id is null
      union all
      select 5, difference.phase_code, difference.lot_number, difference.draw_number,
        'Price difference of ' || difference.source_package_number, difference.net
      from valtrim.price_adjustment_lines difference where difference.package_id = v_note.package_id
    ) line
    where v_note.is_new

    -- The Lots a correction added, removed or moved.
    union all
    select 3, row_number() over (order by phase.code, cell.draw_number, lot.lot_number),
      'Phase ' || coalesce(phase.code, '?') || ' · Lot ' || coalesce(lot.lot_number, '?'),
      'Draw ' || cell.draw_number,
      case when v_correction.action = 'TRANSFER' then 'UPDATED' when cell.added then 'ADDED' else 'DELETED' end,
      case
        when v_correction.action = 'TRANSFER' then to_jsonb(source.package_number)
        when not cell.added then to_jsonb('Included'::text)
      end,
      case
        when v_correction.action = 'TRANSFER' then to_jsonb(target.package_number)
        when cell.added then to_jsonb(draw.net_amount)
      end
    from (
      select true as added, added.lot_id, added.draw_number
      from jsonb_to_recordset(v_correction.added_cells) added(lot_id bigint, draw_number smallint)
      union all
      select false, removed.lot_id, removed.draw_number
      from jsonb_to_recordset(v_correction.removed_cells) removed(lot_id bigint, draw_number smallint)
      -- A move keeps the same cells in both lists.
      where v_correction.action <> 'TRANSFER'
    ) cell
    left join valtrim.lots lot on lot.id = cell.lot_id
    left join valtrim.phases phase on phase.id = lot.phase_id
    left join valtrim.package_draws draw
      on draw.package_id = v_note.package_id and draw.lot_id = cell.lot_id and draw.draw_number = cell.draw_number
    left join valtrim.draw_packages source on source.id = v_correction.other_package_id
    left join valtrim.draw_packages target on target.id = v_correction.package_id
  )
  select jsonb_agg(jsonb_build_object(
    'label', item.label, 'change', item.change, 'field', item.field, 'before', item.before, 'after', item.after
  ) order by item.section, item.position, item.field)
  into v_changes
  from items item;

  if v_changes is null and v_correction.id is null then
    return null;
  end if;

  if v_note.is_new then
    v_action := 'PACKAGE_CREATED';
    v_summary := '%s was created for Job %s.';
  elsif v_package.status = 'VOIDED' and v_correction.action = 'TRANSFER' then
    v_action := 'PACKAGE_CANCELLED';
    v_summary := '%s of Job %s was cancelled, because all its Lots were moved to ' || v_other_number || '.';
  elsif v_package.status = 'VOIDED' and v_note.old_status is distinct from 'VOIDED' then
    v_action := 'PACKAGE_CANCELLED';
    v_summary := '%s of Job %s was cancelled.';
  elsif v_correction.action = 'TRANSFER' then
    v_action := 'PACKAGE_LOTS_MOVED';
    v_summary := case when v_correction.package_id = v_note.package_id
      then 'Lots were moved to %s of Job %s from ' else 'Lots were moved from %s of Job %s to ' end
      || v_other_number || '.';
  elsif v_correction.action = 'RECALCULATE' then
    v_action := 'PACKAGE_PRICES_UPDATED';
    v_summary := '%s of Job %s was calculated again with the current prices.';
  elsif v_correction.id is not null then
    v_action := 'PACKAGE_EDITED';
    v_summary := '%s of Job %s was edited.';
  elsif jsonb_array_length(v_note.documents) > 0 then
    v_action := case v_note.documents -> 0 ->> 'change'
      when 'ADDED' then 'PACKAGE_DOCUMENT_SAVED'
      when 'DELETED' then 'PACKAGE_DOCUMENT_REMOVED'
      else 'PACKAGE_DOCUMENT_REPLACED'
    end;
    v_summary := 'A document of %s of Job %s was ' || case v_note.documents -> 0 ->> 'change'
      when 'ADDED' then 'saved.' when 'DELETED' then 'removed.' else 'replaced.' end;
  elsif v_note.old_workflow_status is not null then
    v_action := 'PACKAGE_STATUS_CHANGED';
    v_summary := '%s of Job %s changed to ' || private.package_status_label(v_package.status, v_package.workflow_status) || '.';
  else
    v_action := 'PACKAGE_AMOUNT_CHANGED';
    v_summary := 'The amount of %s of Job %s changed.';
  end if;

  perform private.add_package_audit_event(
    v_note.package_id, v_note.actor_id, v_action,
    format(v_summary, 'Package ' || v_package.package_number, v_package.job_code),
    jsonb_build_object(
      'packageType', v_package.package_type,
      'reason', v_correction.reason,
      'notesChanged', case when v_correction.action = 'EDIT'
        and v_correction.previous_details -> 'notes' is distinct from v_correction.next_details -> 'notes' then true end
    ),
    coalesce(v_changes, '[]'::jsonb)
  );
  return null;
end;
$$;

revoke all on function private.write_package_audit_event() from public, anon, authenticated;

create constraint trigger write_package_audit_event
after insert on private.audit_pending_packages
deferrable initially deferred
for each row execute function private.write_package_audit_event();

-- 4. A Package that was emailed. The function records it once the email is out, so here a history
-- that fails is only a warning in the log: losing the record of the sending would let someone send
-- it twice. The person is the one the function names, because it writes with the service account.
create function private.audit_package_submission()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.add_package_audit_event(
    new.package_id, new.sent_by, 'PACKAGE_EMAILED',
    (select format('Package %s of Job %s was emailed.', package.package_number, job.code)
      from valtrim.draw_packages package join valtrim.jobs job on job.id = package.job_id
      where package.id = new.package_id),
    '{}'::jsonb,
    jsonb_build_array(
      jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Sent to', 'before', null, 'after', new.destination),
      jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Subject', 'before', null, 'after', new.subject),
      jsonb_build_object('label', 'Email', 'change', 'ADDED', 'field', 'Attachment', 'before', null, 'after', new.file_name)
    )
  );
  return null;
exception when others then
  raise warning 'Activity History could not record the email of Package %: %', new.package_id, sqlerrm;
  return null;
end;
$$;

revoke all on function private.audit_package_submission() from public, anon, authenticated;

create trigger package_submissions_audit
after insert on valtrim.package_submissions
for each row execute function private.audit_package_submission();

commit;
