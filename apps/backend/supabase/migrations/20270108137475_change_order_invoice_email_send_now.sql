-- The email with the Extras / COs to invoice (20270108137470) can also be sent by hand, to the same recipients as the
-- weekly one. This takes the place of the test copy, which only went to the Admin who asked for it.
--
-- Sending by hand does not change the switch or the day, and the weekly email still goes out on its day. The recipients
-- on screen are saved, since both use one list.

begin;

set local lock_timeout = '5s';

-- TEST stays for the copies already sent.
alter table valtrim.change_order_invoice_emails drop constraint change_order_invoice_emails_kind_check;
alter table valtrim.change_order_invoice_emails
  add constraint change_order_invoice_emails_kind_check check (kind in ('WEEKLY', 'MANUAL', 'TEST'));

drop function valtrim.begin_change_order_invoice_email_test();

-- The addresses without repeats, in their order; refuses one from outside the company, or more than 10.
create function private.change_order_invoice_recipients(p_recipients text[])
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_clean text[];
  v_outside text;
begin
  select coalesce(array_agg(address order by first_position), '{}') into v_clean
  from (
    select lower(btrim(value)) as address, min(position) as first_position
    from unnest(p_recipients) with ordinality as item(value, position)
    where btrim(coalesce(value, '')) <> ''
    group by 1
  ) addresses;
  if cardinality(v_clean) > 10 then
    raise exception 'At most 10 recipients.' using errcode = '22023';
  end if;
  select string_agg(address, ', ') into v_outside
  from unnest(v_clean) as address where not address = any (private.company_addresses(v_clean));
  if v_outside is not null then
    raise exception 'Not an active user or person of the company: %.', v_outside using errcode = '22023';
  end if;
  return v_clean;
end;
$$;

create or replace function valtrim.set_change_order_invoice_email(p_enabled boolean, p_recipients text[], p_weekday integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean text[];
begin
  perform private.require_change_order_invoice_email_admin();
  v_clean := private.change_order_invoice_recipients(p_recipients);
  if coalesce(p_enabled, false) and cardinality(v_clean) = 0 then
    raise exception 'Add who receives the email first.' using errcode = '22023';
  end if;
  if p_weekday is null or p_weekday not between 1 and 5 then
    raise exception 'Choose a day from Monday to Friday.' using errcode = '22023';
  end if;
  update valtrim.change_order_invoice_email_settings
  set enabled = coalesce(p_enabled, false), recipients = v_clean, weekday = p_weekday,
      updated_by = (select auth.uid()), updated_at = now()
  where id;
end;
$$;

-- An Admin sends it now. One at a time: two clicks, or two Admins at once, do not send it twice.
create function valtrim.begin_change_order_invoice_email_now(p_recipients text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean text[];
  v_content jsonb;
  v_id bigint;
begin
  perform private.require_change_order_invoice_email_admin();
  v_clean := private.change_order_invoice_recipients(p_recipients);
  if cardinality(v_clean) = 0 then
    raise exception 'Add who receives the email first.' using errcode = '22023';
  end if;

  -- Its row is also the lock.
  update valtrim.change_order_invoice_email_settings
  set recipients = v_clean, updated_by = (select auth.uid()), updated_at = now()
  where id;
  if exists (
    select 1 from valtrim.change_order_invoice_emails email
    where email.status in ('QUEUED', 'SENDING') and email.created_at > now() - interval '3 minutes'
  ) then
    raise exception 'This email is being sent right now. Wait a moment and look at Last emails.' using errcode = '22023';
  end if;

  v_content := private.change_orders_to_invoice(private.california_today());
  if (v_content ->> 'count')::integer = 0 then
    raise exception 'There is no approved Extra / CO to invoice, so there is nothing to send.' using errcode = '22023';
  end if;

  insert into valtrim.change_order_invoice_emails (kind, week, recipients, order_count, total_amount, status, requested_by)
  values (
    'MANUAL', date_trunc('week', private.california_today())::date, v_clean, (v_content ->> 'count')::integer,
    (v_content ->> 'total')::numeric, 'SENDING', (select auth.uid())
  )
  returning id into v_id;
  return jsonb_build_object('emailId', v_id, 'recipients', v_clean, 'content', v_content);
end;
$$;

revoke all on function
  private.change_order_invoice_recipients(text[]), valtrim.begin_change_order_invoice_email_now(text[])
from public, anon, authenticated;
grant execute on function valtrim.begin_change_order_invoice_email_now(text[]) to authenticated;

commit;

notify pgrst, 'reload schema';
