-- Activity History, block 2A: the Builder Setup (29 Dec 2026).
--
-- Saving a setup adds a version and keeps the one before, so the history compares the two and
-- lists only what changed, with the words of the Builder Setup screen. The triggers sit on the
-- versions and run at commit, when the Draws and documents of the new version are all there.
-- If the history cannot be written, the setup is not saved.
begin;

-- 1. A version as a list of settings: what the history compares and shows.
create function private.billing_setup_settings(p_version_id bigint)
returns table (sort_order integer, label text, field text, value text)
language sql
stable
security definer
set search_path = ''
as $$
  select setting.sort_order, setting.label, setting.field, setting.value
  from valtrim.billing_setup_versions version
  cross join lateral (
    values
      (0, 'Setup', 'Active version', 'Version ' || version.version_number),
      (200, 'Billing dates', 'Frequency', case version.frequency::text
        when 'MONTHLY' then 'Monthly' when 'SEMIMONTHLY' then 'Twice a month' when 'WEEKLY' then 'Weekly'
        else version.frequency::text end),
      (201, 'Billing dates', 'Cutoff', case
        when version.cutoff_any_date then 'Any date'
        when version.frequency::text = 'MONTHLY' then 'Day ' || version.cutoff_day
        when version.frequency::text = 'SEMIMONTHLY' then 'Days ' || (
          select string_agg(day::text, ' and ' order by day) from unnest(version.cutoff_days) as day)
        when version.frequency::text = 'WEEKLY' then (array[
          'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'
        ])[version.cutoff_weekday + 1] end),
      (202, 'Billing dates', 'Payment terms', 'Net ' || version.payment_terms_days || ' days'),
      (300, 'Retention', 'Percentage', case when version.retention_enabled
        then trim_scale(version.retention_percentage::numeric) || '%' else 'Off' end),
      (301, 'Retention', 'Released', case when version.retention_enabled then
        case version.retention_release_scope when 'JOB' then 'Per Job' when 'BUILDING' then 'Per Building'
        else version.retention_release_scope end end),
      (310, 'OCIP / WRAP', 'Percentage', case when version.wrap_enabled
        then trim_scale(version.wrap_percentage::numeric) || '%' else 'Off' end),
      (400, 'Hardware', 'Price', case when version.separate_hardware_price
        then 'Separate price' else 'Included in the Plan price' end),
      (401, 'Hardware', 'Billed', case when version.separate_hardware_price then
        case version.hardware_billing_mode when 'BY_EVENT' then format('EXT %s%% · DM %s%% · HW %s%%',
          trim_scale(version.hardware_ext_percentage::numeric),
          trim_scale(version.hardware_dm_percentage::numeric),
          trim_scale(version.hardware_hw_percentage::numeric))
        else 'All at once' end end),
      (402, 'Hardware', 'Draw', 'Draw ' || version.hardware_billing_draw_number),
      (410, 'Utility building', 'Billed', case
        when not version.utility_building then 'Off'
        when version.utility_billing_mode = 'BY_EVENT' then format('EXT %s%% · DM %s%% · HW %s%%',
          trim_scale(version.utility_ext_percentage::numeric),
          trim_scale(version.utility_dm_percentage::numeric),
          trim_scale(version.utility_hw_percentage::numeric))
        else 'In one package' end),
      (420, 'Options', 'Billed in', coalesce('Draw ' || version.options_billing_draw_number, 'Not set')),
      (430, 'Invoice', 'Lines', case version.invoice_line_format::text
        when 'BUILDING_SCOPE' then 'One line per building and scope'
        when 'LOT_SCOPE' then 'One line per lot and scope'
        else version.invoice_line_format::text end),
      (431, 'Invoice', 'Single invoice', case version.single_invoice_scope
        when 'PHASE' then 'Per Phase' when 'BUILDING' then 'Per Building'
        else coalesce(version.single_invoice_scope, 'No') end),
      (440, 'Submission', 'Method', case version.submission_method
        when 'PORTAL' then 'Portal' when 'EMAIL' then 'Email' when 'MAIL' then 'Mail'
        when 'SUPPLY_PRO' then 'Supply Pro' when 'TEXTURA' then 'Textura'
        when 'KB_IE' then 'KB IE' when 'KB_LA' then 'KB LA'
        else version.submission_method end),
      (441, 'Submission', 'Destination', coalesce(version.submission_destination, version.portal_name)),
      (600, 'Required documents', 'Conditional Final Release', case version.final_release_scope
        when 'PHASE' then 'Per Phase' when 'BUILDING' then 'Per Building' when 'PROJECT' then 'Per Project'
        else version.final_release_scope end)
  ) setting(sort_order, label, field, value)
  where version.id = p_version_id and setting.value is not null

  union all

  select 100 + draw.draw_number * 4 + detail.position, 'Draw ' || draw.draw_number, detail.field, detail.value
  from valtrim.billing_draws draw
  cross join lateral (
    values
      (0, 'Percentage', trim_scale(draw.percentage::numeric) || '%'),
      (1, 'Event', draw.event_type::text),
      (2, 'Billed after the event', draw.lag_value || ' ' || case when draw.lag_value = 1
        then rtrim(lower(draw.lag_unit), 's') else lower(draw.lag_unit) end),
      (3, 'Name', draw.name)
  ) detail(position, field, value)
  where draw.setup_version_id = p_version_id and detail.value is not null

  union all

  select 500 + (row_number() over (order by document.display_order, document.id))::integer,
    'Required documents', document.label,
    case when document.is_required then 'Required' else 'Optional' end
  from valtrim.billing_required_documents document
  where document.setup_version_id = p_version_id
