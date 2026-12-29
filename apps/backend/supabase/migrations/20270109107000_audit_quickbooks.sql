-- Activity History, block 2C: QuickBooks (29 Dec 2026).
--
-- The invoice of a Package (created, failed, voided, taken off, edited, paid), and the QuickBooks
-- setup: the connection, the Test / Production mode and the Customer of each Builder.
--
-- The QuickBooks functions write with the service account AFTER QuickBooks answered. If the history of
-- one of those changes fails, the change is saved anyway and the log gets a warning: losing it would show a
-- Package without the invoice it already has. What a signed-in person changes keeps the rule of
-- 20270109106000: without its history, it is not saved.
begin;

-- 1. The notes also keep the invoice, and a change without a signed-in person.
alter table private.audit_pending_packages
  alter column actor_id drop not null,
  add column invoice_before jsonb,
  add column invoice_after jsonb,
  add column invoice_cleared jsonb;

create or replace function private.note_package_audit(p_note private.audit_pending_packages)
returns void
language sql
security definer
set search_path = ''
as $$
  -- The first version of each value is the one from before the transaction.
  insert into private.audit_pending_packages as pending (
    package_id, actor_id, is_new, old_status, old_workflow_status, old_gross, old_net, correction_id, documents,
    invoice_before, invoice_after, invoice_cleared
  )
  values (
    p_note.package_id, p_note.actor_id, coalesce(p_note.is_new, false), p_note.old_status,
    p_note.old_workflow_status, p_note.old_gross, p_note.old_net, p_note.correction_id,
    coalesce(p_note.documents, '[]'::jsonb),
    p_note.invoice_before, p_note.invoice_after, p_note.invoice_cleared
  )
  on conflict (transaction_id, package_id) do update set
    old_status = coalesce(pending.old_status, excluded.old_status),
    old_workflow_status = coalesce(pending.old_workflow_status, excluded.old_workflow_status),
    old_gross = coalesce(pending.old_gross, excluded.old_gross),
    old_net = coalesce(pending.old_net, excluded.old_net),
    correction_id = coalesce(excluded.correction_id, pending.correction_id),
    documents = pending.documents || excluded.documents,
    invoice_before = coalesce(pending.invoice_before, excluded.invoice_before),
    invoice_after = coalesce(excluded.invoice_after, pending.invoice_after),
    invoice_cleared = coalesce(excluded.invoice_cleared, pending.invoice_cleared)
  -- The invoice is added up again for each Lot; only the first time has something to note.
  where excluded.correction_id is not null
    or excluded.documents <> '[]'::jsonb
    or excluded.invoice_after is not null
    or excluded.invoice_cleared is not null
    or (pending.old_workflow_status is null and excluded.old_workflow_status is not null)
    or (pending.old_net is null and excluded.old_net is not null)
$$;

create or replace function private.note_package_change()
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
  -- Null when the service account writes: the event finds who asked for it when it is written.
  v_note.actor_id := (select auth.uid());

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

  elsif tg_table_name = 'quickbooks_invoice_syncs' then
    v_note.package_id := new.package_id;
    v_note.invoice_before := to_jsonb(old) - 'payload';
    v_note.invoice_after := to_jsonb(new) - 'payload';

  elsif tg_table_name = 'quickbooks_invoice_sync_archive' then
    v_note.package_id := new.package_id;
    v_note.invoice_cleared := to_jsonb(new) - 'payload';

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
    -- The PDF of the QuickBooks invoice comes and goes with it, and the invoice has its own event.
    if v_note.actor_id is null
      and (case when tg_op = 'DELETE' then old.document_type else new.document_type end)::text = 'INVOICE' then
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

  if v_note.actor_id is not null then
    perform private.note_package_audit(v_note);
    return null;
  end if;

  begin
    perform private.note_package_audit(v_note);
  exception when others then
    raise warning 'Activity History could not note a change of Package %: %', v_note.package_id, sqlerrm;
  end;
  return null;
end;
$$;

create trigger quickbooks_invoice_syncs_audit
after update on valtrim.quickbooks_invoice_syncs
for each row when (
  -- An attempt that starts is not news; how it ends is.
  new.status <> 'CREATING'
  and (
    old.status is distinct from new.status
    or old.update_pending is distinct from new.update_pending
    or old.update_error is distinct from new.update_error
    or old.qbo_state is distinct from new.qbo_state
    or old.qbo_balance is distinct from new.qbo_balance
  )
)
execute function private.note_package_change();

create trigger quickbooks_invoice_sync_archive_audit
after insert on valtrim.quickbooks_invoice_sync_archive
for each row execute function private.note_package_change();

