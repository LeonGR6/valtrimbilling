-- A new account starts inactive: it reads nothing until an administrator lets it in.
--
-- Every account created in Supabase Auth gets its app_users profile from private.handle_new_auth_user(), which
-- does not say is_active, so it takes this default. The app's invitation (users-admin) sets it to true right after
-- creating the account, so inviting people works as before. An account made any other way (public sign-up, the
-- Supabase dashboard) stays inactive until an administrator reactivates it on the Users page.
--
-- The users that exist are not touched.

begin;

alter table valtrim.app_users alter column is_active set default false;

comment on column valtrim.app_users.is_active is
  'Whether the person may use the app. False by default: the invitation, or an administrator, turns it on.';

commit;
