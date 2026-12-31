-- A Plan can take the code of a deleted one (2026-12-28). Deleting a Plan keeps its row, and its code
-- stayed taken: renaming another Plan to it failed ("already exists"), in the form and in the bulk
-- edit, over a Plan nobody can see. When an active Plan takes the code, the deleted one gives it up
-- and is kept as "1A (DELETED 350)". Packages keep the code they were billed with.
--
-- Adding a Plan with a deleted code is not changed: it finds the deleted Plan and brings it back.

begin;

create function private.release_deleted_plan_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update valtrim.plans deleted
  set code = left(deleted.code, 40 - length(' (DELETED ' || deleted.id || ')')) || ' (DELETED ' || deleted.id || ')'
  where deleted.job_id = new.job_id
    and deleted.id <> new.id
    and not deleted.is_active
    and upper(btrim(deleted.code)) = upper(btrim(new.code));
  return new;
end;
$$;

create trigger plans_release_deleted_code
before insert or update of code, is_active on valtrim.plans
for each row
when (new.is_active)
execute function private.release_deleted_plan_code();

revoke all on function private.release_deleted_plan_code() from public, anon, authenticated;

commit;
