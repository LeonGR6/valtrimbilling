-- KB Orders: what its AI needs (the kb-portal-ai Edge Function), and what a person confirms.
--
-- The AI never writes. It answers with a proposal or an explanation, and the database, not the AI, decides:
--
--   an instruction   the AI turns an Admin's words into a rule of a closed shape. private.kb_portal_rule() refuses
--                    anything else, preview_kb_portal_rule() says what it would do now, and nothing happens until
--                    the Admin saves it (save_kb_portal_rule). A saved rule is applied by the database, without AI.
--   a changed page   when KB Home moves or renames the columns of its list, the AI proposes which one is which.
--                    check_kb_portal_layout() reads the sample that way and compares it with the orders already
--                    saved; only a way that gives the same values can be approved (save_kb_portal_layout).
--   an odd Lot       kb_portal_lot_facts() gathers what Valtrim knows of a Lot, to explain it in words.
--   Ask Valtrim      the views kb_home_orders and kb_home_lots, which only Admins get rows from.
--
-- Everything here is for Admins, with their own session. No rule changes a price, a Lot, a Package or KB Home.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------------------------------------------
-- Rules

-- A rule in its only valid shape, or an error a person can read.
create function private.kb_portal_rule(p_rule jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- Above this a difference is always looked into, one by one.
  c_max_difference constant numeric := 250;
  v_kind text := p_rule ->> 'kind';
  v_division text := nullif(btrim(p_rule ->> 'division'), '');
  v_community text := nullif(btrim(p_rule ->> 'communityId'), '');
  v_lots jsonb;
  v_types jsonb;
  v_scope jsonb;
  v_events jsonb;
  v_only jsonb;
  v_contains text := nullif(btrim(p_rule ->> 'contains'), '');
  v_note text := nullif(btrim(p_rule ->> 'note'), '');
  v_min numeric;
  v_max numeric;
  v_amount numeric;
  v_draw integer;
  v_list text;
begin
  if jsonb_typeof(p_rule) is distinct from 'object' or v_kind is null
     or v_kind not in ('ACCEPT_DIFFERENCE', 'NO_REVIEW', 'DRAW', 'NOTE') then
    raise exception 'That is not a rule KB Orders knows.' using errcode = '22023';
  end if;
  foreach v_list in array array['lots', 'types', 'events', 'onlyFields'] loop
    if coalesce(jsonb_typeof(p_rule -> v_list), 'null') not in ('array', 'null') then
      raise exception 'That is not a rule KB Orders knows.' using errcode = '22023';
    end if;
  end loop;
  begin
    v_min := (p_rule ->> 'minAmount')::numeric;
    v_max := (p_rule ->> 'maxAmount')::numeric;
    v_amount := (p_rule ->> 'maxDifference')::numeric;
    v_draw := (p_rule ->> 'drawNumber')::integer;
  exception when others then
    raise exception 'An amount of the rule is not a number.' using errcode = '22023';
  end;

  -- Where it applies.
  if v_division is not null and not exists (select 1 from valtrim.kb_portal_divisions where code = v_division) then
    raise exception 'Unknown KB Home division.' using errcode = '22023';
  end if;
  if v_community is not null then
    select min(c.division) into v_division from valtrim.kb_portal_communities c
    where c.community_id = v_community and (v_division is null or c.division = v_division)
    having count(*) = 1;
    if v_division is null then
      raise exception 'Unknown KB Home community.' using errcode = '22023';
    end if;
  end if;
  select coalesce(jsonb_agg(distinct private.spconnect_lot_key(item)), '[]') into v_lots
  from jsonb_array_elements_text(coalesce(nullif(p_rule -> 'lots', 'null'), '[]')) as item where btrim(item) <> '';
  if jsonb_array_length(v_lots) > 0 and v_community is null then
    raise exception 'A rule for some Lots needs their community.' using errcode = '22023';
  end if;
  v_scope := jsonb_build_object('kind', v_kind, 'division', v_division, 'communityId', v_community, 'lots', v_lots);

  if v_kind = 'ACCEPT_DIFFERENCE' then
    if v_amount is null or v_amount <= 0 or v_amount > c_max_difference then
      raise exception 'Say how many dollars of difference are fine, up to $%.', c_max_difference using errcode = '22023';
    end if;
    return v_scope || jsonb_build_object(
      'maxDifference', v_amount,
      'direction', case when p_rule ->> 'direction' in ('KB_LOWER', 'KB_HIGHER') then p_rule ->> 'direction' else 'ANY' end
    );
  end if;

  if v_kind = 'DRAW' then
    if v_division is null or v_community is not null or coalesce(p_rule ->> 'paySequence', '') !~ '^[0-9]{1,6}$' then
      raise exception 'A Draw rule needs the division and the Pay Seq of KB Home.' using errcode = '22023';
    end if;
    if exists (select 1 from private.kb_portal_draws() known where known.division = v_division and known.pay_sequence = p_rule ->> 'paySequence') then
      raise exception 'Pay Seq % of that division already has a Draw.', p_rule ->> 'paySequence' using errcode = '22023';
    end if;
    if v_draw is null or not exists (
      select 1 from valtrim.kb_portal_communities c
      join valtrim.jobs job on job.id = c.job_id
      join valtrim.billing_draws draw on draw.setup_version_id = job.billing_setup_version_id
      where c.division = v_division and draw.draw_number = v_draw
    ) then
      raise exception 'The Jobs of that division have no such Draw.' using errcode = '22023';
    end if;
    return v_scope || jsonb_build_object('paySequence', p_rule ->> 'paySequence', 'drawNumber', v_draw);
  end if;

  -- NO_REVIEW and NOTE: which orders.
  select coalesce(jsonb_agg(distinct item), '[]') into v_types
  from jsonb_array_elements_text(coalesce(nullif(p_rule -> 'types', 'null'), '[]')) as item;
  if exists (select 1 from jsonb_array_elements_text(v_types) as item where item not in ('Work Order', 'Field PO', 'Customer Service')) then
    raise exception 'KB Home has Work Orders, Field POs and Customer Service orders only.' using errcode = '22023';
  end if;
  if char_length(v_contains) > 100 then
    raise exception 'The words to look for are too long.' using errcode = '22023';
  end if;
  if v_min > v_max then
    raise exception 'The lowest amount is over the highest one.' using errcode = '22023';
  end if;
  v_scope := v_scope || jsonb_build_object('types', v_types, 'contains', v_contains, 'minAmount', v_min, 'maxAmount', v_max);

  if v_kind = 'NOTE' then
    if v_note is null or char_length(v_note) > 300 then
      raise exception 'Say what to show next to those orders, in 300 characters at most.' using errcode = '22023';
    end if;
    return v_scope || jsonb_build_object('note', v_note);
  end if;

  select coalesce(jsonb_agg(distinct item), '[]') into v_events
  from jsonb_array_elements_text(coalesce(nullif(p_rule -> 'events', 'null'), '[]')) as item;
  if jsonb_array_length(v_events) = 0
     or exists (select 1 from jsonb_array_elements_text(v_events) as item where item not in ('NEW', 'CHANGED', 'GONE')) then
    raise exception 'Say if the rule is for new, changed or gone orders.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(distinct item), '[]') into v_only
  from jsonb_array_elements_text(coalesce(nullif(p_rule -> 'onlyFields', 'null'), '[]')) as item;
  if v_only ? 'amount' then
    raise exception 'A changed amount always has to be reviewed.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements_text(v_only) as item
    where item not in ('community', 'lot', 'address', 'description', 'type', 'dateSent', 'paySequence')
  ) or (jsonb_array_length(v_only) > 0 and not v_events ? 'CHANGED') then
    raise exception 'KB Orders cannot tell that kind of change.' using errcode = '22023';
  end if;
  if v_events ? 'GONE' and (jsonb_array_length(v_types) = 0 or v_types ? 'Work Order') then
    raise exception 'A Work Order that KB Home takes away always has to be reviewed.' using errcode = '22023';
  end if;
  return v_scope || jsonb_build_object('events', v_events, 'onlyFields', v_only);
