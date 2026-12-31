-- Linked remote, rollback. No emails.
-- Finding H-22c (14 Dec 2026): "Send again" leases the email, so two presses at the same moment
-- cannot both send it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

select ok(has_function_privilege('service_role', 'valtrim.claim_customer_service_email_resend(text,bigint,integer)', 'execute')
    and has_function_privilege('service_role', 'valtrim.release_customer_service_email_resend(text,bigint)', 'execute'),
  'The Edge Function can lease and free an email');
select ok(not has_function_privilege('authenticated', 'valtrim.claim_customer_service_email_resend(text,bigint,integer)', 'execute')
    and not has_function_privilege('anon', 'valtrim.claim_customer_service_email_resend(text,bigint,integer)', 'execute')
    and not has_function_privilege('authenticated', 'valtrim.release_customer_service_email_resend(text,bigint)', 'execute'),
  'Nobody else can');
select ok(not has_table_privilege('service_role', 'private.customer_service_email_resend_leases', 'select')
    and not has_table_privilege('authenticated', 'private.customer_service_email_resend_leases', 'select'),
  'The leases are reached only through the functions');

select is(valtrim.claim_customer_service_email_resend('CUSTOMER_CONFIRMATION', 987654321), true, 'The first press leases the email');
select is(valtrim.claim_customer_service_email_resend('CUSTOMER_CONFIRMATION', 987654321), false, 'A second press meanwhile is refused');
select is(valtrim.claim_customer_service_email_resend('VISIT_MOVED', 987654321), true, 'Another email of the same visit is apart');
select lives_ok($$select valtrim.release_customer_service_email_resend('CUSTOMER_CONFIRMATION', 987654321)$$,
  'The lease is freed when the send ends');
select is(valtrim.claim_customer_service_email_resend('CUSTOMER_CONFIRMATION', 987654321), true, 'It can be leased again');

-- A lease left by a function that stopped expires on its own.
update private.customer_service_email_resend_leases set leased_until = clock_timestamp() - interval '1 second'
where kind = 'VISIT_MOVED' and target_id = 987654321;
select is(valtrim.claim_customer_service_email_resend('VISIT_MOVED', 987654321), true, 'An expired lease can be taken');

select throws_ok($$select valtrim.claim_customer_service_email_resend('VISIT_MOVED', 987654321, 5)$$,
  '22023', 'An email kind, its target and a lease of 30 to 900 seconds are required', 'A lease has bounds');

select * from finish();
rollback;
