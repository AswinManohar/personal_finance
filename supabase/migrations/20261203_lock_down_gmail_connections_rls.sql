-- ============================================================================
-- Lock down `public.gmail_connections` so only the backend service-role client
-- can read or write `encrypted_refresh_token` and connection metadata.
-- Idempotent; run whole.
-- ============================================================================

ALTER TABLE public.gmail_connections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own gmail connections"   ON public.gmail_connections;
DROP POLICY IF EXISTS "Users can insert their own gmail connections" ON public.gmail_connections;
DROP POLICY IF EXISTS "Users can update their own gmail connections" ON public.gmail_connections;
DROP POLICY IF EXISTS "Users can delete their own gmail connections" ON public.gmail_connections;

REVOKE ALL ON public.gmail_connections FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';
