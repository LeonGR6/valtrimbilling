-- KB Orders by email: tells people what KB Home brought, without having to open the page.
--
-- After each round of scheduled reads, one email with what nobody looked at and nobody was told about yet:
--   PROBLEM  a division that cannot be read (sign-in refused, page changed, or an hour without an answer), or a
--            community that could not be read
--   ORDER    an order to review: new, changed or gone, unless a rule takes care of it
--   LOT      a Lot whose KB Home orders differ from Valtrim, unless it was checked or a rule accepts it
-- With nothing to tell there is no email. A read by hand sends none: a person is looking at the page, and what is
-- left without review goes with the next scheduled read.
--
--   kb_portal_settings       + the switch (OFF by default) and who receives the emails
--   kb_portal_notices        every email and test copy, and how it ended
--   kb_portal_notice_items   what was already told, so nothing is told twice. When the email fails they are
--                            released and go with the next one
--
-- The emails never say what KB Orders does not show an Admin, and nothing is changed by sending them.
--
-- Trust boundary: the tables are closed. An Admin decides the switch and the recipients, and can send a test copy
-- to themselves only; the service role (kb-portal-read) sends the real ones, to the saved recipients.

begin;

set local lock_timeout = '5s';

alter table valtrim.kb_portal_settings
  add column notices_enabled boolean not null default false,
  add column notice_recipients text[] not null default '{}',
  add constraint kb_portal_settings_recipients check (
    cardinality(notice_recipients) <= 10
    and array_position(notice_recipients, null) is null
    and (not notices_enabled or cardinality(notice_recipients) > 0)
  );

create table valtrim.kb_portal_notices (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('NOTICE', 'TEST')),
  run_id bigint references valtrim.kb_portal_runs (id),
  recipients text[] not null check (cardinality(recipients) > 0),
  -- { "problems": 0, "orders": 2, "lots": 1 }
  counts jsonb not null,
  status text not null default 'SENDING' check (status in ('SENDING', 'SENT', 'FAILED', 'UNCERTAIN')),
  subject text,
  error text,
  provider_id text,
  requested_by uuid references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  check ((status = 'SENDING') = (finished_at is null))
);

create table valtrim.kb_portal_notice_items (
  -- One fact: the same order that changes again, or the same Lot with another difference, is another key.
  key text primary key,
  notice_id bigint not null references valtrim.kb_portal_notices (id)
);
create index kb_portal_notice_items_notice on valtrim.kb_portal_notice_items (notice_id);

alter table valtrim.kb_portal_notices enable row level security;
alter table valtrim.kb_portal_notice_items enable row level security;
revoke all on table valtrim.kb_portal_notices, valtrim.kb_portal_notice_items from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------
-- What there is to tell

-- Everything that is so right now. `handled` = a person or a rule already took care of it.
create function private.kb_portal_matters()
returns table (key text, kind text, handled boolean, place bigint, data jsonb)
language sql
stable
security definer
set search_path = ''
as $$
  with divisions as (
    select division.code, division.name, last.status, last.error_code, last.error, good.id as good_id,
      last.error_code in ('LOGIN_FAILED', 'WRONG_DIVISION', 'NOT_SET_UP', 'PORTAL_CHANGED', 'NOT_ALLOWED') as stopped,
      (select count(*) from valtrim.kb_portal_runs r
       where r.division = division.code and r.id > coalesce(good.id, 0) and r.status = 'FAILED') as failures
    from valtrim.kb_portal_divisions division
    join lateral (
      select * from valtrim.kb_portal_runs r
      where r.division = division.code and r.status <> 'RUNNING' order by r.id desc limit 1
    ) last on true
    left join lateral (
      select r.id from valtrim.kb_portal_runs r
      where r.division = division.code and r.status = 'SUCCESS' order by r.id desc limit 1
    ) good on true
  ),
  -- What stops the schedule is told at once. The rest is tried again every 15 minutes: four in a row are an hour.
  broken as (
    select * from divisions where status = 'FAILED' and (stopped or failures >= 4)
  )
  select concat_ws(':', 'division', code, case when stopped then error_code else 'NO_ANSWER' end, coalesce(good_id, 0)),
    'PROBLEM', false, row_number() over (order by name),
    jsonb_build_object('division', name, 'code', error_code, 'error', error, 'stopped', stopped)
  from broken
  union all
  select concat_ws(':', 'community', c.division, c.community_id, c.last_error_code, coalesce(extract(epoch from c.last_read_at), 0)),
    'PROBLEM', false, 100 + row_number() over (order by c.name),
    jsonb_build_object('community', c.name, 'code', c.last_error_code, 'error', c.last_error, 'stopped', false)
  from valtrim.kb_portal_communities c
  where c.is_offered and c.last_error_code is not null and not exists (select 1 from broken where broken.code = c.division)
  union all
  select concat_ws(':', 'order', o.order_number, o.attention, extract(epoch from o.attention_at)),
    'ORDER', private.kb_portal_order_rule(o) is not null,
    row_number() over (order by o.attention_at desc, o.date_sent desc nulls last, o.order_number desc),
    private.kb_portal_order_json(o)
  from valtrim.kb_portal_orders o
  where o.attention is not null
  union all
  select concat_ws(':', 'lot', lot.division, lot.community_id, lot.lot_key, lot.status, coalesce(lot.difference, 0)),
    'LOT',
    exists (
      select 1 from valtrim.kb_portal_lot_checks done
      where done.division = lot.division and done.community_id = lot.community_id and done.lot_key = lot.lot_key
        and done.status = lot.status and done.difference is not distinct from lot.difference
    ) or exists (
      select 1 from valtrim.kb_portal_rules r
      where r.stopped_at is null
        and private.kb_portal_rule_accepts(r.rule, lot.division, lot.community_id, lot.lot_key, lot.status, lot.difference, lot.draws)
    ),
    row_number() over (order by lot.job_code, lot.lot_key),
    jsonb_build_object(
      'division', lot.division, 'communityId', lot.community_id, 'community', lot.community_name, 'jobCode', lot.job_code,
      'lotKey', lot.lot_key, 'status', lot.status, 'difference', lot.difference
    )
  from private.kb_portal_lots() lot
  -- The ones the page shows under Differences.
  where lot.status in ('DIFFERENT', 'UNKNOWN_ORDER', 'SEVERAL_LOTS', 'NO_PRICE')