-- 2. The words of the Draw & Invoice screen.
create function private.invoice_payment_label(p_state text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_state
    when 'OPEN' then 'Open'
    when 'OVERDUE' then 'Overdue'
    when 'PARTIALLY_PAID' then 'Partially paid'
    when 'PAID' then 'Paid'
    when 'CLOSED' then 'Closed'
    when 'VOIDED' then 'Voided'
    when 'DELETED' then 'Deleted'
  end
$$;

revoke all on function private.invoice_payment_label(text) from public, anon, authenticated;

drop function private.add_package_audit_event(bigint, uuid, text, text, jsonb, jsonb);

create function private.add_package_audit_event(
  p_package_id bigint,
  p_actor_id uuid,
  p_action text,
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
    'PACKAGES', p_action, p_result,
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

revoke all on function private.add_package_audit_event(bigint, uuid, text, text, jsonb, jsonb, text)
  from public, anon, authenticated;

-- 3. One note becomes one event.
create function private.record_package_audit(v_note private.audit_pending_packages)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_package record;
  v_correction valtrim.draw_package_corrections;
  v_other_number text;
  v_action text;
  v_summary text;
  v_changes jsonb;
  v_invoice jsonb := coalesce(v_note.invoice_cleared, v_note.invoice_after);
  v_invoice_name text;
  v_actor_id uuid := v_note.actor_id;
begin
  select package.id, package.package_number, package.package_type, package.status::text as status,
    package.workflow_status::text as workflow_status, job.code as job_code,
    invoice.gross_amount, invoice.net_amount
  into v_package
  from valtrim.draw_packages package
  join valtrim.jobs job on job.id = package.job_id
  left join valtrim.invoices invoice on invoice.package_id = package.id
  where package.id = v_note.package_id;
  if not found then
    return;
  end if;

  if v_note.correction_id is not null then
    select correction.* into v_correction
    from valtrim.draw_package_corrections correction where correction.id = v_note.correction_id;

    select other.package_number into v_other_number
    from valtrim.draw_packages other
    where other.id = case when v_correction.package_id = v_note.package_id
      then v_correction.other_package_id else v_correction.package_id end;
  end if;

  -- What happened to its QuickBooks invoice, if anything did. The functions write with the service
  -- account, so the person is the one saved in the invoice; what QuickBooks answers later has none.
  if v_note.invoice_cleared is not null then
    v_action := 'INVOICE_CLEARED';
    v_actor_id := coalesce(v_actor_id, (v_invoice ->> 'archived_by')::uuid);
  elsif v_note.invoice_after ->> 'status' is distinct from v_note.invoice_before ->> 'status' then
    v_action := case v_invoice ->> 'status'
      when 'CREATED' then 'INVOICE_CREATED' when 'FAILED' then 'INVOICE_FAILED' else 'INVOICE_VOIDED' end;
    v_actor_id := coalesce(v_actor_id,
      (v_invoice ->> case when v_action = 'INVOICE_VOIDED' then 'voided_by' else 'created_by' end)::uuid);
  elsif v_correction.id is not null then
    v_actor_id := coalesce(v_actor_id, v_correction.changed_by);
    if v_correction.action = 'INVOICE_DIFFERENCE' then
      v_action := 'INVOICE_DIFFERENCE_CHANGED';
    end if;
  elsif v_invoice is null then
    null;
  elsif v_note.invoice_before -> 'update_pending' = 'true' and v_invoice -> 'update_pending' = 'false' then
    v_action := 'INVOICE_UPDATED';
  elsif v_invoice ->> 'update_error' is distinct from v_note.invoice_before ->> 'update_error' then
    -- Trying again only clears the last error.
    if v_invoice ->> 'update_error' is null then
      return;
    end if;
    v_action := 'INVOICE_UPDATE_FAILED';
  elsif v_invoice ->> 'qbo_state' = 'PAID' and v_note.invoice_before ->> 'qbo_state' is distinct from 'PAID' then
    v_action := 'INVOICE_PAID';
  elsif v_note.invoice_before ->> 'qbo_state' is null and v_invoice ->> 'qbo_state' = 'OPEN'
    and v_note.old_workflow_status is null then
    -- The first reading of a new invoice says nothing new.
    return;
  else
    v_action := 'INVOICE_STATE_CHANGED';
  end if;

  v_invoice_name := case when v_invoice ->> 'environment' = 'sandbox' then 'Test invoice ' else 'Invoice ' end
    || coalesce(v_invoice ->> 'qbo_doc_number', v_invoice ->> 'invoice_number', 'without a number');

  with items as (
    select 0 as section, field.position::bigint, 'QuickBooks invoice' as label, field.name as field,
      case when field.before = 'null' then 'ADDED' when field.after = 'null' then 'DELETED' else 'UPDATED' end as change,
      nullif(field.before, 'null') as before, nullif(field.after, 'null') as after
    from (
      select shown.position, shown.name, coalesce(shown.before, 'null') as before, coalesce(shown.after, 'null') as after
      from (
        values
          (1, 'Invoice number', 'INVOICE_CREATED', null::jsonb,
            coalesce(nullif(v_invoice -> 'qbo_doc_number', 'null'), v_invoice -> 'invoice_number')),
          (1, 'Invoice number', 'INVOICE_CLEARED',
            coalesce(nullif(v_invoice -> 'qbo_doc_number', 'null'), v_invoice -> 'invoice_number'), null),
          (2, 'Total', 'INVOICE_CREATED', null, v_invoice -> 'total_amount'),
          (2, 'Total', 'INVOICE_UPDATED', v_note.invoice_before -> 'total_amount', v_invoice -> 'total_amount'),
          (3, 'Additional line', 'INVOICE_CREATED', null, v_invoice -> 'difference_description'),
          (4, 'Additional line amount', 'INVOICE_CREATED', null, v_invoice -> 'difference_amount'),
          (3, 'Additional line', 'INVOICE_DIFFERENCE_CHANGED',
            v_correction.previous_details -> 'description', v_correction.next_details -> 'description'),
          (4, 'Additional line amount', 'INVOICE_DIFFERENCE_CHANGED',
            v_correction.previous_details -> 'amount', v_correction.next_details -> 'amount'),
          (5, 'Invoice status', 'INVOICE_VOIDED', to_jsonb('Created'::text), to_jsonb('Voided'::text)),
          (6, 'Error', 'INVOICE_FAILED', null, v_invoice -> 'error'),
          (6, 'Error', 'INVOICE_UPDATE_FAILED', null, v_invoice -> 'update_error')
      ) shown(position, name, action, before, after)
      where shown.action = v_action
      union all
      select state.position, state.name, coalesce(state.before, 'null'), coalesce(state.after, 'null')
      from (
        values
          (7, 'Payment status', to_jsonb(private.invoice_payment_label(v_note.invoice_before ->> 'qbo_state')),
            to_jsonb(private.invoice_payment_label(v_invoice ->> 'qbo_state'))),
          (8, 'Balance', v_note.invoice_before -> 'qbo_balance', v_invoice -> 'qbo_balance')
      ) state(position, name, before, after)
      where v_action in ('INVOICE_PAID', 'INVOICE_STATE_CHANGED')
    ) field
    where field.before <> field.after

    union all
    -- What it bills and its status.
    select 1, 1, 'Package', field.name,
      case when v_note.is_new then 'ADDED' else 'UPDATED' end, field.before, field.after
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

    -- The Options and Separate Hardware an edit of an invoiced Package took off or added.
    union all
    select 4, row_number() over (order by line.phase_code, line.lot_number, line.field, line.added),
      'Phase ' || line.phase_code || ' · Lot ' || line.lot_number, line.field,
      case when line.added then 'ADDED' else 'DELETED' end,
      case when not line.added then line.value end, case when line.added then line.value end
    from (
      select item.value ->> 'phase_code' as phase_code, item.value ->> 'lot_number' as lot_number, list.added,
        case when list.is_option then 'Option ' || (item.value ->> 'option_code')
          else 'Hardware at ' || (item.value ->> 'event_type') end as field,
        case when list.is_option then item.value -> 'option_price' else to_jsonb('Included'::text) end as value
      from (
        values
          ('released_options', true, false), ('added_options', true, true),
          ('removed_hardware', false, false), ('added_hardware', false, true)
      ) list(name, is_option, added)
      cross join lateral jsonb_array_elements(coalesce(v_correction.next_details -> list.name, '[]'::jsonb)) item(value)
      where v_correction.action = 'EDIT_INVOICED'
    ) line
  )
  select jsonb_agg(jsonb_build_object(
    'label', item.label, 'change', item.change, 'field', item.field, 'before', item.before, 'after', item.after
  ) order by item.section, item.position, item.field)
  into v_changes
  from items item;

  if v_changes is null and v_correction.id is null then
    return;
  end if;

  if v_action is not null then
    v_summary := case v_action
      when 'INVOICE_CREATED' then ' was created in QuickBooks for %s of Job %s.'
      when 'INVOICE_FAILED' then ' of %s of Job %s could not be created in QuickBooks.'
      when 'INVOICE_VOIDED' then ' of %s of Job %s was voided in QuickBooks.'
      when 'INVOICE_CLEARED' then ' was taken off %s of Job %s, so it can get a new one.'
      when 'INVOICE_DIFFERENCE_CHANGED' then ' of %s of Job %s had its additional line changed.'
      when 'INVOICE_UPDATED' then ' of %s of Job %s was updated in QuickBooks.'
      when 'INVOICE_UPDATE_FAILED' then ' of %s of Job %s could not be updated in QuickBooks.'
      when 'INVOICE_PAID' then ' of %s of Job %s was paid, according to QuickBooks.'
      else ' of %s of Job %s changed in QuickBooks: '
        || coalesce(private.invoice_payment_label(v_invoice ->> 'qbo_state'), 'no status') || '.'
    end;
    -- The number is text from QuickBooks: a percent sign in it is not a place of format().
    v_summary := replace(v_invoice_name, '%', '%%') || v_summary;
  elsif v_note.is_new then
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
    v_summary := case when v_correction.action = 'EDIT_INVOICED'
      then '%s of Job %s was edited after its invoice was created.' else '%s of Job %s was edited.' end;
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
    v_note.package_id, v_actor_id, v_action,
    format(v_summary, 'Package ' || v_package.package_number, v_package.job_code),
    jsonb_build_object(
      'packageType', v_package.package_type,
      'reason', coalesce(v_correction.reason, v_note.invoice_cleared ->> 'archive_reason'),
      'invoiceNumber', coalesce(v_invoice ->> 'qbo_doc_number', v_invoice ->> 'invoice_number'),
      'quickbooksCompany', case v_invoice ->> 'environment' when 'sandbox' then 'Test' when 'production' then 'Production' end,
      'notesChanged', case when v_correction.action in ('EDIT', 'EDIT_INVOICED')
        and v_correction.previous_details -> 'notes' is distinct from v_correction.next_details -> 'notes' then true end
    ),
    coalesce(v_changes, '[]'::jsonb),
    case when v_action in ('INVOICE_FAILED', 'INVOICE_UPDATE_FAILED') then 'FAILED' else 'SUCCESS' end
  );
end;
$$;

revoke all on function private.record_package_audit(private.audit_pending_packages) from public, anon, authenticated;

create or replace function private.write_package_audit_event()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note private.audit_pending_packages;
begin
  delete from private.audit_pending_packages pending
  where pending.transaction_id = new.transaction_id and pending.package_id = new.package_id
  returning pending.* into v_note;
  if not found then
    return null;
  end if;

  begin
    perform private.record_package_audit(v_note);
  exception when others then
    if v_note.actor_id is not null then
      raise;
    end if;
    raise warning 'Activity History could not record a change of Package %: %', v_note.package_id, sqlerrm;
  end;
  return null;
end;
$$;

-- 4. The QuickBooks setup.
create function private.audit_quickbooks_setup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Read as JSON because the three tables do not have the same columns.
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_environment text;
  v_actor_id uuid;
  v_action text;
  v_summary text;
  v_entity_type text := 'QUICKBOOKS_CONNECTION';
  v_entity_id text;
  v_entity_label text;
  v_metadata jsonb := '{}';
  v_label text;
  v_field text;
  v_before text;
  v_after text;
begin
  v_environment := coalesce(v_new, v_old) ->> 'environment';
  v_label := 'QuickBooks ' || case v_environment when 'sandbox' then 'Test' else 'Production' end;
  v_entity_id := v_environment;
  v_entity_label := v_label;

  if tg_table_name = 'quickbooks_connections' then
    v_actor_id := (v_new ->> 'connected_by')::uuid;
    v_action := 'QUICKBOOKS_CONNECTED';
    v_field := 'Company';
    if tg_op = 'UPDATE' then v_before := coalesce(v_old ->> 'company_name', v_old ->> 'realm_id'); end if;
    v_after := coalesce(v_new ->> 'company_name', v_new ->> 'realm_id');
    v_summary := v_label || ' was connected to ' || v_after || '.';
    v_metadata := jsonb_build_object('companyName', v_after);

  elsif tg_table_name = 'quickbooks_environment_log' then
    v_actor_id := (v_new ->> 'changed_by')::uuid;
    v_action := 'QUICKBOOKS_MODE_CHANGED';
    v_label := 'QuickBooks';
    v_field := 'New invoices go to';
    v_before := case (v_new ->> 'previous_environment') when 'sandbox' then 'Test' when 'production' then 'Production' end;
    v_after := case (v_new ->> 'environment') when 'sandbox' then 'Test' else 'Production' end;
    v_summary := 'New invoices now go to QuickBooks ' || v_after || '.';

  else
    v_field := 'Customer';
    if tg_op <> 'INSERT' then v_before := coalesce(v_old ->> 'display_name', v_old ->> 'customer_id'); end if;
    if tg_op <> 'DELETE' then
      v_after := coalesce(v_new ->> 'display_name', v_new ->> 'customer_id');
      v_actor_id := (v_new ->> 'created_by')::uuid;
    else
      -- Whoever unlinks it is named by unlink_builder_quickbooks_customer.
      v_actor_id := nullif(current_setting('valtrim.audit_actor', true), '')::uuid;
    end if;
    v_action := case when tg_op = 'DELETE' then 'QUICKBOOKS_CUSTOMER_UNLINKED' else 'QUICKBOOKS_CUSTOMER_LINKED' end;
    v_entity_type := 'BUILDER';
    v_entity_id := coalesce(v_new, v_old) ->> 'builder_id';
    select builder.name, jsonb_build_object('builderCode', builder.code)
    into v_entity_label, v_metadata
    from valtrim.builders builder where builder.id = v_entity_id::bigint;
    -- The Builder itself is being deleted.
    if not found then
      return null;
    end if;
    v_summary := case when tg_op = 'DELETE'
      then v_entity_label || ' is no longer linked to a ' || v_label || ' Customer.'
      else v_entity_label || ' was linked to the ' || v_label || ' Customer ' || v_after || '.' end;
  end if;

  insert into valtrim.audit_events (
    module, action, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata, changes
  )
  select 'QUICKBOOKS', v_action, case when actor.id is null then 'SYSTEM' else 'USER' end,
    actor.id, coalesce(actor.name, 'System'), actor.email, actor.role::text,
    v_entity_type, v_entity_id, left(v_entity_label, 200), v_summary,
    v_metadata || jsonb_build_object(
      'quickbooksCompany', case v_environment when 'sandbox' then 'Test' else 'Production' end),
    case when v_before is not distinct from v_after then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
      'label', v_label,
      'change', case when v_before is null then 'ADDED' when v_after is null then 'DELETED' else 'UPDATED' end,
      'field', v_field, 'before', v_before, 'after', v_after
    )) end
  from (select coalesce((select auth.uid()), v_actor_id) as id) person
  left join valtrim.app_users actor on actor.id = person.id;
  return null;
