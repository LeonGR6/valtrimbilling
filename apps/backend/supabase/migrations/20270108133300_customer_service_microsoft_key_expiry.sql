-- Plan v2 step 1.7 (decided 3 Dec 2026, option A): the Microsoft 365 key (the client
-- secret of the Azure app that imports and sends Customer Service emails) expires on a date
-- Azure sets. When it does, emails stop importing and sending at once, so ADMIN is warned
-- in the system status from 30 days before. The date is entered by hand, like the holidays:
-- each project has its own Azure key, so this migration leaves it empty. When the key is
-- renewed, update the date here too; until then the warning keeps showing.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

alter table valtrim.service_scheduling_settings add column microsoft_key_expires_on date;

comment on column valtrim.service_scheduling_settings.microsoft_key_expires_on is
  'Expiry date of the Microsoft 365 client secret (MS365_CLIENT_SECRET), as Azure shows it under App registrations > Certificates & secrets. Entered by hand; empty means not recorded.';

-- Coordinators read the settings row; the date is not editable from the browser.
grant select (microsoft_key_expires_on) on valtrim.service_scheduling_settings to authenticated;

commit;
