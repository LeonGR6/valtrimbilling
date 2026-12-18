-- Extra / Change Orders: the price per Lot a builder's PO prints for a line of Lots.
--
-- A PO can charge many Lots with one amount and say how it was made: "(Lots 70, 67, … 80); 20 lots x $495.00,
-- Amount: $9,990.00". The reading of the PO (change-order-po-read) finds that "20 lots x $495.00" in the text of
-- the PDF itself and keeps, for the line it belongs to:
--   - lot_amount: the price of each Lot ($495.00), so a new Extra / CO from the PO gets it on every Lot;
--   - lots_printed: how many Lots the PO says it charges (20), to be compared with the Lots that were read.
-- Both stay null when the PO prints no price per Lot. Reading a PDF again fills them.

alter table valtrim.change_order_po_lines
  add column if not exists lot_amount numeric(14,2),
  add column if not exists lots_printed integer;

alter table valtrim.change_order_po_lines
  drop constraint if exists change_order_po_lines_lot_amount_check,
  add constraint change_order_po_lines_lot_amount_check check (lot_amount is null or lot_amount > 0),
  drop constraint if exists change_order_po_lines_lots_printed_check,
  add constraint change_order_po_lines_lots_printed_check check (lots_printed is null or lots_printed > 0);

create or replace function valtrim.save_change_order_po_read(
  p_file_id uuid,
  p_orders jsonb,
  p_model text,
  p_page_count integer,
  p_ocr_pages integer[]
)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_job_id bigint;
  v_order jsonb;
  v_line jsonb;
  v_po_id bigint;
  v_position integer := 0;
  v_line_number integer;
begin
  select file.job_id into v_job_id
  from valtrim.change_order_po_files file
  where file.id = p_file_id
  for update;
  if not found then
    raise exception 'The Purchase Order PDF is no longer available'
      using errcode = 'P0002';
  end if;
  if jsonb_typeof(p_orders) <> 'array' then
    raise exception 'The orders must be a list'
      using errcode = '22023';
  end if;

  delete from valtrim.change_order_pos where file_id = p_file_id;

  for v_order in select value from jsonb_array_elements(p_orders)
  loop
    v_position := v_position + 1;
    insert into valtrim.change_order_pos (
      file_id, job_id, position, po_number, number_label, document_kind, issued_date, pages,
      builder_text, project_text, community_text, requested_by_text, description,
      total_amount, net_amount, other_numbers, warnings
    ) values (
      p_file_id,
      v_job_id,
      v_position,
      nullif(btrim(v_order ->> 'number'), ''),
      nullif(btrim(v_order ->> 'number_label'), ''),
      coalesce(v_order ->> 'kind', 'OTHER'),
      (v_order ->> 'date')::date,
      coalesce(array(select jsonb_array_elements_text(coalesce(v_order -> 'pages', '[]'::jsonb))::integer), '{}'),
      nullif(btrim(v_order ->> 'builder'), ''),
      nullif(btrim(v_order ->> 'project'), ''),
      nullif(left(btrim(v_order ->> 'community'), 200), ''),
      nullif(left(btrim(v_order ->> 'requested_by'), 100), ''),
      nullif(btrim(v_order ->> 'description'), ''),
      (v_order ->> 'total')::numeric,
      (v_order ->> 'net_total')::numeric,
      coalesce(v_order -> 'other_numbers', '[]'::jsonb),
      coalesce(v_order -> 'warnings', '[]'::jsonb)
    )
    returning id into v_po_id;

    v_line_number := 0;
    for v_line in select value from jsonb_array_elements(coalesce(v_order -> 'lines', '[]'::jsonb))
    loop
      v_line_number := v_line_number + 1;
      insert into valtrim.change_order_po_lines (
        po_id, line_number, lots, lots_text, lots_checked, phase, building, plan, place, description, amount,
        lot_amount, lots_printed
      ) values (
        v_po_id,
        v_line_number,
        coalesce(array(select jsonb_array_elements_text(coalesce(v_line -> 'lots', '[]'::jsonb))), '{}'),
        nullif(btrim(v_line ->> 'lots_text'), ''),
        coalesce((v_line ->> 'lots_checked')::boolean, false),
        nullif(btrim(v_line ->> 'phase'), ''),
        nullif(btrim(v_line ->> 'building'), ''),
        nullif(btrim(v_line ->> 'plan'), ''),
        nullif(left(btrim(v_line ->> 'place'), 100), ''),
        nullif(btrim(v_line ->> 'description'), ''),
        (v_line ->> 'amount')::numeric,
        nullif((v_line ->> 'lot_amount')::numeric, 0),
        nullif((v_line ->> 'lots_printed')::integer, 0)
      );
    end loop;
  end loop;

  update valtrim.change_order_po_files
  set read_status = 'READ',
      read_at = now(),
      read_error = null,
      read_model = left(p_model, 80),
      page_count = p_page_count,
      ocr_pages = coalesce(p_ocr_pages, '{}')
  where id = p_file_id;

  return v_position;
end;
$function$;
