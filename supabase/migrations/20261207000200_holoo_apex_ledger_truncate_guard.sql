-- Harden append-only posted ledgers against privileged accidental or compromised-role mutation.
-- This is a forward remediation only; it does not reconstruct historical live-only migrations.
CREATE OR REPLACE FUNCTION public.holoo_apex_reject_ledger_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'posted_ledger_is_immutable'
      USING ERRCODE = '55000';
  END IF;

  RAISE EXCEPTION 'posted_ledger_is_immutable:%', OLD.voucher_id
    USING ERRCODE = '55000';
END;
$function$;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.holoo_apex_ledger_journals'::regclass
      AND tgname = 'holoo_apex_ledger_journals_immutable_truncate'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER holoo_apex_ledger_journals_immutable_truncate
      BEFORE TRUNCATE ON public.holoo_apex_ledger_journals
      FOR EACH STATEMENT
      EXECUTE FUNCTION public.holoo_apex_reject_ledger_mutation();
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.holoo_apex_ledger_lines'::regclass
      AND tgname = 'holoo_apex_ledger_lines_immutable_truncate'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER holoo_apex_ledger_lines_immutable_truncate
      BEFORE TRUNCATE ON public.holoo_apex_ledger_lines
      FOR EACH STATEMENT
      EXECUTE FUNCTION public.holoo_apex_reject_ledger_mutation();
  END IF;
END;
$migration$;

-- Runtime ledger capture needs INSERT/SELECT, not mutation or table-wide deletion.
REVOKE UPDATE, DELETE, TRUNCATE
  ON TABLE public.holoo_apex_ledger_journals, public.holoo_apex_ledger_lines
  FROM PUBLIC, anon, authenticated, service_role;

-- Preserve the legacy workspace-reset audit trail as append-only as well.
CREATE OR REPLACE FUNCTION public.holoo_apex_reject_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'holoo_audit_log_is_immutable'
      USING ERRCODE = '55000';
  END IF;

  RAISE EXCEPTION 'holoo_audit_log_is_immutable:%', OLD.id
    USING ERRCODE = '55000';
END;
$function$;

DO $audit_guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.holoo_apex_audit_log'::regclass
      AND tgname = 'holoo_apex_audit_log_immutable_row'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER holoo_apex_audit_log_immutable_row
      BEFORE UPDATE OR DELETE ON public.holoo_apex_audit_log
      FOR EACH ROW
      EXECUTE FUNCTION public.holoo_apex_reject_audit_log_mutation();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger
    WHERE tgrelid = 'public.holoo_apex_audit_log'::regclass
      AND tgname = 'holoo_apex_audit_log_immutable_truncate'
      AND NOT tgisinternal
  ) THEN
    CREATE TRIGGER holoo_apex_audit_log_immutable_truncate
      BEFORE TRUNCATE ON public.holoo_apex_audit_log
      FOR EACH STATEMENT
      EXECUTE FUNCTION public.holoo_apex_reject_audit_log_mutation();
  END IF;
END;
$audit_guard$;

REVOKE UPDATE, DELETE, TRUNCATE
  ON TABLE public.holoo_apex_audit_log
  FROM PUBLIC, anon, authenticated, service_role;

-- The reset RPC is service_role-only, but keep its SECURITY DEFINER search path pinned.
ALTER FUNCTION public.holoo_safe_reset_workspace(text, text, text)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';

-- Normalize the remaining service_role-only SECURITY DEFINER RPCs whose
-- function-level search_path was public-only. Keep pg_temp last so temp
-- objects cannot shadow public objects inside a definer function.
ALTER FUNCTION public.holoo_apply_accounting_batch(text, text, uuid, text, jsonb)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_apply_accounting_record_mutation(text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_assert_device_collection_permission(text, text, text, text)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_assert_device_workspace_role(text, text, text[])
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_check_and_increment_rate_limit(text, integer, integer)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_create_workspace_snapshot(text, text, text, jsonb, text, integer, integer, integer, integer, integer)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_enroll_trusted_device(text, text, text, text, text, text, text)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_is_tenant_member(text)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_provision_workspace_bootstrap_grant(text, text, text, integer)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_reserve_voucher_number(text, text, bigint, text, uuid, text)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_reserve_voucher_number(text, text, bigint, text)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_save_workspace_extensions(text, text, jsonb)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
ALTER FUNCTION public.holoo_save_workspace_extensions(text, text, jsonb, bigint)
  SET search_path TO 'pg_catalog', 'public', 'pg_temp';