end;
$$;

-- What a rule would do right now, before anyone saves it: { rule, count, examples }.
create function valtrim.preview_kb_portal_rule(p_rule jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_rule jsonb;
  v_count integer;
  v_examples jsonb;
begin
  perform private.require_kb_portal_admin();
  v_rule := private.kb_portal_rule(p_rule);

  if v_rule ->> 'kind' = 'ACCEPT_DIFFERENCE' then
    with hit as (
      select format('Job %s · Lot %s', lot.job_code, lot.lot_key) as place, lot.difference
      from private.kb_portal_lots(v_rule ->> 'division', v_rule ->> 'communityId') lot
      where private.kb_portal_rule_accepts(v_rule, lot.division, lot.community_id, lot.lot_key, lot.status, lot.difference, lot.draws)
    )
    select count(*), jsonb_agg(jsonb_build_object('place', place, 'amount', difference) order by place) filter (where position <= 5)
    into v_count, v_examples
    from (select hit.*, row_number() over (order by place) as position from hit) numbered;
  else
    with hit as (
      select format('%s · Lot %s · %s', c.name, o.lot_key, o.description) as place, o.amount, o.date_sent, o.order_number
      from valtrim.kb_portal_orders o
      join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
      where case v_rule ->> 'kind'
        when 'NO_REVIEW' then private.kb_portal_order_rule(o) is null and private.kb_portal_rule_reviews(v_rule, o)
        when 'NOTE' then o.attention is not null and private.kb_portal_rule_fits(v_rule, o)
        else o.type = 'Work Order' and o.gone_at is null and o.division = v_rule ->> 'division' and o.pay_sequence = v_rule ->> 'paySequence'
      end
    )
    select count(*), jsonb_agg(jsonb_build_object('place', place, 'amount', amount) order by position) filter (where position <= 5)
    into v_count, v_examples
    from (select hit.*, row_number() over (order by date_sent desc nulls last, order_number desc) as position from hit) numbered;
  end if;
  return jsonb_build_object('rule', v_rule, 'count', v_count, 'examples', coalesce(v_examples, '[]'));
end;
$$;

create function valtrim.save_kb_portal_rule(p_instruction text, p_rule jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  perform private.require_kb_portal_admin();
  if coalesce(btrim(p_instruction), '') = '' or char_length(btrim(p_instruction)) > 1000 then
    raise exception 'Write the instruction, in 1,000 characters at most.' using errcode = '22023';
  end if;
  begin
    insert into valtrim.kb_portal_rules (instruction, rule, created_by)
    values (btrim(p_instruction), private.kb_portal_rule(p_rule), (select auth.uid()))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'There is already a rule like this one.' using errcode = '22023';
  end;
  return v_id;
end;
$$;

-- What the rule took care of comes back. The rule is kept, so it can be known who asked for it.
create function valtrim.stop_kb_portal_rule(p_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  update valtrim.kb_portal_rules set stopped_at = now(), stopped_by = (select auth.uid())
  where id = p_id and stopped_at is null;
end;
$$;

create function valtrim.kb_portal_rule_list()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', r.id, 'instruction', r.instruction, 'rule', r.rule, 'createdAt', r.created_at, 'createdBy', person.name
    ) order by r.id desc)
    from valtrim.kb_portal_rules r
    left join valtrim.app_users person on person.id = r.created_by
    where r.stopped_at is null
  ), '[]');
