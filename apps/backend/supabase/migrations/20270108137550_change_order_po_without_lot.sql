-- Extra / Change Orders: a PO that prints no Lot backs the Extra / CO that carries its number.
--
-- The page of an Extra / CO finds its POs by number, but the Package PDF, its email and the "No PO" warning read
-- valtrim.change_order_line_po_matches, which paired a line with a PO only through the Lot. So the PO was missing from
-- the Package, with the same number and amount, in two cases:
--
--   * the line has a Lot and the PO prints none (CO-0102, contract change order "62275 OP-003"). Now an order with no
--     Lot on any of its lines backs the line when its number is the PO / CO # (or the PO number of the line). An
--     order that prints Lots still has to print that Lot, whatever its number is.
--   * the line names a Lot that starts with letters ("Lot H0051", CO-0039 and CO-0040). Only names that start with a
--     digit were read as a Lot. A letter code needs a space or "#" before it, so a word is not taken for a Lot.
--
-- Columns, levels and is_best stay as they were.

begin;

set local lock_timeout = '5s';

create or replace view valtrim.change_order_line_po_matches
with (security_invoker = true)
as
with po_lots as (
  select
    po.id as po_id,
    po.file_id,
    po.job_id,
    po.po_number,
    po.document_kind,
    po.issued_date,
    po.total_amount,
    po.net_amount,
    po_line.line_number as po_line_number,
    po_line.lots_checked,
    po_line.description as po_line_description,
    priced.line_amount as po_line_amount,
    cardinality(po_line.lots) as po_line_lot_count,
    po_line.lots_printed,
    -- Whether any line of the order prints a Lot.
    exists (
      select 1 from valtrim.change_order_po_lines other
      where other.po_id = po.id and cardinality(other.lots) > 0
    ) as po_prints_lots,
    case
      when po_line.lot_amount is not null then po_line.lot_amount
      else round(priced.line_amount / greatest(cardinality(po_line.lots), 1), 2)
    end as lot_amount,
    case
      when po_line.lot_amount is not null then 'PER_LOT'
      when priced.line_amount is null then null
      when cardinality(po_line.lots) > 1 then 'SHARED'
      else 'LINE'
    end as lot_amount_source,
    lot.value as lot_text,
    regexp_replace(regexp_replace(lower(coalesce(lot.value, '')), '(lot|#|\s)', '', 'g'), '^0+([0-9])', '\1')
      as lot_key
  from valtrim.change_order_pos po
  join valtrim.change_order_po_lines po_line on po_line.po_id = po.id
  -- The amount of the line as printed; an order with a single line and no line amount gives its total.
  cross join lateral (
    select coalesce(
      po_line.amount,
      case when (select count(*) from valtrim.change_order_po_lines other where other.po_id = po.id) = 1
        then po.total_amount end
    ) as line_amount
  ) priced
  left join lateral unnest(nullif(po_line.lots, '{}')) as lot(value) on true
),
candidates as (
  select
    line.change_order_id,
    line.id as line_id,
    line.lot_id,
    named.lot_number,
    line.amount as line_amount,
    change_order.change_order_number,
    change_order.status as change_order_status,
    po_lot.po_id,
    po_lot.po_line_number,
    po_lot.file_id,
    po_lot.po_number,
    po_lot.document_kind,
    po_lot.issued_date,
    po_lot.lot_text,
    po_lot.lots_checked,
    po_lot.po_line_description,
    po_lot.lot_amount,
    case
      when po_lot.net_amount is not null and po_lot.total_amount > 0 and po_lot.lot_amount is not null
        then round(po_lot.lot_amount * po_lot.net_amount / po_lot.total_amount, 2)
    end as lot_net_amount,
    numbered.number_matches,
    po_lot.lot_amount_source,
    po_lot.po_line_amount,
    po_lot.po_line_lot_count,
    po_lot.lots_printed
  from valtrim.change_order_lines line
  join valtrim.change_orders change_order on change_order.id = line.change_order_id
  -- The Lot of the line: its Lot, or the Lot a line without a Lot names ("Lot 45" or "Lot H0051", a Lot of the PO that
  -- is not on the Sequence Sheet yet). A place such as the Sales Office names none.
  cross join lateral (
    select coalesce(
      nullif(btrim(line.lot_number), ''),
      case
        when line.lot_id is null and lower(btrim(coalesce(line.location, ''))) ~ '^lot(\s*#?\s*[0-9]|(\s+#?\s*|#\s*)[a-z]{1,3}-?[0-9])'
          then left(regexp_replace(btrim(line.location), '^lot\s*#?\s*', '', 'i'), 40)
      end
    )::varchar(40) as lot_number
  ) named
  join po_lots po_lot on po_lot.job_id = change_order.job_id
  cross join lateral (
    -- A number with no letters or digits is no number.
    select coalesce(po_lot.po_number, '') ~ '[A-Za-z0-9]'
      and upper(regexp_replace(po_lot.po_number, '[^A-Za-z0-9]', '', 'g')) in (
        upper(regexp_replace(coalesce(change_order.po_co_number, ''), '[^A-Za-z0-9]', '', 'g')),
        upper(regexp_replace(coalesce(line.po_number, ''), '[^A-Za-z0-9]', '', 'g'))
      ) as number_matches
  ) numbered
  where (
     (named.lot_number is not null
       and po_lot.lot_key = regexp_replace(
         regexp_replace(lower(named.lot_number), '(lot|#|\s)', '', 'g'), '^0+([0-9])', '\1'))
     or (named.lot_number is null and po_lot.lot_text is null)
     -- An order that prints no Lot at all backs a line with a Lot when it carries the number of the Extra / CO.
     or (named.lot_number is not null and not po_lot.po_prints_lots and numbered.number_matches)
   )
),
scored as (
  select
    candidate.*,
    case
      when candidate.lot_amount is not null and abs(candidate.line_amount - candidate.lot_amount) <= 0.01 then 'GROSS'
      when candidate.lot_net_amount is not null and abs(candidate.line_amount - candidate.lot_net_amount) <= 0.02 then 'NET'
    end as amount_matches
  from candidates candidate
  -- A line with no Lot is only taken from a PO that carries the Extra / CO's number.
  where candidate.lot_number is not null and btrim(candidate.lot_number) <> '' or candidate.number_matches
)
select
  scored.change_order_id,
  scored.line_id,
  scored.lot_id,
  scored.lot_number,
  scored.line_amount,
  scored.change_order_number,
  scored.change_order_status,
  scored.po_id,
  scored.po_line_number,
  scored.file_id,
  file.original_name as file_name,
  file.storage_bucket,
  file.storage_path,
  scored.po_number,
  scored.document_kind,
  scored.issued_date,
  scored.lot_text,
  scored.lots_checked,
  scored.po_line_description,
  scored.lot_amount,
  scored.lot_net_amount,
  scored.number_matches,
  scored.amount_matches,
  case
    when scored.number_matches then 'NUMBER'
    when scored.amount_matches is not null then 'AMOUNT'
    else 'LOT'
  end as match_level,
  rank() over (
    partition by scored.line_id
    order by
      (case when scored.number_matches then 4 else 0 end)
      + (case when scored.amount_matches is not null then 2 else 0 end) desc
  ) = 1 as is_best,
  scored.lot_amount_source,
  scored.po_line_amount,
  scored.po_line_lot_count,
  scored.lots_printed
from scored
join valtrim.change_order_po_files file on file.id = scored.file_id;

comment on view valtrim.change_order_line_po_matches is
  'Which builder PO backs each line of an Extra / CO, Lot by Lot: the Lot of a Lot line, or the Lot a line without a Lot names ("Lot 45", "Lot H0051"). An order that prints no Lot backs a line with a Lot only when its number is the PO / CO # of the Extra / CO. Worked out when read. lot_amount is the price per Lot the PO prints when it prints one (lot_amount_source PER_LOT), the amount of a line of that Lot alone (LINE), or the line shared among its Lots (SHARED). match_level NUMBER / AMOUNT / LOT; is_best marks the surest for each line.';

notify pgrst, 'reload schema';

commit;
