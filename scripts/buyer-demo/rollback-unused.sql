-- REVIEW ONLY. Exact removal is allowed only before any self-service enrollment.
-- If used, preserve history and use pause-new-activation.sql instead.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$ BEGIN
 IF EXISTS(SELECT FROM lb_billing.self_service_buyers) THEN
  RAISE EXCEPTION 'Stop: preserve enrolled buyers and payment history; pause activation instead';
 END IF;
END $$;
CREATE OR REPLACE FUNCTION public.lb_demo_workspace() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 select coalesce((select jsonb_build_object('member',true,'kind',kind,'disabled',not enabled)
 from lb_billing.members where actor=auth.uid()),'{"member":false}'::jsonb)
$$;
CREATE OR REPLACE FUNCTION lb_billing.member_ok(who uuid,expected text) RETURNS boolean
 LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 select exists(select from lb_billing.members where actor=who and kind=expected and enabled)
$$;
DROP FUNCTION public.lb_start_buyer_demo(boolean);
DROP TABLE lb_billing.self_service_buyers;
COMMIT;
