-- Harden the trusted-device label guard against mutable search_path resolution.
-- The trigger body uses only OLD/NEW records and PL/pgSQL control flow, so an empty
-- search_path is sufficient and prevents object-shadowing through caller schemas.

begin;

alter function public.holoo_guard_trusted_device_label_immutable()
  set search_path = '';

commit;
