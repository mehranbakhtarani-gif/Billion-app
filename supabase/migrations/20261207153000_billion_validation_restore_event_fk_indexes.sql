-- Cover both restore_events foreign keys with the composite left-prefix index.
-- This affects only the private synthetic validation schema.
create index if not exists restore_events_workspace_snapshot_idx
  on billion_validation.restore_events (workspace_id, snapshot_id);