$$;

revoke all on function private.billing_setup_settings(bigint) from public, anon, authenticated;

-- 2. One event for each save, and one when a Builder is left without a setup.
create function private.audit_builder_setup_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_builder record;
  v_actor record;
  v_previous record;
  v_action text;
  v_summary text;
  v_changes jsonb;
  v_notes_changed boolean := false;
begin
  select builder.id, builder.code, builder.name, builder.is_active into v_builder
  from valtrim.builders builder where builder.id = new.builder_id;

  select app_user.id, app_user.name, app_user.email, app_user.role::text as role into v_actor
  from valtrim.app_users app_user where app_user.id = (select auth.uid());

  if new.status = 'ACTIVE' then
    select version.id, version.notes, version.updated_at into v_previous
    from valtrim.billing_setup_versions version
    where version.setup_id = new.setup_id
      and version.status = 'SUPERSEDED'
      and version.id <> new.id
    order by version.version_number desc
    limit 1;

    if v_previous.id is null then
      v_action := 'BUILDER_SETUP_CREATED';
      v_summary := 'The Builder Setup of %s (%s) was created.';
    elsif v_previous.updated_at = now() then
      v_action := 'BUILDER_SETUP_CHANGED';
      v_summary := 'The Builder Setup of %s (%s) was changed.';
    else
      -- The version before was replaced by nothing: the Builder had no setup until now.
      v_action := 'BUILDER_SETUP_REACTIVATED';
      v_summary := 'The Builder Setup of %s (%s) was set up again.';
    end if;

    select jsonb_agg(jsonb_build_object(
      'label', coalesce(after.label, before.label),
      'change', case when before.label is null then 'ADDED' when after.label is null then 'DELETED' else 'UPDATED' end,
      'field', coalesce(after.field, before.field),
      'before', before.value,
      'after', after.value
    ) order by coalesce(after.sort_order, before.sort_order), coalesce(after.field, before.field))
    into v_changes
    from private.billing_setup_settings(v_previous.id) before
    full join private.billing_setup_settings(new.id) after
      on after.label = before.label and after.field = before.field
    where before.value is distinct from after.value;

    v_notes_changed := v_previous.id is not null and v_previous.notes is distinct from new.notes;
  else
    -- A version replaced by another one is part of that save.
    if exists (
      select 1 from valtrim.billing_setup_versions version
      where version.setup_id = new.setup_id and version.status = 'ACTIVE'
    ) then
      return null;
    end if;

    v_action := 'BUILDER_SETUP_DEACTIVATED';
    v_summary := 'The Builder Setup of %s (%s) was deactivated.';
    v_changes := jsonb_build_array(jsonb_build_object(
      'label', 'Setup', 'change', 'DELETED', 'field', 'Active version',
      'before', 'Version ' || new.version_number, 'after', null
    ));
  end if;

  insert into valtrim.audit_events (
    module, action, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, metadata, changes
  )
  values (
    'BUILDER_SETUP', v_action,
    case when v_actor.id is null then 'SYSTEM' else 'USER' end,
    v_actor.id, coalesce(v_actor.name, 'System'), v_actor.email, v_actor.role,
    'BUILDER', v_builder.id::text, v_builder.name,
    format(v_summary, v_builder.name, v_builder.code),
    jsonb_strip_nulls(jsonb_build_object(
      'builderCode', v_builder.code,
      'isActive', v_builder.is_active,
      'versionId', new.id,
      'versionNumber', new.version_number,
      'notesChanged', case when v_notes_changed then true end
    )),
    coalesce(v_changes, '[]'::jsonb)
  );

  return null;
end;
$$;

revoke all on function private.audit_builder_setup_change() from public, anon, authenticated;

create constraint trigger billing_setup_versions_audit_insert
after insert on valtrim.billing_setup_versions
deferrable initially deferred
for each row when (new.status = 'ACTIVE')
execute function private.audit_builder_setup_change();

create constraint trigger billing_setup_versions_audit_status
after update of status on valtrim.billing_setup_versions
deferrable initially deferred
for each row when (old.status is distinct from new.status and new.status <> 'DRAFT')
execute function private.audit_builder_setup_change();

commit;
