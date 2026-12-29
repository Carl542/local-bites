-- PREPARED ONLY. Separate hosted database approval is required.
-- Allows an authenticated buyer to opt into the EXISTING synthetic workspace.
-- Never enrolls a seller, changes a profile role, or connects real products.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Fail closed if the reviewed v3 helpers have drifted. Do not replace blindly.
DO $guard$
DECLARE member_source text; workspace_source text;
BEGIN
 IF to_regclass('lb_billing.self_service_buyers') IS NOT NULL
 OR to_regprocedure('public.lb_start_buyer_demo(boolean)') IS NOT NULL
 THEN RAISE EXCEPTION 'Stop: demo extension already exists'; END IF;
 SELECT prosrc INTO member_source FROM pg_proc WHERE oid='lb_billing.member_ok(uuid,text)'::regprocedure;
 SELECT prosrc INTO workspace_source FROM pg_proc WHERE oid='public.lb_demo_workspace()'::regprocedure;
 IF regexp_replace(member_source, '[[:space:]]', '', 'g') IS DISTINCT FROM
    regexp_replace($expected$select exists(select from lb_billing.members where actor=who and kind=expected and enabled)$expected$, '[[:space:]]', '', 'g')
 OR regexp_replace(workspace_source, '[[:space:]]', '', 'g') IS DISTINCT FROM
    regexp_replace($expected$select coalesce((select jsonb_build_object('member',true,'kind',kind,'disabled',not enabled) from lb_billing.members where actor=auth.uid()),'{"member":false}'::jsonb)$expected$, '[[:space:]]', '', 'g')
 THEN RAISE EXCEPTION 'Stop: reviewed helper definitions differ'; END IF;
 IF NOT EXISTS (SELECT FROM pg_proc WHERE oid='public.lb_demo_workspace()'::regprocedure AND prosecdef)
 OR NOT EXISTS (SELECT FROM pg_proc WHERE oid='lb_billing.member_ok(uuid,text)'::regprocedure AND NOT prosecdef)
 THEN RAISE EXCEPTION 'Stop: unexpected helper security context'; END IF;
END $guard$;

CREATE TABLE lb_billing.self_service_buyers (
 actor uuid PRIMARY KEY REFERENCES lb_billing.members(actor),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE lb_billing.self_service_buyers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE lb_billing.self_service_buyers FROM PUBLIC, anon, authenticated, service_role;

-- Existing manually enrolled members retain their reviewed behavior.
-- Self-service membership never survives a trusted authorization-role change.
CREATE OR REPLACE FUNCTION lb_billing.member_ok(who uuid, expected text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $function$
 SELECT EXISTS (
  SELECT FROM lb_billing.members m WHERE m.actor=who AND m.kind=expected AND m.enabled
  AND (NOT EXISTS (SELECT FROM lb_billing.self_service_buyers s WHERE s.actor=m.actor)
       OR (expected='buyer' AND EXISTS (
        SELECT FROM public.profiles p WHERE p.id=m.actor AND p.role::text='buyer')))
 )
$function$;

CREATE OR REPLACE FUNCTION public.lb_demo_workspace()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $function$
 SELECT jsonb_build_object(
  'member', EXISTS (SELECT FROM lb_billing.members WHERE actor=auth.uid()),
  'kind', (SELECT kind FROM lb_billing.members WHERE actor=auth.uid()),
  'disabled', NOT coalesce((SELECT lb_billing.member_ok(actor,kind)
                           FROM lb_billing.members WHERE actor=auth.uid()),false),
  'demo_only', EXISTS (SELECT FROM lb_billing.self_service_buyers WHERE actor=auth.uid()),
  'buyer_eligible', EXISTS (SELECT FROM public.profiles WHERE id=auth.uid() AND role::text='buyer'),
  'self_service_available', coalesce((SELECT enabled FROM lb_billing.control WHERE singleton),false)
     AND has_function_privilege('authenticated','public.lb_start_buyer_demo(boolean)','execute'),
  'has_pending', EXISTS (SELECT FROM lb_billing.payment_attempts WHERE buyer_id=auth.uid() AND status='pending')
 )
$function$;

CREATE FUNCTION public.lb_start_buyer_demo(acknowledge_test_mode boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $function$
DECLARE who uuid := auth.uid(); entry lb_billing.members;
BEGIN
 IF who IS NULL OR acknowledge_test_mode IS NOT TRUE THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Sign in as a buyer and acknowledge test mode';
 END IF;
 -- Lock own trusted profile only. No user metadata, client actor, or role parameter.
 PERFORM 1 FROM public.profiles WHERE id=who AND role::text='buyer' FOR UPDATE;
 IF NOT FOUND THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Only authenticated buyer profiles may enter this demo';
 END IF;
 SELECT * INTO entry FROM lb_billing.members WHERE actor=who FOR UPDATE;
 IF FOUND THEN
  IF entry.kind<>'buyer' OR NOT entry.enabled THEN
   RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Demo access is not available for this account';
  END IF;
  -- Existing members can resume/reconcile while creation is globally paused.
  RETURN public.lb_demo_workspace();
 END IF;
 IF NOT coalesce((SELECT enabled FROM lb_billing.control WHERE singleton),false) THEN
  RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Demo activation is temporarily unavailable';
 END IF;
 INSERT INTO lb_billing.members(actor,kind,enabled) VALUES(who,'buyer',true);
 INSERT INTO lb_billing.self_service_buyers(actor) VALUES(who);
 RETURN public.lb_demo_workspace();
END $function$;
REVOKE ALL ON FUNCTION public.lb_start_buyer_demo(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lb_start_buyer_demo(boolean) TO authenticated;
-- CREATE OR REPLACE preserves existing helper owners and ACLs. No other grants.
COMMIT;
