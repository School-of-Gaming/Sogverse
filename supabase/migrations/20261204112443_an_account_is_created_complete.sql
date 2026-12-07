-- A Sogverse account is created complete, or not at all.
--
-- Supabase owns auth.users; Sogverse owns profiles. Until now an AFTER INSERT
-- trigger on auth.users made a customer profile for every new auth user, so a
-- Google sign-up arrived as a profile owing its registration, and a direct
-- GoTrue sign-up with the public key arrived as a registered customer that had
-- accepted nothing. From here a profile is written only by Sogverse's server
-- code, through one function per role, in the same transaction as everything
-- that makes the account complete. An auth.users row with no profile is not an
-- account: every role gate reads the profile, so it reaches nothing.
--
-- WHAT THIS CHANGES
--
-- 1. The trigger on auth.users and handle_new_user() are dropped.
-- 2. create_parent, create_gedu (register_gedu, now an insert) and create_gamer
--    (now an insert) write the profile and the role's own rows atomically.
-- 3. auth_user_sign_up_state and leftover_auth_user_for_email let the sign-up
--    routes read the auth row they are about to build an account on, and
--    delete_leftover_auth_user and its by-id twin delete a profile-less one
--    in one locked step. A provider sign-up's create holds its row to the
--    same clean rule under a lock, and sync_sign_up_row_email moves a pending
--    row onto the address its identity now reports.
-- 4. The profiles that still owe their registration are deleted. Their auth
--    rows stay behind as leftovers, which a sign-up can build on.
-- 5. The Klaviyo event claim no longer waits on an owed registration, since a
--    parent's profile and terms now commit together.
-- 6. The comments that named the trigger name the create functions instead.
--
-- registration_completed_at stays for now and every create function stamps it,
-- because code reading it may still be serving while this deploys.

-- ---------------------------------------------------------------------------
-- 1. No profile is made by the auth server's insert
-- ---------------------------------------------------------------------------

