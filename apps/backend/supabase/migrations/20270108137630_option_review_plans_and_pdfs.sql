-- The page Options for Scheduling, second part: to add to a Plan the Option a builder sent and the Plan lacks, and to open
-- the PDF of the KB Home orders that carry Options. Editing Plans and their prices stays with Admins and Project Management
-- (the policies of plan_options and valtrim.set_option_price are not changed), and only Admins ask KB Home for a PDF.

begin;

set local lock_timeout = '5s';

-- Adds an Option with its price, both or none. It never changes one that is there. Answers its id.
create function valtrim.add_reviewed_plan_option(p_plan_id bigint, p_code text, p_name text, p_price numeric)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_name text := coalesce(nullif(btrim(coalesce(p_name, '')), ''), upper(btrim(coalesce(p_code, ''))));
  v_plan text;
  v_id bigint;
begin
  if not (select private.has_app_role('ADMIN', 'PROJECT_MANAGEMENT', 'SCHEDULING')) then
    raise exception 'You do not have permission to add Options to a Plan.' using errcode = '42501';
  end if;
  if length(v_code) not between 1 and 40 or length(v_name) > 300 then
    raise exception 'The Option needs a code of 40 characters at most and a name of 300 at most.' using errcode = '23514';
  end if;
  if p_price is null or p_price <> round(p_price, 2) or abs(p_price) > 999999999999.99 then
    raise exception 'Enter a valid Option price with up to two decimal places.' using errcode = '23514';
  end if;

  -- The Plan waits for its turn, so two people cannot add the same Option at once.
  select plan.code into v_plan
  from valtrim.plans plan join valtrim.jobs job on job.id = plan.job_id
  where plan.id = p_plan_id and plan.is_active and job.is_active
  for update of plan;
  if not found then
    raise exception 'Select an active Plan from an active Job.' using errcode = '23503';
  end if;
  if exists (select 1 from valtrim.plan_options option where option.plan_id = p_plan_id and option.is_active and upper(btrim(option.code)) = v_code) then
    raise exception 'Plan % already has %. Refresh the page.', v_plan, v_code using errcode = '23505';
  end if;

  insert into valtrim.plan_options (plan_id, code, name, description) values (p_plan_id, v_code, v_name, v_name) returning id into v_id;
  insert into valtrim.option_prices (option_id, price, is_not_applicable, effective_from, created_by)
  values (v_id, p_price, false, current_date, (select auth.uid()));
  return v_id;
end;
$$;

-- Whether the order is one of those the page Options shows: its PDF was read and it carries the Options of a Lot.
create function private.kb_portal_order_has_options(p_order_number text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from private.kb_portal_option_versions() version where version.order_number = p_order_number)
$$;

-- For the policy of the files, which runs as the person.
create function private.can_open_kb_option_file(p_path text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.has_app_role('SCHEDULING') and exists (
    select 1 from valtrim.kb_portal_order_files file
    where file.storage_path = p_path and private.kb_portal_order_has_options(file.order_number)
  )
$$;

create policy kb_portal_orders_objects_select_options
on storage.objects for select to authenticated
using (bucket_id = 'kb-portal-orders' and private.can_open_kb_option_file(name));

create function pg_temp.patch_function(p_signature regprocedure, p_old text, p_new text)
returns void
language plpgsql
as $$
declare
  v_definition text := pg_catalog.pg_get_functiondef(p_signature);
begin
  if (length(v_definition) - length(replace(v_definition, p_old, ''))) / length(p_old) <> 1 then
    raise exception 'Cannot patch %: "%" is not there once.', p_signature, left(p_old, 60);
  end if;
  execute replace(v_definition, p_old, p_new);
end;
$$;
select pg_temp.patch_function('valtrim.kb_portal_order_file(text)',
  E'  if not (select private.has_app_role(''ADMIN'', ''ACCOUNTING'', ''DRAW_INVOICE'')) then\n',
  E'  if not (select private.has_app_role(''ADMIN'', ''ACCOUNTING'', ''DRAW_INVOICE''))\n'
  || E'    and not ((select private.has_app_role(''SCHEDULING'')) and private.kb_portal_order_has_options(p_order_number)) then\n');

revoke all on function valtrim.add_reviewed_plan_option(bigint, text, text, numeric) from public, anon;
grant execute on function valtrim.add_reviewed_plan_option(bigint, text, text, numeric) to authenticated;
revoke all on function private.kb_portal_order_has_options(text), private.can_open_kb_option_file(text) from public, anon, authenticated;
grant execute on function private.can_open_kb_option_file(text) to authenticated;

notify pgrst, 'reload schema';

commit;
