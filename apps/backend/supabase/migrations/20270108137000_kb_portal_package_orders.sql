-- The KB Home orders next to a Draw Package, for the roles that invoice: what has to be looked at before billing.
--
-- KB Home sends one order per Lot and Draw, so a Package is compared cell by cell. The page does it
-- (apps/frontend/.../draw-invoice/utils/kbPackageCheck.js); nothing is written from here, and nothing is billed.
-- KB Orders itself stays for Admins: these roles only get the orders of one Job.
--
-- Answers null when the Job is of no KB Home Builder, or KB Home was never read. Otherwise { state, ... }:
--   NOT_LINKED  no KB Home community is this Job, so there is nothing to compare with
--   NOT_READ    a community of the Job was never read: a missing order would mean nothing
--   READY       with the orders of every Lot of the Job

begin;

-- "Cur Seq" is the stage the house is at and "Pay Seq" the one its Draw is paid at (see 20270108137100).
-- Null when a stage is missing or is not a number: then nothing is said.
create function private.kb_portal_stage_reached(p_current text, p_pay text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select case when p_current ~ '^[0-9]{1,9}$' and p_pay ~ '^[0-9]{1,9}$' then p_current::integer >= p_pay::integer end
$$;

create function valtrim.kb_portal_package_orders(p_job_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_communities integer;
  v_unread integer;
  v_failed boolean;
  v_read_at timestamptz;
begin
  if not (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')) then
    raise exception 'You do not have permission to compare Packages with the KB Home orders.' using errcode = '42501';
  end if;

  if not exists (select 1 from valtrim.kb_portal_communities c where c.first_read_at is not null)
     or not exists (
       select 1 from valtrim.jobs job
       join valtrim.kb_portal_divisions division on division.builder_id = job.builder_id
       where job.id = p_job_id
     ) then
    return null;
  end if;

  -- The Job is as fresh as the community read the longest ago.
  select count(*), count(*) filter (where c.first_read_at is null), coalesce(bool_or(c.last_error_code is not null), false),
    min(c.last_read_at)
  into v_communities, v_unread, v_failed, v_read_at
  from valtrim.kb_portal_communities c where c.job_id = p_job_id;

  if v_communities = 0 then
    return jsonb_build_object('state', 'NOT_LINKED');
  elsif v_unread > 0 then
    return jsonb_build_object('state', 'NOT_READ');
  end if;

  return (
    with compared as (
      select lot.*, count(*) over (partition by lot.lot_id) as places
      from valtrim.kb_portal_communities c
      cross join lateral private.kb_portal_lots(c.division, c.community_id) lot
      where c.job_id = p_job_id and lot.lot_id is not null
    ),
    -- A Job can be two communities (houses and models): one row per Lot.
    lots as (select distinct on (compared.lot_id) compared.* from compared order by compared.lot_id, compared.division, compared.community_id),
    orders as (
      select o.lot_key, jsonb_agg(jsonb_build_object(
        'orderNumber', o.order_number, 'draw', draw.draw_number, 'description', o.description, 'amount', o.amount,
        'dateSent', o.date_sent, 'goneAt', o.gone_at,
        'stage', o.current_sequence, 'payStage', o.pay_sequence,
        'reached', private.kb_portal_stage_reached(o.current_sequence, o.pay_sequence),
        -- The last amount before this one, while nobody has reviewed the change in KB Orders.
        'changedFrom', change.fields -> 'amount' -> 'from', 'changedAt', change.changed_at
      ) order by o.order_number) as list
      from valtrim.kb_portal_orders o
      join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id and c.job_id = p_job_id
      left join private.kb_portal_draws() draw on draw.division = o.division and draw.pay_sequence = o.pay_sequence
      left join lateral (
        select h.fields, h.changed_at from valtrim.kb_portal_order_changes h
        where o.attention is not null and h.order_number = o.order_number and h.fields ? 'amount'
          and (o.reviewed_at is null or h.changed_at > o.reviewed_at)
        order by h.id desc limit 1
      ) change on true
      where o.type = 'Work Order'
      group by o.lot_key
    )
    select jsonb_build_object(
      'state', 'READY', 'readAt', v_read_at, 'readFailed', v_failed,
      'optionsDraw', (
        select setup.options_billing_draw_number from valtrim.jobs job
        join valtrim.billing_setup_versions setup on setup.id = job.billing_setup_version_id where job.id = p_job_id
      ),
      'lots', coalesce(jsonb_agg(jsonb_build_object(
        'lotId', lots.lot_id,
        -- The Job has this Lot number twice: no order says which one it is for.
        'repeated', lots.status = 'SEVERAL_LOTS',
        'expected', coalesce((
          select jsonb_agg(jsonb_build_object('draw', d -> 'draw', 'amount', d -> 'expected')) from jsonb_array_elements(lots.draws) d
        ), '[]'),
        -- An Admin already looked at the difference of this Lot, or a rule accepts it.
        'accepted', case when lots.places = 1 then coalesce(
          (select jsonb_build_object('by', person.name, 'at', done.checked_at, 'note', done.note)
           from valtrim.kb_portal_lot_checks done left join valtrim.app_users person on person.id = done.checked_by
           where lots.status = 'DIFFERENT' and done.division = lots.division and done.community_id = lots.community_id
             and done.lot_key = lots.lot_key and done.status = lots.status and done.difference is not distinct from lots.difference),
          (select jsonb_build_object('rule', r.instruction) from valtrim.kb_portal_rules r
           where r.stopped_at is null and private.kb_portal_rule_accepts(
             r.rule, lots.division, lots.community_id, lots.lot_key, lots.status, lots.difference, lots.draws)
           order by r.id limit 1)
        ) end,
        'orders', coalesce(orders.list, '[]')
      ) order by lots.lot_id), '[]')
    )
    from lots left join orders on orders.lot_key = lots.lot_key
  );
end;
$$;

revoke all on function private.kb_portal_stage_reached(text, text) from public, anon, authenticated;
revoke all on function valtrim.kb_portal_package_orders(bigint) from public, anon;
grant execute on function valtrim.kb_portal_package_orders(bigint) to authenticated;

notify pgrst, 'reload schema';

commit;
