-- Rewrites stored Supabase Storage public URLs to the app's own /storage route.
-- Bucket names, object paths and the URL shape stay the same; only the origin moves:
--   <from>/storage/v1/object/public/<bucket>/<path>  ->  <to>/storage/v1/object/public/<bucket>/<path>
-- (attachments store relative paths, so they need nothing.)
-- Scans every text, text[] and json/jsonb column in `public` and `auth`
-- (icons and profile photos: accounts, categories, profiles.avatar_url, users.image...).
-- Idempotent; runs in one transaction and prints what it changed. Run it again
-- at the cutover with the production domain as `to`.
--
--   psql ... -v ON_ERROR_STOP=1 -v from=https://<ref>.supabase.co \
--            -v to=https://mangui.18-231-64-171.sslip.io -f rewrite-storage-urls.sql
BEGIN;
SELECT set_config('mangui.url_from', rtrim(:'from', '/') || '/storage/v1/object/public/', true),
       set_config('mangui.url_to', rtrim(:'to', '/') || '/storage/v1/object/public/', true);

DO $$
DECLARE
  r record;
  n bigint;
  src text := current_setting('mangui.url_from');
  dst text := current_setting('mangui.url_to');
  expr text;
BEGIN
  FOR r IN
    SELECT c.table_schema, c.table_name, c.column_name, c.udt_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema IN ('public', 'auth')
      AND c.udt_name IN ('text', 'varchar', '_text', '_varchar', 'json', 'jsonb')
  LOOP
    expr := CASE
      WHEN r.udt_name IN ('_text', '_varchar') THEN
        format('(SELECT array_agg(replace(e, %L, %L) ORDER BY i) FROM unnest(%I) WITH ORDINALITY AS t(e, i))', src, dst, r.column_name)
      WHEN r.udt_name IN ('json', 'jsonb') THEN
        format('replace(%I::text, %L, %L)::%s', r.column_name, src, dst, r.udt_name)
      ELSE format('replace(%I, %L, %L)', r.column_name, src, dst)
    END;
    EXECUTE format('UPDATE %I.%I SET %I = %s WHERE %I::text LIKE %L',
                   r.table_schema, r.table_name, r.column_name, expr, r.column_name, '%' || src || '%');
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n > 0 THEN RAISE NOTICE 'rewrote %.%.%: % rows', r.table_schema, r.table_name, r.column_name, n; END IF;
  END LOOP;
END $$;
COMMIT;
