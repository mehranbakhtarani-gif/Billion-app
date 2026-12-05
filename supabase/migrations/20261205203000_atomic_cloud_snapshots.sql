-- Build a consistent cloud snapshot inside one PostgreSQL statement/transaction.
-- The Worker no longer pages through live records over multiple REST requests.
create or replace function public.holoo_create_workspace_snapshot_from_db(
  p_workspace_id text,
  p_device_id text,
  p_device_label text
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_snapshot jsonb;
  v_record_count bigint := 0;
  v_voucher_count integer := 0;
  v_invoice_count integer := 0;
  v_product_count integer := 0;
  v_size_bytes integer := 0;
  v_hash text;
  v_hash_verified boolean := false;
  v_result jsonb;
begin
  if p_workspace_id is null or p_workspace_id !~ '^[A-Za-z0-9_-]{3,48}$'
     or p_device_id is null or length(trim(p_device_id)) < 1 or length(p_device_id) > 64
     or p_device_label is null or p_device_label not in ('مهران', 'احسان', 'مغازه') then
    raise exception 'Invalid workspace snapshot request' using errcode = '22023';
  end if;

  perform public.holoo_assert_device_workspace_role(
    p_workspace_id,
    p_device_id,
    array['admin', 'accountant']
  );

  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id, 0));

  select
    jsonb_build_object(
      'schemaVersion', 1,
      'workspaceId', p_workspace_id,
      'createdAt', clock_timestamp(),
      'records', coalesce(
        jsonb_agg(
          jsonb_build_object(
            'collection_name', r.collection_name,
            'record_id', r.record_id,
            'payload', r.payload,
            'record_version', r.record_version,
            'fiscal_year', r.fiscal_year,
            'sequence_no', r.sequence_no,
            'created_at', r.created_at,
            'updated_at', r.updated_at,
            'deleted_at', r.deleted_at
          )
          order by r.collection_name, r.record_id
        ),
        '[]'::jsonb
      ),
      'workspaceExtensions', (
        select jsonb_build_object(
          'payload', e.payload,
          'revision', e.revision,
          'updated_at', e.updated_at
        )
        from public.holoo_apex_workspace_extensions e
        where e.workspace_id = p_workspace_id
        limit 1
      )
    ),
    count(*)::bigint,
    count(*) filter (where r.collection_name = 'vouchers' and r.deleted_at is null)::integer,
    count(*) filter (where r.collection_name = 'invoices' and r.deleted_at is null)::integer,
    count(*) filter (where r.collection_name = 'products' and r.deleted_at is null)::integer
  into
    v_snapshot,
    v_record_count,
    v_voucher_count,
    v_invoice_count,
    v_product_count
  from public.holoo_apex_records r
  where r.workspace_id = p_workspace_id;

  if v_record_count > 20000 then
    raise exception 'Snapshot record limit exceeded' using errcode = '54000';
  end if;

  v_size_bytes := octet_length(convert_to(v_snapshot::text, 'UTF8'));
  if v_size_bytes < 1 or v_size_bytes > 8388608 or pg_column_size(v_snapshot) > 8388608 then
    raise exception 'Snapshot size limit exceeded' using errcode = '54000';
  end if;

  v_hash := encode(extensions.digest(convert_to(v_snapshot::text, 'UTF8'), 'sha256'), 'hex');

  select public.holoo_create_workspace_snapshot(
    p_workspace_id,
    p_device_id,
    p_device_label,
    v_snapshot,
    v_hash,
    v_size_bytes,
    v_voucher_count,
    v_invoice_count,
    v_product_count,
    v_record_count::integer
  ) into v_result;

  select
    s.snapshot_hash = v_hash
    and s.snapshot_hash = encode(extensions.digest(convert_to(s.snapshot_payload::text, 'UTF8'), 'sha256'), 'hex')
    and s.snapshot_size_bytes = v_size_bytes
    and s.record_count = v_record_count
    and jsonb_array_length(s.snapshot_payload->'records') = v_record_count
  into v_hash_verified
  from public.holoo_apex_workspace_snapshots s
  where s.workspace_id = p_workspace_id
    and s.id = (v_result->>'id')::uuid;

  if coalesce(v_hash_verified, false) is not true then
    raise exception 'Snapshot readback verification failed' using errcode = 'XX000';
  end if;

  return v_result || jsonb_build_object(
    'recordCount', v_record_count,
    'snapshotSizeBytes', v_size_bytes,
    'hashVerified', v_hash_verified
  );
end;
$function$;

revoke all on function public.holoo_create_workspace_snapshot_from_db(text, text, text) from public, anon, authenticated;
grant execute on function public.holoo_create_workspace_snapshot_from_db(text, text, text) to service_role;

comment on function public.holoo_create_workspace_snapshot_from_db(text, text, text)
  is 'Creates an atomic, server-side snapshot of normalized accounting records and workspace extensions for a signed admin/accountant device.';
