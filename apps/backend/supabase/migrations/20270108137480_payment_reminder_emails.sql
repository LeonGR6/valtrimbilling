-- The payment reminders sent to a Builder from the A/R screen: which overdue invoices each one listed, with the
-- balance it said, and who received it.
--
-- This table is only the record of what was sent, so the next person knows when the Builder was last reminded.
-- Browsers never write it: the payment-reminder-email Edge Function writes as service_role after checking the
-- caller's role. Reading it is for the roles that work A/R.

begin;

create table valtrim.payment_reminder_emails (
  id bigint generated always as identity primary key,
  builder_id bigint not null references valtrim.builders(id) on delete cascade,
  -- [{ packageId, invoiceNumber, dueDate, daysPastDue, balance }], as the email said it.
  invoices jsonb not null check (jsonb_typeof(invoices) = 'array' and jsonb_array_length(invoices) >= 1),
  total_balance numeric(14, 2) not null check (total_balance > 0),
  recipients text[] not null check (cardinality(recipients) between 1 and 10),
  external_recipients text[] not null default '{}',
  subject text not null check (char_length(subject) between 1 and 200),
  -- Our own reference: Microsoft returns no message id. A retry of the same request finds it.
  provider_message_id text not null unique,
  sent_by uuid references valtrim.app_users(id) on delete set null,
  sent_at timestamptz not null default now(),
  admins_notified_at timestamptz
);

create index payment_reminder_emails_builder_idx
  on valtrim.payment_reminder_emails (builder_id, sent_at desc);

alter table valtrim.payment_reminder_emails enable row level security;

revoke all on valtrim.payment_reminder_emails from public, anon, authenticated;
grant select on valtrim.payment_reminder_emails to authenticated;
grant select, insert, update on valtrim.payment_reminder_emails to service_role;

create policy payment_reminder_emails_select
on valtrim.payment_reminder_emails for select to authenticated
using ((select private.has_app_role('ADMIN', 'ACCOUNTING')));

comment on table valtrim.payment_reminder_emails is
  'Record of the payment reminders emailed to a Builder from A/R, with the overdue invoices each one listed. Written only by the payment-reminder-email Edge Function.';

commit;

notify pgrst, 'reload schema';
