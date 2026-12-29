-- REVIEW ONLY. Preserve status/webhook/receipt/reconciliation.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.lb_prepare_unified_sandbox(jsonb) FROM authenticated;
COMMIT;
