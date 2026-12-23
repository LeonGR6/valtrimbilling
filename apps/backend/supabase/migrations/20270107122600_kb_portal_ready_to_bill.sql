-- Ready to bill: the Lots and Draws KB Home already pays and no Package bills yet.
--
-- Each order shows two stages: "Cur Seq", where the house is, and "Pay Seq", the one its Draw is paid at. When
-- this was made every billed Draw had reached it and none of the others had. KB Home has not confirmed the meaning, so
-- it only proposes: a person opens the Package, already chosen, and creates it.
-- For the roles that invoice; it only reads.

begin;

create function valtrim.kb_portal_ready_to_bill()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (select private.has_app_role('ADMIN', 'ACCOUNTING', 'DRAW_INVOICE')) then
    raise exception 'You do not have permission to see what is ready to bill at KB Home.' using errcode = '42501';
  end if;

  return (
    with communities as (
      select c.division, c.community_id, c.job_id, c.last_read_at, c.last_error_code, job.billing_setup_version_id as setup_id
      from valtrim.kb_portal_communities c
      join valtrim.jobs job on job.id = c.job_id and job.is_active
      where c.first_read_at is not null
    ),
    lots as (
      select lot.id, lot.job_id, lot.phase_id, lot.lot_number, private.spconnect_lot_key(lot.lot_number) as lot_key,
        count(*) over (partition by lot.job_id, private.spconnect_lot_key(lot.lot_number)) as same_number
      from valtrim.lots lot
      where not lot.is_utility_building and lot.job_id in (select communities.job_id from communities)
    ),
    cells as (
      select c.job_id, lot.phase_id, lot.id as lot_id, lot.lot_number, draw.draw_number, sum(o.amount) as amount,
        -- Every order of the Draw has to be there; an unknown stage is not a yes.
        bool_and(coalesce(private.kb_portal_stage_reached(o.current_sequence, o.pay_sequence), false)) as reached,
        min(c.last_read_at) as read_at, bool_or(c.last_error_code is not null) as read_failed
      from communities c
      join valtrim.kb_portal_orders o on o.division = c.division and o.community_id = c.community_id
        and o.type = 'Work Order' and o.gone_at is null
      join private.kb_portal_draws() draw on draw.division = o.division and draw.pay_sequence = o.pay_sequence
      -- A repeated Lot number is left out: no order says which one it is for.
      join lots lot on lot.job_id = c.job_id and lot.lot_key = o.lot_key and lot.same_number = 1
      where exists (
        select 1 from valtrim.billing_draws setup where setup.setup_version_id = c.setup_id and setup.draw_number = draw.draw_number
      )
      group by c.job_id, lot.phase_id, lot.id, lot.lot_number, draw.draw_number
      having sum(o.amount) > 0
    ),
    -- A cancelled Package keeps no lines, so a line is a Draw some Package bills, whatever setup it was made with.
    unbilled as (
      select * from cells
      where not exists (
        select 1 from valtrim.package_draws line where line.lot_id = cells.lot_id and line.draw_number = cells.draw_number
      )
    )
    select jsonb_build_object(
      'ready', coalesce(jsonb_agg(jsonb_build_object(
        'jobId', job_id, 'phaseId', phase_id, 'lotId', lot_id, 'lotNumber', lot_number, 'draw', draw_number,
        'amount', amount, 'readAt', read_at, 'readFailed', read_failed
      ) order by job_id, phase_id, draw_number, lot_id) filter (where reached), '[]'),
      'waiting', jsonb_build_object(
        'draws', count(*) filter (where not reached), 'amount', coalesce(sum(amount) filter (where not reached), 0)
      )
    )
    from unbilled
  );
end;
$$;

revoke all on function valtrim.kb_portal_ready_to_bill() from public, anon;
grant execute on function valtrim.kb_portal_ready_to_bill() to authenticated;

notify pgrst, 'reload schema';

commit;
