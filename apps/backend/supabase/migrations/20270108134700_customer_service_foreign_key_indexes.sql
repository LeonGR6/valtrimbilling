begin;

-- Indexes for two Customer Service foreign keys (finding 6, decided 8 Dec 2026). Without
-- them, deleting a request reads every request to check that none is marked as its
-- duplicate, and removing an Outlook connection reads every email import to check that
-- none came from it. Both tables are small today, so it does not show yet; the indexes
-- keep those checks fast as the tables grow. Nothing else changes.

create index if not exists service_requests_duplicate_of_idx
  on valtrim.service_requests (duplicate_of_request_id);

create index if not exists service_request_imports_source_connection_idx
  on valtrim.service_request_imports (source_connection_id);

commit;
