-- REVIEW ONLY. Does not revoke existing settlement, receipt or reconciliation access.
BEGIN;
REVOKE EXECUTE ON FUNCTION public.lb_start_buyer_demo(boolean) FROM authenticated;
COMMIT;
