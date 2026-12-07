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
