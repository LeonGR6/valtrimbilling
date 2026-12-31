-- The option a Purchase Order line stands for, when the Plan has several with the same code.
--
-- A Plan can carry one code more than once (a door in two styles). When the PDF's description does not say which one, the
-- line was left as AMBIGUOUS_OPTION even though the Lot had one of them selected. That one is now the line's option.
--
-- The order is: the option the description chose, the only active option with the code, and then the only one of them
-- that the Lot has selected. With none or more than one selected it is still AMBIGUOUS_OPTION. Importing options and
-- "Use PDF price" read this comparison, so they follow it.
--
-- The function is rebuilt from its own definition with two checked replacements, so nothing else moves.

begin;

set local lock_timeout = '5s';

do $migration$
declare
  v_definition text := pg_get_functiondef('valtrim.compare_purchase_orders(bigint)'::regprocedure);
  v_count_old constant text := '      (array_agg(option.id order by option.id))[1] as only_id
    from valtrim.plan_options option
';
  v_count_new constant text := '      (array_agg(option.id order by option.id))[1] as only_id,
      -- Of those with the code, the ones this Lot has selected.
      count(on_lot.option_id) as on_lot_total,
      (array_agg(on_lot.option_id) filter (where on_lot.option_id is not null))[1] as on_lot_id
    from valtrim.plan_options option
    left join valtrim.lot_options on_lot
      on on_lot.lot_id = lot.id and on_lot.option_id = option.id
';
  v_choice_old constant text := '    when candidates.total = 1 then candidates.only_id
';
  v_choice_new constant text := '    when candidates.total = 1 then candidates.only_id
    when candidates.on_lot_total = 1 then candidates.on_lot_id
';
begin
  if (length(v_definition) - length(replace(v_definition, v_count_old, ''))) / length(v_count_old) <> 1
     or (length(v_definition) - length(replace(v_definition, v_choice_old, ''))) / length(v_choice_old) <> 1 then
    raise exception 'valtrim.compare_purchase_orders is not the expected one';
  end if;
  execute replace(replace(v_definition, v_count_old, v_count_new), v_choice_old, v_choice_new);
end;
$migration$;

commit;
