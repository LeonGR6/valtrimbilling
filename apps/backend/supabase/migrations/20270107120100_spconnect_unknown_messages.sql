-- Hyphen SPConnect: keep messages that are neither an Order nor a Change Order.
--
-- Hyphen can send message types the v13 spec does not describe (a Goods
-- Receipt, for one). Instead of refusing them, spconnect-orders now stores them
-- with kind UNKNOWN, so nothing is lost before we know their shape; the raw
-- payload is kept as it arrived and can be classified later.
--
-- Such a message may carry no Order id, so order_id may be empty, but only for
-- UNKNOWN: an Order or a Change Order still needs one.
--
-- The receiver function (public.spconnect_record_message) needs no change: its
-- p_order_id already accepts null.

begin;

alter table valtrim.spconnect_messages
  drop constraint if exists spconnect_messages_kind_check;

alter table valtrim.spconnect_messages
  add constraint spconnect_messages_kind_check
  check (kind in ('ORDER', 'CHANGE_ORDER', 'UNKNOWN'));

alter table valtrim.spconnect_messages
  alter column order_id drop not null;

-- Written as a case so an empty order_id never slips through: in a plain
-- "or", a comparison with null is unknown and the check would pass.
alter table valtrim.spconnect_messages
  drop constraint if exists spconnect_messages_order_id_check;

alter table valtrim.spconnect_messages
  add constraint spconnect_messages_order_id_check
  check (
    case
      when order_id is null then kind = 'UNKNOWN'
      else order_id > 0
    end
  );

comment on table valtrim.spconnect_messages is
  'Raw Hyphen SPConnect messages (Orders, Change Orders, and UNKNOWN for any other type Hyphen sends), one row per distinct body per environment. Written by the spconnect-orders Edge Function.';

commit;
