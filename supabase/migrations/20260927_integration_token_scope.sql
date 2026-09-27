-- ============================================================================
-- Give integration tokens a scope. Idempotent; run it whole.
--
-- Until now every integration token was read-only by construction: no write
-- route accepted one. The Hermes finance skill needs to record loan payments
-- and stock trades from chat, so a token can now be minted as `read_write`.
--
-- The default is `read`, so every token that already exists — Life OS's
-- included — keeps exactly the access it had. There is no UPDATE policy on
-- this table, so a scope is fixed at creation: widening a token means
-- generating a new one, never promoting an old one in place.
--
-- Deploy order does not matter. api/dependencies.py treats a missing column as
-- "every token is read", so the backend can ship before or after this runs;
-- write routes simply refuse until it has.
-- ============================================================================

ALTER TABLE public.integration_tokens
    ADD COLUMN IF NOT EXISTS scope text NOT NULL DEFAULT 'read';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'integration_tokens_scope_check'
    ) THEN
        ALTER TABLE public.integration_tokens
            ADD CONSTRAINT integration_tokens_scope_check CHECK (scope IN ('read', 'read_write'));
    END IF;
END $$;
