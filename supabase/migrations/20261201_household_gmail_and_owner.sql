-- ============================================================================
-- Household expense ownership (`me` | `partner`) and backend Gmail capture
-- tables (`gmail_connections`, `gmail_pending_captures`). Idempotent; run whole.
-- ============================================================================

-- 1. Expense owner column + index on user_expenses.
ALTER TABLE public.user_expenses
  ADD COLUMN IF NOT EXISTS owner text NOT NULL DEFAULT 'me';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_expenses_owner_check'
  ) THEN
    ALTER TABLE public.user_expenses
      ADD CONSTRAINT user_expenses_owner_check CHECK (owner IN ('me', 'partner'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_user_expenses_user_owner_date
  ON public.user_expenses (user_key, owner, date);

-- Ensure the updated_at trigger helper exists on fresh databases too.
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = timezone('utc'::text, now());
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 2. Connected Gmail accounts per household slot (`me` or `partner`).
CREATE TABLE IF NOT EXISTS public.gmail_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_key text NOT NULL,
  owner text NOT NULL CHECK (owner IN ('me', 'partner')),
  email text NOT NULL,
  encrypted_refresh_token text NOT NULL,
  watermark_ms bigint NOT NULL DEFAULT 0,
  seen_message_ids text[] NOT NULL DEFAULT '{}',
  last_polled_at timestamptz,
  last_capture_at timestamptz,
  last_suspicious_at timestamptz,
  last_poll_failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (user_key, owner)
);

DROP TRIGGER IF EXISTS update_gmail_connections_updated_at ON public.gmail_connections;
CREATE TRIGGER update_gmail_connections_updated_at
  BEFORE UPDATE ON public.gmail_connections
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 3. Parsed Kontowecker captures awaiting user review before saving to user_expenses.
CREATE TABLE IF NOT EXISTS public.gmail_pending_captures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_key text NOT NULL,
  connection_id uuid NOT NULL REFERENCES public.gmail_connections(id) ON DELETE CASCADE,
  owner text NOT NULL CHECK (owner IN ('me', 'partner')),
  dedup_key text NOT NULL,
  message_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('clean', 'flagged', 'incoming', 'settlement')),
  counterparty text NOT NULL,
  amount numeric,
  raw_line text NOT NULL,
  reason text,
  posted_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'dismissed')),
  confirmed_expense_id uuid,
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  UNIQUE (user_key, dedup_key)
);

CREATE INDEX IF NOT EXISTS idx_gmail_pending_user_status
  ON public.gmail_pending_captures (user_key, status, posted_at DESC);

DROP TRIGGER IF EXISTS update_gmail_pending_captures_updated_at ON public.gmail_pending_captures;
CREATE TRIGGER update_gmail_pending_captures_updated_at
  BEFORE UPDATE ON public.gmail_pending_captures
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- 4. Row Level Security on the new Gmail tables.
ALTER TABLE public.gmail_connections       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gmail_pending_captures  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own gmail connections"   ON public.gmail_connections;
DROP POLICY IF EXISTS "Users can insert their own gmail connections" ON public.gmail_connections;
DROP POLICY IF EXISTS "Users can update their own gmail connections" ON public.gmail_connections;
DROP POLICY IF EXISTS "Users can delete their own gmail connections" ON public.gmail_connections;

CREATE POLICY "Users can view their own gmail connections"
  ON public.gmail_connections FOR SELECT
  USING ((select auth.uid())::text = user_key);
CREATE POLICY "Users can insert their own gmail connections"
  ON public.gmail_connections FOR INSERT
  WITH CHECK ((select auth.uid())::text = user_key);
CREATE POLICY "Users can update their own gmail connections"
  ON public.gmail_connections FOR UPDATE
  USING ((select auth.uid())::text = user_key)
  WITH CHECK ((select auth.uid())::text = user_key);
CREATE POLICY "Users can delete their own gmail connections"
  ON public.gmail_connections FOR DELETE
  USING ((select auth.uid())::text = user_key);

DROP POLICY IF EXISTS "Users can view their own gmail pending captures"   ON public.gmail_pending_captures;
DROP POLICY IF EXISTS "Users can insert their own gmail pending captures" ON public.gmail_pending_captures;
DROP POLICY IF EXISTS "Users can update their own gmail pending captures" ON public.gmail_pending_captures;
DROP POLICY IF EXISTS "Users can delete their own gmail pending captures" ON public.gmail_pending_captures;

CREATE POLICY "Users can view their own gmail pending captures"
  ON public.gmail_pending_captures FOR SELECT
  USING ((select auth.uid())::text = user_key);
CREATE POLICY "Users can insert their own gmail pending captures"
  ON public.gmail_pending_captures FOR INSERT
  WITH CHECK ((select auth.uid())::text = user_key);
CREATE POLICY "Users can update their own gmail pending captures"
  ON public.gmail_pending_captures FOR UPDATE
  USING ((select auth.uid())::text = user_key)
  WITH CHECK ((select auth.uid())::text = user_key);
CREATE POLICY "Users can delete their own gmail pending captures"
  ON public.gmail_pending_captures FOR DELETE
  USING ((select auth.uid())::text = user_key);

-- Reload PostgREST's schema cache so the new column and tables are immediately visible.
NOTIFY pgrst, 'reload schema';