$$;

-- The content of an email: how many of each, and the first 30. p_new: only what nobody was told about.
create function private.kb_portal_notice_content(p_new boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with open as (
    select matter.*, row_number() over (partition by matter.kind order by matter.place) as position
    from private.kb_portal_matters() matter
    where not matter.handled
      and not (p_new and exists (select 1 from valtrim.kb_portal_notice_items told where told.key = matter.key))
  )
  select jsonb_build_object(
    'counts', jsonb_build_object(
      'problems', count(*) filter (where kind = 'PROBLEM'),
      'orders', count(*) filter (where kind = 'ORDER'),
      'lots', count(*) filter (where kind = 'LOT')
    ),
    'problems', coalesce(jsonb_agg(data order by position) filter (where kind = 'PROBLEM' and position <= 30), '[]'),
    'orders', coalesce(jsonb_agg(data order by position) filter (where kind = 'ORDER' and position <= 30), '[]'),
    'lots', coalesce(jsonb_agg(data order by position) filter (where kind = 'LOT' and position <= 30), '[]'),
    'keys', coalesce(jsonb_agg(key), '[]')
  )
  from open
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Sending

-- A send cut off before it finished. Being told twice is better than not being told, so what it carried goes again.
create function private.close_stale_kb_portal_notices()
returns void
language sql
security definer
set search_path = ''
as $$
  with stale as (
    update valtrim.kb_portal_notices
    set status = 'FAILED', finished_at = now(), error = 'The send stopped before it finished.'
    where status = 'SENDING' and created_at < now() - interval '15 minutes'
    returning id
  )
  delete from valtrim.kb_portal_notice_items item using stale where item.notice_id = stale.id
$$;

-- After a scheduled read (kb-portal-read). Answers what to send and to whom, or null when there is nothing to send:
-- { noticeId, recipients, content }.
create function valtrim.begin_kb_portal_notice(p_run_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings valtrim.kb_portal_settings;
  v_run valtrim.kb_portal_runs;
  v_content jsonb;
  v_id bigint;
begin
  perform private.require_kb_portal_service();
  -- Two divisions can finish at the same moment: the first one tells everything.
  perform pg_advisory_xact_lock(hashtextextended('valtrim.kb_portal_notices', 0));
  select * into v_settings from valtrim.kb_portal_settings;
  select * into v_run from valtrim.kb_portal_runs where id = p_run_id;
  if not coalesce(v_settings.notices_enabled, false)
     or v_run.trigger is distinct from 'SCHEDULED' or v_run.status = 'RUNNING'
     -- The round goes on in the next part, or in the other division: one email for all of it.
     or (v_run.status = 'SUCCESS' and v_run.communities_left > 0)
     or exists (
       select 1 from valtrim.kb_portal_runs other
       where other.status = 'RUNNING' and other.trigger = 'SCHEDULED' and other.started_at > now() - interval '10 minutes'
     ) then
    return null;
  end if;

  perform private.close_stale_kb_portal_notices();
  -- What stopped being so is forgotten: if it happens again, it is told again.
  delete from valtrim.kb_portal_notice_items item
  where not exists (select 1 from private.kb_portal_matters() matter where matter.key = item.key);

  v_content := private.kb_portal_notice_content(true);
  if jsonb_array_length(v_content -> 'keys') = 0 then
    return null;
  end if;
  insert into valtrim.kb_portal_notices (kind, run_id, recipients, counts)
  values ('NOTICE', p_run_id, v_settings.notice_recipients, v_content -> 'counts')
  returning id into v_id;
  insert into valtrim.kb_portal_notice_items (key, notice_id)
  select key, v_id from jsonb_array_elements_text(v_content -> 'keys') as key;
  return jsonb_build_object('noticeId', v_id, 'recipients', v_settings.notice_recipients, 'content', v_content - 'keys');
end;
$$;

-- A copy to the Admin who asks for it, with everything open now, whatever the switch says. It counts as told to nobody.
create function valtrim.begin_kb_portal_notice_test()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text;
  v_content jsonb;
  v_id bigint;
begin
  perform private.require_kb_portal_admin();
  select lower(btrim(email)) into v_email from valtrim.app_users where id = (select auth.uid());
  if coalesce(v_email, '') = '' then
    raise exception 'Your user has no email address for the test copy.' using errcode = '22023';
  end if;
  perform private.close_stale_kb_portal_notices();
  v_content := private.kb_portal_notice_content(false);
  insert into valtrim.kb_portal_notices (kind, recipients, counts, requested_by)
  values ('TEST', array[v_email], v_content -> 'counts', (select auth.uid()))
  returning id into v_id;
  return jsonb_build_object('noticeId', v_id, 'recipients', array[v_email], 'content', v_content - 'keys');
end;
$$;

create function valtrim.finish_kb_portal_notice(
  p_notice_id bigint, p_status text, p_subject text, p_error text default null, p_provider_id text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_service();
  if p_status is null or p_status not in ('SENT', 'FAILED', 'UNCERTAIN') then
    raise exception 'An email ends as SENT, FAILED or UNCERTAIN.' using errcode = '22023';
  end if;
  update valtrim.kb_portal_notices
  set status = p_status, finished_at = now(), subject = left(p_subject, 300), error = left(p_error, 500),
      provider_id = left(p_provider_id, 200)
  where id = p_notice_id and status = 'SENDING';
  if not found then
    raise exception 'That email is not being sent any more.' using errcode = 'P0002';
  end if;
  if p_status = 'FAILED' then
    delete from valtrim.kb_portal_notice_items where notice_id = p_notice_id;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- What the page reads and an Admin decides

create function valtrim.kb_portal_notice_preview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return private.kb_portal_notice_content(false) - 'keys';
end;
$$;

create function valtrim.kb_portal_notice_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return (
    select jsonb_build_object(
      'enabled', setting.notices_enabled, 'recipients', setting.notice_recipients,
      'emails', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', email.id, 'kind', email.kind, 'recipients', email.recipients, 'subject', email.subject,
          'counts', email.counts, 'status', email.status, 'error', email.error, 'createdAt', email.created_at
        ) order by email.id desc)
        from (select * from valtrim.kb_portal_notices order by id desc limit 30) email
      ), '[]')
    )
    from valtrim.kb_portal_settings setting
  );
