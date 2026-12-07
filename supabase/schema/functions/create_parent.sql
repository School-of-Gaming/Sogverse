--
-- Name: create_parent(uuid, text, text, text, text, uuid, boolean, text, text, text, text, text, text, uuid, text[], text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text DEFAULT NULL::text, p_home_location_id uuid DEFAULT NULL::uuid, p_marketing_consent boolean DEFAULT NULL::boolean, p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_signup_intent_kind text DEFAULT NULL::text, p_signup_intent_id uuid DEFAULT NULL::uuid, p_consent_document_slugs text[] DEFAULT '{}'::text[], p_expected_email text DEFAULT NULL::text) RETURNS void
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
  -- anything malformed, part of a UTM tag included. A home location that is
  -- not a row is stored as NULL rather than failing the account, since the
  -- field is optional and re-pickable. The address counts as verified when an identity provider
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


--
-- Name: FUNCTION create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_home_location_id uuid, p_marketing_consent boolean, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_signup_intent_kind text, p_signup_intent_id uuid, p_consent_document_slugs text[], p_expected_email text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_home_location_id uuid, p_marketing_consent boolean, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_signup_intent_kind text, p_signup_intent_id uuid, p_consent_document_slugs text[], p_expected_email text) IS 'Creates a parent account on an auth user that has no profile yet: the customer profile, its customer_profiles row, the named terms at their current versions (through record_account_consents, which files account_created) and the parent''s filing in the Klaviyo profile outbox, in one transaction. Its boundary is an atomic write across grant-locked tables, and it grants a role, so service_role only. The address is read from auth.users (raises no_data_found when the row is missing); email_verified_at is stamped when an identity of another provider than email on that user reports the same address verified. Names are trimmed, an empty phone is NULL, a home location that is not a row is NULL, the attribution and signup intent are stored as given (the profiles CHECKs refuse a malformed one, and a UTM tag that is not whole), and a malformed locale is refused (invalid_parameter_value). p_expected_email is the provider sign-up''s: when given, the auth row is locked and held to it by lock_clean_sign_up_row first (P0035 SIGN_UP_ROW_NOT_CLEAN), so the row checked is the row the account is created on; a password registration passes none, since its row holds a password by design. registration_completed_at is stamped now. A second call for one user fails on the primary key (23505).';


--
-- Name: FUNCTION create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_home_location_id uuid, p_marketing_consent boolean, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_signup_intent_kind text, p_signup_intent_id uuid, p_consent_document_slugs text[], p_expected_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_home_location_id uuid, p_marketing_consent boolean, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_signup_intent_kind text, p_signup_intent_id uuid, p_consent_document_slugs text[], p_expected_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_home_location_id uuid, p_marketing_consent boolean, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_signup_intent_kind text, p_signup_intent_id uuid, p_consent_document_slugs text[], p_expected_email text) TO service_role;


