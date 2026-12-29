begin;

-- The number of a Package without the zeros in front: DP-424, not DP-00000424. The same sequence goes on. What was
-- already issued keeps the old one: files, sent emails, the invoices in QuickBooks and their references, the history.

-- A new Package. The four functions change only in that expression; their grants stay.
alter table valtrim.draw_packages
  alter column package_number set default 'DP-' || nextval('valtrim.draw_package_number_seq')::text;

do $$
declare
  v_old constant text := 'lpad(nextval(''valtrim.draw_package_number_seq'')::text, 8, ''0'')';
  v_function regprocedure;
  v_definition text;
begin
  foreach v_function in array array[
    'private.create_change_order_package(bigint,text)',
    'private.create_options_package(bigint,jsonb,date,text)',
    'private.create_price_adjustment_package(bigint,bigint[],text)',
    'private.create_retention_release_package(bigint,bigint,text)'
  ]::regprocedure[] loop
    v_definition := pg_get_functiondef(v_function);
    if array_length(string_to_array(v_definition, v_old), 1) is distinct from 2 then
      raise exception '% does not make its number as expected', v_function;
    end if;
    execute replace(v_definition, v_old, 'nextval(''valtrim.draw_package_number_seq'')::text');
  end loop;
end
$$;

-- The ones there are, with the copies of their number. Nobody worked on them: no history, no new "updated at".
alter table valtrim.draw_packages disable trigger draw_packages_activity_history;
alter table valtrim.draw_packages disable trigger draw_packages_set_updated_at;
alter table valtrim.price_adjustment_lines disable trigger price_adjustment_lines_immutable;

update valtrim.draw_packages
set package_number = regexp_replace(package_number, '^([A-Z]{2}-)0+(\d+)$', '\1\2')
where package_number ~ '^[A-Z]{2}-0+\d+$';
update valtrim.price_adjustment_lines
set source_package_number = regexp_replace(source_package_number, '^([A-Z]{2}-)0+(\d+)$', '\1\2')
where source_package_number ~ '^[A-Z]{2}-0+\d+$';
update valtrim.package_price_differences
set package_number = regexp_replace(package_number, '^([A-Z]{2}-)0+(\d+)$', '\1\2')
where package_number ~ '^[A-Z]{2}-0+\d+$';
update valtrim.phase_price_recalculation_packages
set package_number = regexp_replace(package_number, '^([A-Z]{2}-)0+(\d+)$', '\1\2')
where package_number ~ '^[A-Z]{2}-0+\d+$';

alter table valtrim.draw_packages enable trigger draw_packages_activity_history;
alter table valtrim.draw_packages enable trigger draw_packages_set_updated_at;
alter table valtrim.price_adjustment_lines enable trigger price_adjustment_lines_immutable;

commit;
