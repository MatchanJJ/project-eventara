-- Supabase serves every table in the public schema through its Data API to anyone who
-- holds the project's anon key. Row level security with no policies denies that access.
-- The Worker reaches Postgres through Hyperdrive as the role that owns these tables, and
-- row level security does not apply to a table's owner, so the Worker is unaffected.
--
-- A table added by a later migration needs its own ENABLE ROW LEVEL SECURITY;
-- test/schema.test.ts fails for any table in public without it.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END
$$;
