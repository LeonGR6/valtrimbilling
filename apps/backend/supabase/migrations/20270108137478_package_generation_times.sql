-- How long generating a Package took, step by step, to know why one was slow (some take 10 s or more).
--
-- One row per time someone generates a Package. Only times are kept: nothing of the documents.
-- Rows are written only through valtrim.record_package_generation, which the page calls when it finishes, worked or
-- not (the user is auth.uid(), never what the page says). Admins read them; nobody changes them from the API.

begin;

create table valtrim.package_generations (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  package_id bigint not null references valtrim.draw_packages (id) on delete cascade,
  user_id uuid not null,
  succeeded boolean not null,
  created_invoice boolean not null,
  total_ms integer not null,
  steps jsonb not null,
  constraint package_generations_total check (total_ms >= 0),
  constraint package_generations_steps check (jsonb_typeof(steps) = 'array')
);

comment on table valtrim.package_generations is
  'One row per time a Package was generated: how long it took and each step of it. Only times, nothing of the documents.';
comment on column valtrim.package_generations.created_invoice is
  'true when the QuickBooks invoice was created in the same action.';
comment on column valtrim.package_generations.steps is
  'List of { name, start_ms, ms, ok }. Steps overlap. release.* and schedule.* are parts of release and schedule. '
  'server.* are measured inside quickbooks-invoice-create and their start_ms counts from its own start: what is left '
  'of "creating" is the network and starting the function.';

create index package_generations_created_at_idx on valtrim.package_generations (created_at desc);
create index package_generations_package_id_idx on valtrim.package_generations (package_id);

alter table valtrim.package_generations enable row level security;

revoke all on table valtrim.package_generations from public, anon, authenticated;
grant select on table valtrim.package_generations to authenticated;

create policy package_generations_admin_read on valtrim.package_generations
  for select
  to authenticated
  using ((select private.has_app_role('ADMIN')));

create function valtrim.record_package_generation(
  p_package_id bigint,
  p_succeeded boolean,
  p_created_invoice boolean,
  p_total_ms integer,
  p_steps jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null or not (select private.is_active_user()) then
    raise exception 'Sign in again.' using errcode = '42501';
  end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' or jsonb_array_length(p_steps) > 60 then
    raise exception 'p_steps must be a list of at most 60 steps.' using errcode = '22023';
  end if;

  -- Only the four known fields of each step are kept.
  insert into valtrim.package_generations (package_id, user_id, succeeded, created_invoice, total_ms, steps)
  select
    p_package_id,
    v_user,
    coalesce(p_succeeded, false),
    coalesce(p_created_invoice, false),
    p_total_ms,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'name', left(step.value ->> 'name', 60),
          'start_ms', (step.value ->> 'start_ms')::integer,
          'ms', (step.value ->> 'ms')::integer,
          'ok', coalesce((step.value ->> 'ok')::boolean, false)
        )
        order by step.position
      ),
      '[]'::jsonb
    )
  from jsonb_array_elements(p_steps) with ordinality as step (value, position);
end;
$$;

comment on function valtrim.record_package_generation(bigint, boolean, boolean, integer, jsonb) is
  'Keeps how long the signed-in user''s generation of a Package took, step by step.';

revoke all on function valtrim.record_package_generation(bigint, boolean, boolean, integer, jsonb) from public, anon;
grant execute on function valtrim.record_package_generation(bigint, boolean, boolean, integer, jsonb) to authenticated;

commit;
