-- Scoped execution role and RPC bridge for synthetic-only Worker validation.
-- The role cannot log in, bypass RLS, or access application tables.
create role billion_validation_executor
  nologin noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls;

create table if not exists billion_validation.access_tokens (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

alter table billion_validation.access_tokens enable row level security;
alter table billion_validation.access_tokens force row level security;
revoke all on table billion_validation.access_tokens from public, anon, authenticated, service_role;

grant usage on schema billion_validation to billion_validation_executor;
grant select on billion_validation.access_tokens to billion_validation_executor;
grant select, insert, delete on
  billion_validation.workspaces,
  billion_validation.devices,
  billion_validation.operations,
  billion_validation.snapshots,
  billion_validation.restore_events
to billion_validation_executor;

drop policy if exists validation_executor_workspaces on billion_validation.workspaces;
create policy validation_executor_workspaces on billion_validation.workspaces
  for all to billion_validation_executor using (true) with check (true);
drop policy if exists validation_executor_devices on billion_validation.devices;
create policy validation_executor_devices on billion_validation.devices
  for all to billion_validation_executor using (true) with check (true);
drop policy if exists validation_executor_operations on billion_validation.operations;
create policy validation_executor_operations on billion_validation.operations
  for all to billion_validation_executor using (true) with check (true);
drop policy if exists validation_executor_snapshots on billion_validation.snapshots;
create policy validation_executor_snapshots on billion_validation.snapshots
  for all to billion_validation_executor using (true) with check (true);
drop policy if exists validation_executor_restore_events on billion_validation.restore_events;
create policy validation_executor_restore_events on billion_validation.restore_events
  for all to billion_validation_executor using (true) with check (true);
drop policy if exists validation_executor_access_tokens on billion_validation.access_tokens;
create policy validation_executor_access_tokens on billion_validation.access_tokens
  for select to billion_validation_executor using (true);

create or replace function public.billion_validation_run(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, billion_validation
as $function$
declare
  v_workspace_one uuid := gen_random_uuid();
  v_workspace_two uuid := gen_random_uuid();
  v_snapshot_one uuid := gen_random_uuid();
  v_snapshot_two uuid := gen_random_uuid();
  v_operation uuid := gen_random_uuid();
  v_duplicate_rejected boolean := false;
  v_cross_workspace_rejected boolean := false;
  v_remaining bigint := 0;
begin
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$'
     or not exists (
       select 1 from billion_validation.access_tokens
       where token_hash = p_token_hash and expires_at > now()
     ) then
    raise exception 'validation authorization denied' using errcode = '28000';
  end if;

  insert into billion_validation.workspaces(id, slug)
  values
    (v_workspace_one, 'test-worker-' || replace(v_workspace_one::text, '-', '')),
    (v_workspace_two, 'test-worker-' || replace(v_workspace_two::text, '-', ''));

  insert into billion_validation.devices(id, workspace_id, device_key)
  values (gen_random_uuid(), v_workspace_one, 'synthetic-worker-device');

  insert into billion_validation.operations(id, workspace_id, operation_id, payload_hash)
  values (gen_random_uuid(), v_workspace_one, v_operation, repeat('a', 64));

  begin
    insert into billion_validation.operations(id, workspace_id, operation_id, payload_hash)
    values (gen_random_uuid(), v_workspace_one, v_operation, repeat('a', 64));
    raise exception 'duplicate operation id was accepted';
  exception when unique_violation then
    v_duplicate_rejected := true;
  end;

  insert into billion_validation.snapshots(id, workspace_id, revision, payload, payload_sha256)
  values
    (v_snapshot_one, v_workspace_one, 1, '{"fixture":"worker-validation-one"}'::jsonb, repeat('1', 64)),
    (v_snapshot_two, v_workspace_two, 1, '{"fixture":"worker-validation-two"}'::jsonb, repeat('2', 64));

  insert into billion_validation.restore_events(id, workspace_id, snapshot_id)
  values (gen_random_uuid(), v_workspace_one, v_snapshot_one);

  begin
    insert into billion_validation.restore_events(id, workspace_id, snapshot_id)
    values (gen_random_uuid(), v_workspace_one, v_snapshot_two);
    raise exception 'cross-workspace restore was accepted';
  exception when foreign_key_violation then
    v_cross_workspace_rejected := true;
  end;

  if not v_duplicate_rejected or not v_cross_workspace_rejected then
    raise exception 'synthetic validation assertion failed';
  end if;

  delete from billion_validation.restore_events
    where workspace_id in (v_workspace_one, v_workspace_two);
  delete from billion_validation.operations
    where workspace_id in (v_workspace_one, v_workspace_two);
  delete from billion_validation.devices
    where workspace_id in (v_workspace_one, v_workspace_two);
  delete from billion_validation.snapshots
    where workspace_id in (v_workspace_one, v_workspace_two);
  delete from billion_validation.workspaces
    where id in (v_workspace_one, v_workspace_two);

  select
    (select count(*) from billion_validation.workspaces where id in (v_workspace_one, v_workspace_two)) +
    (select count(*) from billion_validation.devices where workspace_id in (v_workspace_one, v_workspace_two)) +
    (select count(*) from billion_validation.operations where workspace_id in (v_workspace_one, v_workspace_two)) +
    (select count(*) from billion_validation.snapshots where workspace_id in (v_workspace_one, v_workspace_two)) +
    (select count(*) from billion_validation.restore_events where workspace_id in (v_workspace_one, v_workspace_two))
  into v_remaining;

  if v_remaining <> 0 then
    raise exception 'synthetic fixture cleanup incomplete';
  end if;

  return jsonb_build_object(
    'status', 'passed',
    'checks', jsonb_build_array(
      'workspace_and_device_insert',
      'operation_id_duplicate_rejected',
      'same_workspace_restore_accepted',
      'cross_workspace_restore_rejected',
      'fixture_cleanup_confirmed'
    ),
    'remaining_rows', v_remaining
  );
exception when others then
  return jsonb_build_object('status', 'failed', 'error_code', sqlstate);
end;
$function$;

-- Transfer ownership to the restricted role, then remove its temporary CREATE grant.
grant usage, create on schema public to billion_validation_executor;
grant billion_validation_executor to postgres;
alter function public.billion_validation_run(text) owner to billion_validation_executor;
set role billion_validation_executor;
revoke all privileges on function public.billion_validation_run(text) from public;
revoke all privileges on function public.billion_validation_run(text) from anon;
revoke all privileges on function public.billion_validation_run(text) from authenticated;
revoke all privileges on function public.billion_validation_run(text) from service_role;
grant execute on function public.billion_validation_run(text) to service_role;
reset role;
revoke billion_validation_executor from postgres;
revoke create on schema public from billion_validation_executor;
