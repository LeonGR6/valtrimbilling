-- What exactly was emailed to a Builder, kept with each row of package_submissions.
--
-- The email function now joins the PDF itself, from the documents saved on the Package (the browser only says
-- which ones go in). Each send keeps the SHA-256 of the PDF that left, the documents it was joined from, the
-- recipients that are neither the Builder's nor the company's, and whether the Admins were told about them.
-- The emails sent before this have none of it (null).

begin;

alter table valtrim.package_submissions
  add column attachment_sha256 text,
  add column attachment_bytes bigint,
  add column documents jsonb,
  add column external_recipients text[] not null default '{}',
  add column admins_notified_at timestamptz;

alter table valtrim.package_submissions
  add constraint package_submissions_attachment_sha256_check
    check (attachment_sha256 is null or attachment_sha256 ~ '^[0-9a-f]{64}$'),
  add constraint package_submissions_attachment_bytes_check
    check (attachment_bytes is null or attachment_bytes > 0),
  add constraint package_submissions_documents_check
    check (documents is null or jsonb_typeof(documents) = 'array');

comment on column valtrim.package_submissions.attachment_sha256 is
  'SHA-256 of the PDF as it was emailed: a copy of the PDF can be compared with it.';
comment on column valtrim.package_submissions.documents is
  'The documents the PDF was joined from, in order: kind, file_name, sha256 and bytes of each.';
comment on column valtrim.package_submissions.external_recipients is
  'Recipients that were not in the Builder''s setup or contacts nor in the company when it was sent.';
comment on column valtrim.package_submissions.admins_notified_at is
  'When the Admins were emailed about the external recipients; null when there were none or the notice failed.';

notify pgrst, 'reload schema';

commit;
