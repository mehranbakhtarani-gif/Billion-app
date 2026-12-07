-- Reconstructed pre-history dependency from the live Production catalog.
-- The live migration chain's first entry revokes access to this function, and
-- the live database has an enabled ensure_rls event trigger bound to it.
-- This bootstrap is only used by the disposable clean-room replay project.

CREATE OR REPLACE FUNCTION public.rls_auto_enable()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
    IF cmd.schema_name IS NOT NULL
      AND cmd.schema_name IN ('public')
      AND cmd.schema_name NOT IN ('pg_catalog','information_schema')
      AND cmd.schema_name NOT LIKE 'pg_toast%'
      AND cmd.schema_name NOT LIKE 'pg_temp%'
    THEN
      BEGIN
        SELECT c.relname INTO tbl
        FROM pg_catalog.pg_class c
        WHERE c.oid = cmd.objid;

        EXECUTE format(
          'alter table if exists %I.%I enable row level security',
          cmd.schema_name,
          tbl
        );
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
    ELSE
      RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)',
        cmd.object_identity,
        cmd.schema_name;
    END IF;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rls_auto_enable() TO service_role;

CREATE EVENT TRIGGER ensure_rls
ON ddl_command_end
WHEN TAG IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
EXECUTE FUNCTION public.rls_auto_enable();


-- This legacy audit table is still referenced by the forward-only ledger
-- hardening migration, but its original CREATE TABLE is not in the 63-row
-- migration history. Capture only this required baseline object, not the
-- entire legacy V1 compatibility schema.
CREATE TABLE IF NOT EXISTS public.holoo_apex_audit_log (
  id bigserial primary key,
  owner_id text not null,
  device_id text not null default '',
  device_label text not null default '',
  action text not null,
  conflict_policy text not null default 'last_write_wins',
  client_revision bigint not null default 0,
  server_revision bigint not null default 0,
  outcome text not null,
  details text,
  created_at timestamptz not null default now()
);

CREATE INDEX IF NOT EXISTS idx_holoo_apex_audit_owner_time
  ON public.holoo_apex_audit_log (owner_id, created_at DESC);

ALTER TABLE public.holoo_apex_audit_log ENABLE ROW LEVEL SECURITY;
