-- Moves the Supabase users (loaded into supabase_auth.users by
-- 20-auth-users.sql) into Better Auth's tables, keeping ids and bcrypt
-- hashes. Google identities are not copied: Better Auth relinks a Google
-- sign-in to the existing user by email (accountLinking, trusted provider).
INSERT INTO auth.users (id, name, email, "emailVerified", image, "isDemo", "createdAt", "updatedAt")
SELECT id,
       coalesce(raw_user_meta_data->>'full_name', raw_user_meta_data->>'name', split_part(email, '@', 1)),
       lower(email),
       email_confirmed_at IS NOT NULL,
       coalesce(raw_user_meta_data->>'avatar_url', raw_user_meta_data->>'picture'),
       coalesce((raw_user_meta_data->>'is_demo')::boolean, false),
       created_at,
       coalesce(updated_at, created_at)
  FROM supabase_auth.users
 WHERE deleted_at IS NULL;

INSERT INTO auth.account ("accountId", "providerId", "userId", password, "createdAt", "updatedAt")
SELECT id::text, 'credential', id, encrypted_password, created_at, coalesce(updated_at, created_at)
  FROM supabase_auth.users
 WHERE deleted_at IS NULL AND encrypted_password IS NOT NULL AND encrypted_password <> '';

DROP SCHEMA supabase_auth CASCADE;

-- Supabase's handle_new_user() read raw_user_meta_data->>'full_name', a
-- column Better Auth does not have. Same behaviour, reading the name
-- Better Auth stores (from the sign-up form or the Google profile).
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  INSERT INTO profiles (id, email, name, created_at, updated_at)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NULLIF(NEW.name, ''), split_part(NEW.email, '@', 1)),
    now(),
    now()
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO user_preferences (user_id, default_currency, rate_type, theme)
  VALUES (NEW.id, 'ARS', 'blue', 'system')
  ON CONFLICT (user_id) DO NOTHING;

  PERFORM seed_default_categories(NEW.id);

  RETURN NEW;
END;
$function$;

-- Same trigger Supabase had on auth.users.
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
