-- Finding H-13 (14 Dec 2026): Close as duplicate accepted a closed or completed original, and
-- two requests could end up closed as duplicates of each other.
--
-- The window says of the original "The request this one repeats. It stays open.", and the
-- duplicate warning only compares open requests (decision D5): a completed or closed request
-- is a past case. Yet A could be closed as a duplicate of B, and then B as a duplicate of A,
-- leaving no request to handle the case.
--
-- Now the original must be open: not closed and not completed. It is locked while the
-- duplicate closes, so two coordinators closing A into B and B into A at the same moment
-- cannot both succeed. Otherwise unchanged from 20261127150000 (now volatile, for the lock).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create or replace function private.check_customer_service_close(
  p_request_id bigint,
  p_reason valtrim.service_change_reason,
  p_note text,
  p_duplicate_of_request_id bigint
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_original_open boolean;
begin
  if p_reason is null or p_reason not in ('CUSTOMER_CANCELLED', 'BUILDER_CANCELLED', 'RESOLVED_WITHOUT_VISIT', 'NOT_VALTRIM_WORK', 'DUPLICATE', 'OTHER') then
    raise exception 'Choose why the request closes' using errcode = '22023';
  end if;
  if (p_reason = 'OTHER' and p_note is null) or char_length(p_note) > 500 then
    raise exception 'Describe the reason in 500 characters or fewer' using errcode = '22023';
  end if;
  if (p_reason = 'DUPLICATE') <> (p_duplicate_of_request_id is not null) then
    raise exception 'A duplicate needs the original request, and only a duplicate has one' using errcode = '22023';
  end if;
  if p_duplicate_of_request_id is not null then
    if p_duplicate_of_request_id = p_request_id then
      raise exception 'The original request was not found' using errcode = 'P0002';
    end if;
    select request.closed_at is null and request.workflow_stage <> 'COMPLETED'
    into v_original_open
    from valtrim.service_requests request
    where request.id = p_duplicate_of_request_id
    for share;
    if not found then
      raise exception 'The original request was not found' using errcode = 'P0002';
    end if;
    if not v_original_open then
      raise exception 'The original request is closed or completed. Choose an open request.' using errcode = '55000';
    end if;
  end if;
end;
$function$;

commit;
