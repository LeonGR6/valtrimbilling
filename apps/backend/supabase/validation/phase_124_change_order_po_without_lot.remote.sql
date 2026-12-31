-- A PO that prints no Lot, and Lots named with letters, against the real database, inside a transaction that is rolled
-- back. Run it after the migration 20270108137550; every row of the last result must have ok = true.
-- It copies one Extra / CO with a single Lot line and registers POs of its own (VAL-124); nothing is left.

begin;

set local lock_timeout = '5s';

create temporary table sp_results (step serial primary key, name text not null, ok boolean not null, detail text)
on commit drop;

create temporary table sp_ctx on commit drop as
select line.change_order_id, line.id as line_id, line.job_id,
  (select job.id from valtrim.jobs job where job.id <> line.job_id order by job.id limit 1) as other_job_id
from valtrim.change_order_lines line
where line.lot_id is not null
  and (select count(*) from valtrim.change_order_lines other where other.change_order_id = line.change_order_id) = 1
order by line.id
limit 1;

-- Only the view is under test, so the rules of the tables stay out of the way until the rollback.
set local session_replication_role = replica;

update valtrim.change_orders set po_co_number = 'VAL-124 OP-003' where id = (select change_order_id from sp_ctx);
update valtrim.change_order_lines set lot_number = '14', po_number = null, amount = 930.82
where id = (select line_id from sp_ctx);

create function pg_temp.add_po(p_name text, p_number text, p_lots text[], p_amount numeric, p_other_job boolean default false)
returns void
language plpgsql
as $$
declare
  v_job bigint := (select case when p_other_job then other_job_id else job_id end from sp_ctx);
  v_file uuid := gen_random_uuid();
  v_po bigint;
begin
  insert into valtrim.change_order_po_files (id, job_id, storage_bucket, storage_path, original_name, size_bytes, content_sha256, uploaded_by)
  select v_file, v_job, storage_bucket, 'VAL-124/' || v_file || '.pdf', p_name, 1, encode(sha256(v_file::text::bytea), 'hex'), uploaded_by
  from valtrim.change_order_po_files limit 1;
  insert into valtrim.change_order_pos (file_id, job_id, position, po_number, document_kind, total_amount)
  values (v_file, v_job, 1, p_number, 'CHANGE_ORDER', p_amount) returning id into v_po;
  insert into valtrim.change_order_po_lines (po_id, line_number, lots, lots_checked, amount)
  values (v_po, 1, p_lots, true, p_amount);
end;
$$;

create function pg_temp.backs(p_name text) returns boolean language sql as $$
  select exists (
    select 1 from valtrim.change_order_line_po_matches
    where line_id = (select line_id from sp_ctx) and file_name = p_name
  );
$$;

select pg_temp.add_po('no-lot-same-number.pdf', '(VAL 124) OP 003', '{}', 930.82);
select pg_temp.add_po('no-lot-other-number.pdf', 'VAL-124 OP-004', '{}', 930.82);
select pg_temp.add_po('no-lot-no-number.pdf', null, '{}', 930.82);
select pg_temp.add_po('other-lot-same-number.pdf', 'VAL-124 OP-003', '{15}', 930.82);
select pg_temp.add_po('same-lot-other-number.pdf', 'VAL-124 OP-005', '{14}', 100);
select pg_temp.add_po('other-job.pdf', 'VAL-124 OP-003', '{}', 930.82, true);
select pg_temp.add_po('letter-lot.pdf', 'VAL-124 OP-006', '{H0051}', 930.82);

insert into sp_results (name, ok) values
  ('A PO with no Lot and the same number backs the Lot', pg_temp.backs('no-lot-same-number.pdf')),
  ('A PO with no Lot and another number does not', not pg_temp.backs('no-lot-other-number.pdf')),
  ('A PO with no Lot and no number does not', not pg_temp.backs('no-lot-no-number.pdf')),
  ('A PO that prints another Lot does not, whatever its number', not pg_temp.backs('other-lot-same-number.pdf')),
  ('A PO of the same Lot still does', pg_temp.backs('same-lot-other-number.pdf')),
  ('A PO of another Job does not', not pg_temp.backs('other-job.pdf'));

insert into sp_results (name, ok, detail)
select 'The surest PO is the one with the number, by its amount too',
  count(*) = 1 and min(file_name) = 'no-lot-same-number.pdf' and min(match_level) = 'NUMBER' and min(amount_matches) = 'GROSS',
  string_agg(file_name, ', ')
from valtrim.change_order_line_po_matches
where line_id = (select line_id from sp_ctx) and is_best;

-- A line with no Lot that names one.
create function pg_temp.named_lot(p_location text) returns text language plpgsql as $$
begin
  update valtrim.change_order_lines set lot_id = null, lot_number = null, phase_id = null, phase_code = null,
    linked_from_location = null, linked_at = null, location = p_location
  where id = (select line_id from sp_ctx);
  return (select string_agg(distinct coalesce(lot_number, '(none)') || ':' || file_name, ', ')
    from valtrim.change_order_line_po_matches
    where line_id = (select line_id from sp_ctx) and file_name in ('letter-lot.pdf', 'same-lot-other-number.pdf'));
end;
$$;

insert into sp_results (name, ok, detail)
select 'Named place "' || place || '"', named is not distinct from wanted, named
from (
  select place, wanted, pg_temp.named_lot(place) as named
  from (values
    ('Lot H0051', 'H0051:letter-lot.pdf'),
    ('lot #h0051', 'h0051:letter-lot.pdf'),
    ('Lot 14', '14:same-lot-other-number.pdf'),
    ('Lot behind the Sales Office', null),
    ('Lots H0051', null),
    ('Sales Office', null)
  ) as cases(place, wanted)
) tried;

select step, name, ok, detail from sp_results order by step;

rollback;
