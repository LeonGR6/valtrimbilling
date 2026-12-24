-- M8 step 2 (7 Dec 2026): a light request list for Customer Service.
--
-- Requests, Calendar, Proposals and History loaded every request with everything it has:
-- the whole original email (up to 50,000 characters), the text read from the PDF, the
-- analysis JSON and the file list, again each time any request changed. The list shows
-- none of that. Example: with 500 requests each reload downloaded several MB.
--
-- This list keeps the request shape the screens use (folio, stage, dates, house, contacts,
-- items, history) and, from the email and the PDF, only what the list needs: subject,
-- sender, Outlook link and conversation, sent/received dates, file names, skipped files,
-- review notes, the stored PDF reference and the work order numbers (possible duplicate
-- warning). The email body, the PDF text and the analysis come with the request when it is
-- opened, from read_customer_service_request_intakes(id), which does not change.
begin;

create function valtrim.list_customer_service_requests()
returns setof jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  perform private.require_customer_service_actor();
  return query
  select jsonb_build_object(
    'light',true,
    'request',to_jsonb(request),'property',to_jsonb(property),
    'builderName',coalesce(builder.name,legacy_builder.name),
    'community',coalesce(job.community,community.name),'jobCode',job.code,
    'coordinatorName',coordinator.name,'reviewerName',reviewer.name,
    'contacts',coalesce((select jsonb_agg(to_jsonb(contact) order by contact.contact_number)
      from valtrim.service_request_contacts contact where contact.request_id = request.id),'[]'::jsonb),
    'items',coalesce((select jsonb_agg(to_jsonb(item) order by item.item_number)
      from valtrim.service_request_items item where item.request_id = request.id),'[]'::jsonb),
    'source',case when source.id is null then null else
      (to_jsonb(source) - 'email_text' - 'extracted_text' - 'extraction_payload') || jsonb_build_object(
        'has_email_text',coalesce(source.email_text,'') <> '',
        'has_extraction',source.extraction_payload is not null or source.extracted_text is not null,
        'file',(select jsonb_build_object('id',file.id,'bucket_id',file.bucket_id,'object_path',file.object_path,
          'original_filename',file.original_filename,'mime_type',file.mime_type,'size_bytes',file.size_bytes,
          'sha256',btrim(file.sha256)) from valtrim.stored_files file where file.id = source.file_id)) end,
    'emailImport',case when receipt.id is null then null else jsonb_build_object(
      'id',receipt.id,'status',receipt.status,
      'source_payload',jsonb_strip_nulls(jsonb_build_object(
        'subject',receipt.source_payload -> 'subject','from',receipt.source_payload -> 'from',
        'webLink',receipt.source_payload -> 'webLink','conversationId',receipt.source_payload -> 'conversationId',
        'sentDateTime',receipt.source_payload -> 'sentDateTime',
        'receivedDateTime',receipt.source_payload -> 'receivedDateTime',
        'skippedAttachments',receipt.source_payload -> 'skippedAttachments',
        'attachments',case when jsonb_typeof(receipt.source_payload -> 'attachments') = 'array' then
          (select coalesce(jsonb_agg(jsonb_build_object('name',attachment -> 'name')),'[]'::jsonb)
            from jsonb_array_elements(receipt.source_payload -> 'attachments') attachment) end)),
      'has_body',coalesce(receipt.source_payload ->> 'bodyText','') <> ''
        or coalesce(receipt.source_payload ->> 'bodyHtml','') <> ''
        or coalesce(receipt.source_payload #>> '{body,content}','') <> '',
      'has_extraction',receipt.extraction_payload is not null) end,
    -- The order numbers the extraction found, from the same place the full record reads them.
    'workOrderNumbers',case
      when source.extraction_payload is not null or source.extracted_text is not null
        then source.extraction_payload #> '{document,workOrderNumbers}'
      else receipt.extraction_payload #> '{document,workOrderNumbers}' end,
    'workflowHistory',coalesce((select jsonb_agg(to_jsonb(history) order by history.changed_at,history.id)
      from valtrim.service_request_workflow_history history where history.request_id = request.id),'[]'::jsonb))
  from valtrim.service_requests request
  join valtrim.service_properties property on property.id = request.property_id
  left join valtrim.jobs job on job.id = property.job_id
  left join valtrim.builders builder on builder.id = job.builder_id
  left join valtrim.communities community on community.id = property.community_id
  left join valtrim.builders legacy_builder on legacy_builder.id = community.builder_id
  left join valtrim.app_users coordinator on coordinator.id = request.coordinator_user_id
  left join valtrim.app_users reviewer on reviewer.id = request.reviewed_by
  left join valtrim.service_request_sources source on source.request_id = request.id
  left join valtrim.service_request_imports receipt on receipt.id = request.email_import_id
  order by request.created_at desc,request.id desc;
end;
$function$;

revoke all on function valtrim.list_customer_service_requests() from public,anon,authenticated,service_role;
grant execute on function valtrim.list_customer_service_requests() to authenticated;
comment on function valtrim.list_customer_service_requests() is
  'Customer Service request list without the email body, PDF text or analysis (M8, 7 Dec 2026). Active users with Customer Service access only. A request opened on screen is read in full with read_customer_service_request_intakes(id).';

notify pgrst, 'reload schema';

commit;
