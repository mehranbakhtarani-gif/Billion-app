-- Verify the exact JSONB snapshot bytes before a cloud restore/download.
-- The service-role-only function returns the canonical PostgreSQL JSON text so clients
-- can independently recompute SHA-256 without relying on JavaScript JSON serialization.
create or replace function public.holoo_get_verified_workspace_snapshot(
  p_workspace_id text,
  p_snapshot_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_snapshot public.holoo_apex_workspace_snapshots%rowtype;
  v_canonical_json text;
  v_actual_hash text;
  v_actual_size integer;
  v_actual_record_count integer;
  v_integrity_verified boolean := false;
begin
  if p_workspace_id is null
     or p_workspace_id !~ '^[A-Za-z0-9_-]{3,48}$'
     or p_snapshot_id is null then
    raise exception 'Invalid workspace snapshot lookup' using errcode = '22023';
  end if;

  select *
    into v_snapshot
    from public.holoo_apex_workspace_snapshots
   where workspace_id = p_workspace_id
     and id = p_snapshot_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'SNAPSHOT_NOT_FOUND');
  end if;

  v_canonical_json := v_snapshot.snapshot_payload::text;
  v_actual_hash := encode(
    extensions.digest(convert_to(v_canonical_json, 'UTF8'), 'sha256'),
    'hex'
  );
  v_actual_size := octet_length(convert_to(v_canonical_json, 'UTF8'));
  if jsonb_typeof(v_snapshot.snapshot_payload -> 'records') = 'array' then
    v_actual_record_count := jsonb_array_length(v_snapshot.snapshot_payload -> 'records');
  else
    v_actual_record_count := -1;
  end if;

  v_integrity_verified :=
    v_snapshot.snapshot_hash = v_actual_hash
    and v_snapshot.snapshot_size_bytes = v_actual_size
    and v_snapshot.record_count = v_actual_record_count
    and v_snapshot.snapshot_payload ->> 'workspaceId' = p_workspace_id
    and v_snapshot.snapshot_payload ->> 'schemaVersion' = '1';

  return jsonb_build_object(
    'ok', true,
    'integrityVerified', v_integrity_verified,
    'snapshot', v_snapshot.snapshot_payload,
    'snapshotCanonicalJson', v_canonical_json,
    'metadata', jsonb_build_object(
      'id', v_snapshot.id,
      'workspace_id', v_snapshot.workspace_id,
      'device_label', v_snapshot.device_label,
      'snapshot_size_bytes', v_snapshot.snapshot_size_bytes,
      'voucher_count', v_snapshot.voucher_count,
      'invoice_count', v_snapshot.invoice_count,
      'product_count', v_snapshot.product_count,
      'record_count', v_snapshot.record_count,
      'created_at', v_snapshot.created_at,
      'snapshot_hash', v_snapshot.snapshot_hash
    )
  );
end;
$function$;

revoke all on function public.holoo_get_verified_workspace_snapshot(text, uuid) from public, anon, authenticated;
grant execute on function public.holoo_get_verified_workspace_snapshot(text, uuid) to service_role;
comment on function public.holoo_get_verified_workspace_snapshot(text, uuid)
  is 'Returns a workspace snapshot only with server-side SHA-256, byte-size, record-count, workspace, and schema verification.';
