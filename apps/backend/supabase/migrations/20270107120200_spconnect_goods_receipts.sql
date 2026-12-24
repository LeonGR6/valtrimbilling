-- Hyphen SPConnect: Goods Receipts get a kind of their own.
--
-- A Goods Receipt is what Hyphen sends when the builder completes an order in
-- BuildPro, after our ASN. It is not in the v13 spec. It carries header.id (the
-- Order id), so until now spconnect-orders stored it as an ORDER; it is told
-- apart by header.receiptId, Hyphen's own id for the receipt, and is never a
-- new order (its purpose is "Other").
--
-- receipt_id is read from the stored payload, so the receiver function
-- (public.spconnect_record_message) needs no new parameter. It is not unique:
-- if Hyphen corrects a receipt and resends it with the same id, the new body is
-- still kept; deciding which one counts belongs to the later mapping step.
--
-- Goods Receipts already stored as ORDER are moved to the new kind.
-- Rerunnable.

begin;

alter table valtrim.spconnect_messages
  drop constraint if exists spconnect_messages_kind_check;

alter table valtrim.spconnect_messages
  add constraint spconnect_messages_kind_check
  check (kind in ('ORDER', 'CHANGE_ORDER', 'GOODS_RECEIPT', 'UNKNOWN'));

alter table valtrim.spconnect_messages
  add column if not exists receipt_id text
  generated always as (nullif(btrim(payload #>> '{header,receiptId}'), '')) stored;

create index if not exists spconnect_messages_receipt_idx
  on valtrim.spconnect_messages (environment, receipt_id)
  where receipt_id is not null;

-- The same rule as the receiver: a receiptId plus an Order id.
update valtrim.spconnect_messages
set kind = 'GOODS_RECEIPT'
where kind = 'ORDER'
  and receipt_id is not null;

comment on table valtrim.spconnect_messages is
  'Raw Hyphen SPConnect messages (Orders, Change Orders, Goods Receipts, and UNKNOWN for any other type Hyphen sends), one row per distinct body per environment. Written by the spconnect-orders Edge Function.';

comment on column valtrim.spconnect_messages.receipt_id is
  'header.receiptId of the payload: Hyphen''s id for a Goods Receipt. Not unique, a corrected receipt may reuse it.';

commit;
