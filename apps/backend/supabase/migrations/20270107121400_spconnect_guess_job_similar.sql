-- Hyphen subdivision -> Valtrim Job: accept plurals and small spelling differences.
--
-- "ECHO HIGHLANDS" in Hyphen did not find the Job "ECHO HIGHLAND", because the guess only took
-- the community as whole words of the subdivision. The guess now tries three levels, from the
-- strictest to the loosest, and stops at the first level that finds any Job:
--   1. every word of the community is a word of the subdivision (as before);
--   2. the same, with plural words read as singular (HIGHLANDS = HIGHLAND);
--   3. the same, but a word of 5 letters or more may differ by one letter (a typo).
-- A level that finds two or more Jobs gives no guess: an Admin chooses the Job by hand.
-- Guessed subdivisions without a Job are guessed again, and their orders linked again.

begin;

-- 'HIGHLANDS' -> 'HIGHLAND'. Short words (BUS, GAS) and words ending in SS stay as they are.
create or replace function private.spconnect_singular(p_word text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when length(p_word) > 3 and p_word like '%S' and p_word not like '%SS' then left(p_word, -1)
    else p_word
  end;
$$;

-- Words of a name, upper case, letters and digits only.
create or replace function private.spconnect_word_list(p_value text)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(word order by ordinality), '{}')
  from unnest(regexp_split_to_array(btrim(private.spconnect_words(p_value)), ' +'))
    with ordinality as words(word, ordinality)
  where word <> '';
$$;

-- True when two words differ by at most one letter added, removed or changed.
create or replace function private.spconnect_one_letter_apart(p_a text, p_b text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_short text;
  v_long text;
  i integer := 1;
begin
  if p_a = p_b then
    return true;
  end if;
  if abs(length(p_a) - length(p_b)) > 1 then
    return false;
  end if;
  if length(p_a) <= length(p_b) then
    v_short := p_a;
    v_long := p_b;
  else
    v_short := p_b;
    v_long := p_a;
  end if;

  while i <= length(v_short) and substr(v_short, i, 1) = substr(v_long, i, 1) loop
    i := i + 1;
  end loop;

  if length(v_short) = length(v_long) then
    return substr(v_short, i + 1) = substr(v_long, i + 1);
  end if;
  return substr(v_short, i) = substr(v_long, i + 1);
end;
$$;

-- Does the community match the subdivision at this level (1, 2 or 3)?
create or replace function private.spconnect_community_matches(
  p_community text,
  p_subdivision text,
  p_level integer
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  with community_words as (
    select word from unnest(private.spconnect_word_list(p_community)) as c(word)
  ),
  subdivision_words as (
    select word from unnest(private.spconnect_word_list(p_subdivision)) as s(word)
  )
  select case
    when p_level = 1 then
      position(private.spconnect_words(p_community) in private.spconnect_words(p_subdivision)) > 0
    else
      exists (select 1 from community_words)
      and not exists (
        select 1
        from community_words c
        where not exists (
          select 1
          from subdivision_words s
          where private.spconnect_singular(s.word) = private.spconnect_singular(c.word)
            or (
              p_level = 3
              and length(c.word) >= 5
              and length(s.word) >= 5
              and private.spconnect_one_letter_apart(
                private.spconnect_singular(s.word),
                private.spconnect_singular(c.word)
              )
            )
        )
      )
  end;
$$;

create or replace function private.spconnect_guess_job(p_account_number text, p_subdivision text)
returns bigint
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_level integer;
  v_job_ids bigint[];
begin
  if nullif(btrim(p_subdivision), '') is null then
    return null;
  end if;

  for v_level in 1..3 loop
    select array_agg(job.id order by job.id) into v_job_ids
    from valtrim.spconnect_builder_accounts account
    join valtrim.jobs job on job.builder_id = account.builder_id and job.is_active
    where account.account_number = p_account_number
      and btrim(job.community) <> ''
      and private.spconnect_community_matches(job.community, p_subdivision, v_level);

    if coalesce(cardinality(v_job_ids), 0) = 1 then
      return v_job_ids[1];
    elsif coalesce(cardinality(v_job_ids), 0) > 1 then
      return null;
    end if;
  end loop;

  return null;
end;
$$;

revoke all on function private.spconnect_singular(text) from public, anon, authenticated;
revoke all on function private.spconnect_word_list(text) from public, anon, authenticated;
revoke all on function private.spconnect_one_letter_apart(text, text) from public, anon, authenticated;
revoke all on function private.spconnect_community_matches(text, text, integer) from public, anon, authenticated;
revoke all on function private.spconnect_guess_job(text, text) from public, anon, authenticated;

-- Link again the orders of guessed subdivisions that have no Job yet (linking guesses them again).
do $$
declare
  v_order record;
begin
  for v_order in
    select o.environment, o.order_id
    from valtrim.spconnect_orders o
    join valtrim.spconnect_subdivision_jobs map
      on map.account_number = o.account_number and map.subdivision = o.subdivision
    where map.job_id is null and map.updated_by is null
    order by o.first_message_at nulls last, o.order_id
  loop
    perform private.spconnect_link_order(v_order.environment, v_order.order_id);
  end loop;
end;
$$;

commit;
