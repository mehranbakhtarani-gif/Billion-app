-- Enforce append-only semantics for normalized accounting audit log records.
-- New auditLogs rows may be inserted; existing rows cannot be updated, moved, or deleted.
-- This trigger protects all database write paths, including SECURITY DEFINER RPCs and service_role.

create or replace function public.holoo_prevent_audit_log_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if old.collection_name = 'auditLogs' then
      raise exception 'IMMUTABLE_AUDIT_LOG'
        using errcode = '42501';
    end if;
    return old;
  end if;

  if old.collection_name = 'auditLogs' or new.collection_name = 'auditLogs' then
    raise exception 'IMMUTABLE_AUDIT_LOG'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke all on function public.holoo_prevent_audit_log_mutation()
  from public, anon, authenticated;

drop trigger if exists holoo_apex_records_immutable_audit_logs
  on public.holoo_apex_records;

create trigger holoo_apex_records_immutable_audit_logs
  before update or delete on public.holoo_apex_records
  for each row
  execute function public.holoo_prevent_audit_log_mutation();

-- TRUNCATE is a statement-level operation and bypasses row-level DELETE triggers.
-- Deny it explicitly and retain a database trigger as defense in depth.
create or replace function public.holoo_prevent_audit_log_truncate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'IMMUTABLE_AUDIT_LOG'
    using errcode = '42501';
end;
$$;

revoke all on function public.holoo_prevent_audit_log_truncate()
  from public, anon, authenticated;

drop trigger if exists holoo_apex_records_no_truncate_audit_logs
  on public.holoo_apex_records;

create trigger holoo_apex_records_no_truncate_audit_logs
  before truncate on public.holoo_apex_records
  for each statement
  execute function public.holoo_prevent_audit_log_truncate();

revoke truncate on table public.holoo_apex_records
  from public, anon, authenticated, service_role;
