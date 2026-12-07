--
-- Name: create_gedu(uuid, text, text, text, text, public.spoken_language[], uuid[], text, text, text, text, text, text, text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_expected_email text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  v_email text;
BEGIN
  -- As create_parent: a provider sign-up's row is locked and held to the
  -- address it checked.
  IF p_expected_email IS NOT NULL THEN
    PERFORM public.lock_clean_sign_up_row(p_user_id, p_expected_email);
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'create_gedu: no auth user %', p_user_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Callers pass '' for absent optional text (the generated RPC arg types are
  -- non-null `string`); NULLIF turns those back into SQL NULL so an empty
  -- phone stays NULL rather than tripping the profiles.phone CHECK. The locale
  -- is not optional, so it is stored as it is and the CHECK holds its shape.
  -- The names are trimmed of whitespace of every kind, which the profiles
  -- CHECKs refuse at either edge. The attribution is stored as given, whole
  -- or absent as create_parent's is.
  INSERT INTO public.profiles (
    id, email, role, first_name, last_name, locale, phone, spoken_languages,
    email_verified_at,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    registration_completed_at
  )
  VALUES (
    p_user_id, v_email, 'gedu',
    regexp_replace(p_first_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    regexp_replace(p_last_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    p_locale,
    NULLIF(p_phone, ''),
    COALESCE(p_spoken_languages, '{}'),
    CASE WHEN public.auth_user_provider_verified_email(p_user_id, v_email) THEN now() END,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    now()
  );

  INSERT INTO public.gedu_profiles (user_id) VALUES (p_user_id);

  -- Coverage areas (empty = remote-only, which is valid).
  IF p_location_ids IS NOT NULL AND array_length(p_location_ids, 1) IS NOT NULL THEN
    INSERT INTO public.gedu_locations (gedu_id, location_id)
    SELECT p_user_id, unnest(p_location_ids);
  END IF;

  -- Optional Minecraft account. A duplicate uuid is allowed (an educator may
  -- share an account with someone else on the platform), so this insert has no
  -- rejection path of its own.
  IF p_minecraft_username IS NOT NULL AND p_minecraft_username <> '' THEN
    INSERT INTO public.minecraft_accounts (user_id, minecraft_username, minecraft_uuid)
    VALUES (p_user_id, p_minecraft_username, NULLIF(p_minecraft_uuid, ''));
  END IF;

  -- Optional Roblox account, on the same terms. The account id arrives as text
  -- carrying the same '' sentinel and is cast once here; a non-numeric value
  -- would raise, which is correct — the only caller resolves it from Roblox's
  -- own answer, so anything else is a bug rather than a user's typo.
  IF p_roblox_username IS NOT NULL AND p_roblox_username <> '' THEN
    INSERT INTO public.roblox_accounts (user_id, roblox_username, roblox_user_id)
    VALUES (p_user_id, p_roblox_username, NULLIF(p_roblox_user_id, '')::bigint);
  END IF;
END;
$_$;


--
-- Name: FUNCTION create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_expected_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_expected_email text) IS 'Creates an uncertified gedu account on an auth user that has no profile yet: the gedu profile, its gedu_profiles row, coverage and the optional Minecraft and Roblox accounts, in one transaction. Its boundary is an atomic write across grant-locked tables, and it grants the gedu role, so service_role only. The address is read from auth.users (raises no_data_found when the row is missing), and email_verified_at is stamped when an identity of another provider than email reports the same address verified. Optional text arrives as '''' and is stored NULL. p_expected_email is the provider sign-up''s, held to the locked row by lock_clean_sign_up_row exactly as in create_parent (P0035 SIGN_UP_ROW_NOT_CLEAN); the Gedu registration form passes none. A gedu records no consents and is never filed in Klaviyo. registration_completed_at is stamped now. A second call for one user fails on the primary key (23505).';


--
-- Name: FUNCTION create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_expected_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_expected_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_expected_email text) TO service_role;


