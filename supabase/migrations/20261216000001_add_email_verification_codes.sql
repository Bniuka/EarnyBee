-- ============================================================================
-- Custom 4-digit Email Verification Codes (sent via Resend from earnybee.com)
-- Replaces Supabase's default confirmation link emails to improve inbox
-- deliverability and avoid spam filtering on supabase.co links.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.email_verification_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    expires_at TIMESTAMPTZ NOT NULL,
    consumed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_email_verification_codes_email_created
    ON public.email_verification_codes (lower(email), created_at DESC);

CREATE INDEX IF NOT EXISTS idx_email_verification_codes_user_id
    ON public.email_verification_codes (user_id);

-- Strict RLS: server-only (service_role bypasses RLS; anon/authenticated have zero access)
ALTER TABLE public.email_verification_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.email_verification_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.email_verification_codes TO service_role;

-- Helper RPC to look up a user by email in O(1) without paging auth.admin.listUsers()
CREATE OR REPLACE FUNCTION public.find_auth_user_by_email(p_email TEXT)
RETURNS TABLE (
    id UUID,
    email TEXT,
    email_confirmed_at TIMESTAMPTZ,
    first_name TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
AS $$
    SELECT
        u.id,
        u.email::TEXT,
        u.email_confirmed_at,
        COALESCE(u.raw_user_meta_data ->> 'first_name', '')::TEXT AS first_name
    FROM auth.users u
    WHERE lower(u.email) = lower(trim(p_email))
    LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.find_auth_user_by_email(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_auth_user_by_email(TEXT) TO service_role;
