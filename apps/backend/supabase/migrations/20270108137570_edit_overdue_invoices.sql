-- An invoice past its due date can be edited while nothing is paid on it.
--
-- Editing an invoiced Package and changing its difference line were allowed only while the payment state was OPEN. An
-- invoice that passes its due date becomes OVERDUE with nothing paid, and was refused with "This invoice already has a
-- payment or credit applied", which was not true.
--
-- OVERDUE is now accepted as OPEN is. PARTIALLY_PAID, PAID, CLOSED, VOIDED and DELETED are still refused, and so is any
-- invoice whose balance is not its total. The Edge Function still reads the invoice in QuickBooks before each change.
--
-- Both functions are rebuilt from their own definition with that one condition replaced, so nothing else moves.

begin;

set local lock_timeout = '5s';

do $migration$
declare
  v_function regprocedure;
  v_definition text;
  v_old constant text := 'v_sync.qbo_state <> ''OPEN''';
  v_new constant text := 'v_sync.qbo_state not in (''OPEN'', ''OVERDUE'')';
begin
  foreach v_function in array array[
    'valtrim.edit_invoiced_draw_package(uuid, bigint, jsonb, jsonb, jsonb, text, text, boolean, jsonb)'::regprocedure,
    'valtrim.set_invoice_difference(uuid, bigint, text, numeric, text, boolean)'::regprocedure
  ]
  loop
    v_definition := pg_get_functiondef(v_function);
    if (length(v_definition) - length(replace(v_definition, v_old, ''))) / length(v_old) <> 1 then
      raise exception 'The payment state condition of % is not the expected one', v_function;
    end if;
    execute replace(v_definition, v_old, v_new);
  end loop;
end;
$migration$;

commit;
