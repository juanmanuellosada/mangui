-- Defense in depth for "the MCP can never delete" (the MCP also has no delete
-- tool). Adds a RESTRICTIVE DELETE policy to every public table that has RLS:
-- a request whose PostgREST token carries a `client_id` claim (only MCP
-- requests do, see src/lib/mcp/client.ts) can never delete a row. Tokens the
-- app signs for browser sessions have no client_id, so they are unaffected.
-- Foreign-key cascades do not go through RLS, so deleting an account/user still
-- cascades as before.
--
-- Idempotent. Apply to the existing production database (optional but
-- recommended; the app works without it):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/vps/mcp-delete-guard.sql

DO $$
DECLARE
  t text;
BEGIN
  FOR t IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
       WHERE schemaname = 'public' AND tablename = t AND policyname = 'mcp_no_delete'
    ) THEN
      EXECUTE format(
        'CREATE POLICY mcp_no_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated USING ((auth.jwt() ->> %L) IS NULL)',
        t, 'client_id'
      );
    END IF;
  END LOOP;
END $$;
