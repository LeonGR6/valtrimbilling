begin;

-- Possible duplicate warning (plan v2 step 1.1, decision D5, built 2 Dec 2026). The browser
-- warns when two open requests share the Builder's order number, the house or the email
-- conversation; it never blocks or merges them. A coordinator who checks both and finds two
-- different cases marks the pair "Not a duplicate", stored here so the warning does not come
-- back for that pair. A real duplicate is closed with Close request (reason Duplicate).

create table valtrim.service_request_not_duplicate_pairs (
  id bigint generated always as identity primary key,
  -- The pair is stored once, the lower request id first.
  request_id bigint not null references valtrim.service_requests (id) on delete cascade,
  other_request_id bigint not null references valtrim.service_requests (id) on delete cascade,
  created_by uuid default auth.uid() references valtrim.app_users (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint service_request_not_duplicate_pairs_order_check check (request_id < other_request_id),
  constraint service_request_not_duplicate_pairs_key unique (request_id, other_request_id)
);

create index service_request_not_duplicate_pairs_other_idx
  on valtrim.service_request_not_duplicate_pairs (other_request_id);
create index service_request_not_duplicate_pairs_created_by_idx
  on valtrim.service_request_not_duplicate_pairs (created_by);

comment on table valtrim.service_request_not_duplicate_pairs is
  'Pairs of requests a coordinator checked and marked "Not a duplicate"; the possible duplicate warning skips them.';

-- Customer Service coordinators read and add pairs. A pair is never changed or removed: if it
-- was wrong, the duplicate is still closed with Close request.
alter table valtrim.service_request_not_duplicate_pairs enable row level security;

revoke all on table valtrim.service_request_not_duplicate_pairs from public, anon, authenticated;
grant select on table valtrim.service_request_not_duplicate_pairs to authenticated;
grant insert (request_id, other_request_id) on valtrim.service_request_not_duplicate_pairs to authenticated;

create policy service_request_not_duplicate_pairs_select
on valtrim.service_request_not_duplicate_pairs for select to authenticated
using ((select private.has_app_role('ADMIN', 'SCHEDULING')));

create policy service_request_not_duplicate_pairs_insert
on valtrim.service_request_not_duplicate_pairs for insert to authenticated
with check ((select private.has_app_role('ADMIN', 'SCHEDULING')));

-- Audit: who marked each pair.
create function private.audit_service_request_not_duplicate_pair()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid;
  v_actor_name text;
  v_actor_email valtrim.email_address;
  v_actor_role text;
  v_folio text;
  v_other_folio text;
begin
  select app_user.id, app_user.name, app_user.email, app_user.role::text
  into v_actor_id, v_actor_name, v_actor_email, v_actor_role
  from valtrim.app_users app_user
  where app_user.id = (select auth.uid());

  select request.folio into v_folio from valtrim.service_requests request where request.id = new.request_id;
  select request.folio into v_other_folio from valtrim.service_requests request where request.id = new.other_request_id;

  insert into valtrim.audit_events (
    module, action, result, actor_type, actor_user_id, actor_name, actor_email, actor_role,
    entity_type, entity_id, entity_label, summary, previous_values, new_values, metadata
  )
  values (
    'CUSTOMER_SERVICE', 'SERVICE_REQUEST_NOT_DUPLICATE', 'SUCCESS',
    case when v_actor_id is null then 'SYSTEM' else 'USER' end,
    v_actor_id, coalesce(v_actor_name, 'System'), v_actor_email, v_actor_role,
    'SERVICE_REQUEST', new.request_id::text, v_folio,
    format('%s and %s were marked as not duplicates.', v_folio, v_other_folio),
    '{}'::jsonb,
    jsonb_build_object('requestFolio', v_folio, 'otherRequestFolio', v_other_folio),
    jsonb_build_object('pairId', new.id, 'requestId', new.request_id, 'otherRequestId', new.other_request_id)
  );

  return null;
end;
$$;

revoke all on function private.audit_service_request_not_duplicate_pair() from public, anon, authenticated;

create trigger service_request_not_duplicate_pairs_audit
after insert on valtrim.service_request_not_duplicate_pairs
for each row execute function private.audit_service_request_not_duplicate_pair();

commit;
