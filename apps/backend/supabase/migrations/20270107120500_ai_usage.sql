-- AI usage: one row per call an Edge Function makes to an AI provider (Gemini, Mistral),
-- with the tokens the provider reports for it, so what each feature spends can be counted.
--
-- Nothing of the documents, questions or answers is kept: only which feature, which model,
-- how many tokens (or OCR pages), whether it worked and how long it took.
--
-- Rows are written only through valtrim.record_ai_usage, which the Edge Functions call with
-- the signed-in user's own session (the user is taken from auth.uid(), never from the body).
-- Admins read the table and the monthly view; nobody updates or deletes rows from the API.

begin;

create table if not exists valtrim.ai_usage (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid,
  feature text not null,
  provider text not null,
  model text not null,
  kind text not null,
  prompt_tokens integer,
  completion_tokens integer,
  reasoning_tokens integer,
  total_tokens integer,
  pages integer,
  succeeded boolean not null,
  duration_ms integer,
  constraint ai_usage_feature check (feature in ('po_read', 'billing_assistant', 'payment_schedule', 'release_template')),
  constraint ai_usage_provider check (provider in ('gemini', 'mistral')),
  constraint ai_usage_model check (char_length(model) between 1 and 100),
  constraint ai_usage_kind check (kind in ('chat', 'ocr')),
  constraint ai_usage_counts check (
    coalesce(prompt_tokens, 0) >= 0
    and coalesce(completion_tokens, 0) >= 0
    and coalesce(reasoning_tokens, 0) >= 0
    and coalesce(total_tokens, 0) >= 0
    and coalesce(pages, 0) >= 0
    and coalesce(duration_ms, 0) >= 0
  )
);

comment on table valtrim.ai_usage is
  'One row per AI provider call made by an Edge Function: feature, model, tokens (or OCR pages), success and duration. No document text.';
comment on column valtrim.ai_usage.feature is
  'po_read = Purchase Order reader, billing_assistant = Ask Valtrim, payment_schedule = Payment Schedule reading, release_template = Release template analysis.';
comment on column valtrim.ai_usage.reasoning_tokens is
  'Thinking tokens Gemini spends before it answers (billed as output); null when the provider does not report them.';
comment on column valtrim.ai_usage.total_tokens is
  'The total the provider reports for the call (prompt + answer + thinking).';
comment on column valtrim.ai_usage.pages is
  'Pages processed by OCR (kind = ocr); null for chat calls.';
comment on column valtrim.ai_usage.succeeded is
  'false when the call failed, stalled or was cut; its tokens are then unknown (null) unless the provider reported them.';

create index if not exists ai_usage_created_at_idx on valtrim.ai_usage (created_at desc);
create index if not exists ai_usage_feature_created_at_idx on valtrim.ai_usage (feature, created_at desc);

alter table valtrim.ai_usage enable row level security;

revoke all on table valtrim.ai_usage from public, anon, authenticated;
grant select on table valtrim.ai_usage to authenticated;

drop policy if exists ai_usage_admin_read on valtrim.ai_usage;
create policy ai_usage_admin_read on valtrim.ai_usage
  for select
  to authenticated
  using ((select private.has_app_role('ADMIN')));

-- Spend per month, feature and model. security_invoker: the reader's own RLS applies (Admins).
create or replace view valtrim.ai_usage_by_month
with (security_invoker = true)
as
select
  date_trunc('month', created_at at time zone 'America/Los_Angeles')::date as month,
  feature,
  provider,
  model,
  count(*)::integer as calls,
  count(*) filter (where not succeeded)::integer as failed_calls,
  coalesce(sum(prompt_tokens), 0)::bigint as prompt_tokens,
  coalesce(sum(completion_tokens), 0)::bigint as completion_tokens,
  coalesce(sum(reasoning_tokens), 0)::bigint as reasoning_tokens,
  coalesce(sum(total_tokens), 0)::bigint as total_tokens,
  coalesce(sum(pages), 0)::bigint as ocr_pages
from valtrim.ai_usage
group by 1, 2, 3, 4;

comment on view valtrim.ai_usage_by_month is
  'AI spend per month (California time), feature, provider and model. Admins only (RLS of valtrim.ai_usage).';

revoke all on table valtrim.ai_usage_by_month from public, anon, authenticated;
grant select on table valtrim.ai_usage_by_month to authenticated;

-- Saves the calls of one Edge Function request. Each event:
-- { provider, model, kind, prompt_tokens, completion_tokens, reasoning_tokens, total_tokens, pages, succeeded, duration_ms }.
-- The user is the caller (auth.uid()); an inactive or signed-out caller saves nothing.
create or replace function valtrim.record_ai_usage(p_feature text, p_events jsonb)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_count integer;
begin
  if v_user is null or not exists (
    select 1 from valtrim.app_users u where u.id = v_user and u.is_active
  ) then
    raise exception 'Sign in again.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_events) <> 'array' then
    raise exception 'p_events must be an array.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_events) > 20 then
    raise exception 'At most 20 AI calls per request.' using errcode = '22023';
  end if;

  insert into valtrim.ai_usage (
    user_id, feature, provider, model, kind,
    prompt_tokens, completion_tokens, reasoning_tokens, total_tokens, pages,
    succeeded, duration_ms
  )
  select
    v_user,
    p_feature,
    event ->> 'provider',
    left(event ->> 'model', 100),
    event ->> 'kind',
    (event ->> 'prompt_tokens')::integer,
    (event ->> 'completion_tokens')::integer,
    (event ->> 'reasoning_tokens')::integer,
    (event ->> 'total_tokens')::integer,
    (event ->> 'pages')::integer,
    coalesce((event ->> 'succeeded')::boolean, false),
    (event ->> 'duration_ms')::integer
  from jsonb_array_elements(p_events) as event;

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

comment on function valtrim.record_ai_usage(text, jsonb) is
  'Saves the AI provider calls of one Edge Function request for the signed-in user. Called by the AI Edge Functions only.';

revoke all on function valtrim.record_ai_usage(text, jsonb) from public, anon;
grant execute on function valtrim.record_ai_usage(text, jsonb) to authenticated;

commit;