end;
$$;

-- The names the AI has to know to understand an instruction. No order, amount or person.
create function valtrim.kb_portal_rule_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return jsonb_build_object(
    'divisions', (select jsonb_agg(jsonb_build_object('code', d.code, 'name', d.name) order by d.code) from valtrim.kb_portal_divisions d),
    'communities', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.community_id, 'division', c.division, 'name', c.name, 'job', job.code, 'jobCommunity', job.community) order by c.name)
      from valtrim.kb_portal_communities c left join valtrim.jobs job on job.id = c.job_id
    ), '[]'),
    'draws', (
      select jsonb_agg(jsonb_build_object('division', known.division, 'paySequence', known.pay_sequence, 'drawNumber', known.draw_number) order by known.division, known.draw_number)
      from private.kb_portal_draws() known
    ),
    'paySequencesWithoutDraw', coalesce((
      select jsonb_agg(jsonb_build_object('division', unknown.division, 'paySequence', unknown.pay_sequence, 'description', unknown.description))
      from (
        select o.division, o.pay_sequence, min(o.description) as description from valtrim.kb_portal_orders o
        where o.type = 'Work Order' and o.gone_at is null
          and not exists (select 1 from private.kb_portal_draws() known where known.division = o.division and known.pay_sequence = o.pay_sequence)
        group by o.division, o.pay_sequence order by count(*) desc limit 30
      ) unknown
    ), '[]'),
    'descriptions', coalesce((
      select jsonb_agg(jsonb_build_object('type', used.type, 'description', used.description))
      from (
        select o.type, o.description from valtrim.kb_portal_orders o group by o.type, o.description order by count(*) desc limit 60
      ) used
    ), '[]')
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- A Lot, with all that can explain it

