-- Disposable PostgreSQL fixture for the normalized-record ledger bridge migration.
-- This is intentionally a focused schema harness, not a substitute for restoring
-- the complete historical Supabase migrations or exercising the FIFO ledger writer.
\set ON_ERROR_STOP on

create role anon;
create role authenticated;
create role service_role;
create schema extensions;
create extension if not exists pgcrypto with schema extensions;

create table public.holoo_apex_records (
  workspace_id text not null,
  collection_name text not null,
  record_id text not null,
  payload jsonb not null,
  record_version bigint not null default 1,
  fiscal_year text,
  sequence_no bigint,
  updated_by_device text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (workspace_id, collection_name, record_id)
);

create table public.holoo_apex_operation_ledger (
  workspace_id text not null,
  operation_id uuid not null,
  operation_type text not null,
  request_hash text not null,
  result jsonb,
  created_by_device text not null,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key (workspace_id, operation_id)
);

create table public.holoo_apex_event_counters (
  workspace_id text primary key,
  last_sequence bigint not null default 0,
  updated_at timestamptz not null default now()
);

create table public.holoo_apex_event_entities (
  workspace_id text not null,
  entity_type text not null,
  entity_id text not null,
  revision bigint not null default 1,
  payload jsonb,
  is_deleted boolean not null default false,
  last_central_sequence bigint not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, entity_type, entity_id)
);

create table public.holoo_apex_events (
  operation_id uuid primary key,
  workspace_id text not null,
  central_sequence bigint not null,
  device_id text not null,
  device_sequence bigint not null,
  transaction_id uuid not null,
  entity_type text not null,
  entity_id text not null,
  action text not null,
  schema_version integer not null default 1,
  base_revision bigint not null,
  payload jsonb,
  payload_hash text not null,
  actor_id text not null,
  client_created_at timestamptz not null,
  server_applied_at timestamptz not null default clock_timestamp()
);

create function public.holoo_apply_accounting_batch(text,text,uuid,text,jsonb)
returns jsonb language sql as $$ select '{}'::jsonb $$;
create function public.holoo_apply_accounting_record_mutation(
  text,text,uuid,text,text,text,text,bigint,jsonb,text,bigint
)
returns jsonb language sql as $$ select '{}'::jsonb $$;