DROP TRIGGER on_auth_user_created ON auth.users;
DROP FUNCTION public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 2. The create functions
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.create_parent(
  p_user_id uuid,
  p_first_name text,
  p_last_name text,
  p_locale text,
  p_phone text DEFAULT NULL,
  p_home_location_id uuid DEFAULT NULL,
  p_marketing_consent boolean DEFAULT NULL,
  p_utm_source text DEFAULT NULL,
  p_utm_medium text DEFAULT NULL,
  p_utm_campaign text DEFAULT NULL,
  p_utm_content text DEFAULT NULL,
  p_utm_term text DEFAULT NULL,
  p_signup_intent_kind text DEFAULT NULL,
  p_signup_intent_id uuid DEFAULT NULL,
  p_consent_document_slugs text[] DEFAULT '{}',
  p_expected_email text DEFAULT NULL
) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  v_email text;
BEGIN
  -- A provider sign-up names the address it checked, and the row is held to
  -- it under a lock that lasts until the account is committed.
  IF p_expected_email IS NOT NULL THEN
    PERFORM public.lock_clean_sign_up_row(p_user_id, p_expected_email);
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'create_parent: no auth user %', p_user_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Every caller knows the language it is creating the account in, so one
  -- without a well-formed locale is a caller's bug, refused rather than
  -- guessed: a guess stored here is the language the parent is then mailed
  -- and shown the site in. Checked exactly as sent, untrimmed.
  IF p_locale IS NULL OR p_locale !~ '^[a-z]{2,3}(-[a-z]{2})?$' THEN
    RAISE EXCEPTION 'create_parent: a parent needs its UI locale, got %',
      COALESCE(quote_literal(p_locale), 'none')
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- The names are trimmed of whitespace of every kind, which the profiles
  -- CHECKs refuse at either edge. The attribution and the signup intent are
  -- stored as given: the caller sanitised them, and the CHECKs refuse
  -- anything malformed. A home location that is not a row is stored as NULL
  -- rather than failing the account, since the field is optional and
  -- re-pickable. The address counts as verified when an identity provider
  -- that created or joined this auth user reports that same address verified.
  INSERT INTO public.profiles (
    id, email, role, first_name, last_name, locale, phone, home_location_id,
    email_verified_at,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    signup_intent_kind, signup_intent_id,
    registration_marketing_consent, registration_completed_at
  )
  VALUES (
    p_user_id, v_email, 'customer',
    regexp_replace(p_first_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    regexp_replace(COALESCE(p_last_name, ''), '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    p_locale,
    NULLIF(p_phone, ''),
    (SELECT l.id FROM public.locations l WHERE l.id = p_home_location_id),
    CASE WHEN public.auth_user_provider_verified_email(p_user_id, v_email) THEN now() END,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_signup_intent_kind, p_signup_intent_id,
    p_marketing_consent, now()
  );

  INSERT INTO public.customer_profiles (user_id) VALUES (p_user_id);

  -- The terms, against their current versions. Their trigger files the
  -- account_created event on the first acceptance. An empty list records
  -- nothing: an account adopted from outside the sign-up forms accepted none.
  IF COALESCE(array_length(p_consent_document_slugs, 1), 0) > 0 THEN
    PERFORM public.record_account_consents(p_user_id, p_consent_document_slugs);
  END IF;

  -- Every parent is filed at creation, with or without terms.
  PERFORM public.enqueue_klaviyo_profiles(ARRAY[p_user_id]);
END;
$_$;

COMMENT ON FUNCTION public.create_parent(uuid, text, text, text, text, uuid, boolean, text, text, text, text, text, text, uuid, text[], text) IS 'Creates a parent account on an auth user that has no profile yet: the customer profile, its customer_profiles row, the named terms at their current versions (through record_account_consents, which files account_created) and the parent''s filing in the Klaviyo profile outbox, in one transaction. Its boundary is an atomic write across grant-locked tables, and it grants a role, so service_role only. The address is read from auth.users (raises no_data_found when the row is missing); email_verified_at is stamped when an identity of another provider than email on that user reports the same address verified. Names are trimmed, an empty phone is NULL, a home location that is not a row is NULL, the attribution and signup intent are stored as given (the profiles CHECKs refuse a malformed one), and a malformed locale is refused (invalid_parameter_value). p_expected_email is the provider sign-up''s: when given, the auth row is locked and held to it by lock_clean_sign_up_row first (P0035 SIGN_UP_ROW_NOT_CLEAN), so the row checked is the row the account is created on; a password registration passes none, since its row holds a password by design. registration_completed_at is stamped now. A second call for one user fails on the primary key (23505).';

REVOKE ALL ON FUNCTION public.create_parent(uuid, text, text, text, text, uuid, boolean, text, text, text, text, text, text, uuid, text[], text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_parent(uuid, text, text, text, text, uuid, boolean, text, text, text, text, text, text, uuid, text[], text) TO service_role;

-- The provider-verified address, shared by the parent and gedu creators.
CREATE FUNCTION public.auth_user_provider_verified_email(p_user_id uuid, p_email text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM auth.identities i
     WHERE i.user_id = p_user_id
       AND i.provider <> 'email'
       AND i.identity_data->>'email_verified' = 'true'
       AND lower(i.identity_data->>'email') = lower(p_email)
  );
$$;

COMMENT ON FUNCTION public.auth_user_provider_verified_email(uuid, text) IS 'Whether an identity of this auth user from another provider than email (Google) reports p_email verified, compared case-insensitively. The create functions stamp email_verified_at from it, so no caller asserts a verification. Runs with the rights of the create function calling it, which can read auth.identities; granted to nobody.';

REVOKE ALL ON FUNCTION public.auth_user_provider_verified_email(uuid, text) FROM PUBLIC;

DROP FUNCTION public.register_gedu(uuid, text, text, text, text, public.spoken_language[], uuid[], text, text, text, text);

CREATE FUNCTION public.create_gedu(
  p_user_id uuid,
  p_first_name text,
  p_last_name text,
  p_locale text,
  p_phone text,
  p_spoken_languages public.spoken_language[],
  p_location_ids uuid[],
  p_minecraft_username text,
  p_minecraft_uuid text,
  p_roblox_username text,
  p_roblox_user_id text,
  p_utm_source text DEFAULT NULL,
  p_utm_medium text DEFAULT NULL,
  p_utm_campaign text DEFAULT NULL,
  p_utm_content text DEFAULT NULL,
  p_utm_term text DEFAULT NULL,
  p_expected_email text DEFAULT NULL
) RETURNS void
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
  -- CHECKs refuse at either edge. The attribution is stored as given.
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

COMMENT ON FUNCTION public.create_gedu(uuid, text, text, text, text, public.spoken_language[], uuid[], text, text, text, text, text, text, text, text, text, text) IS 'Creates an uncertified gedu account on an auth user that has no profile yet: the gedu profile, its gedu_profiles row, coverage and the optional Minecraft and Roblox accounts, in one transaction. Its boundary is an atomic write across grant-locked tables, and it grants the gedu role, so service_role only. The address is read from auth.users (raises no_data_found when the row is missing), and email_verified_at is stamped when an identity of another provider than email reports the same address verified. Optional text arrives as '''' and is stored NULL. p_expected_email is the provider sign-up''s, held to the locked row by lock_clean_sign_up_row exactly as in create_parent (P0035 SIGN_UP_ROW_NOT_CLEAN); the Gedu registration form passes none. A gedu records no consents and is never filed in Klaviyo. registration_completed_at is stamped now. A second call for one user fails on the primary key (23505).';

REVOKE ALL ON FUNCTION public.create_gedu(uuid, text, text, text, text, public.spoken_language[], uuid[], text, text, text, text, text, text, text, text, text, text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_gedu(uuid, text, text, text, text, public.spoken_language[], uuid[], text, text, text, text, text, text, text, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type DEFAULT NULL::public.gender_type, p_sign_in public.gamer_sign_in DEFAULT 'parent'::public.gamer_sign_in, p_guardian_attested boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_email text;
  v_declaration_version text;
begin
  -- The PIN invariant, first and before anything is written: a gamer must never
  -- exist in a family that has no parent PIN, because the gate on leaving a
  -- gamer session IS that PIN, and a family without one would leave the gate
  -- with nothing behind it. Named SQLSTATE, because this is the one failure in
  -- this body the parent can actually act on — the route turns P0025 into "set
  -- a PIN first" rather than into the generic failure the raises below get.
  if not exists (
    select 1 from public.customer_profiles
     where user_id = p_parent_id
       and pin_hash is not null
  ) then
    raise exception 'PIN_REQUIRED' using errcode = 'P0025';
  end if;

  -- The declaration, refused before anything is written and refused on NULL as
  -- well as on false: a three-valued answer to "are you this child's parent or
  -- guardian" is not an answer. There is no route by which a parent reaches
  -- this with the box unticked — the form disables the button and the body
  -- schema refuses anything but true — so this is the database's own guarantee
  -- rather than the user-facing check, and a plain raise is the right shape:
  -- nothing the parent can act on reaches them through it.
  if p_guardian_attested is not true then
    raise exception
      'a gamer may only be created with the guardian declaration attested';
  end if;

  select u.email into v_email from auth.users u where u.id = p_gamer_id;
  if not found then
    raise exception 'create_gamer: no auth user %', p_gamer_id
      using errcode = 'no_data_found';
  end if;

  -- The gamer's profile, on the auth user the route has just created, with the
  -- address that auth user was created with — gamers are email-first, whichever
  -- sign-in mode they are in. A second call fails on the primary key.
  --
  -- The child starts in the parent's locale: the parent is the one setting the
  -- account up, so the welcome mail and the child's first sign-in read the way
  -- the parent uses the site. Copied once, never synced; the child's to change.
  -- The names are trimmed of whitespace of every kind, which the profiles
  -- CHECKs refuse at either edge.
  insert into public.profiles (
    id, email, role, first_name, last_name, locale, registration_completed_at
  )
  values (
    p_gamer_id, v_email, 'gamer',
    regexp_replace(p_first_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    regexp_replace(p_last_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    (select parent.locale from public.profiles parent where parent.id = p_parent_id),
    now()
  );

  -- `sign_in` rides along rather than being written afterwards: the route has
  -- already created the auth user with whichever address the chosen mode calls
  -- for, so the mode and the address it describes land in one transaction.
  insert into public.gamer_profiles (user_id, birth_year, birth_month, gender, sign_in)
  values (p_gamer_id, p_birth_year, p_birth_month, p_gender, p_sign_in);

  -- The declaration, against the wording that is current right now. It has to
  -- follow the gamer_profiles insert above, because that is what the row's
  -- foreign key points at. A slug with no published version is a broken deploy
  -- rather than a runtime condition, and it is named rather than left to the
  -- NOT NULL to abort with a message mentioning no document.
  select cdv.version
    into v_declaration_version
    from public.consent_document_versions cdv
   where cdv.document_slug = 'guardian-declaration'
   order by cdv.created_at desc, cdv.version desc
   limit 1;

  if v_declaration_version is null then
    raise exception 'no published version exists for guardian-declaration';
  end if;

  insert into public.gamer_consent_acceptances (
    gamer_id, document_slug, document_version, accepted_by
  )
  values (
    p_gamer_id, 'guardian-declaration', v_declaration_version, p_parent_id
  );

  -- Link to the parent. The validate_parent_gamer_on_insert trigger re-checks
  -- both roles, so this must run after the profile insert above.
  insert into public.parent_gamer (parent_id, gamer_id)
  values (p_parent_id, p_gamer_id);
end;
$_$;

COMMENT ON FUNCTION public.create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type, p_sign_in public.gamer_sign_in, p_guardian_attested boolean) IS 'Creates a gamer account on the auth user the gamer-creation route has just minted: the gamer profile in the parent''s locale with the auth user''s address, the gamer row with its birth year and month and its chosen sign-in mode, the parent''s guardian declaration about THIS child, and the link to the parent — in ONE transaction, so a failure anywhere leaves nothing behind for the route to compensate but the auth user itself. Its boundary is an atomic write across grant-locked tables, so service_role only. Refuses with SQLSTATE P0025 and the message PIN_REQUIRED when the named parent holds no PIN: the gate on leaving a gamer session is the parent''s PIN, so a family may not acquire a gamer before it has one, and the route turns that one refusal into a specific ask. Refuses with a plain raise when p_guardian_attested is not true — false and NULL alike, because a three-valued answer to "are you this child''s parent or guardian" is not an answer — and the declaration is written against the CURRENT version of the guardian-declaration document, resolved here and never supplied by a caller. Raises no_data_found when the auth user is missing, and a second call fails on the primary key (23505). The locale is copied from the parent once and never synced; the child changes it like anyone else. `p_sign_in` defaults to `parent`, the switch-only shape every gamer had before the modes existed; `p_guardian_attested` defaults to false so an untaught caller is refused rather than admitted.';

-- ---------------------------------------------------------------------------
-- 3. Reading the auth row a sign-up builds on
-- ---------------------------------------------------------------------------

-- What makes an auth row one an account may be built on, stated once: the
-- sign-up routes read it, and the create functions hold the row to it under
-- a lock.
CREATE FUNCTION public.auth_user_clean_for_sign_up(p_user_id uuid, p_email text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM auth.users u
     WHERE u.id = p_user_id
       AND lower(u.email) = lower(p_email)
       AND (u.encrypted_password IS NULL OR u.encrypted_password = '')
       AND (SELECT count(*) FROM auth.identities i WHERE i.user_id = u.id) = 1
       AND EXISTS (
         SELECT 1
           FROM auth.identities i
          WHERE i.user_id = u.id
            AND i.provider <> 'email'
            AND lower(i.identity_data->>'email') = lower(p_email)
       )
  );
$$;

COMMENT ON FUNCTION public.auth_user_clean_for_sign_up(uuid, text) IS 'Whether an account may be built on this auth user for p_email: the row holds that address (case-insensitively), no password, and exactly one identity, of a provider other than email, reporting that same address. Anything else may be a squatter''s row — a direct GoTrue sign-up under the victim''s address, into which GoTrue links the victim''s provider identity — or one whose address no longer matches what the provider says. Runs with the rights of the SECURITY DEFINER function calling it, which can read auth.users and auth.identities; granted to nobody.';

REVOKE ALL ON FUNCTION public.auth_user_clean_for_sign_up(uuid, text) FROM PUBLIC;

CREATE FUNCTION public.lock_clean_sign_up_row(p_user_id uuid, p_expected_email text) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- FOR UPDATE holds off, until the caller commits, every change GoTrue can
  -- make to the row: a password, an address, and a linked identity, whose
  -- insert takes a key-share lock on it.
  PERFORM 1 FROM auth.users u WHERE u.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'lock_clean_sign_up_row: no auth user %', p_user_id
      USING ERRCODE = 'no_data_found';
  END IF;

  IF NOT public.auth_user_clean_for_sign_up(p_user_id, p_expected_email) THEN
    RAISE EXCEPTION 'SIGN_UP_ROW_NOT_CLEAN' USING ERRCODE = 'P0035';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.lock_clean_sign_up_row(uuid, text) IS 'The first step of a provider sign-up''s create_parent or create_gedu: locks the auth row FOR UPDATE for the rest of the creating transaction and refuses with P0035 (SIGN_UP_ROW_NOT_CLEAN) unless, under that lock, auth_user_clean_for_sign_up holds for the address the sign-up checked. The sign-up route answers P0035 by deleting the row and asking for the provider''s button again. Raises no_data_found when the row is gone. Runs with the rights of the create function calling it; granted to nobody.';

REVOKE ALL ON FUNCTION public.lock_clean_sign_up_row(uuid, text) FROM PUBLIC;

CREATE FUNCTION public.sync_sign_up_row_email(p_user_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_email text;
BEGIN
  PERFORM 1 FROM auth.users u WHERE u.id = p_user_id FOR UPDATE;

  -- Only a row that its address alone keeps from being clean: no profile, no
  -- password, and exactly one identity, a provider's, that reports an address.
  SELECT lower(i.identity_data->>'email') INTO v_email
    FROM auth.users u
    JOIN auth.identities i ON i.user_id = u.id
   WHERE u.id = p_user_id
     AND (u.encrypted_password IS NULL OR u.encrypted_password = '')
     AND i.provider <> 'email'
     AND (SELECT count(*) FROM auth.identities j WHERE j.user_id = u.id) = 1
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id);
  IF v_email IS NULL THEN
    RETURN NULL;
  END IF;

  -- Written here rather than through GoTrue's Admin API, which adds an email
  -- identity to the row whenever it sets an address, and so would leave it
  -- unclean. Another user holding the address fails on auth.users' own
  -- unique index (23505).
  UPDATE auth.users u
     SET email = v_email, updated_at = now()
   WHERE u.id = p_user_id
     AND u.email IS DISTINCT FROM v_email;
  RETURN v_email;
END;
$$;

COMMENT ON FUNCTION public.sync_sign_up_row_email(uuid) IS 'Moves a pending provider sign-up''s auth row onto the address its one identity reports, and returns that address: GoTrue updates an identity''s address when the provider reports a new one on a later sign-in, but never the row''s. Acts only on a row its address alone keeps from being clean — no profile, no password, exactly one identity, of a provider other than email, reporting an address — and returns NULL, changing nothing, for any other. Raises unique_violation (23505) when another user holds the address, which the OAuth callback answers by deleting the row. Locks the row FOR UPDATE first. Its boundary is a write to auth.users, which no API role can touch, so service_role only.';

REVOKE ALL ON FUNCTION public.sync_sign_up_row_email(uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_sign_up_row_email(uuid) TO service_role;

CREATE FUNCTION public.auth_user_sign_up_state(p_user_id uuid)
RETURNS TABLE(email text, is_clean boolean, has_profile boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT u.email::text,
         public.auth_user_clean_for_sign_up(u.id, u.email),
         EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id)
    FROM auth.users u
   WHERE u.id = p_user_id;
$$;

COMMENT ON FUNCTION public.auth_user_sign_up_state(uuid) IS 'What a sign-up needs to know about an auth user before building an account on it: its address, whether the row is clean for that address (auth_user_clean_for_sign_up), and whether it already has a profile. No row when the auth user does not exist. The sign-up routes build an account only on a clean row, and the create functions hold the row to the same rule under a lock. Its boundary is auth.users and auth.identities, which no API role can read, so service_role only.';

REVOKE ALL ON FUNCTION public.auth_user_sign_up_state(uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.auth_user_sign_up_state(uuid) TO service_role;

CREATE FUNCTION public.leftover_auth_user_for_email(p_email text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT u.id
    FROM auth.users u
   WHERE lower(u.email) = lower(p_email)
     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = u.id);
$$;

COMMENT ON FUNCTION public.leftover_auth_user_for_email(text) IS 'The id of the auth user holding this address (case-insensitively) when it has no profile — a leftover of a sign-up that never completed, which is not an account — or NULL when there is none or the address belongs to an account. Its boundary is auth.users, which no API role can read, so service_role only.';

REVOKE ALL ON FUNCTION public.leftover_auth_user_for_email(text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leftover_auth_user_for_email(text) TO service_role;

CREATE FUNCTION public.delete_leftover_auth_user_by_id(p_user_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- The lock comes first and the profile check after it: a profile insert
  -- takes a key-share lock on the row, which FOR UPDATE waits out, so a
  -- profile committed meanwhile is seen here and the row is kept.
  PERFORM 1 FROM auth.users u WHERE u.id = p_user_id FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id) THEN
    RETURN NULL;
  END IF;

  -- Its identities and sessions go with it, by their foreign keys.
  DELETE FROM auth.users u WHERE u.id = p_user_id;
  RETURN p_user_id;
END;
$$;

COMMENT ON FUNCTION public.delete_leftover_auth_user_by_id(uuid) IS 'Deletes this auth user when it has no profile — a leftover of a sign-up that never became an account — and returns its id; returns NULL, deleting nothing, when the user is gone or has a profile. The check and the delete are one locked step, so an account created on the row meanwhile is never cascaded away. For the provider sign-up, which deletes the row it found unusable. Its boundary is a write to auth.users, which no API role can touch, so service_role only.';

REVOKE ALL ON FUNCTION public.delete_leftover_auth_user_by_id(uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_leftover_auth_user_by_id(uuid) TO service_role;

CREATE FUNCTION public.delete_leftover_auth_user(p_email text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT u.id INTO v_id
    FROM auth.users u
   WHERE lower(u.email) = lower(p_email)
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN public.delete_leftover_auth_user_by_id(v_id);
END;
$$;

COMMENT ON FUNCTION public.delete_leftover_auth_user(text) IS 'Deletes the auth user holding this address (case-insensitively) when it has no profile, and returns its id; returns NULL, deleting nothing, when nobody holds the address or it belongs to an account. The row is locked by its address and handed to delete_leftover_auth_user_by_id, so the check and the delete are one step. For the writes that need an address a leftover holds: a password, Gedu or gamer creation, and an address change. Its boundary is a write to auth.users, which no API role can touch, so service_role only.';

REVOKE ALL ON FUNCTION public.delete_leftover_auth_user(text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_leftover_auth_user(text) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The profiles still owing their registration go
-- ---------------------------------------------------------------------------
--
-- Each is a Google sign-in that never finished: a customer row and its
-- customer_profiles row, with nothing else pointing at it. The block refuses
-- to delete anything else. Their auth rows stay, as leftovers. The profile
-- delete trigger files each in the Klaviyo profile outbox; none was ever
-- synced, since an owing parent has no snapshot, so those rows go too.

DO $$
DECLARE
  v_ids uuid[];
  v_fk record;
  v_referenced boolean;
BEGIN
  SELECT COALESCE(array_agg(p.id), '{}')
    INTO v_ids
    FROM public.profiles p
   WHERE p.registration_completed_at IS NULL;

  IF cardinality(v_ids) = 0 THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = ANY (v_ids) AND p.role <> 'customer'
  ) THEN
    RAISE EXCEPTION 'a profile owing its registration is not a customer';
  END IF;

  FOR v_fk IN
    SELECT c.conrelid::regclass AS referencing,
           c.conkey,
           (SELECT a.attname FROM pg_attribute a
             WHERE a.attrelid = c.conrelid AND a.attnum = c.conkey[1]) AS column_name
      FROM pg_constraint c
     WHERE c.contype = 'f'
       AND c.confrelid IN ('public.profiles'::regclass, 'public.customer_profiles'::regclass)
       AND c.conrelid <> 'public.customer_profiles'::regclass
  LOOP
    IF cardinality(v_fk.conkey) <> 1 THEN
      RAISE EXCEPTION 'unexpected multi-column foreign key from % to an account table', v_fk.referencing;
    END IF;

    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE %I = ANY ($1))', v_fk.referencing, v_fk.column_name)
      INTO v_referenced
      USING v_ids;

    IF v_referenced THEN
      RAISE EXCEPTION '%.% references a profile owing its registration', v_fk.referencing, v_fk.column_name;
    END IF;
  END LOOP;

  DELETE FROM public.profiles p WHERE p.id = ANY (v_ids);

  DELETE FROM public.klaviyo_profile_outbox o WHERE o.customer_id = ANY (v_ids);
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Klaviyo: a parent's events no longer wait on a registration stamp
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_klaviyo_event_jobs(p_limit integer, p_customer_ids uuid[] DEFAULT NULL::uuid[]) RETURNS TABLE(event_id uuid, kind public.klaviyo_event_kind, customer_id uuid)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  WITH due AS (
    SELECT e.id
      FROM public.klaviyo_event_outbox e
     WHERE e.next_attempt_at <= now()
       AND (e.leased_until IS NULL OR e.leased_until <= now())
       AND (p_customer_ids IS NULL OR e.customer_id = ANY (p_customer_ids))
     ORDER BY e.next_attempt_at, e.occurred_at, e.id
     LIMIT greatest(p_limit, 0)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.klaviyo_event_outbox e
     SET leased_until = now() + interval '2 minutes',
         attempts     = e.attempts + 1
    FROM due
   WHERE e.id = due.id
  RETURNING e.id, e.kind, e.customer_id;
$$;

COMMENT ON FUNCTION public.claim_klaviyo_event_jobs(p_limit integer, p_customer_ids uuid[]) IS 'Leases up to p_limit due rows of the Klaviyo event outbox for two minutes, oldest first, and returns each row''s id, kind and parent. p_customer_ids narrows the claim to named parents. Due, SKIP LOCKED and the attempt count work as claim_klaviyo_profile_jobs''s do. Service role only.';

DROP FUNCTION public.klaviyo_parent_owes_registration(uuid);

COMMENT ON FUNCTION public.klaviyo_account_consent_accepted() IS 'Trigger on account_consent_acceptances, after every insert: files the parent in the Klaviyo profile outbox and, on their first acceptance, files the account_created event, timed at the profile''s creation. The terms are recorded only by a parent''s creation (create_parent, in the same transaction as the profile) or a later acceptance of a new revision — never for a gamer or a gedu. Granted to nobody.';

COMMENT ON FUNCTION public.klaviyo_parent_profile_changed() IS 'Trigger on profiles, after an update of a row that is or was a customer and that changes a column the Klaviyo snapshot reads or decides on: files it in the Klaviyo profile outbox — through file_klaviyo_profiles when its role has left customer, since enqueue_klaviyo_profiles files customers only. A profile''s insert fires nothing here: create_parent files the parent itself, in the transaction that creates them. Whether the row reaches Klaviyo is the snapshot''s to say. Granted to nobody.';

-- ---------------------------------------------------------------------------
-- 6. The profiles columns name their writers
-- ---------------------------------------------------------------------------

COMMENT ON COLUMN public.profiles.locale IS 'The UI locale the account reads the site in (en, fi, sv, ...). Never null. Set when the account is created, by create_parent, create_gedu or create_gamer: a parent''s and a gedu''s is the language their sign-up was made in, and create_parent refuses a malformed one; a gamer starts in their parent''s. profiles_locale_format holds it to the code''s shape; which codes are supported is enforced by the app. Distinct from spoken_languages, which is the user''s human-language fluency.';

COMMENT ON COLUMN public.profiles.email_verified_at IS 'When the address in profiles.email was last proven to reach this account''s owner, or NULL for "not verified" — the resting state for gamer rows, whose synthetic <token>@gamer.sogverse.internal address no inbox answers. Written only by service_role: create_parent and create_gedu, when an identity provider on the auth user reports the same address verified; the route that validates a signed verification link; and the OAuth callback when a Google identity reporting this same address verified signs into an account not yet verified. There is deliberately no UPDATE grant at any level for authenticated or anon, because a marker its own subject can set proves nothing. Reset to NULL by trg_reset_email_verification whenever profiles.email changes — the value is a claim about one address, not about the account.';

COMMENT ON COLUMN public.profiles.utm_source IS 'Optional marketing provenance: the utm_source from the link this account arrived through, or NULL (the large majority). Written once and never updatable — there is deliberately no UPDATE grant, at any level, for any role but service_role. The one write is the account''s creation, by create_parent or create_gedu, with the value the sign-up route read from the consent-gated attribution cookie. Case is preserved, because Vercel reports UTM values case-sensitively. Labels only: it grants nothing, is never used for profiling or to decide what anyone is shown or charged, and gamer rows always hold NULL.';

COMMENT ON COLUMN public.profiles.registration_completed_at IS 'When this account was created complete — every create function (create_parent, create_gedu, create_gamer) stamps it with the profile, so it is never NULL on a row written today. Kept while code that reads it may still be serving; there is deliberately no UPDATE grant at any level for authenticated or anon.';

COMMENT ON COLUMN public.profiles.registration_marketing_consent IS 'The answer this parent gave at registration to "may School of Gaming send me news and offers by email": true, false, or NULL when they were never asked — every gamer and gedu row, and a parent whose creation recorded no answer. A record of what the form was told, not the current permission: the current answer to our own mailing list lives in Klaviyo, which the parent sync sends this to. Written once, by create_parent through the service role; there is deliberately no UPDATE grant at any level for authenticated or anon.';

COMMENT ON COLUMN public.profiles.signup_intent_kind IS 'What this parent was trying to reach when they registered, by its meaning: `product` (a shop product page), `municipality_club` (a municipality club page) or `landing_page` (a live landing page). NULL when the registration started from none of them. Set together with signup_intent_id or not at all. Decided by the row existing and being public when the account was made, never by the URL alone, and the URL is never stored. Written once and never updatable, as the utm_* columns are: by create_parent, with what the sign-up route resolved. No UPDATE grant for any role but service_role; gamer and gedu rows hold NULL. Not gated on the marketing cookie: it is first-party — which of our own pages the parent was trying to reach.';
