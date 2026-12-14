-- Finding H-22c (14 Dec 2026): "Send again" could send the same email twice.
--
-- Sending an email to the customer again (customer-service-resend-reminder, { kind, targetId })
-- read the attempts already recorded, checked the 10-minute wait (or one reminder a day), and
-- then sent. Nothing held the email in between: two coordinators pressing it at the same
-- moment both passed the check, and the customer got it twice.
--
-- Now the Edge Function takes a short lease on the email first, checks and sends under it, and
-- frees it at the end. Another press meanwhile is refused. A lease left by a function that
-- stopped expires on its own.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create table private.customer_service_email_resend_leases (
  kind text not null check (char_length(kind) between 1 and 64),
  target_id bigint not null check (target_id > 0),
  leased_until timestamptz not null,
  primary key (kind, target_id)
);
comment on table private.customer_service_email_resend_leases is
  'An email to the customer being sent again right now (finding H-22c, 14 Dec 2026): one lease per email, freed when the send ends or when it expires.';
alter table private.customer_service_email_resend_leases enable row level security;
revoke all on private.customer_service_email_resend_leases from public, anon, authenticated, service_role;

-- True when this call holds the lease: no one else does, or theirs expired.
create function valtrim.claim_customer_service_email_resend(p_kind text, p_target_id bigint, p_lease_seconds integer default 300)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  if p_kind is null or p_target_id is null or p_lease_seconds is null or p_lease_seconds not between 30 and 900 then
    raise exception 'An email kind, its target and a lease of 30 to 900 seconds are required' using errcode = '22023';
  end if;
  insert into private.customer_service_email_resend_leases (kind, target_id, leased_until)
  values (p_kind, p_target_id, pg_catalog.clock_timestamp() + make_interval(secs => p_lease_seconds))
  on conflict (kind, target_id) do update
    set leased_until = excluded.leased_until
    where private.customer_service_email_resend_leases.leased_until <= pg_catalog.clock_timestamp();
  return found;
end;
$function$;
comment on function valtrim.claim_customer_service_email_resend(text, bigint, integer) is
  'Service role only (Edge Function customer-service-resend-reminder). Leases an email to the customer while it is sent again (H-22c).';

create function valtrim.release_customer_service_email_resend(p_kind text, p_target_id bigint)
returns void
language sql
volatile
security definer
set search_path = ''
as $function$
  delete from private.customer_service_email_resend_leases where kind = p_kind and target_id = p_target_id;
$function$;
comment on function valtrim.release_customer_service_email_resend(text, bigint) is
  'Service role only (Edge Function customer-service-resend-reminder). Frees the lease of an email sent again (H-22c).';

revoke all on function valtrim.claim_customer_service_email_resend(text, bigint, integer) from public, anon, authenticated;
revoke all on function valtrim.release_customer_service_email_resend(text, bigint) from public, anon, authenticated;
grant execute on function valtrim.claim_customer_service_email_resend(text, bigint, integer) to service_role;
grant execute on function valtrim.release_customer_service_email_resend(text, bigint) to service_role;

notify pgrst, 'reload schema';

commit;
