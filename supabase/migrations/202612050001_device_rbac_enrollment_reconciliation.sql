-- Forward-only reconciliation for device RBAC, enrollment grants, and accounting batch parity.
-- This migration restores the intended 3-device role model and single-use grant flow,
-- then reinstates the verified live accounting batch body WITH DB-level RBAC preflight.
-- Existing accounting records, trusted-device rows, sessions, and audit history are retained.
-- No data is deleted or reset by this migration.

begin;

-- Fail early with a clear error if historical duplicate active labels prevent the
-- single-active-device-per-label invariant from being installed.
do $$
begin
  if exists (
    select 1
    from public.holoo_apex_trusted_devices
    where status = 'active'
    group by workspace_id, device_label
    having count(*) > 1
  ) then
    raise exception 'ACTIVE_DEVICE_LABEL_DUPLICATES: resolve duplicate active device labels before applying enrollment guards'
      using errcode = '23505';
  end if;
end;
$$;

-- Re-apply the reviewed, additive 0014 role constraints and immutable label guard.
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

-- Keep existing active sessions aligned with their trusted device's canonical role.
-- This is an update-only backfill; it does not revoke or recreate sessions.
update public.holoo_apex_device_sessions s
set role = d.role
from public.holoo_apex_trusted_devices d
where d.workspace_id = s.workspace_id
  and d.device_id = s.device_id
  and d.device_label in ('مهران', 'احسان', 'مغازه')
  and s.role is distinct from d.role;

-- Re-apply the reviewed, additive 0015 single-use enrollment grant and database RBAC RPCs.
-- Its older batch RPC body is intentionally omitted below; the forward-only live-parity
-- function is installed after this block so invoice-return integrity logic is preserved.
-- ============================================================================
-- Holo Accounting — Migration 0015
-- Out-of-Band Workspace Bootstrap Grants, Single-Active-Device-Per-Label Guard,
-- Atomic Enrollment RPC (`holoo_enroll_trusted_device`), and Database-Level
-- RBAC Enforcement across Normalized Accounting & Workspace RPCs.
--
-- Security Model:
--   1. `idx_holoo_apex_trusted_devices_one_active_per_label` ensures at most ONE
--      active physical device per `(workspace_id, device_label)` in PostgreSQL.
--   2. `public.holoo_apex_enrollment_grants` stores hashed, single-use, expiring
--      grants of two kinds:
--        - `initial_admin_bootstrap`: provisioned strictly out-of-band via
--          `service_role` RPC `holoo_provision_workspace_bootstrap_grant`, bound
--          to a pre-registered `expected_device_id`, allowed ONLY when the
--          workspace has zero prior trusted devices, and limited to at most one
--          bootstrap grant per workspace.
--        - `admin_issued`: minted ONLY by an authenticated `admin` (`مهران`)
--          session for subsequent device enrollment (`احسان`, `مغازه`, or
--          replacement devices), optionally bound to `expected_device_id`.
--      Direct `anon` / `authenticated` access is denied via RLS.
--   3. `public.holoo_enroll_trusted_device(...)` acquires a transaction advisory
--      lock on the workspace and ALWAYS requires a valid, unconsumed, unexpired
--      grant token hash. No reusable shared secret or un-granted first-device
--      bootstrap is permitted under any condition.
--   4. Database-level RBAC helper functions:
--        - `holoo_assert_device_workspace_role(...)`
--        - `holoo_assert_device_collection_permission(...)`
--      enforce the exact 3-role (`admin` / `accountant` / `store_clerk`) ×
--      16-collection permission matrix directly inside:
--        - `holoo_apply_accounting_record_mutation`
--        - `holoo_apply_accounting_batch`
--        - `holoo_save_workspace_extensions`
--        - `holoo_create_workspace_snapshot`
--
-- Rollback plan (safe, additive):
--   drop function if exists public.holoo_provision_workspace_bootstrap_grant(text, text, text, integer);
--   drop function if exists public.holoo_assert_device_collection_permission(text, text, text, text);
--   drop function if exists public.holoo_assert_device_workspace_role(text, text, text[]);
--   drop function if exists public.holoo_enroll_trusted_device(text, text, text, text, text, text, text);
--   drop table if exists public.holoo_apex_enrollment_grants;
--   drop index if exists public.idx_holoo_apex_trusted_devices_one_active_per_label;
-- ============================================================================


create unique index if not exists idx_holoo_apex_trusted_devices_one_active_per_label
  on public.holoo_apex_trusted_devices (workspace_id, device_label)
  where status = 'active';

create table if not exists public.holoo_apex_enrollment_grants (
  grant_id text primary key,
  workspace_id text not null check (workspace_id ~ '^[A-Za-z0-9_-]{3,48}$'),
  grant_kind text not null default 'admin_issued'
    check (grant_kind in ('initial_admin_bootstrap', 'admin_issued')),
  target_label text not null check (target_label in ('مهران', 'احسان', 'مغازه')),
  target_role text not null check (target_role in ('admin', 'accountant', 'store_clerk')),
  expected_device_id text check (expected_device_id is null or expected_device_id ~ '^[A-Za-z0-9_-]{6,64}$'),
  grant_token_hash text not null check (grant_token_hash ~ '^[a-f0-9]{64}$'),
  issued_by_device text not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_by_device text,
  check (expires_at > issued_at),
  check (
    grant_kind <> 'initial_admin_bootstrap'
    or (
      target_label = 'مهران'
      and target_role = 'admin'
      and expected_device_id is not null
    )
  )
);

-- Additive column safety if table already existed from an earlier draft
alter table public.holoo_apex_enrollment_grants
  add column if not exists grant_kind text not null default 'admin_issued';
alter table public.holoo_apex_enrollment_grants
  add column if not exists expected_device_id text;

create index if not exists idx_holoo_apex_enrollment_grants_lookup
  on public.holoo_apex_enrollment_grants (workspace_id, target_label, grant_token_hash)
  where consumed_at is null;

