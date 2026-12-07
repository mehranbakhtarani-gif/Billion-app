-- Local-only integration test for the live Worker RPC, one-time bootstrap grants,
-- three-device role matrix, idempotency and legacy RPC warning. All fixtures roll back.
begin;

do $$
begin
  if not has_function_privilege(
    'service_role',
    'public.holoo_provision_workspace_bootstrap_grant(text,text,text,integer)',
    'EXECUTE'
  ) then
    raise exception 'FAIL: service_role cannot provision the initial bootstrap grant';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.holoo_provision_workspace_bootstrap_grant(text,text,text,integer)',
    'EXECUTE'
  ) or has_function_privilege(
    'anon',
    'public.holoo_provision_workspace_bootstrap_grant(text,text,text,integer)',
    'EXECUTE'
  ) then
    raise exception 'FAIL: bootstrap grant provisioning is exposed to API roles';
  end if;
  if not has_function_privilege(
    'service_role',
    'public.holoo_apply_accounting_batch(text,text,uuid,text,jsonb)',
    'EXECUTE'
  ) then
    raise exception 'FAIL: service_role cannot execute the accounting batch RPC';
  end if;
  if has_function_privilege(
    'authenticated',
    'public.holoo_apply_accounting_batch(text,text,uuid,text,jsonb)',
    'EXECUTE'
  ) or has_function_privilege(
    'anon',
    'public.holoo_apply_accounting_batch(text,text,uuid,text,jsonb)',
    'EXECUTE'
  ) then
    raise exception 'FAIL: Worker-only accounting batch RPC is exposed to API roles';
  end if;

  -- This legacy authenticated RPC warning is intentionally preserved pending a
  -- separate compatibility decision; do not silently revoke or suppress it here.
  if not has_function_privilege(
    'authenticated',
    'public.billion_apply_record_batch(uuid,jsonb,text,uuid,timestamp with time zone)',
    'EXECUTE'
  ) then
    raise exception 'FAIL: legacy authenticated RPC compatibility grant changed unexpectedly';
  end if;
end $$;

-- Provision and consume the initial single-use admin bootstrap grant through
-- the same service_role-only functions used by the Worker.
set local role service_role;
do $$
declare
  grant_result jsonb;
  enroll_result jsonb;
begin
  grant_result := public.holoo_provision_workspace_bootstrap_grant(
    'synthetic-rbac-ws',
    repeat('a',64),
    'synthetic-admin-01',
    30
  );
  if grant_result->>'targetRole' <> 'admin' then
    raise exception 'FAIL: bootstrap grant did not resolve to admin';
  end if;

  enroll_result := public.holoo_enroll_trusted_device(
    'synthetic-rbac-ws',
    'synthetic-admin-01',
    'مهران',
    repeat('b',64),
    'admin',
    '127.0.0.1',
    repeat('a',64)
  );
  if enroll_result->>'role' <> 'admin' then
    raise exception 'FAIL: initial bootstrap did not enroll an admin device';
  end if;

  begin
    perform public.holoo_enroll_trusted_device(
      'synthetic-rbac-ws',
      'synthetic-replay-attempt-02',
      'احسان',
      repeat('c',64),
      'accountant',
      '127.0.0.1',
      repeat('a',64)
    );
    raise exception 'FAIL: consumed bootstrap grant was reused';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform public.holoo_provision_workspace_bootstrap_grant(
      'synthetic-rbac-ws',
      repeat('d',64),
      'synthetic-admin-03',
      30
    );
    raise exception 'FAIL: second initial bootstrap was accepted';
  exception when insufficient_privilege then
    null;
  end;
end $$;
reset role;

-- Simulate two admin-issued, single-use enrollment grants. They exist only
-- inside this transaction and are removed by ROLLBACK.
insert into public.holoo_apex_enrollment_grants (
  grant_id, workspace_id, grant_kind, target_label, target_role,
  expected_device_id, grant_token_hash, issued_by_device, expires_at
) values
  ('synthetic-accountant-grant','synthetic-rbac-ws','admin_issued','احسان','accountant',
   null,repeat('e',64),'synthetic-admin-01',now()+interval '30 minutes'),
  ('synthetic-store-grant','synthetic-rbac-ws','admin_issued','مغازه','store_clerk',
   null,repeat('f',64),'synthetic-admin-01',now()+interval '30 minutes');

set local role service_role;
do $$
declare
  result jsonb;
  retry_result jsonb;
  denied boolean;
  operation uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  mutations jsonb := jsonb_build_array(jsonb_build_object(
    'collectionName','accounts',
    'recordId','synthetic-account-01',
    'action','upsert',
    'expectedVersion',0,
    'payload',jsonb_build_object('name','Synthetic account')
  ));
