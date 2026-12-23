-- Block 5 of the correction plan, finding 25 (23 Dec 2026): the database tests roll back what they
-- create, but a sequence never goes back, so each run used up real folios (22 requests, and the
-- folios already pass CS-4400). The tests now name their own temporary sequence in
-- valtrim.folio_sequence (scripts/test-remote-db.mjs). Nobody else sets it, and without it the
-- folio comes from the same sequence as before.
--
-- lpad also cut the number to 4 digits, so CS-10000 would have been CS-1000 again and refused as
-- a repeated folio. to_char fills with zeros up to 4 digits and never cuts.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table valtrim.service_requests
  alter column folio set default (
    'CS-' || to_char(
      nextval(coalesce(
        nullif(current_setting('valtrim.folio_sequence', true), ''),
        'valtrim.service_request_folio_seq'
      )::regclass),
      'FM999999999990000'
    )
  );

commit;
