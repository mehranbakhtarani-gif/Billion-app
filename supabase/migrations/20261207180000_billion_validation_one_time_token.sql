-- Make the synthetic validation credential one-shot so the public trigger
-- cannot be replayed after a successful run.
grant delete on billion_validation.access_tokens to billion_validation_executor;
drop policy if exists validation_executor_access_tokens on billion_validation.access_tokens;
create policy validation_executor_access_tokens on billion_validation.access_tokens
  for all to billion_validation_executor using (true) with check (true);

grant create on schema public to billion_validation_executor;
grant billion_validation_executor to postgres;
set role billion_validation_executor;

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
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'validation authorization denied' using errcode = '28000';
  end if;

  delete from billion_validation.access_tokens
    where token_hash = p_token_hash and expires_at > now();
  if not found then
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
      'fixture_cleanup_confirmed',
      'one_time_token_consumed'
    ),
    'remaining_rows', v_remaining
  );
exception when others then
  return jsonb_build_object('status', 'failed', 'error_code', sqlstate);
end;
$function$;

reset role;
revoke create on schema public from billion_validation_executor;
revoke billion_validation_executor from postgres;
