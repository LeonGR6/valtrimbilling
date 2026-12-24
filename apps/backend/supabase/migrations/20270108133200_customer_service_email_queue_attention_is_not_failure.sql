-- Plan v2 step 1.11 (3 Dec 2026): one email with problems no longer slows down the ones
-- behind it. The worker imports one email per run. An email that ends in NEEDS_ATTENTION
-- (an unreadable PDF, a missing address) counted as a failed run, so the next run waited
-- 1, 2, 4, 8 and up to 15 minutes, and the good emails behind it waited too. That email
-- already waits in Outlook emails for a person; for the queue it is a finished run.
-- Timeouts, HTTP errors and unknown answers still back off as before.
-- Otherwise unchanged from 20261030180000.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function private.collect_customer_service_email_dispatch()
returns void language plpgsql set search_path = '' as $function$
declare d private.customer_service_email_dispatch%rowtype; r record; v_body jsonb; v_status text; v_error text;
begin
  for d in select * from private.customer_service_email_dispatch where request_id is not null for update loop
    select * into r from net._http_response where id = d.request_id;
    if not found and d.started_at > clock_timestamp() - interval '3 minutes' then continue; end if;
    v_body := null; v_status := null; v_error := null;
    if r.id is null or r.timed_out then v_error := 'HTTP_TIMEOUT';
    elsif r.status_code is null or r.status_code not between 200 and 299 then v_error := 'HTTP_ERROR';
    else
      begin v_body := r.content::jsonb; exception when others then v_body := null; end;
      v_status := v_body ->> 'status';
      if v_status is null or v_status not in ('IDLE','ROUND_COMPLETE','PAGE_RETAINED','PROCESSED','PENDING',
        'PROCESSING','NEEDS_ATTENTION','SCAN_COMPLETE','SCAN_PAGE') then
        v_error := 'ENDPOINT_ERROR';
      end if;
    end if;
    update private.customer_service_email_dispatch set request_id = null,finished_at = clock_timestamp(),
      http_status = case when r.status_code between 100 and 599 then r.status_code end,
      last_success_at = case when v_error is null then clock_timestamp() else last_success_at end,
      outcome = case when v_error is null then v_status else 'FAILED' end,error_code = v_error,
      failures = case when v_error is null then 0 else least(failures + 1,10) end,
      retry_not_before = case when v_error is null then null
        else clock_timestamp() + make_interval(secs => least(900,60 * power(2,least(d.failures,4))::integer)) end
      where kind = d.kind;
    -- Responses are not a business ledger; retain only the sanitized outcome.
    delete from net._http_response where id = d.request_id;
  end loop;
end;
$function$;
revoke all on function private.collect_customer_service_email_dispatch() from public,anon,authenticated,service_role;

commit;
