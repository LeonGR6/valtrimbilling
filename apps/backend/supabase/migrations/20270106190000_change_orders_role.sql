-- A role for the people who run Extras / Change Orders from start to end.
--
--   CHANGE_ORDERS   Extras / Change Orders: everything Project Management and Scheduling do with them (create, edit,
--                   submit, cancel one not approved yet, delete a Draft, the PO PDFs, the PO / CO #, their own
--                   Calendar events and their emails) plus what only an Admin did until now: approve one, create one
--                   already approved, move an approved one back to Draft and cancel an approved one.
--
-- Only the value is added here. A new enum value cannot be used in the transaction that adds it, so the functions,
-- policies and users that name it come in 20270106200000_multiple_roles_per_user.sql, applied after this one.

alter type valtrim.app_role add value if not exists 'CHANGE_ORDERS' after 'SCHEDULING';
