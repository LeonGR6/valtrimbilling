-- Extra / Change Orders: the amount of a Lot on the builder's PO is the one the PDF prints.
--
-- The view of the POs behind each line (valtrim.change_order_line_po_matches) worked out the amount of one Lot by
-- dividing the amount of the PO line among the Lots read from it. A PO such as The Heights CO #3 prints
-- "20 lots x $495.00, Amount: $9,990.00" and 18 Lots were read, so every Lot showed $555.00 ($9,990.00 / 18), an
-- amount the PDF never says. Since 20270106270000 the reading keeps the price per Lot the PDF prints
-- (change_order_po_lines.lot_amount), and now the view takes it:
--
--   lot_amount         the price per Lot printed on the PO when there is one; otherwise the amount of a PO line of a
--                      single Lot (or of an order with a single line and Lot); otherwise, as before, the amount of the
--                      line shared among its Lots, said so by lot_amount_source.
--   lot_amount_source  new, at the end: 'PER_LOT' (the PO prints a price per Lot), 'LINE' (the line or the order is
--                      for that Lot alone) or 'SHARED' (worked out: the PO prints one amount for several Lots).
--   po_line_amount     new: the amount of the PO line as printed (or the total of a single-line order).
--   po_line_lot_count  new: how many Lots were read on that PO line.
--   lots_printed       new: how many Lots the PO says the line charges ("20 lots x $495.00"), when it says it.
--
-- Everything else stays (columns, levels, is_best); a line of Lot 85 of CO #3 at $495.00 now matches its amount.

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
    po_lot.po_number is not null
      and upper(regexp_replace(po_lot.po_number, '[^A-Za-z0-9]', '', 'g')) in (
        upper(regexp_replace(coalesce(change_order.po_co_number, ''), '[^A-Za-z0-9]', '', 'g')),
        upper(regexp_replace(coalesce(line.po_number, ''), '[^A-Za-z0-9]', '', 'g'))
      ) as number_matches,
    po_lot.lot_amount_source,
    po_lot.po_line_amount,
    po_lot.po_line_lot_count,
    po_lot.lots_printed
  from valtrim.change_order_lines line
  join valtrim.change_orders change_order on change_order.id = line.change_order_id
  -- The Lot of the line: its Lot, or the Lot a line without a Lot names ("Lot 45", a Lot of the PO that is not on
  -- the Sequence Sheet yet). A place such as the Sales Office names none.
  cross join lateral (
    select coalesce(
      nullif(btrim(line.lot_number), ''),
      case
        when line.lot_id is null and lower(btrim(coalesce(line.location, ''))) ~ '^lot\s*#?\s*[0-9]'
          then left(regexp_replace(btrim(line.location), '^lot\s*#?\s*', '', 'i'), 40)
      end
    )::varchar(40) as lot_number
  ) named
  join po_lots po_lot
    on po_lot.job_id = change_order.job_id
   and (
     (named.lot_number is not null
       and po_lot.lot_key = regexp_replace(
         regexp_replace(lower(named.lot_number), '(lot|#|\s)', '', 'g'), '^0+([0-9])', '\1'))
     or (named.lot_number is null and po_lot.lot_text is null)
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
  'Which builder PO backs each line of an Extra / CO, Lot by Lot: the Lot of a Lot line, or the Lot a line without a Lot names ("Lot 45"). Worked out when read. lot_amount is the price per Lot the PO prints when it prints one (lot_amount_source PER_LOT), the amount of a line of that Lot alone (LINE), or the line shared among its Lots (SHARED). match_level NUMBER / AMOUNT / LOT; is_best marks the surest for each line.';

notify pgrst, 'reload schema';

commit;
