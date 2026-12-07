-- Private, synthetic-only validation schema. This is intentionally not exposed
-- through PostgREST and is not referenced by the application runtime.
create schema if not exists billion_validation;
revoke all on schema billion_validation from public, anon, authenticated, service_role;
comment on schema billion_validation is 'Private synthetic-only validation fixtures. Not used by application runtime; never grant API roles access.';

create table if not exists billion_validation.workspaces (
  id uuid primary key,
  slug text not null unique check (slug like 'test-%'),
  created_at timestamptz not null default now()
);
create table if not exists billion_validation.devices (
  id uuid primary key,
  workspace_id uuid not null references billion_validation.workspaces(id) on delete cascade,
  device_key text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, device_key),
  unique (workspace_id, id)
);
create table if not exists billion_validation.operations (
  id uuid primary key,
  workspace_id uuid not null references billion_validation.workspaces(id) on delete cascade,
  operation_id uuid not null,
  payload_hash text not null check (length(payload_hash) = 64),
  created_at timestamptz not null default now(),
  unique (workspace_id, operation_id)
);
create table if not exists billion_validation.snapshots (
  id uuid primary key,
  workspace_id uuid not null references billion_validation.workspaces(id) on delete cascade,
  revision bigint not null check (revision >= 0),
  payload jsonb not null,
  payload_sha256 text not null check (length(payload_sha256) = 64),
  created_at timestamptz not null default now(),
  unique (workspace_id, revision),
  unique (workspace_id, id)
);
create table if not exists billion_validation.restore_events (
  id uuid primary key,
  workspace_id uuid not null references billion_validation.workspaces(id) on delete cascade,
  snapshot_id uuid not null,
  restored_at timestamptz not null default now(),
  foreign key (workspace_id, snapshot_id)
    references billion_validation.snapshots(workspace_id, id)
);

alter table billion_validation.workspaces enable row level security;
alter table billion_validation.workspaces force row level security;
alter table billion_validation.devices enable row level security;
alter table billion_validation.devices force row level security;
alter table billion_validation.operations enable row level security;
alter table billion_validation.operations force row level security;
alter table billion_validation.snapshots enable row level security;
alter table billion_validation.snapshots force row level security;
alter table billion_validation.restore_events enable row level security;
alter table billion_validation.restore_events force row level security;

revoke all on all tables in schema billion_validation from public, anon, authenticated, service_role;
revoke all on all sequences in schema billion_validation from public, anon, authenticated, service_role;
alter default privileges in schema billion_validation revoke all on tables from public, anon, authenticated, service_role;
alter default privileges in schema billion_validation revoke all on sequences from public, anon, authenticated, service_role;
