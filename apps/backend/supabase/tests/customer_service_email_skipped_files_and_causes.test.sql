-- Email import findings M6 and M7 (7 Dec 2026). Linked remote only; synthetic
-- metadata rolls back. No Graph/Mistral calls, binary objects or live queue claims.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public,extensions;
select no_plan();

-- M7: the retained email may list the files that were skipped, and nothing else new.
select lives_ok($$select private.validate_customer_service_email_payload_v2(
  '{"subject":"Order","bodyText":"Adjust door","skippedAttachments":[{"name":"logo.gif","reason":"not a PDF, JPG or PNG"}]}')$$,
  'An email can list its skipped files');
select lives_ok($$select private.validate_customer_service_email_payload_v2('{"skippedAttachments":[]}')$$,
  'An empty list is accepted');
select throws_ok(format('select private.validate_customer_service_email_payload_v2(%L)', bad.source), '22023', null,
  'A malformed list is refused: ' || bad.label)
  from (values
    ('not an array','{"skippedAttachments":{"name":"a","reason":"b"}}'),
    ('extra key','{"skippedAttachments":[{"name":"a","reason":"b","bytes":"x"}]}'),
    ('number name','{"skippedAttachments":[{"name":1,"reason":"b"}]}'),
    ('empty name','{"skippedAttachments":[{"name":"","reason":"b"}]}'),
    ('long reason','{"skippedAttachments":[{"name":"a","reason":"' || repeat('r',121) || '"}]}'),
    ('more than 50',jsonb_build_object('skippedAttachments',
      (select jsonb_agg(jsonb_build_object('name','f' || i,'reason','limit')) from generate_series(1,51) i))::text),
    ('unknown field','{"attachmentsSkipped":[]}')
  ) bad(label,source);

-- M6: the new completion is server-only.
select ok(has_function_privilege('service_role','valtrim.finish_customer_service_email_worker_v3(uuid,uuid,text,text,integer,text)','EXECUTE')
  and not has_function_privilege('authenticated','valtrim.finish_customer_service_email_worker_v3(uuid,uuid,text,text,integer,text)','EXECUTE')
  and not has_function_privilege('anon','valtrim.finish_customer_service_email_worker_v3(uuid,uuid,text,text,integer,text)','EXECUTE'),
  'The completion that keeps the cause is server-only');

-- M6: the Outlook sync and the email import have their rows in the System status record.
select is((select count(*) from valtrim.service_automation_runs where job in ('EMAIL_SYNC','EMAIL_IMPORTS')),2::bigint,
  'The Outlook sync and the email import are monitored');
select throws_ok($$insert into valtrim.service_automation_runs (job) values ('EMAIL_UNKNOWN')$$,'23514',null,
  'Only known tasks can be recorded');

create temporary table cause_fixture as select gen_random_uuid() tenant,gen_random_uuid() mailbox,
  '{"subject":"Cause fixture","bodyText":"Homeowner Elena Rivera. Adjust door.","skippedAttachments":[{"name":"logo.gif","reason":"not a PDF, JPG or PNG"}]}'::jsonb source;
create temporary table cause_connection(data jsonb);
create temporary table cause_cases(label text,id uuid,claim jsonb,result jsonb);
grant select,insert,update on cause_fixture,cause_connection,cause_cases to service_role;
select set_config('request.jwt.claims','{}',true);
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
insert into cause_connection select valtrim.register_customer_service_email_connection(tenant,mailbox,'CauseFixture','IMPORT_EXISTING') from cause_fixture;
update cause_connection set data = valtrim.configure_customer_service_email_connection((data ->> 'id')::uuid,(data ->> 'revision')::bigint,true);
update cause_connection set data = valtrim.claim_customer_service_email_sync((data ->> 'id')::uuid);
insert into cause_cases(label) values ('attention'),('retry'),('binary');
update cause_cases c set id = (valtrim.register_customer_service_email_import(f.tenant,f.mailbox::text,'cause-' || c.label,'{}') ->> 'importId')::uuid from cause_fixture f;
select valtrim.prepare_customer_service_graph_source_v2((c.data ->> 'id')::uuid,(c.data ->> 'sync_token')::uuid,(c.data ->> 'revision')::bigint,
  i.id,f.source,'[]'::jsonb) from cause_cases i,cause_connection c,cause_fixture f;
select valtrim.finalize_customer_service_import_source(id) from cause_cases;
reset role;
select is(i.source_payload -> 'skippedAttachments','[{"name":"logo.gif","reason":"not a PDF, JPG or PNG"}]'::jsonb,
  'The retained email keeps its list of skipped files')
  from valtrim.service_request_imports i join cause_cases c on c.id = i.id where c.label = 'attention';
set local role service_role;
update cause_cases set claim = valtrim.claim_customer_service_email_import_v2(id);
update cause_cases set result = valtrim.finish_customer_service_email_worker_v3(id,(claim ->> 'workerToken')::uuid,'ATTENTION',null,0,
  E'23514: new row violates\ncheck constraint') where label = 'attention';
update cause_cases set result = valtrim.finish_customer_service_email_worker_v3(id,(claim ->> 'workerToken')::uuid,'RETRY',null,0,
  'Mistral failed (HTTP 503)') where label = 'retry';
update cause_cases set result = valtrim.finish_customer_service_email_worker_v3(id,(claim ->> 'workerToken')::uuid,'ATTENTION',null,0,
  'data:image/png;base64,AAAA') where label = 'binary';
reset role;
select is(i.error_message,
  'The automatic import could not be completed. Review the analysis and the original email. Cause: 23514: new row violates check constraint',
  'A failure keeps its generic message and the cause, without line breaks')
  from valtrim.service_request_imports i join cause_cases c on c.id = i.id where c.label = 'attention';
select is(c.result ->> 'cause','23514: new row violates check constraint','The completion answers the cause it kept')
  from cause_cases c where c.label = 'attention';
select is(i.error_code,'WORKER_ERROR','The error code stays the same')
  from valtrim.service_request_imports i join cause_cases c on c.id = i.id where c.label = 'attention';
select is(i.error_message,'Temporary failure. A new processing attempt was scheduled. Cause: Mistral failed (HTTP 503)',
  'A retry keeps its cause too')
  from valtrim.service_request_imports i join cause_cases c on c.id = i.id where c.label = 'retry';
select is(i.error_message,'The automatic import could not be completed. Review the analysis and the original email.',
  'A cause that looks like file content is not kept')
  from valtrim.service_request_imports i join cause_cases c on c.id = i.id where c.label = 'binary';
select * from finish();
rollback;
