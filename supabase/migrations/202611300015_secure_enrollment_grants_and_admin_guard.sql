-- ============================================================================
-- Holo Accounting — Migration 0015
-- Single-Active-Device-Per-Label Guard, Admin-Issued Single-Use Enrollment
-- Grants, and Atomic Enrollment RPC (`holoo_enroll_trusted_device`).
--
-- Security Model:
--   1. `idx_holoo_apex_trusted_devices_one_active_per_label` ensures at most ONE
--      active physical device per `(workspace_id, device_label)` in PostgreSQL.
--   2. `public.holoo_apex_enrollment_grants` stores hashed single-use expiring
--      grants minted ONLY by an authenticated `admin` (`مهران`) session.
--      Direct `anon` / `authenticated` access is denied via RLS.
--   3. `public.holoo_enroll_trusted_device(...)` acquires a transaction advisory
--      lock on the workspace, permits un-granted bootstrap ONLY ONCE when the
--      workspace has zero prior trusted devices AND `p_device_label = 'مهران'`,
--      and strictly requires + atomically consumes an active admin grant for
--      every subsequent enrollment (`احسان`, `مغازه`, or replacement device).
--
-- Rollback plan (safe, additive):
--   drop function if exists public.holoo_enroll_trusted_device(text, text, text, text, text, text, text);
--   drop table if exists public.holoo_apex_enrollment_grants;
--   drop index if exists public.idx_holoo_apex_trusted_devices_one_active_per_label;
-- ============================================================================

begin;

create unique index if not exists idx_holoo_apex_trusted_devices_one_active_per_label
  on public.holoo_apex_trusted_devices (workspace_id, device_label)
  where status = 'active';

create table if not exists public.holoo_apex_enrollment_grants (
  grant_id text primary key,
  workspace_id text not null,
  target_label text not null check (target_label in ('مهران', 'احسان', 'مغازه')),
  target_role text not null check (target_role in ('admin', 'accountant', 'store_clerk')),
  grant_token_hash text not null check (grant_token_hash ~ '^[a-f0-9]{64}$'),
  issued_by_device text not null,
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  consumed_by_device text,
  check (expires_at > issued_at)
);

create index if not exists idx_holoo_apex_enrollment_grants_lookup
  on public.holoo_apex_enrollment_grants (workspace_id, target_label, grant_token_hash)
  where consumed_at is null;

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
  v_grant_id text;
  v_resolved_role text;
begin
  perform pg_advisory_xact_lock(hashtext('holoo_enroll:' || p_workspace_id));

  if p_device_label not in ('مهران', 'احسان', 'مغازه') then
    raise exception 'INVALID_DEVICE_LABEL' using errcode = '22023';
  end if;

  v_resolved_role := case
    when p_device_label = 'مهران' then 'admin'
    when p_device_label = 'احسان' then 'accountant'
    when p_device_label = 'مغازه' then 'store_clerk'
    else p_role
  end;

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

  if coalesce(nullif(trim(p_grant_token_hash), ''), '') <> '' then
    select grant_id
      into v_grant_id
    from public.holoo_apex_enrollment_grants
    where workspace_id = p_workspace_id
      and target_label = p_device_label
      and grant_token_hash = trim(p_grant_token_hash)
      and consumed_at is null
      and expires_at > now()
    order by issued_at desc
    limit 1
    for update;

    if v_grant_id is null then
      raise exception 'INVALID_ENROLLMENT_GRANT' using errcode = '42501';
    end if;

    update public.holoo_apex_enrollment_grants
       set consumed_at = now(),
           consumed_by_device = p_device_id
     where grant_id = v_grant_id;
  else
    select exists(
      select 1
      from public.holoo_apex_trusted_devices
      where workspace_id = p_workspace_id
    ) into v_has_any_device;

    if p_device_label <> 'مهران' or v_has_any_device then
      raise exception 'ENROLLMENT_GRANT_REQUIRED' using errcode = '42501';
    end if;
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
    'grantId', v_grant_id
  );
end;
$$;

revoke all on function public.holoo_enroll_trusted_device(text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.holoo_enroll_trusted_device(text, text, text, text, text, text, text)
  to service_role;

commit;
