begin;

-- Other names of a Builder, read by the email import and New Request (finding 3, decided
-- 8 Dec 2026). They lived in two copies in the code, so a new name ("Pulte Homes" on the
-- 30 Nov work orders) needed a code change and a deploy, and the copies drifted apart.
-- Now they live here: the current names are copied below, and a coordinator saves a new
-- one from the request window, like the other names of a Job's community.

create table valtrim.builder_aliases (
  id bigint generated always as identity primary key,
  builder_id bigint not null references valtrim.builders (id) on delete cascade,
  -- "KB" is a real name, so two characters are enough.
  alias varchar(120) not null
    check (alias = btrim(alias) and char_length(alias) >= 2),
  -- The matchers' comparison key: accents removed, lower case, and each run of other
  -- characters as one space. The browser computes it; the format is checked here.
  alias_key varchar(120) not null
    check (alias_key ~ '^[a-z0-9]+( [a-z0-9]+)*$' and alias_key ~ '[a-z]' and char_length(alias_key) >= 2),
  created_by uuid default auth.uid() references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  -- A name points to one Builder only, or an email could not tell which one it means.
  constraint builder_aliases_alias_key_key unique (alias_key)
);

create index builder_aliases_builder_idx on valtrim.builder_aliases (builder_id);
create index builder_aliases_created_by_idx on valtrim.builder_aliases (created_by);

comment on table valtrim.builder_aliases is
  'Other names of a Builder used by emails and work orders; one Builder per name. Imports link a Builder only on a single match.';

-- 1. Every user who reads Builders reads their names; coordinators and Job managers add or
-- remove them. Removing and adding again replaces a wrong name; there is no update.
alter table valtrim.builder_aliases enable row level security;

revoke all on table valtrim.builder_aliases from public, anon, authenticated;
grant select, delete on table valtrim.builder_aliases to authenticated;
grant insert (builder_id, alias, alias_key) on valtrim.builder_aliases to authenticated;

create policy builder_aliases_select
on valtrim.builder_aliases for select to authenticated
using ((select private.is_active_user()));

create policy builder_aliases_insert
on valtrim.builder_aliases for insert to authenticated
with check ((select private.has_customer_service_access())
  or (select private.has_app_role('PROJECT_MANAGEMENT')));

create policy builder_aliases_delete
on valtrim.builder_aliases for delete to authenticated
using ((select private.has_customer_service_access())
  or (select private.has_app_role('PROJECT_MANAGEMENT')));

-- 2. The names the code recognized until today, for the Builders this database has. A
-- name equal to the Builder's own name is left out: the name already answers to itself.
insert into valtrim.builder_aliases (builder_id, alias, alias_key, created_by)
select builder.id, seed.alias, seed.alias_key, null
from (values
  ('BR', 'Brookfield', 'brookfield'),
  ('BR', 'Brookfield Residential', 'brookfield residential'),
  ('CV', 'City Ventures', 'city ventures'),
  ('KBH', 'KB', 'kb'),
  ('KBH', 'KB Home', 'kb home'),
  ('KBH', 'KB Homes', 'kb homes'),
  ('MH', 'Melia', 'melia'),
  ('MH', 'Melia Homes', 'melia homes'),
  ('PUL', 'Pulte', 'pulte'),
  ('PUL', 'Pulte Homes', 'pulte homes'),
  ('PUL', 'PulteGroup', 'pultegroup'),
  ('PUL', 'Pulte Group', 'pulte group'),
  ('TOC', 'Olson Homes', 'olson homes'),
  ('TOC', 'The Olson Company', 'the olson company'),
  ('TPIE', 'Tri Pointe', 'tri pointe'),
  ('TPIE', 'Tri Pointe Homes', 'tri pointe homes'),
  ('TPIE', 'Tri Pointe Homes Inland Empire', 'tri pointe homes inland empire'),
  ('TPIE', 'TriPointeHomes', 'tripointehomes')
) as seed (builder_code, alias, alias_key)
join valtrim.builders builder on builder.code = seed.builder_code
where seed.alias_key <> btrim(lower(regexp_replace(builder.name, '[^A-Za-z0-9]+', ' ', 'g')))
on conflict (alias_key) do nothing;

-- 3. Audit: who saved or removed each name. The names copied above are not events.
create function private.audit_builder_alias_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_removed boolean := tg_op = 'DELETE';
  v_alias_id bigint;
  v_builder_id bigint;
  v_alias text;
  v_actor_id uuid;
  v_actor_name text;
  v_actor_email valtrim.email_address;
  v_actor_role text;
  v_builder_label text;
begin
  if v_removed then
    v_alias_id := old.id; v_builder_id := old.builder_id; v_alias := old.alias;
  else
    v_alias_id := new.id; v_builder_id := new.builder_id; v_alias := new.alias;
  end if;

  select app_user.id, app_user.name, app_user.email, app_user.role::text
  into v_actor_id, v_actor_name, v_actor_email, v_actor_role
  from valtrim.app_users app_user
  where app_user.id = (select auth.uid());

  select builder.code || ' · ' || builder.name into v_builder_label
  from valtrim.builders builder
  where builder.id = v_builder_id;

  insert into valtrim.audit_events (
    module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, previous_values, new_values, metadata
  )
  values (
    'BUILDERS',
    case when v_removed then 'BUILDER_ALIAS_REMOVED' else 'BUILDER_ALIAS_ADDED' end,
    'SUCCESS',
    case when v_actor_id is null then 'SYSTEM' else 'USER' end,
    v_actor_id, coalesce(v_actor_name, 'System'), v_actor_email, v_actor_role,
    'BUILDER', v_builder_id::text, v_builder_label,
    case when v_removed
      then format('"%s" is no longer a name of Builder %s.', v_alias, coalesce(v_builder_label, v_builder_id::text))
      else format('"%s" was saved as a name of Builder %s.', v_alias, coalesce(v_builder_label, v_builder_id::text))
    end,
    case when v_removed then jsonb_build_object('alias', v_alias) else '{}'::jsonb end,
    case when v_removed then '{}'::jsonb else jsonb_build_object('alias', v_alias) end,
    jsonb_build_object('aliasId', v_alias_id)
  );

  return null;
end;
$$;

revoke all on function private.audit_builder_alias_change() from public, anon, authenticated;

create trigger builder_aliases_audit
after insert or delete on valtrim.builder_aliases
for each row execute function private.audit_builder_alias_change();

commit;