begin
  result := public.holoo_enroll_trusted_device(
    'synthetic-rbac-ws','synthetic-accountant-01','احسان',
    repeat('1',64),'accountant','127.0.0.1',repeat('e',64)
  );
  if result->>'role' <> 'accountant' then raise exception 'FAIL: accountant role enrollment'; end if;

  result := public.holoo_enroll_trusted_device(
    'synthetic-rbac-ws','synthetic-store-01','مغازه',
    repeat('2',64),'store_clerk','127.0.0.1',repeat('f',64)
  );
  if result->>'role' <> 'store_clerk' then raise exception 'FAIL: store clerk role enrollment'; end if;

  -- Admin permissions.
  if public.holoo_assert_device_collection_permission(
    'synthetic-rbac-ws','synthetic-admin-01','rbacOperators','upsert'
  ) <> 'admin' then raise exception 'FAIL: admin RBAC management permission'; end if;
  if public.holoo_assert_device_collection_permission(
    'synthetic-rbac-ws','synthetic-admin-01','accounts','delete'
  ) <> 'admin' then raise exception 'FAIL: admin delete permission'; end if;

  -- Accountant permissions and denials.
  if public.holoo_assert_device_collection_permission(
    'synthetic-rbac-ws','synthetic-accountant-01','invoices','upsert'
  ) <> 'accountant' then raise exception 'FAIL: accountant invoice permission'; end if;
  if public.holoo_assert_device_collection_permission(
    'synthetic-rbac-ws','synthetic-accountant-01','accounts','read'
  ) <> 'accountant' then raise exception 'FAIL: accountant read permission'; end if;

  denied := false;
  begin
    perform public.holoo_assert_device_collection_permission(
      'synthetic-rbac-ws','synthetic-accountant-01','rbacOperators','upsert'
    );
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: accountant can manage RBAC operators'; end if;

  denied := false;
  begin
    perform public.holoo_assert_device_collection_permission(
      'synthetic-rbac-ws','synthetic-accountant-01','accounts','delete'
    );
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: accountant can delete accounts'; end if;

  -- Store-clerk permissions and denials.
  if public.holoo_assert_device_collection_permission(
    'synthetic-rbac-ws','synthetic-store-01','invoices','upsert'
  ) <> 'store_clerk' then raise exception 'FAIL: store clerk invoice permission'; end if;
  if public.holoo_assert_device_collection_permission(
    'synthetic-rbac-ws','synthetic-store-01','accounts','read'
  ) <> 'store_clerk' then raise exception 'FAIL: store clerk read permission'; end if;

  denied := false;
  begin
    perform public.holoo_assert_device_collection_permission(
      'synthetic-rbac-ws','synthetic-store-01','accounts','upsert'
    );
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: store clerk can write accounts'; end if;

  denied := false;
  begin
    perform public.holoo_assert_device_collection_permission(
      'synthetic-rbac-ws','synthetic-store-01','invoices','delete'
    );
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: store clerk can delete invoices'; end if;

  -- Audit history is immutable for all device roles.
  denied := false;
  begin
    perform public.holoo_assert_device_collection_permission(
      'synthetic-rbac-ws','synthetic-admin-01','auditLogs','delete'
    );
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: audit log delete was allowed'; end if;

  -- Actual Worker batch path: admin succeeds and same-request retry is idempotent.
  result := public.holoo_apply_accounting_batch(
    'synthetic-rbac-ws','synthetic-admin-01',operation,repeat('3',64),mutations
  );
  if result->>'ok' <> 'true' then raise exception 'FAIL: admin accounting batch was not accepted'; end if;

  retry_result := public.holoo_apply_accounting_batch(
    'synthetic-rbac-ws','synthetic-admin-01',operation,repeat('3',64),mutations
  );
  if retry_result <> result then raise exception 'FAIL: identical retry did not return the stored result'; end if;

  denied := false;
  begin
    perform public.holoo_apply_accounting_batch(
      'synthetic-rbac-ws','synthetic-store-01',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',repeat('4',64),mutations
    );
  exception when insufficient_privilege then denied := true;
  end;
  if not denied then raise exception 'FAIL: store clerk accounting batch bypassed RBAC'; end if;

  denied := false;
  begin
    perform public.holoo_apply_accounting_batch(
      'synthetic-rbac-ws','synthetic-admin-01',operation,repeat('5',64),mutations
    );
  exception when invalid_parameter_value then denied := true;
  end;
  if not denied then raise exception 'FAIL: idempotency key reuse with a different hash was accepted'; end if;
end $$;
reset role;

rollback;