-- At most one initial out-of-band bootstrap grant per workspace
create unique index if not exists idx_holoo_one_bootstrap_grant_per_workspace
  on public.holoo_apex_enrollment_grants (workspace_id)
  where grant_kind = 'initial_admin_bootstrap';

alter table public.holoo_apex_enrollment_grants enable row level security;
revoke all on table public.holoo_apex_enrollment_grants from public, anon, authenticated;
grant all on table public.holoo_apex_enrollment_grants to service_role;

drop policy if exists holoo_enrollment_grants_deny_all on public.holoo_apex_enrollment_grants;
create policy holoo_enrollment_grants_deny_all
  on public.holoo_apex_enrollment_grants
  for all
  to anon, authenticated
  using (false)
  with check (false);

-- ----------------------------------------------------------------------------
-- Out-of-Band Initial Admin Bootstrap Provisioning RPC (service_role ONLY)
-- Provisioned by an operator/DBA out-of-band with a pre-registered device ID
-- and hashed one-time bootstrap token before the first admin device enrolls.
-- ----------------------------------------------------------------------------
create or replace function public.holoo_provision_workspace_bootstrap_grant(
  p_workspace_id text,
  p_grant_token_hash text,
  p_expected_device_id text,
  p_expires_minutes integer default 30
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_has_any_device boolean;
  v_grant_id text;
  v_ttl integer;
  v_now timestamptz := now();
  v_expires_at timestamptz;
begin
  if p_workspace_id is null or p_workspace_id !~ '^[A-Za-z0-9_-]{3,48}$' then
    raise exception 'INVALID_WORKSPACE_ID' using errcode = '22023';
  end if;
  if p_grant_token_hash is null or trim(p_grant_token_hash) !~ '^[a-f0-9]{64}$' then
    raise exception 'INVALID_GRANT_TOKEN_HASH' using errcode = '22023';
  end if;
  if p_expected_device_id is null or trim(p_expected_device_id) !~ '^[A-Za-z0-9_-]{6,64}$' then
    raise exception 'INVALID_EXPECTED_DEVICE_ID' using errcode = '22023';
  end if;

  v_ttl := greatest(1, least(1440, coalesce(p_expires_minutes, 30)));
  v_expires_at := v_now + make_interval(mins => v_ttl);

  perform pg_advisory_xact_lock(hashtext('holoo_enroll:' || p_workspace_id));

  select exists(
    select 1
    from public.holoo_apex_trusted_devices
    where workspace_id = p_workspace_id
  ) into v_has_any_device;

  if v_has_any_device then
    raise exception 'BOOTSTRAP_ALREADY_COMPLETED' using errcode = '42501';
  end if;

  v_grant_id := gen_random_uuid()::text;

  insert into public.holoo_apex_enrollment_grants (
    grant_id,
    workspace_id,
    grant_kind,
    target_label,
    target_role,
    expected_device_id,
    grant_token_hash,
    issued_by_device,
    issued_at,
    expires_at
  ) values (
    v_grant_id,
    p_workspace_id,
    'initial_admin_bootstrap',
    'مهران',
    'admin',
    trim(p_expected_device_id),
    trim(p_grant_token_hash),
    'out_of_band_provisioner',
    v_now,
    v_expires_at
  );

  return jsonb_build_object(
    'ok', true,
    'grantId', v_grant_id,
    'workspaceId', p_workspace_id,
    'grantKind', 'initial_admin_bootstrap',
    'targetLabel', 'مهران',
    'targetRole', 'admin',
    'expectedDeviceId', trim(p_expected_device_id),
    'expiresAt', v_expires_at
  );
end;
$$;

revoke all on function public.holoo_provision_workspace_bootstrap_grant(text, text, text, integer)
  from public, anon, authenticated;
grant execute on function public.holoo_provision_workspace_bootstrap_grant(text, text, text, integer)
  to service_role;

-- ----------------------------------------------------------------------------
-- Atomic Device Enrollment RPC — Strictly Grant-Backed (Zero Shared-Secret Bypass)
-- ----------------------------------------------------------------------------
create or replace function public.holoo_enroll_trusted_device(
  p_workspace_id text,
  p_device_id text,
  p_device_label text,
  p_device_secret_hash text,
  p_role text,
  p_enrolled_ip text,
  p_grant_token_hash text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_has_any_device boolean;
  v_active_label_exists boolean;
  v_existing_device_exists boolean;
  v_grant public.holoo_apex_enrollment_grants%rowtype;
  v_canonical_role text;
  v_resolved_role text;
  v_clean_hash text;
begin
  perform pg_advisory_xact_lock(hashtext('holoo_enroll:' || p_workspace_id));

  if p_device_label not in ('مهران', 'احسان', 'مغازه') then
    raise exception 'INVALID_DEVICE_LABEL' using errcode = '22023';
  end if;

  if p_device_id is null or trim(p_device_id) !~ '^[A-Za-z0-9_-]{6,64}$' then
    raise exception 'INVALID_DEVICE_ID' using errcode = '22023';
  end if;

  v_clean_hash := coalesce(nullif(trim(p_grant_token_hash), ''), '');
  if v_clean_hash = '' then
    -- Fail closed: neither first-admin bootstrap nor subsequent devices may enroll without a single-use grant.
    raise exception 'ENROLLMENT_GRANT_REQUIRED' using errcode = '42501';
  end if;

  select exists(
    select 1
    from public.holoo_apex_trusted_devices
    where workspace_id = p_workspace_id
      and device_id = p_device_id
  ) into v_existing_device_exists;

  if v_existing_device_exists then
    raise exception 'DEVICE_ALREADY_REGISTERED' using errcode = '23505';
  end if;

  select exists(
    select 1
    from public.holoo_apex_trusted_devices
    where workspace_id = p_workspace_id
      and device_label = p_device_label
      and status = 'active'
  ) into v_active_label_exists;

  if v_active_label_exists then
    raise exception 'DEVICE_LABEL_ALREADY_ACTIVE' using errcode = '23505';
  end if;

  select *
    into v_grant
  from public.holoo_apex_enrollment_grants
  where workspace_id = p_workspace_id
    and target_label = p_device_label
    and grant_token_hash = v_clean_hash
    and consumed_at is null
    and expires_at > now()
  order by issued_at desc
  limit 1
  for update;

  if not found then
    raise exception 'INVALID_ENROLLMENT_GRANT' using errcode = '42501';
  end if;

  -- Enforce pre-registered expected device identity when bound (mandatory for initial_admin_bootstrap)
  if v_grant.grant_kind = 'initial_admin_bootstrap' then
    if v_grant.expected_device_id is null or v_grant.expected_device_id <> p_device_id then
      raise exception 'BOOTSTRAP_DEVICE_MISMATCH' using errcode = '42501';
    end if;

    select exists(
      select 1
      from public.holoo_apex_trusted_devices
      where workspace_id = p_workspace_id
    ) into v_has_any_device;

    if v_has_any_device then
      raise exception 'BOOTSTRAP_ALREADY_COMPLETED' using errcode = '42501';
    end if;
  elsif v_grant.expected_device_id is not null and v_grant.expected_device_id <> p_device_id then
    raise exception 'BOOTSTRAP_DEVICE_MISMATCH' using errcode = '42501';
  end if;

  v_canonical_role := case
    when p_device_label = 'مهران' then 'admin'
    when p_device_label = 'احسان' then 'accountant'
    when p_device_label = 'مغازه' then 'store_clerk'
    else 'store_clerk'
  end;

  if v_grant.target_role <> v_canonical_role then
    raise exception 'INVALID_ENROLLMENT_GRANT' using errcode = '42501';
  end if;

  v_resolved_role := v_grant.target_role;

  -- Atomically consume the single-use grant inside the workspace advisory lock
  update public.holoo_apex_enrollment_grants
     set consumed_at = now(),
         consumed_by_device = p_device_id
   where grant_id = v_grant.grant_id
     and consumed_at is null;

  if not found then
    raise exception 'INVALID_ENROLLMENT_GRANT' using errcode = '42501';
  end if;

  insert into public.holoo_apex_trusted_devices (
    workspace_id,
    device_id,
    device_label,
    device_secret_hash,
    role,
    status,
    enrolled_ip,
    enrolled_at,
    last_seen_at
  ) values (
    p_workspace_id,
    p_device_id,
    p_device_label,
    p_device_secret_hash,
    v_resolved_role,
    'active',
    left(coalesce(p_enrolled_ip, ''), 64),
    now(),
    now()
  );

  return jsonb_build_object(
    'ok', true,
    'workspaceId', p_workspace_id,
    'deviceId', p_device_id,
    'deviceLabel', p_device_label,
    'role', v_resolved_role,
    'grantId', v_grant.grant_id,
    'grantKind', v_grant.grant_kind
  );
end;
$$;

revoke all on function public.holoo_enroll_trusted_device(text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.holoo_enroll_trusted_device(text, text, text, text, text, text, text)
  to service_role;

-- ----------------------------------------------------------------------------
-- Database-Level RBAC Enforcement Helpers (Canonical 3-Role × 16-Collection Matrix)
-- Mirrors server.ts & worker/index.js identically.
-- ----------------------------------------------------------------------------
create or replace function public.holoo_assert_device_workspace_role(
  p_workspace_id text,
  p_device_id text,
  p_allowed_roles text[]
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
  v_label text;
begin
  select role, device_label
    into v_role, v_label
  from public.holoo_apex_trusted_devices
  where workspace_id = p_workspace_id
    and device_id = left(p_device_id, 64)
    and status = 'active'
  limit 1;

  if not found or v_role is null then
    raise exception 'INSUFFICIENT_DEVICE_ROLE: trusted active device not found'
      using errcode = '42501';
  end if;

  -- Defense-in-depth: never treat non-مهران device as admin even if a legacy row existed
  if v_label is not null and v_label <> 'مهران' and v_role = 'admin' then
    v_role := case
      when v_label = 'احسان' then 'accountant'
      else 'store_clerk'
    end;
  end if;

  if not (v_role = any(p_allowed_roles)) then
    raise exception 'INSUFFICIENT_DEVICE_ROLE: role % is not allowed', v_role
      using errcode = '42501';
  end if;

  return v_role;
end;
$$;

revoke all on function public.holoo_assert_device_workspace_role(text, text, text[])
  from public, anon, authenticated;
grant execute on function public.holoo_assert_device_workspace_role(text, text, text[])
  to service_role;

create or replace function public.holoo_assert_device_collection_permission(
  p_workspace_id text,
  p_device_id text,
  p_collection_name text,
  p_action text
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role text;
begin
  if p_action not in ('read', 'upsert', 'delete') then
    raise exception 'INVALID_RBAC_ACTION' using errcode = '22023';
  end if;

  if p_collection_name = 'auditLogs' and p_action = 'delete' then
    raise exception 'IMMUTABLE_AUDIT_LOG' using errcode = '42501';
  end if;

  v_role := public.holoo_assert_device_workspace_role(
    p_workspace_id,
    p_device_id,
    array['admin', 'accountant', 'store_clerk']
  );

  if p_collection_name = 'rbacOperators' and v_role <> 'admin' then
    raise exception 'ADMIN_ROLE_REQUIRED' using errcode = '42501';
  end if;

  if v_role = 'admin' then
    return v_role;
  end if;

  if v_role = 'accountant' then
    if p_action in ('read', 'upsert') then
      if p_collection_name = 'rbacOperators' then
        raise exception 'ADMIN_ROLE_REQUIRED' using errcode = '42501';
      end if;
      return v_role;
    end if;

    if p_action = 'delete' and p_collection_name = any(array[
      'parties', 'products', 'vouchers', 'invoices', 'cheques',
      'salesOrders', 'costCenters', 'exchangeRates'
    ]) then
      return v_role;
    end if;

    raise exception 'INSUFFICIENT_DEVICE_ROLE: accountant cannot % on %', p_action, p_collection_name
      using errcode = '42501';
  end if;

  if v_role = 'store_clerk' then
    if p_action = 'read' and p_collection_name = any(array[
      'accounts', 'parties', 'products', 'vouchers', 'invoices',
      'cheques', 'salesOrders', 'costCenters', 'currencies', 'exchangeRates'
    ]) then
      return v_role;
    end if;

    if p_action = 'upsert' and p_collection_name = any(array[
      'parties', 'products', 'vouchers', 'invoices', 'cheques', 'salesOrders', 'auditLogs'
    ]) then
      return v_role;
    end if;

    if p_action = 'delete' and p_collection_name = 'salesOrders' then
      return v_role;
    end if;

    raise exception 'INSUFFICIENT_DEVICE_ROLE: store_clerk cannot % on %', p_action, p_collection_name
      using errcode = '42501';
  end if;

  raise exception 'INSUFFICIENT_DEVICE_ROLE' using errcode = '42501';
end;
$$;

revoke all on function public.holoo_assert_device_collection_permission(text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.holoo_assert_device_collection_permission(text, text, text, text)
  to service_role;

-- ----------------------------------------------------------------------------
-- Enforce DB-Level RBAC inside Single-Record Mutation RPC
-- ----------------------------------------------------------------------------
create or replace function public.holoo_apply_accounting_record_mutation(
  p_workspace_id text,
  p_device_id text,
  p_operation_id uuid,
  p_operation_type text,
  p_request_hash text,
  p_collection_name text,
  p_record_id text,
  p_expected_version bigint,
  p_payload jsonb default null,
  p_fiscal_year text default null,
  p_sequence_no bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_existing public.holoo_apex_operation_ledger%rowtype;
  v_record public.holoo_apex_records%rowtype;
  v_result jsonb;
  v_now timestamptz := now();
  v_rbac_action text;
begin
  if p_workspace_id is null or length(trim(p_workspace_id)) = 0
     or p_device_id is null or length(trim(p_device_id)) = 0
     or p_operation_id is null
     or p_operation_type not in ('accounting_record_upsert', 'accounting_record_delete')
     or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$'
     or p_collection_name not in (
       'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
       'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
       'importDossiers', 'salesOrders', 'subcontractJobs', 'rbacOperators', 'auditLogs'
     )
     or p_record_id is null or length(p_record_id) < 1 or length(p_record_id) > 160
     or p_record_id !~ '^[A-Za-z0-9_:.@-]+$'
     or p_expected_version is null or p_expected_version < 0 then
    raise exception 'Invalid accounting mutation arguments' using errcode = '22023';
  end if;

  v_rbac_action := case
    when p_operation_type = 'accounting_record_delete' then 'delete'
    else 'upsert'
  end;

  -- Enforce PostgreSQL-layer RBAC prior to ledger/record mutation
  perform public.holoo_assert_device_collection_permission(
    p_workspace_id,
    p_device_id,
    p_collection_name,
    v_rbac_action
  );

  if p_operation_type = 'accounting_record_upsert' then
    if p_payload is null or jsonb_typeof(p_payload) <> 'object'
       or (p_collection_name = 'vouchers' and
           (p_fiscal_year is null or p_fiscal_year !~ '^[0-9]{2,8}$'
            or p_sequence_no is null or p_sequence_no <= 0))
       or (p_collection_name <> 'vouchers' and p_sequence_no is not null) then
      raise exception 'Invalid accounting record payload' using errcode = '22023';
    end if;
  elsif p_expected_version = 0 or p_payload is not null then
    raise exception 'Invalid delete mutation arguments' using errcode = '22023';
  end if;

  insert into public.holoo_apex_operation_ledger (
    workspace_id, operation_id, operation_type, request_hash, created_by_device
  ) values (
    p_workspace_id, p_operation_id, p_operation_type, p_request_hash, left(p_device_id, 64)
  ) on conflict (workspace_id, operation_id) do nothing;

  select * into v_existing
  from public.holoo_apex_operation_ledger
  where workspace_id = p_workspace_id and operation_id = p_operation_id
  for update;

  if v_existing.request_hash <> p_request_hash
     or v_existing.operation_type <> p_operation_type then
    raise exception 'Idempotency key reused with different request' using errcode = '22023';
  end if;

  if v_existing.result is not null then
    return v_existing.result;
  end if;

  if p_operation_type = 'accounting_record_upsert' and p_expected_version = 0 then
    insert into public.holoo_apex_records (
      workspace_id, collection_name, record_id, payload, record_version,
      fiscal_year, sequence_no, updated_by_device, created_at, updated_at, deleted_at
    ) values (
      p_workspace_id, p_collection_name, p_record_id, p_payload, 1,
      p_fiscal_year, p_sequence_no, left(p_device_id, 64), v_now, v_now, null
    ) returning * into v_record;
  elsif p_operation_type = 'accounting_record_upsert' then
    update public.holoo_apex_records
    set payload = p_payload,
        record_version = p_expected_version + 1,
        fiscal_year = p_fiscal_year,
        sequence_no = p_sequence_no,
        updated_by_device = left(p_device_id, 64),
        updated_at = v_now,
        deleted_at = null
    where workspace_id = p_workspace_id
      and collection_name = p_collection_name
      and record_id = p_record_id
      and record_version = p_expected_version
      and deleted_at is null
    returning * into v_record;
    if not found then
      raise exception 'Accounting record version conflict' using errcode = '40001';
    end if;
  else
    update public.holoo_apex_records
    set record_version = p_expected_version + 1,
        updated_by_device = left(p_device_id, 64),
        updated_at = v_now,
        deleted_at = v_now
    where workspace_id = p_workspace_id
      and collection_name = p_collection_name
      and record_id = p_record_id
      and record_version = p_expected_version
      and deleted_at is null
    returning * into v_record;
    if not found then
      raise exception 'Accounting record version conflict' using errcode = '40001';
    end if;
  end if;

  v_result := jsonb_build_object('ok', true, 'record', to_jsonb(v_record), 'operationId', p_operation_id);
  update public.holoo_apex_operation_ledger
  set result = v_result, completed_at = v_now
  where workspace_id = p_workspace_id and operation_id = p_operation_id;

  return v_result;
end;
$$;

revoke all on function public.holoo_apply_accounting_record_mutation(
  text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint
) from public, anon, authenticated;
grant execute on function public.holoo_apply_accounting_record_mutation(
  text, text, uuid, text, text, text, text, bigint, jsonb, text, bigint
) to service_role;

-- ----------------------------------------------------------------------------
-- Enforce DB-Level RBAC inside Atomic Batch Transaction RPC
-- ----------------------------------------------------------------------------
-- ----------------------------------------------------------------------------
-- Enforce DB-Level RBAC inside Workspace Extensions Save RPC (admin + accountant)
-- ----------------------------------------------------------------------------
create or replace function public.holoo_save_workspace_extensions(
  p_workspace_id text,
  p_device_id text,
  p_payload jsonb,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_revision bigint; v_updated_at timestamptz;
begin
  if p_workspace_id is null or p_workspace_id !~ '^[A-Za-z0-9_-]{3,48}$'
     or p_device_id is null or length(trim(p_device_id)) = 0
     or p_payload is null or jsonb_typeof(p_payload) <> 'object'
     or pg_column_size(p_payload) > 1048576
     or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Invalid workspace extension payload' using errcode = '22023';
  end if;

  perform public.holoo_assert_device_workspace_role(
    p_workspace_id,
    p_device_id,
    array['admin', 'accountant']
  );

  if p_expected_revision = 0 then
    insert into public.holoo_apex_workspace_extensions (
      workspace_id, payload, revision, updated_by_device, updated_at
    ) values (p_workspace_id, p_payload, 1, left(p_device_id, 64), now())
    on conflict (workspace_id) do nothing
    returning revision, updated_at into v_revision, v_updated_at;
  else
    update public.holoo_apex_workspace_extensions
    set payload = p_payload, revision = revision + 1,
        updated_by_device = left(p_device_id, 64), updated_at = now()
    where workspace_id = p_workspace_id and revision = p_expected_revision
    returning revision, updated_at into v_revision, v_updated_at;
  end if;
  if v_revision is null then
    select revision, updated_at into v_revision, v_updated_at
    from public.holoo_apex_workspace_extensions where workspace_id = p_workspace_id;
    return jsonb_build_object('ok', false, 'code', 'REVISION_CONFLICT',
      'revision', coalesce(v_revision, 0), 'updatedAt', v_updated_at);
  end if;
  return jsonb_build_object('ok', true, 'revision', v_revision, 'updatedAt', v_updated_at);
end;
$$;

revoke all on function public.holoo_save_workspace_extensions(text, text, jsonb, bigint)
  from public, anon, authenticated;
grant execute on function public.holoo_save_workspace_extensions(text, text, jsonb, bigint)
  to service_role;

-- ----------------------------------------------------------------------------
-- Enforce DB-Level RBAC inside Cloud Snapshot Create RPC (admin + accountant)
-- ----------------------------------------------------------------------------
create or replace function public.holoo_create_workspace_snapshot(
  p_workspace_id text,
  p_device_id text,
  p_device_label text,
  p_snapshot_json jsonb,
  p_snapshot_hash text,
  p_snapshot_size_bytes integer,
  p_voucher_count integer,
  p_invoice_count integer,
  p_product_count integer,
  p_record_count integer
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_created_at timestamptz;
  v_pruned_count integer := 0;
begin
  if p_workspace_id is null or p_workspace_id !~ '^[A-Za-z0-9_-]{3,48}$'
     or p_device_id is null or length(trim(p_device_id)) < 1 or length(p_device_id) > 64
     or p_device_label is null or p_device_label not in ('مهران', 'احسان', 'مغازه')
     or p_snapshot_json is null or jsonb_typeof(p_snapshot_json) <> 'object'
     or pg_column_size(p_snapshot_json) > 8388608
     or p_snapshot_hash is null or p_snapshot_hash !~ '^[a-f0-9]{64}$'
     or p_snapshot_size_bytes is null or p_snapshot_size_bytes < 1 or p_snapshot_size_bytes > 8388608
     or p_voucher_count is null or p_voucher_count < 0
     or p_invoice_count is null or p_invoice_count < 0
     or p_product_count is null or p_product_count < 0
     or p_record_count is null or p_record_count < 0 then
    raise exception 'Invalid workspace snapshot' using errcode = '22023';
  end if;

  perform public.holoo_assert_device_workspace_role(
    p_workspace_id,
    p_device_id,
    array['admin', 'accountant']
  );

  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id, 0));

  insert into public.holoo_apex_workspace_snapshots (
    workspace_id, device_id, device_label, snapshot_payload, snapshot_hash,
    snapshot_size_bytes, voucher_count, invoice_count, product_count, record_count
  ) values (
    p_workspace_id, left(p_device_id, 64), p_device_label, p_snapshot_json, p_snapshot_hash,
    p_snapshot_size_bytes, p_voucher_count, p_invoice_count, p_product_count, p_record_count
  ) returning id, created_at into v_id, v_created_at;

  with stale as (
    select id
    from public.holoo_apex_workspace_snapshots
    where workspace_id = p_workspace_id
    order by created_at desc, id desc
    offset 3
  )
  delete from public.holoo_apex_workspace_snapshots s
  using stale
  where s.id = stale.id;

  get diagnostics v_pruned_count = row_count;
  return jsonb_build_object(
    'ok', true,
    'id', v_id,
    'createdAt', v_created_at,
    'prunedCount', v_pruned_count
  );
end;
$$;

revoke all on function public.holoo_create_workspace_snapshot(text, text, text, jsonb, text, integer, integer, integer, integer, integer)
  from public, anon, authenticated;
grant execute on function public.holoo_create_workspace_snapshot(text, text, text, jsonb, text, integer, integer, integer, integer, integer)
  to service_role;

-- Restore the verified live-parity accounting batch RPC while adding the missing
-- DB-level collection permission preflight. Invoice return quantity and source-delete
-- guards from the live-parity body remain intact.
-- Forward-only reconciliation of the atomic accounting batch RPC.
-- The function body below is copied from the verified live pg_get_functiondef output
-- for project pnzxxdaxvjfacztussxl on 2026-12-03.
-- Keep historical migration 202611300004 unchanged; this migration restores parity
-- for fresh environments after migrations 001-016 have been applied.
CREATE OR REPLACE FUNCTION public.holoo_apply_accounting_batch(p_workspace_id text, p_device_id text, p_operation_id uuid, p_request_hash text, p_mutations jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_existing public.holoo_apex_operation_ledger%rowtype;
  v_item jsonb;
  v_record public.holoo_apex_records%rowtype;
  v_collection text;
  v_record_id text;
  v_action text;
  v_expected_version bigint;
  v_payload jsonb;
  v_fiscal_year text;
  v_sequence_no bigint;
  v_results jsonb := '[]'::jsonb;
  v_result jsonb;
  v_now timestamptz := now();
  v_duplicate_count integer;
  v_source_record public.holoo_apex_records%rowtype;
  v_source_invoice_id text;
  v_expected_source_type text;
  v_invoice_type text;
  v_product_id text;
  v_source_qty numeric;
  v_returned_qty numeric;
  v_requested_qty numeric;
  v_active_return_count integer;
  v_item_json jsonb;
begin
  if p_workspace_id is null or length(trim(p_workspace_id)) = 0
     or p_device_id is null or length(trim(p_device_id)) = 0
     or p_operation_id is null
     or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$'
     or p_mutations is null or jsonb_typeof(p_mutations) <> 'array'
     or jsonb_array_length(p_mutations) < 1
     or jsonb_array_length(p_mutations) > 1000 then
    raise exception 'Invalid accounting batch arguments' using errcode = '22023';
  end if;

  select count(*) into v_duplicate_count
  from (
    select value->>'collectionName', value->>'recordId'
    from jsonb_array_elements(p_mutations)
    group by value->>'collectionName', value->>'recordId'
    having count(*) > 1
  ) duplicates;

  if v_duplicate_count > 0 then
    raise exception 'Duplicate record in accounting batch' using errcode = '22023';
  end if;

  -- Database-level RBAC preflight: authorize every mutation before acquiring locks
  -- or writing the idempotency ledger. Keep this block when reconciling live parity.
  for v_item in
    select value
    from jsonb_array_elements(p_mutations)
  loop
    v_collection := v_item->>'collectionName';
    v_action := coalesce(v_item->>'action', 'upsert');
    if v_collection is null or v_collection not in (
         'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
         'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
         'importDossiers', 'salesOrders', 'subcontractJobs', 'rbacOperators', 'auditLogs'
       ) or v_action not in ('upsert', 'delete') then
      raise exception 'Invalid accounting batch mutation' using errcode = '22023';
    end if;
    perform public.holoo_assert_device_collection_permission(
      p_workspace_id,
      p_device_id,
      v_collection,
      v_action
    );
  end loop;

  -- Lock every existing target and referenced source invoice in one stable order.
  -- This serializes concurrent returns against the same source invoice across devices.
  perform 1
  from public.holoo_apex_records locked_record
  join (
    select value->>'collectionName' as collection_name, value->>'recordId' as record_id
    from jsonb_array_elements(p_mutations)
    union
    select 'invoices', nullif(value->'payload'->>'sourceInvoiceId', '')
    from jsonb_array_elements(p_mutations)
    where value->>'collectionName' = 'invoices'
      and coalesce(value->>'action', 'upsert') = 'upsert'
      and coalesce(value->'payload'->>'invoiceType', '') in ('sale_return', 'purchase_return')
      and nullif(value->'payload'->>'sourceInvoiceId', '') is not null
  ) targets
    on targets.collection_name = locked_record.collection_name
   and targets.record_id = locked_record.record_id
  where locked_record.workspace_id = p_workspace_id
  order by locked_record.collection_name, locked_record.record_id
  for update of locked_record;

  insert into public.holoo_apex_operation_ledger (
    workspace_id, operation_id, operation_type, request_hash, created_by_device
  ) values (
    p_workspace_id, p_operation_id, 'accounting_business_batch',
    p_request_hash, left(p_device_id, 64)
  ) on conflict (workspace_id, operation_id) do nothing;

  select * into v_existing
  from public.holoo_apex_operation_ledger
  where workspace_id = p_workspace_id and operation_id = p_operation_id
  for update;

  if v_existing.request_hash <> p_request_hash
     or v_existing.operation_type <> 'accounting_business_batch' then
    raise exception 'Idempotency key reused with different request' using errcode = '22023';
  end if;

  if v_existing.result is not null then
    return v_existing.result;
  end if;

  -- Stable lock order reduces deadlock risk when concurrent batches overlap.
  for v_item in
    select value
    from jsonb_array_elements(p_mutations)
    order by value->>'collectionName', value->>'recordId'
  loop
    v_collection := v_item->>'collectionName';
    v_record_id := v_item->>'recordId';
    v_action := coalesce(v_item->>'action', 'upsert');
    v_payload := nullif(v_item->'payload', 'null'::jsonb);
    v_fiscal_year := nullif(v_item->>'fiscalYear', '');
    v_sequence_no := null;

    if coalesce(v_item->>'sequenceNo', '') <> '' then
      if (v_item->>'sequenceNo') !~ '^[0-9]{1,18}$' then
        raise exception 'Invalid accounting sequence number' using errcode = '22023';
      end if;
      v_sequence_no := (v_item->>'sequenceNo')::bigint;
    end if;

    if v_collection is null or v_collection not in (
         'accounts', 'parties', 'products', 'vouchers', 'invoices', 'cheques',
         'employees', 'assets', 'costCenters', 'currencies', 'exchangeRates',
         'importDossiers', 'salesOrders', 'subcontractJobs', 'rbacOperators', 'auditLogs'
       )
       or v_record_id is null or length(v_record_id) < 1 or length(v_record_id) > 160
       or v_record_id !~ '^[A-Za-z0-9_:.@-]+$'
       or v_action not in ('upsert', 'delete')
       or coalesce(v_item->>'expectedVersion', '') !~ '^[0-9]{1,18}$' then
      raise exception 'Invalid accounting batch mutation' using errcode = '22023';
    end if;

    v_expected_version := (v_item->>'expectedVersion')::bigint;
    if v_expected_version < 0 then
      raise exception 'Invalid expected record version' using errcode = '22023';
    end if;

    if v_action = 'upsert' then
      if v_payload is null or jsonb_typeof(v_payload) <> 'object'
         or (v_collection = 'vouchers' and
             (v_fiscal_year is null or v_fiscal_year !~ '^[0-9]{2,8}$'
              or v_sequence_no is null or v_sequence_no <= 0))
         or (v_collection <> 'vouchers' and v_sequence_no is not null) then
        raise exception 'Invalid accounting batch payload' using errcode = '22023';
      end if;

      if v_collection = 'invoices' then
        v_invoice_type := v_payload->>'invoiceType';

        -- Do not mutate the identity of a source invoice while linked returns exist.
        if v_invoice_type in ('sale', 'purchase') then
          select * into v_source_record
          from public.holoo_apex_records
          where workspace_id = p_workspace_id
            and collection_name = 'invoices'
            and record_id = v_record_id
            and deleted_at is null;
          if found
             and v_source_record.payload->>'invoiceType' in ('sale', 'purchase')
             and (
               v_source_record.payload->>'invoiceType' is distinct from v_invoice_type
               or v_source_record.payload->>'partyId' is distinct from v_payload->>'partyId'
               or v_source_record.payload->>'ownerId' is distinct from v_payload->>'ownerId'
             ) then
            select count(*) into v_active_return_count
            from public.holoo_apex_records r
            where r.workspace_id = p_workspace_id
              and r.collection_name = 'invoices'
              and r.deleted_at is null
              and r.record_id <> v_record_id
              and r.payload->>'sourceInvoiceId' = v_record_id
              and r.payload->>'invoiceType' in ('sale_return', 'purchase_return')
              and coalesce(r.payload->>'status', 'issued') <> 'cancelled';
            if v_active_return_count > 0 then
              raise exception 'Cannot change source invoice type, owner, or party while active returns exist'
                using errcode = '22023';
            end if;
          end if;
        end if;

        -- A source sale/purchase cannot be cancelled while active returns still reference it.
        if v_invoice_type in ('sale', 'purchase')
           and coalesce(v_payload->>'status', 'issued') = 'cancelled' then
          select count(*) into v_active_return_count
          from public.holoo_apex_records r
          where r.workspace_id = p_workspace_id
            and r.collection_name = 'invoices'
            and r.deleted_at is null
            and r.record_id <> v_record_id
            and r.payload->>'sourceInvoiceId' = v_record_id
            and r.payload->>'invoiceType' in ('sale_return', 'purchase_return')
            and coalesce(r.payload->>'status', 'issued') <> 'cancelled';
          if v_active_return_count > 0 then
            raise exception 'Cannot cancel source invoice while active returns exist'
              using errcode = '22023';
          end if;
        end if;

        -- A return is accepted only against a live source invoice and only for the
        -- unreturned quantity of each product. The source row is already locked above.
        if v_invoice_type in ('sale_return', 'purchase_return')
           and coalesce(v_payload->>'status', 'issued') <> 'cancelled' then
          v_source_invoice_id := nullif(btrim(v_payload->>'sourceInvoiceId'), '');
          v_expected_source_type := case
            when v_invoice_type = 'sale_return' then 'sale'
            else 'purchase'
          end;

          if v_source_invoice_id is null
             or jsonb_typeof(v_payload->'items') <> 'array' then
            raise exception 'Return invoice requires a source invoice and item lines'
              using errcode = '22023';
          end if;
          if jsonb_array_length(v_payload->'items') = 0 then
            raise exception 'Return invoice requires at least one item line'
              using errcode = '22023';
          end if;

          select * into v_source_record
          from public.holoo_apex_records
          where workspace_id = p_workspace_id
            and collection_name = 'invoices'
            and record_id = v_source_invoice_id
            and deleted_at is null;

          if not found
             or v_source_record.payload->>'invoiceType' <> v_expected_source_type
             or coalesce(v_source_record.payload->>'status', 'issued') = 'cancelled'
             or v_source_record.payload->>'partyId' is distinct from v_payload->>'partyId'
             or v_source_record.payload->>'ownerId' is distinct from v_payload->>'ownerId'
             or jsonb_typeof(v_source_record.payload->'items') <> 'array' then
            raise exception 'Return source invoice is missing, cancelled, or does not match the return'
              using errcode = '22023';
          end if;

          for v_item_json in select value from jsonb_array_elements(v_payload->'items')
          loop
            if nullif(btrim(v_item_json->>'productId'), '') is null
               or coalesce(v_item_json->>'quantity', '') !~ '^[0-9]+([.][0-9]+)?$'
               or (v_item_json->>'quantity')::numeric <= 0 then
              raise exception 'Invalid return item quantity or product'
                using errcode = '22023';
            end if;
          end loop;

          for v_product_id in
            select distinct value->>'productId'
            from jsonb_array_elements(v_payload->'items')
          loop
            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_source_qty
            from jsonb_array_elements(v_source_record.payload->'items') item
            where item->>'productId' = v_product_id;

            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_returned_qty
            from public.holoo_apex_records prior
            cross join lateral jsonb_array_elements(prior.payload->'items') item
            where prior.workspace_id = p_workspace_id
              and prior.collection_name = 'invoices'
              and prior.deleted_at is null
              and prior.record_id <> v_record_id
              and prior.payload->>'invoiceType' = v_invoice_type
              and prior.payload->>'sourceInvoiceId' = v_source_invoice_id
              and coalesce(prior.payload->>'status', 'issued') <> 'cancelled'
              and item->>'productId' = v_product_id;

            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_requested_qty
            from jsonb_array_elements(v_payload->'items') item
            where item->>'productId' = v_product_id;

            if v_source_qty <= 0
               or v_requested_qty <= 0
               or v_returned_qty + v_requested_qty > v_source_qty + 0.00005 then
              raise exception 'Return quantity exceeds source invoice balance for product % (available %, requested %)',
                v_product_id, greatest(0, v_source_qty - v_returned_qty), v_requested_qty
                using errcode = '22023';
            end if;
          end loop;
        end if;

        -- Editing a source invoice may not reduce a product below quantities already returned.
        if v_invoice_type in ('sale', 'purchase')
           and coalesce(v_payload->>'status', 'issued') <> 'cancelled' then
          for v_product_id in
            select distinct item->>'productId'
            from public.holoo_apex_records prior
            cross join lateral jsonb_array_elements(prior.payload->'items') item
            where prior.workspace_id = p_workspace_id
              and prior.collection_name = 'invoices'
              and prior.deleted_at is null
              and prior.record_id <> v_record_id
              and prior.payload->>'sourceInvoiceId' = v_record_id
              and prior.payload->>'invoiceType' = case
                when v_invoice_type = 'sale' then 'sale_return'
                else 'purchase_return'
              end
              and coalesce(prior.payload->>'status', 'issued') <> 'cancelled'
          loop
            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_source_qty
            from jsonb_array_elements(v_payload->'items') item
            where item->>'productId' = v_product_id;

            select coalesce(sum((item->>'quantity')::numeric), 0)
              into v_returned_qty
            from public.holoo_apex_records prior
            cross join lateral jsonb_array_elements(prior.payload->'items') item
            where prior.workspace_id = p_workspace_id
              and prior.collection_name = 'invoices'
              and prior.deleted_at is null
              and prior.record_id <> v_record_id
              and prior.payload->>'sourceInvoiceId' = v_record_id
              and prior.payload->>'invoiceType' = case
                when v_invoice_type = 'sale' then 'sale_return'
                else 'purchase_return'
              end
              and coalesce(prior.payload->>'status', 'issued') <> 'cancelled'
              and item->>'productId' = v_product_id;

            if v_returned_qty > v_source_qty + 0.00005 then
              raise exception 'Source invoice quantity cannot be reduced below its active returns for product %',
                v_product_id
                using errcode = '22023';
            end if;
          end loop;
        end if;
      end if;

      if v_expected_version = 0 then
        insert into public.holoo_apex_records (
          workspace_id, collection_name, record_id, payload, record_version,
          fiscal_year, sequence_no, updated_by_device, created_at, updated_at, deleted_at
        ) values (
          p_workspace_id, v_collection, v_record_id, v_payload, 1,
          v_fiscal_year, v_sequence_no, left(p_device_id, 64), v_now, v_now, null
        ) returning * into v_record;
      else
        update public.holoo_apex_records
        set payload = v_payload,
            record_version = v_expected_version + 1,
            fiscal_year = v_fiscal_year,
            sequence_no = v_sequence_no,
            updated_by_device = left(p_device_id, 64),
            updated_at = v_now,
            deleted_at = null
        where workspace_id = p_workspace_id
          and collection_name = v_collection
          and record_id = v_record_id
          and record_version = v_expected_version
          and deleted_at is null
        returning * into v_record;

        if not found then
          raise exception 'Accounting batch version conflict' using errcode = '40001';
        end if;
      end if;
    else
      if v_expected_version = 0 or v_payload is not null then
        raise exception 'Invalid accounting batch delete' using errcode = '22023';
      end if;

      if v_collection = 'invoices' then
        select count(*) into v_active_return_count
        from public.holoo_apex_records r
        where r.workspace_id = p_workspace_id
          and r.collection_name = 'invoices'
          and r.deleted_at is null
          and r.record_id <> v_record_id
          and r.payload->>'sourceInvoiceId' = v_record_id
          and r.payload->>'invoiceType' in ('sale_return', 'purchase_return')
          and coalesce(r.payload->>'status', 'issued') <> 'cancelled';
        if v_active_return_count > 0 then
          raise exception 'Cannot delete source invoice while active returns exist'
            using errcode = '22023';
        end if;
      end if;

      update public.holoo_apex_records
      set record_version = v_expected_version + 1,
          updated_by_device = left(p_device_id, 64),
          updated_at = v_now,
          deleted_at = v_now
      where workspace_id = p_workspace_id
        and collection_name = v_collection
        and record_id = v_record_id
        and record_version = v_expected_version
        and deleted_at is null
      returning * into v_record;

      if not found then
        raise exception 'Accounting batch version conflict' using errcode = '40001';
      end if;
    end if;

    v_results := v_results || jsonb_build_array(to_jsonb(v_record));
  end loop;

  v_result := jsonb_build_object(
    'ok', true,
    'operationId', p_operation_id,
    'records', v_results
  );

  update public.holoo_apex_operation_ledger
  set result = v_result, completed_at = v_now
  where workspace_id = p_workspace_id and operation_id = p_operation_id;

  return v_result;
end;
$function$;

revoke all on function public.holoo_apply_accounting_batch(text, text, uuid, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.holoo_apply_accounting_batch(text, text, uuid, text, jsonb)
  to service_role;

commit;
