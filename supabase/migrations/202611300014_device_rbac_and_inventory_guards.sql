-- Additive, non-destructive migration:
-- 1. Expand trusted device and device session role constraints to enforce real 3-device RBAC
--    ('admin' = مهران, 'accountant' = احسان, 'store_clerk' = مغازه).
-- 2. Prevent post-enrollment device_label mutation (anti-impersonation DB guard).
-- 3. Backfill existing enrolled devices strictly by immutable device_label without deleting or resetting any rows.
--
-- Rollback plan (safe, reversible):
--   drop trigger if exists trg_holoo_trusted_devices_immutable_label on public.holoo_apex_trusted_devices;
--   drop function if exists public.holoo_guard_trusted_device_label_immutable();
--   (role values can be reverted to 'admin' if needed before restoring narrow check constraints)

begin;

-- 1. Drop legacy narrow role check constraints if present and replace with 3-role constraint
do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'holoo_apex_trusted_devices'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%role%'
  loop
    execute format('alter table public.holoo_apex_trusted_devices drop constraint %I', v_conname);
  end loop;

  for v_conname in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'holoo_apex_device_sessions'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%role%'
  loop
    execute format('alter table public.holoo_apex_device_sessions drop constraint %I', v_conname);
  end loop;
end $$;

alter table public.holoo_apex_trusted_devices
  add constraint holoo_apex_trusted_devices_role_check
  check (role in ('admin', 'accountant', 'store_clerk'));

alter table public.holoo_apex_device_sessions
  add constraint holoo_apex_device_sessions_role_check
  check (role in ('admin', 'accountant', 'store_clerk'));

-- 2. Non-destructive role alignment for existing enrolled devices (no data deleted)
update public.holoo_apex_trusted_devices
set role = case
  when device_label = 'مهران' then 'admin'
  when device_label = 'احسان' then 'accountant'
  when device_label = 'مغازه' then 'store_clerk'
  else role
end
where device_label in ('مهران', 'احسان', 'مغازه');

-- 3. Immutable device_label guard trigger (prevents device label impersonation at DB layer)
create or replace function public.holoo_guard_trusted_device_label_immutable()
returns trigger
language plpgsql
as $$
begin
  if old.device_label is distinct from new.device_label then
    raise exception 'DEVICE_LABEL_IMMUTABLE: device_label cannot be modified after enrollment'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_holoo_trusted_devices_immutable_label on public.holoo_apex_trusted_devices;
create trigger trg_holoo_trusted_devices_immutable_label
  before update on public.holoo_apex_trusted_devices
  for each row
  execute function public.holoo_guard_trusted_device_label_immutable();

commit;
