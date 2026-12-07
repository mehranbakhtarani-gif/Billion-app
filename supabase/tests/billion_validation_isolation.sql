-- Run with a privileged SQL test connection. All fixtures are rolled back.
begin;
do $$
declare
  w1 uuid := '11111111-1111-4111-8111-111111111111';
  w2 uuid := '22222222-2222-4222-8222-222222222222';
  s1 uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  s2 uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  op uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  raised boolean;
  role_name text;
  table_name text;
begin
  -- Verify API roles cannot discover or access the private fixture schema.
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_schema_privilege(role_name, 'billion_validation', 'USAGE')
       or has_schema_privilege(role_name, 'billion_validation', 'CREATE') then
      raise exception 'FAIL: API role % has schema access', role_name;
    end if;
    foreach table_name in array array['workspaces','devices','operations','snapshots','restore_events'] loop
      if has_table_privilege(role_name, 'billion_validation.' || table_name, 'SELECT')
         or has_table_privilege(role_name, 'billion_validation.' || table_name, 'INSERT')
         or has_table_privilege(role_name, 'billion_validation.' || table_name, 'UPDATE')
         or has_table_privilege(role_name, 'billion_validation.' || table_name, 'DELETE')
         or has_table_privilege(role_name, 'billion_validation.' || table_name, 'TRUNCATE') then
        raise exception 'FAIL: API role % has table access to %', role_name, table_name;
      end if;
    end loop;
  end loop;

  insert into billion_validation.workspaces(id,slug) values
    (w1,'test-workspace-one'),(w2,'test-workspace-two');
  insert into billion_validation.devices(id,workspace_id,device_key) values
    ('dddddddd-dddd-4ddd-8ddd-dddddddddddd',w1,'synthetic-device-1');
  insert into billion_validation.operations(id,workspace_id,operation_id,payload_hash)
    values ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',w1,op,repeat('a',64));

  raised := false;
  begin
    insert into billion_validation.operations(id,workspace_id,operation_id,payload_hash)
      values ('ffffffff-ffff-4fff-8fff-ffffffffffff',w1,op,repeat('a',64));
  exception when unique_violation then raised := true;
  end;
  if not raised then raise exception 'FAIL: duplicate operation id accepted'; end if;

  insert into billion_validation.snapshots(id,workspace_id,revision,payload,payload_sha256)
    values (s1,w1,1,'{"fixture":"synthetic-v1"}',repeat('1',64)),
           (s2,w2,1,'{"fixture":"synthetic-v2"}',repeat('2',64));
  insert into billion_validation.restore_events(id,workspace_id,snapshot_id)
    values ('12121212-1212-4212-8212-121212121212',w1,s1);

  raised := false;
  begin
    insert into billion_validation.restore_events(id,workspace_id,snapshot_id)
      values ('13131313-1313-4313-8313-131313131313',w1,s2);
  exception when foreign_key_violation then raised := true;
  end;
  if not raised then raise exception 'FAIL: cross-workspace restore accepted'; end if;

  if (select count(*) from billion_validation.restore_events where workspace_id=w1) <> 1
  then raise exception 'FAIL: valid restore event missing'; end if;
end $$;
rollback;