end;
$$;

create function valtrim.set_kb_portal_notices(p_enabled boolean, p_recipients text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_clean text[];
begin
  perform private.require_kb_portal_admin();
  select coalesce(array_agg(address order by first_position), '{}') into v_clean
  from (
    select lower(btrim(value)) as address, min(position) as first_position
    from unnest(p_recipients) with ordinality as item(value, position)
    where btrim(coalesce(value, '')) <> ''
    group by 1
  ) addresses;
  if exists (select 1 from unnest(v_clean) as address where address !~ '^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$') then
    raise exception 'Write each recipient as one email address.' using errcode = '22023';
  end if;
  if cardinality(v_clean) > 10 then
    raise exception 'At most 10 recipients.' using errcode = '22023';
  end if;
  if coalesce(p_enabled, false) and cardinality(v_clean) = 0 then
    raise exception 'Add who receives the emails first.' using errcode = '22023';
  end if;
  update valtrim.kb_portal_settings
  set notices_enabled = coalesce(p_enabled, false), notice_recipients = v_clean,
      updated_by = (select auth.uid()), updated_at = now()
  where id;
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Grants

revoke all on function private.kb_portal_matters() from public, anon, authenticated;
revoke all on function private.kb_portal_notice_content(boolean) from public, anon, authenticated;
revoke all on function private.close_stale_kb_portal_notices() from public, anon, authenticated;
revoke all on function valtrim.begin_kb_portal_notice(bigint) from public, anon, authenticated;
revoke all on function valtrim.begin_kb_portal_notice_test() from public, anon, authenticated;
revoke all on function valtrim.finish_kb_portal_notice(bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function valtrim.kb_portal_notice_preview() from public, anon, authenticated;
revoke all on function valtrim.kb_portal_notice_settings() from public, anon, authenticated;
revoke all on function valtrim.set_kb_portal_notices(boolean, text[]) from public, anon, authenticated;

grant execute on function valtrim.begin_kb_portal_notice(bigint) to service_role;
grant execute on function valtrim.finish_kb_portal_notice(bigint, text, text, text, text) to service_role;
grant execute on function valtrim.begin_kb_portal_notice_test() to authenticated;
grant execute on function valtrim.kb_portal_notice_preview() to authenticated;
grant execute on function valtrim.kb_portal_notice_settings() to authenticated;
grant execute on function valtrim.set_kb_portal_notices(boolean, text[]) to authenticated;

commit;
