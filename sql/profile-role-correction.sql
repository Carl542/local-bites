-- PREPARED ONLY. Requires separate hosted approval. No record modifications.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Table UPDATE overrides column revocation, so remove it first.
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.profiles FROM PUBLIC, anon, authenticated;
REVOKE UPDATE (id, full_name, phone, role, created_at, updated_at) ON public.profiles FROM PUBLIC, anon, authenticated;
GRANT UPDATE (full_name, phone, updated_at) ON public.profiles TO authenticated;
-- Existing ownership RLS remains in force. Initial buyer/seller choice remains allowed.
CREATE POLICY lb_profile_registration_roles ON public.profiles
AS RESTRICTIVE FOR INSERT TO anon, authenticated
WITH CHECK (id = auth.uid() AND role::text IN ('buyer', 'seller'));
COMMIT;