exception when others then
  if (select auth.uid()) is not null then
    raise;
  end if;
  raise warning 'Activity History could not record a change of the QuickBooks setup: %', sqlerrm;
  return null;
end;
$$;

revoke all on function private.audit_quickbooks_setup() from public, anon, authenticated;

-- Only a new sign-in: the token and its lease change by themselves all the time.
create trigger quickbooks_connections_audit_insert
after insert on valtrim.quickbooks_connections
for each row execute function private.audit_quickbooks_setup();

create trigger quickbooks_connections_audit_update
after update on valtrim.quickbooks_connections
for each row when (old.connected_at is distinct from new.connected_at)
execute function private.audit_quickbooks_setup();

create trigger quickbooks_environment_log_audit
after insert on valtrim.quickbooks_environment_log
for each row execute function private.audit_quickbooks_setup();

create trigger builder_quickbooks_customers_audit
after insert or delete on valtrim.builder_quickbooks_customers
for each row execute function private.audit_quickbooks_setup();

create trigger builder_quickbooks_customers_audit_update
after update on valtrim.builder_quickbooks_customers
for each row when (old.customer_id is distinct from new.customer_id)
execute function private.audit_quickbooks_setup();

-- A deleted link has no column for who deleted it.
create function valtrim.unlink_builder_quickbooks_customer(p_actor_id uuid, p_builder_id bigint, p_environment text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config('valtrim.audit_actor', coalesce(p_actor_id::text, ''), true);
  delete from valtrim.builder_quickbooks_customers customer
  where customer.builder_id = p_builder_id and customer.environment = p_environment;
  return found;
end;
$$;

revoke all on function valtrim.unlink_builder_quickbooks_customer(uuid, bigint, text) from public, anon, authenticated;
grant execute on function valtrim.unlink_builder_quickbooks_customer(uuid, bigint, text) to service_role;

comment on function valtrim.unlink_builder_quickbooks_customer(uuid, bigint, text) is
  'Unlinks a Builder from its QuickBooks Customer and names who did it in Activity History. Service role only.';

commit;
