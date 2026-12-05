-- Explicitly document that enrollment codes are backend-only; RLS remains default-deny.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'holoo_apex_device_enrollment_codes'
      AND policyname = 'holoo_device_enrollment_codes_deny_clients'
  ) THEN
    CREATE POLICY holoo_device_enrollment_codes_deny_clients
      ON public.holoo_apex_device_enrollment_codes
      FOR ALL
      TO anon, authenticated
      USING (false)
      WITH CHECK (false);
  END IF;
END
$$;

-- Trigger entry points are not RPC APIs. Remove inherited PUBLIC execution.
REVOKE EXECUTE ON FUNCTION public.holoo_enforce_balanced_voucher_record() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.holoo_guard_trusted_device_label_immutable() FROM PUBLIC, anon, authenticated;
