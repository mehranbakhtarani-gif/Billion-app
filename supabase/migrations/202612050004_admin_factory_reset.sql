-- Controlled factory reset for the authenticated primary admin device.
-- Business records, immutable accounting history, snapshots and sync metadata are removed atomically.
-- The active admin trusted-device credential and workspace passcode are retained; old sessions are revoked.
create or replace function public.holoo_apex_factory_reset(
  p_workspace_id text, p_device_id text, p_session_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $factory_reset$
declare
  v_auth_owner text;
  v_auth_preserved boolean := false;
  v_records bigint := 0;
  v_app_audit_rows bigint := 0;
  v_server_audit_rows bigint := 0;
  v_change_events bigint := 0;
  v_operation_rows bigint := 0;
  v_workspace_rows bigint := 0;
  v_workspace_snapshots bigint := 0;
  v_device_tokens bigint := 0;
  v_device_presence bigint := 0;
  v_rate_limit_rows bigint := 0;
  v_workspace_extensions bigint := 0;
  v_voucher_counters bigint := 0;
  v_sessions_deleted bigint := 0;
  v_devices_deleted bigint := 0;
  v_admin_device_preserved boolean := false;
begin
  if p_workspace_id is null or p_workspace_id !~ '^[A-Za-z0-9_-]{3,48}$'
     or p_device_id is null or p_device_id !~ '^[A-Za-z0-9_-]{6,64}$'
     or p_session_id is null then
    raise exception using errcode = '22023', message = 'Invalid factory reset identity.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_workspace_id)::bigint);

  -- Require the exact active admin device and the exact non-revoked session.
  perform 1
  from public.holoo_apex_trusted_devices as d
  join public.holoo_apex_device_sessions as s
    on s.workspace_id = d.workspace_id and s.device_id = d.device_id
  where d.workspace_id = p_workspace_id
    and d.device_id = p_device_id
    and d.role = 'admin'
    and d.status = 'active'
    and s.session_id = p_session_id
    and s.role = 'admin'
    and s.revoked_at is null
    and s.expires_at > pg_catalog.clock_timestamp()
  for update of d, s;

  if not found then
    raise exception using errcode = '42501', message = 'An active primary-admin device session is required.';
  end if;

  v_auth_owner := '__sb_auth__' || p_workspace_id;
  select exists (select 1 from public.holoo_apex_workspaces where owner_id = v_auth_owner)
    into v_auth_preserved;

  select count(*) into v_records from public.holoo_apex_records;
  select count(*) into v_app_audit_rows from public.holoo_apex_records where collection_name = 'auditLogs';
  select count(*) into v_server_audit_rows from public.holoo_apex_audit_log;
  select count(*) into v_change_events from public.holoo_apex_change_events;
  select count(*) into v_operation_rows from public.holoo_apex_operation_ledger;
  select count(*) into v_workspace_rows from public.holoo_apex_workspaces where owner_id <> v_auth_owner;
  select count(*) into v_workspace_snapshots from public.holoo_apex_workspace_snapshots;
  select count(*) into v_device_tokens from public.holoo_apex_device_tokens;
  select count(*) into v_device_presence from public.holoo_apex_device_presence;
  select count(*) into v_rate_limit_rows from public.holoo_apex_auth_rate_limits;
  select count(*) into v_workspace_extensions from public.holoo_apex_workspace_extensions;
  select count(*) into v_voucher_counters from public.holoo_apex_voucher_counters;
  select count(*) into v_sessions_deleted from public.holoo_apex_device_sessions;
  select count(*) into v_devices_deleted from public.holoo_apex_trusted_devices
    where not (workspace_id = p_workspace_id and device_id = p_device_id);

  -- Referencing FK tables are included in this single TRUNCATE statement.
  truncate table
    public.holoo_apex_ledger_lines,
    public.holoo_apex_ledger_journals,
    public.holoo_apex_events,
    public.holoo_apex_records,
    public.holoo_apex_change_events,
    public.holoo_apex_operation_ledger,
    public.holoo_apex_audit_log,
    public.holoo_apex_workspace_snapshots,
    public.holoo_apex_workspace_extensions,
    public.holoo_apex_sequence_resolutions,
    public.holoo_apex_sync_conflict_decisions,
    public.holoo_apex_sync_conflicts,
    public.holoo_apex_sync_cursors,
    public.holoo_apex_sync_devices,
    public.holoo_apex_event_entities,
    public.holoo_apex_event_counters,
    public.holoo_apex_document_counters,
    public.holoo_apex_document_number_leases,
    public.holoo_apex_voucher_counters,
    public.holoo_apex_fiscal_periods,
    public.holoo_apex_pair_codes,
    public.holoo_apex_device_enrollment_codes,
    public.holoo_apex_device_pairing_codes,
    public.holoo_apex_enrollment_grants,
    public.holoo_apex_auth_rate_limits,
    public.holoo_apex_device_presence,
    public.holoo_apex_device_tokens,
    public.holoo_apex_change_counters,
    public.holoo_auth_challenges,
    public.holoo_auth_devices,
    public.holoo_auth_pairing_codes,
    public.holoo_tenant_memberships,
    public.billion_company_devices,
    public.billion_company_invites,
    public.billion_company_members,
    public.billion_operation_log,
    public.billion_records,
    public.billion_companies
  restart identity;

  -- Revoke every prior session, including the calling session, to prevent another open tab
  -- from replaying stale in-memory records after the reset. The trusted admin device remains.
  delete from public.holoo_apex_device_sessions;
  delete from public.holoo_apex_trusted_devices
   where not (workspace_id = p_workspace_id and device_id = p_device_id);

  -- Retain only the independent workspace passcode; delete all old snapshots and backup copies.
  delete from public.holoo_apex_workspaces where owner_id <> v_auth_owner;

  insert into public.holoo_apex_change_counters (workspace_id, last_event_id, updated_at)
  values (p_workspace_id, 0, pg_catalog.now());

  select exists (
    select 1 from public.holoo_apex_trusted_devices
    where workspace_id = p_workspace_id and device_id = p_device_id
      and role = 'admin' and status = 'active'
  ) into v_admin_device_preserved;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'deletedRecordRows', v_records,
    'deletedApplicationAuditRows', v_app_audit_rows,
    'deletedServerAuditRows', v_server_audit_rows,
    'deletedChangeEvents', v_change_events,
    'deletedOperationReceipts', v_operation_rows,
    'deletedWorkspaceRows', v_workspace_rows,
    'deletedWorkspaceSnapshots', v_workspace_snapshots,
    'deletedDeviceTokens', v_device_tokens,
    'deletedDevicePresenceRows', v_device_presence,
    'deletedRateLimitRows', v_rate_limit_rows,
    'deletedWorkspaceExtensions', v_workspace_extensions,
    'deletedVoucherCounters', v_voucher_counters,
    'deletedDeviceSessions', v_sessions_deleted,
    'deletedOtherTrustedDevices', v_devices_deleted,
    'preservedAdminDevice', v_admin_device_preserved,
    'preservedAdminSession', false,
    'requiresAdminRelogin', true,
    'preservedWorkspaceAuth', v_auth_preserved,
    'changeCounterReset', true
  );
end;
$factory_reset$;

revoke all on function public.holoo_apex_factory_reset(text, text, uuid) from public, anon, authenticated;
grant execute on function public.holoo_apex_factory_reset(text, text, uuid) to service_role;
comment on function public.holoo_apex_factory_reset(text, text, uuid) is
  'Atomic admin-only factory reset. Clears business data and history, preserves the calling admin device credential and workspace passcode, and revokes all old sessions.';
