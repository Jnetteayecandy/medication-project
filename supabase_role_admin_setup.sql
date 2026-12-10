-- ============================================================================
-- ROLE MANAGEMENT FOR ADMINS  (PIL System)
-- ============================================================================
-- 1. Protects profiles.role and profiles.allowed_categories: requests from the
--    web app (anon / authenticated) can no longer change them directly. New
--    profiles created from the app always start as STAFF with no categories.
--    (Before this, the "Allow public update profiles" policy let anyone make
--    themselves ADMIN.) Other profile fields (name, phone, ...) work as before.
-- 2. admin_set_user_access(): the only way for the app to change a role. Only a
--    signed-in ADMIN (Supabase Auth session) may call it; it validates the role
--    and drug categories and writes a 'role_change' entry to activity_logs.
--
-- Run in the Supabase SQL Editor after supabase_activity_log_setup.sql.
-- Safe to run again.
-- ============================================================================

-- --- 1. Guard trigger on profiles -------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  -- Only plain app requests are restricted. Server-side functions (SECURITY DEFINER,
  -- running as the table owner) and the SQL Editor are allowed.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.role := 'STAFF';
    NEW.allowed_categories := '{}';
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role
     OR NEW.allowed_categories IS DISTINCT FROM OLD.allowed_categories THEN
    RAISE EXCEPTION 'Only an administrator can change roles or drug categories'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS profiles_protect_privileges ON public.profiles;
CREATE TRIGGER profiles_protect_privileges
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

-- --- 2. Allow the new activity type -----------------------------------------
ALTER TABLE public.activity_logs DROP CONSTRAINT IF EXISTS activity_logs_action_check;
ALTER TABLE public.activity_logs ADD CONSTRAINT activity_logs_action_check
  CHECK (action IN ('create', 'update', 'delete', 'export_pdf', 'generate_qr', 'login',
                    'ai_generate', 'role_change'));

-- --- 3. Admin-only function to change a user's role / categories -----------
CREATE OR REPLACE FUNCTION public.admin_set_user_access(
  p_target_id UUID,
  p_role TEXT,
  p_categories TEXT[] DEFAULT '{}'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_admin_id UUID := auth.uid();
  v_admin_name TEXT;
  v_role TEXT := UPPER(TRIM(COALESCE(p_role, '')));
  v_cats TEXT[];
  v_old public.profiles;
  v_new public.profiles;
  v_unknown TEXT[];
BEGIN
  IF v_admin_id IS NULL THEN
    RAISE EXCEPTION 'Please sign in with your Google or email account (not the username login) to manage roles'
      USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(name, email) INTO v_admin_name FROM public.profiles
  WHERE id = v_admin_id AND UPPER(TRIM(role)) = 'ADMIN';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only administrators can change roles' USING ERRCODE = '42501';
  END IF;

  IF v_role NOT IN ('ADMIN', 'PHARMACIST', 'STAFF', 'GUEST') THEN
    RAISE EXCEPTION 'Unknown role "%"', p_role;
  END IF;

  SELECT * INTO v_old FROM public.profiles WHERE id = p_target_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'User not found';
  END IF;
  IF p_target_id = v_admin_id AND v_role <> 'ADMIN' THEN
    RAISE EXCEPTION 'You cannot remove your own admin role. Ask another admin to do it.';
  END IF;

  -- Categories only matter for pharmacists; admins get all, staff/guests none
  IF v_role = 'ADMIN' THEN
    v_cats := ARRAY['*'];
  ELSIF v_role = 'PHARMACIST' THEN
    SELECT COALESCE(array_agg(DISTINCT TRIM(c)), '{}') INTO v_cats
    FROM unnest(COALESCE(p_categories, '{}')) c WHERE TRIM(c) <> '';
    IF '*' = ANY (v_cats) THEN
      v_cats := ARRAY['*'];
    ELSE
      SELECT array_agg(c) INTO v_unknown FROM unnest(v_cats) c
      WHERE NOT EXISTS (SELECT 1 FROM public.drug_groups g WHERE g.name = c);
      IF v_unknown IS NOT NULL THEN
        RAISE EXCEPTION 'Unknown drug group(s): %', array_to_string(v_unknown, ', ');
      END IF;
    END IF;
  ELSE
    v_cats := '{}';
  END IF;

  UPDATE public.profiles
  SET role = v_role, allowed_categories = v_cats
  WHERE id = p_target_id
  RETURNING * INTO v_new;

  IF v_old.role IS DISTINCT FROM v_new.role OR v_old.allowed_categories IS DISTINCT FROM v_new.allowed_categories THEN
    INSERT INTO public.activity_logs
      (user_id, user_name, user_role, action, target_table, target_id, target_name, changes)
    VALUES
      (v_admin_id, v_admin_name, 'ADMIN', 'role_change', 'profiles', p_target_id::TEXT,
       COALESCE(v_new.name, v_new.email),
       jsonb_build_object(
         'role', jsonb_build_object('old', v_old.role, 'new', v_new.role),
         'allowed_categories', jsonb_build_object('old', to_jsonb(v_old.allowed_categories), 'new', to_jsonb(v_new.allowed_categories))
       ));
  END IF;

  RETURN jsonb_build_object(
    'id', v_new.id, 'name', v_new.name, 'email', v_new.email,
    'role', v_new.role, 'allowed_categories', to_jsonb(v_new.allowed_categories)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_user_access(UUID, TEXT, TEXT[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_user_access(UUID, TEXT, TEXT[]) TO authenticated;
