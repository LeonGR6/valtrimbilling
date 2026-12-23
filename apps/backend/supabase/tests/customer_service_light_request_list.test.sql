-- Linked remote, synthetic fixtures, rollback.
-- M8 step 2 (7 Dec 2026): the request list leaves out the email body, the PDF text and the
-- analysis; opening a request still reads all of it.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();
create temporary table light_list_tap(result text);

insert into light_list_tap select ok(has_function_privilege('authenticated','valtrim.list_customer_service_requests()','EXECUTE')
  and not has_function_privilege('anon','valtrim.list_customer_service_requests()','EXECUTE'),
  'Signed-in users may call the list (subject to its role check); anonymous users may not');
select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub','',true);
insert into light_list_tap select throws_ok('select * from valtrim.list_customer_service_requests()',
  '42501','You do not have permission to manage Customer Service requests','A caller without an authorized user is rejected');

create temporary table light_list_fixture as
select
  (select id from valtrim.app_users where is_active and role in ('ADMIN','SCHEDULING') order by id limit 1) as actor_id,
  (select job.id from valtrim.jobs job join valtrim.builders builder on builder.id = job.builder_id
   where job.is_active and job.status = 'ACTIVE' and builder.is_active
     and job.community_latitude is not null and job.community_longitude is not null
   order by job.id limit 1) as job_id,
  gen_random_uuid() as tenant,gen_random_uuid() as mailbox,
  null::bigint as pdf_request,null::bigint as email_request,null::uuid as email_import,
  null::jsonb as pdf_light,null::jsonb as pdf_full,null::jsonb as email_light,null::jsonb as email_full;
grant select,update on light_list_fixture to authenticated,service_role;
grant select,insert on light_list_tap to authenticated,service_role;

-- A request created by hand from a PDF, with its text and analysis.
select set_config('request.jwt.claim.sub',actor_id::text,true) from light_list_fixture;
update light_list_fixture set pdf_request = (
  valtrim.create_customer_service_request_intake(gen_random_uuid(),jsonb_build_object(
    'property',jsonb_build_object('jobId',job_id,'lotNumber','LIGHT-LIST'),
    'request',jsonb_build_object('reportedOn',(now() at time zone 'America/Los_Angeles')::date,
      'reportedOnSource','EMAIL_SENT','serviceKind','PAID_EXTRA','workCategory','MULTIPLE_WORK_TYPES'),
    'contacts',jsonb_build_array(jsonb_build_object('role','PRIMARY','name','Light Primary','email','light.primary@example.com')),
    'items',jsonb_build_array(jsonb_build_object('itemNumber',1,'description','Adjust door')),
    'source',jsonb_build_object('sourceType','PDF','extractedText','Long OCR text of the work order',
      'extractionPayload',jsonb_build_object('schemaVersion','1.0','document',jsonb_build_object('workOrderNumbers',jsonb_build_array('BY2679226-001'))),
      'reviewNotes',jsonb_build_array('Check source'))
  )) ->> 'requestId')::bigint;

-- A request created from an Outlook email with its body.
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
update light_list_fixture set email_import = (valtrim.register_customer_service_email_import(tenant,mailbox::text,'LIGHT-LIST-EMAIL',
  jsonb_build_object('subject','Work Order LIGHT','conversationId','THREAD-LIGHT',
    'from',jsonb_build_object('emailAddress',jsonb_build_object('name','Anelda','address','anelda@example.com')),
    'sentDateTime','2026-12-07T18:00:00Z','bodyText','Homeowner Elena Rivera. Adjust door. ' || repeat('Long body. ',200)))
  ->> 'importId')::uuid;
select valtrim.prepare_customer_service_import_source(email_import,
  (select source_payload from valtrim.service_request_imports where id = email_import),'[]') from light_list_fixture;
select valtrim.finalize_customer_service_import_source(email_import) from light_list_fixture;
update light_list_fixture set email_request = (valtrim.save_customer_service_imported_request(email_import,
  '{"contacts":[{"role":"PRIMARY","name":"Elena Rivera"}],"items":[{"description":"Adjust door"}]}') ->> 'requestId')::bigint;