create function valtrim.kb_portal_lot_facts(p_division text, p_community_id text, p_lot_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_lot record;
  v_matching bigint[];
  v_other_lots jsonb;
begin
  perform private.require_kb_portal_admin();
  select * into v_lot from private.kb_portal_lots(p_division, p_community_id, p_lot_key) limit 1;
  -- The other Lots of the Job KB Home ordered whole or in part, to see what the odd ones have in common; and the
  -- Lots of every Job of the division that match, to see which prices KB Home agrees with.
  select array_agg(other.lot_id) filter (where other.status = 'MATCHES'),
    jsonb_agg(jsonb_build_object(
      'lot', other.lot_key, 'plan', other.plan_name, 'status', other.status, 'difference', other.difference,
      'options', coalesce((
        select jsonb_agg(plan_option.code order by plan_option.code) from valtrim.lot_options chosen
        join valtrim.plan_options plan_option on plan_option.id = chosen.option_id where chosen.lot_id = other.lot_id
      ), '[]')
    ) order by other.lot_key) filter (where other.job_id = v_lot.job_id and other.lot_id is distinct from v_lot.lot_id)
  into v_matching, v_other_lots
  from private.kb_portal_lots(p_division) other
  where other.status in ('MATCHES', 'WAITING', 'DIFFERENT');
  return jsonb_build_object(
    'lot', case when v_lot.lot_key is not null then jsonb_build_object(
      'community', v_lot.community_name, 'job', v_lot.job_code, 'lot', v_lot.lot_key, 'phase', v_lot.phase_code, 'plan', v_lot.plan_name,
      'status', v_lot.status, 'planPrice', v_lot.plan_price, 'options', v_lot.options_amount, 'optionsDraw', v_lot.options_draw,
      'expected', v_lot.expected_total, 'kb', v_lot.kb_total, 'difference', v_lot.difference, 'draws', coalesce(v_lot.draws, '[]')
    ) end,
    'orders', coalesce((
      select jsonb_agg(jsonb_build_object(
        'order', o.order_number, 'description', o.description, 'type', o.type, 'amount', o.amount, 'sent', o.date_sent,
        'paySequence', o.pay_sequence, 'draw', known.draw_number, 'gone', o.gone_at::date, 'attention', o.attention,
        'changes', coalesce((
          select jsonb_agg(jsonb_build_object('kind', change.kind, 'fields', change.fields, 'on', change.changed_at::date) order by change.id)
          from valtrim.kb_portal_order_changes change where change.order_number = o.order_number
        ), '[]')
      ) order by o.date_sent, o.order_number)
      from valtrim.kb_portal_orders o
      left join private.kb_portal_draws() known on known.division = o.division and known.pay_sequence = o.pay_sequence and o.type = 'Work Order'
      where o.division = p_division and o.community_id = p_community_id and o.lot_key = p_lot_key
    ), '[]'),
    'options', coalesce((
      select jsonb_agg(jsonb_build_object(
        'code', plan_option.code, 'name', plan_option.name, 'quantity', chosen.quantity, 'price', price.price,
        'otherPrices', coalesce((
          select jsonb_agg(jsonb_build_object('price', other.price, 'from', other.effective_from, 'to', other.effective_to) order by other.effective_from)
          from valtrim.option_prices other
          where other.option_id = chosen.option_id and other.id <> chosen.option_price_id and other.price is distinct from price.price
        ), '[]'),
        -- The same Option in the other Jobs of the Builder, and how many Lots with that price match KB Home.
        'otherJobs', coalesce((
          select jsonb_agg(jsonb_build_object('job', elsewhere.code, 'price', elsewhere.price, 'matchingLots', elsewhere.matching) order by elsewhere.code)
          from (
            select other_job.code, other.price,
              count(distinct lot_option.lot_id) filter (where lot_option.lot_id = any (v_matching)) as matching
            from valtrim.jobs this_job
            join valtrim.jobs other_job on other_job.builder_id = this_job.builder_id and other_job.id <> this_job.id and other_job.is_active
            join valtrim.plans other_plan on other_plan.job_id = other_job.id
            join valtrim.plan_options same on same.plan_id = other_plan.id and same.code = plan_option.code
            join valtrim.option_prices other on other.option_id = same.id and other.effective_to is null
            left join valtrim.lot_options lot_option on lot_option.option_price_id = other.id
            where this_job.id = v_lot.job_id and other.price is distinct from price.price
            group by other_job.code, other.price
          ) elsewhere
        ), '[]')
      ) order by plan_option.code)
      from valtrim.lot_options chosen
      join valtrim.plan_options plan_option on plan_option.id = chosen.option_id
      left join valtrim.option_prices price on price.id = chosen.option_price_id
      where chosen.lot_id = v_lot.lot_id
    ), '[]'),
    'otherPlanPrices', coalesce((
      select jsonb_agg(jsonb_build_object('price', other.base_price, 'from', other.effective_from, 'to', other.effective_to) order by other.effective_from)
      from valtrim.plan_prices other
      join valtrim.lots lot on lot.id = v_lot.lot_id and lot.plan_id = other.plan_id
      where other.id is distinct from lot.plan_price_id and other.base_price is distinct from v_lot.plan_price
    ), '[]'),
    'otherLots', coalesce(v_other_lots, '[]')
  );
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- The list of orders with other columns

create function valtrim.kb_portal_changed_page()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform private.require_kb_portal_admin();
  return (
    select jsonb_build_object('id', sample.id, 'columns', to_jsonb(sample.columns), 'rows', sample.rows, 'takenAt', sample.taken_at)
    from valtrim.kb_portal_page_samples sample where sample.id = private.kb_portal_open_sample()
  );
end;
$$;

-- One cell the way the reader reads it, as text that can be compared; null when it cannot be read.
create function private.kb_portal_cell(p_field text, p_text text)
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_text text := btrim(coalesce(p_text, ''));
begin
  if p_field = 'amount' then
    if v_text !~ '^(\(-?\$?[0-9,]*\.[0-9]{2}\)|-?\$?[0-9,]*\.[0-9]{2})$' then
      return null;
    end if;
    return (regexp_replace(v_text, '[^0-9.]', '', 'g')::numeric * case when v_text ~ '[(-]' then -1 else 1 end)::numeric(14, 2)::text;
  elsif p_field in ('dateSent', 'dateViewed') then
    if v_text = '' then
      return '';
    elsif v_text !~ '^\d{2}/\d{2}/\d{2}$' then
      return null;
    end if;
    return to_date(v_text, 'MM/DD/YY')::text;
  elsif p_field = 'orderNumber' then
    return case when v_text ~ '^[0-9]+$' then v_text end;
  elsif p_field in ('community', 'lot', 'description', 'type') then
    return nullif(v_text, '');
  end if;
  return v_text;
exception when others then
  return null;
end;
$$;

-- Reads the sample with each field in the position given ({ "amount": 6, ... }) and compares it with the orders
-- already saved: { ok, problems, compared }. A field is right when 8 of 10 known orders have the same value
-- (an order may have changed since), so two columns that look alike cannot be taken one for the other.
create function valtrim.check_kb_portal_layout(p_sample_id bigint, p_fields jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  c_required constant text[] := array['orderNumber', 'community', 'lot', 'address', 'description', 'amount', 'type', 'dateSent', 'paySequence'];
  c_optional constant text[] := array['tract', 'dateViewed', 'currentSequence'];
  -- What KB Home does not change on its own, and is therefore compared.
  c_compared constant text[] := array['lot', 'address', 'description', 'amount', 'type', 'dateSent', 'paySequence', 'tract'];
  v_sample valtrim.kb_portal_page_samples;
  v_field text;
  v_row jsonb;
  v_position integer;
  v_order valtrim.kb_portal_orders;
  v_saved text;
  v_known integer := 0;
  v_same integer;
  v_problems text[] := '{}';
begin
  perform private.require_kb_portal_admin();
  select * into v_sample from valtrim.kb_portal_page_samples where id = p_sample_id;
  if not found or jsonb_typeof(p_fields) is distinct from 'object' then
    raise exception 'That page is no longer there.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_each(p_fields) as field
    where field.key <> all (c_required || c_optional) or jsonb_typeof(field.value) <> 'number'
      or field.value::text !~ '^[0-9]{1,2}$' or field.value::text::integer >= cardinality(v_sample.columns)
  ) or (select count(*) <> count(distinct value) from jsonb_each(p_fields)) then
    raise exception 'The columns proposed are not valid.' using errcode = '22023';
  end if;
  foreach v_field in array c_required loop
    if not p_fields ? v_field then
      v_problems := v_problems || format('No column has the %s.', v_field);
    end if;
  end loop;
  if cardinality(v_problems) > 0 then
    return jsonb_build_object('ok', false, 'problems', to_jsonb(v_problems), 'compared', 0);
  end if;

  select count(*) into v_known
  from jsonb_array_elements(v_sample.rows) as item
  join valtrim.kb_portal_orders o on o.order_number = btrim(item ->> (p_fields ->> 'orderNumber')::integer) and o.division = v_sample.division;
  if v_known = 0 then
    v_problems := v_problems || 'None of these orders is saved in Valtrim, so there is nothing to compare them with.'::text;
  end if;

  for v_field, v_position in select key, value::text::integer from jsonb_each(p_fields) loop
    v_same := 0;
    for v_row in select * from jsonb_array_elements(v_sample.rows) loop
      if private.kb_portal_cell(v_field, v_row ->> v_position) is null then
        v_problems := v_problems || format('"%s" cannot be read as the %s.', left(coalesce(v_row ->> v_position, ''), 40), v_field);
        exit;
      end if;
      select * into v_order from valtrim.kb_portal_orders o
      where o.order_number = btrim(v_row ->> (p_fields ->> 'orderNumber')::integer) and o.division = v_sample.division;
      if found then
        v_saved := case v_field
          when 'lot' then v_order.lot when 'address' then v_order.address when 'description' then v_order.description
          when 'amount' then v_order.amount::text when 'type' then v_order.type when 'tract' then v_order.tract
          when 'dateSent' then coalesce(v_order.date_sent::text, '') when 'paySequence' then v_order.pay_sequence
        end;
        if private.kb_portal_cell(v_field, v_row ->> v_position) = btrim(v_saved) then
          v_same := v_same + 1;
        end if;
      end if;
    end loop;
    if v_field = any (c_compared) and v_known > 0 and v_same < v_known * 0.8 then
      v_problems := v_problems || format('The %s is not the one saved in %s of %s orders.', v_field, v_known - v_same, v_known);
    end if;
  end loop;
  return jsonb_build_object('ok', cardinality(v_problems) = 0, 'problems', to_jsonb(v_problems), 'compared', v_known);
end;
$$;

-- From the next read on, a list with these headings is read this way.
create function valtrim.save_kb_portal_layout(p_sample_id bigint, p_fields jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_check jsonb;
begin
  perform private.require_kb_portal_admin();
  v_check := valtrim.check_kb_portal_layout(p_sample_id, p_fields);
  if not (v_check ->> 'ok')::boolean then
    raise exception 'The list cannot be read that way: %', v_check -> 'problems' ->> 0 using errcode = '22023';
  end if;
  insert into valtrim.kb_portal_layouts (sample_id, columns, fields, approved_by)
  select sample.id, sample.columns, p_fields, (select auth.uid()) from valtrim.kb_portal_page_samples sample where sample.id = p_sample_id
  on conflict (columns) do update
  set sample_id = excluded.sample_id, fields = excluded.fields, approved_by = excluded.approved_by, approved_at = now();
end;
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Ask Valtrim: valtrim.assistant_schema() tells the model about every view the caller can read. The tables stay
-- closed; these two give rows to Admins only, whoever reads them.

create function private.kb_portal_assistant_orders()
returns table (
  order_number text, division text, community text, job_id bigint, job_code text, lot_number text, address text, description text,
  order_type text, amount numeric, draw_number integer, date_sent date, date_viewed date, first_seen_at timestamptz,
  gone_at timestamptz, to_review text
)
language sql
stable
security definer
set search_path = ''
as $$
  select o.order_number, division.name, c.name, c.job_id, job.code, o.lot_key, o.address, o.description, o.type, o.amount,
    case when o.type = 'Work Order' then known.draw_number end, o.date_sent, o.date_viewed, o.first_seen_at, o.gone_at,
    case when private.kb_portal_order_rule(o) is null then o.attention end
  from valtrim.kb_portal_orders o
  join valtrim.kb_portal_divisions division on division.code = o.division
  join valtrim.kb_portal_communities c on c.division = o.division and c.community_id = o.community_id
  left join valtrim.jobs job on job.id = c.job_id
  left join private.kb_portal_draws() known on known.division = o.division and known.pay_sequence = o.pay_sequence
  where (select private.has_app_role('ADMIN'))
$$;

create function private.kb_portal_assistant_lots()
returns table (
  division text, community text, job_id bigint, job_code text, lot_id bigint, lot_number text, phase_code text, plan_name text,
  status text, valtrim_expected numeric, kb_total numeric, difference numeric, options_amount numeric, last_order_sent date, checked boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select division.name, lot.community_name, lot.job_id, lot.job_code, lot.lot_id, lot.lot_key, lot.phase_code, lot.plan_name,
    lot.status, lot.expected_total, lot.kb_total, lot.difference, lot.options_amount, lot.last_sent,
    exists (
      select 1 from valtrim.kb_portal_lot_checks done
      where done.division = lot.division and done.community_id = lot.community_id and done.lot_key = lot.lot_key
        and done.status = lot.status and done.difference is not distinct from lot.difference
    ) or exists (
      select 1 from valtrim.kb_portal_rules r
      where r.stopped_at is null
        and private.kb_portal_rule_accepts(r.rule, lot.division, lot.community_id, lot.lot_key, lot.status, lot.difference, lot.draws)
    )
  from private.kb_portal_lots() lot
  join valtrim.kb_portal_divisions division on division.code = lot.division
  where (select private.has_app_role('ADMIN'))
$$;

create view valtrim.kb_home_orders with (security_invoker = true) as select * from private.kb_portal_assistant_orders();
create view valtrim.kb_home_lots with (security_invoker = true) as select * from private.kb_portal_assistant_lots();

comment on view valtrim.kb_home_orders is 'Orders of the KB Home trade partner portal as last read (one row per KB order). Not invoices: what KB Home ordered, not what Valtrim billed. Admins only.';
comment on column valtrim.kb_home_orders.job_id is 'The Valtrim Job of the community (jobs.id); null when it has none.';
comment on column valtrim.kb_home_orders.order_type is 'Work Order (a Draw), Field PO or Customer Service.';
comment on column valtrim.kb_home_orders.draw_number is 'The Draw a Work Order pays; null when unknown.';
comment on column valtrim.kb_home_orders.first_seen_at is 'When Valtrim first read it, which can be long after date_sent.';
comment on column valtrim.kb_home_orders.gone_at is 'Set when KB Home no longer shows the order (maybe cancelled): leave those out of totals.';
comment on column valtrim.kb_home_orders.to_review is 'NEW, CHANGED or GONE while nobody has reviewed it; null when there is nothing to review.';
comment on view valtrim.kb_home_lots is 'KB Home orders against what Valtrim expects, Lot by Lot, for the communities with a Job. Admins only.';
comment on column valtrim.kb_home_lots.status is 'MATCHES; DIFFERENT (a Draw has another amount); WAITING (some Draw has no order yet); NOT_ORDERED (no order at all); NO_LOT (not in Valtrim); UNKNOWN_ORDER; SEVERAL_LOTS; NO_PRICE.';
comment on column valtrim.kb_home_lots.valtrim_expected is 'Plan price plus Options of the Lot in Valtrim.';
comment on column valtrim.kb_home_lots.kb_total is 'Sum of the KB Home Work Orders of the Lot so far.';
comment on column valtrim.kb_home_lots.difference is 'KB Home minus Valtrim, only over the Draws already ordered; a dollar per Draw is rounding.';
comment on column valtrim.kb_home_lots.checked is 'A person looked into the difference, or a rule accepts it.';

-- ---------------------------------------------------------------------------------------------------------
-- AI usage counts this feature too

alter table valtrim.ai_usage drop constraint ai_usage_feature;
alter table valtrim.ai_usage add constraint ai_usage_feature
  check (feature in ('po_read', 'billing_assistant', 'payment_schedule', 'release_template', 'price_list', 'kb_orders'));
comment on column valtrim.ai_usage.feature is
  'po_read = Purchase Order reader, billing_assistant = Ask Valtrim, payment_schedule = Payment Schedule reading, release_template = Release template analysis, price_list = Price list import, kb_orders = KB Orders.';

-- ---------------------------------------------------------------------------------------------------------
-- Grants

revoke all on function
  private.kb_portal_rule(jsonb), private.kb_portal_cell(text, text),
  private.kb_portal_assistant_orders(), private.kb_portal_assistant_lots(),
  valtrim.preview_kb_portal_rule(jsonb), valtrim.save_kb_portal_rule(text, jsonb), valtrim.stop_kb_portal_rule(bigint),
  valtrim.kb_portal_rule_list(), valtrim.kb_portal_rule_context(), valtrim.kb_portal_lot_facts(text, text, text),
  valtrim.kb_portal_changed_page(), valtrim.check_kb_portal_layout(bigint, jsonb), valtrim.save_kb_portal_layout(bigint, jsonb)
from public, anon, authenticated;

grant execute on function
  private.kb_portal_assistant_orders(), private.kb_portal_assistant_lots(),
  valtrim.preview_kb_portal_rule(jsonb), valtrim.save_kb_portal_rule(text, jsonb), valtrim.stop_kb_portal_rule(bigint),
  valtrim.kb_portal_rule_list(), valtrim.kb_portal_rule_context(), valtrim.kb_portal_lot_facts(text, text, text),
  valtrim.kb_portal_changed_page(), valtrim.check_kb_portal_layout(bigint, jsonb), valtrim.save_kb_portal_layout(bigint, jsonb)
to authenticated;

revoke all on table valtrim.kb_home_orders, valtrim.kb_home_lots from public, anon, authenticated;
grant select on table valtrim.kb_home_orders, valtrim.kb_home_lots to authenticated;

commit;