reset role;

-- Read both as the browser does: the list, and one request opened.
select set_config('request.jwt.claim.sub',actor_id::text,true) from light_list_fixture;
set local role authenticated;
update light_list_fixture f set
  pdf_light = (select value from valtrim.list_customer_service_requests() v(value) where (value #>> '{request,id}')::bigint = f.pdf_request),
  email_light = (select value from valtrim.list_customer_service_requests() v(value) where (value #>> '{request,id}')::bigint = f.email_request),
  pdf_full = (select value from valtrim.read_customer_service_request_intakes(f.pdf_request) v(value)),
  email_full = (select value from valtrim.read_customer_service_request_intakes(f.email_request) v(value));
reset role;

insert into light_list_tap select ok(pdf_light is not null and email_light is not null,'Both requests are in the list') from light_list_fixture;
insert into light_list_tap select is(pdf_light ->> 'light','true','The list says it is light') from light_list_fixture;
insert into light_list_tap select ok(pdf_full ->> 'light' is null,'An opened request is not light') from light_list_fixture;

-- The list keeps what the screens show.
insert into light_list_tap select is(pdf_light -> 'request',pdf_full -> 'request','The request row is the same') from light_list_fixture;
insert into light_list_tap select is(array[pdf_light -> 'contacts',pdf_light -> 'items',pdf_light -> 'property',pdf_light -> 'workflowHistory'],
  array[pdf_full -> 'contacts',pdf_full -> 'items',pdf_full -> 'property',pdf_full -> 'workflowHistory'],
  'Contacts, items, house and history are the same') from light_list_fixture;
insert into light_list_tap select is(pdf_light #> '{source,file}',pdf_full #> '{source,file}','The stored PDF reference is kept') from light_list_fixture;
insert into light_list_tap select is(pdf_light #> '{source,review_notes}','["Check source"]'::jsonb,'The review notes are kept') from light_list_fixture;
insert into light_list_tap select is(pdf_light -> 'workOrderNumbers','["BY2679226-001"]'::jsonb,
  'The work order numbers are kept for the possible duplicate warning') from light_list_fixture;
insert into light_list_tap select is(array[email_light #>> '{emailImport,source_payload,subject}',
    email_light #>> '{emailImport,source_payload,conversationId}',email_light #>> '{emailImport,source_payload,from,emailAddress,address}',
    email_light #>> '{emailImport,source_payload,sentDateTime}'],
  array['Work Order LIGHT','THREAD-LIGHT','anelda@example.com','2026-12-07T18:00:00Z'],
  'The email subject, conversation, sender and date are kept') from light_list_fixture;

-- And leaves out the heavy parts, while saying they exist.
insert into light_list_tap select ok(not (pdf_light -> 'source' ?| array['extracted_text','extraction_payload','email_text'])
    and (pdf_light #>> '{source,has_extraction}')::boolean,
  'The PDF text and analysis are left out, and the list knows they exist') from light_list_fixture;
insert into light_list_tap select ok(not (email_light #> '{emailImport,source_payload}' ? 'bodyText')
    and not (email_light -> 'emailImport' ? 'extraction_payload') and not (email_light -> 'emailImport' ? 'attachment_refs')
    and (email_light #>> '{emailImport,has_body}')::boolean,
  'The email body is left out, and the list knows there is one') from light_list_fixture;
insert into light_list_tap select ok(octet_length(email_light::text) < octet_length(email_full::text) - 2000,
  'The listed email request is smaller than the opened one') from light_list_fixture;

-- Opening the request still brings everything.
insert into light_list_tap select is(pdf_full #>> '{source,extracted_text}','Long OCR text of the work order',
  'An opened request keeps its PDF text') from light_list_fixture;
insert into light_list_tap select ok(email_full #>> '{emailImport,source_payload,bodyText}' like 'Homeowner Elena Rivera.%',
  'An opened request keeps its email body') from light_list_fixture;

select * from light_list_tap;
select * from finish();
rollback;
