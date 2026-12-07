-- profiles.registration_completed_at is dropped.
--
-- Every account is created complete, by create_parent, create_gedu or
-- create_gamer, so the column has been set on every row since and answers
-- nothing. It was kept while the previous release's code, which read it, could
-- still be serving.
--
-- WHAT THIS CHANGES
--
-- 1. The Klaviyo readers stop filtering on it: get_klaviyo_parent_snapshots,
--    enqueue_klaviyo_parents_of_location and file_unbound_klaviyo_parents
--    answer for every parent, and enqueue_klaviyo_profiles' comments stop
--    describing a parent who has not finished registering.
-- 2. The Klaviyo profile trigger on profiles stops watching it.
-- 3. user_list_entries stops carrying it.
-- 4. The create functions stop stamping it.
-- 5. The column is dropped.

-- ---------------------------------------------------------------------------
-- 1. The Klaviyo readers answer for every parent
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) RETURNS TABLE(customer_id uuid, snapshot jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         jsonb_build_object(
           'profile', jsonb_build_object(
             'id',                p.id,
             'email',             p.email,
             'first_name',        p.first_name,
             'last_name',         p.last_name,
             'phone',             p.phone,
             'locale',            p.locale,
             'spoken_languages',  to_jsonb(p.spoken_languages),
             'currency',          p.currency,
             'created_at',        p.created_at,
             'email_verified_at', p.email_verified_at,
             'home_location', (
               SELECT jsonb_build_object(
                        'id',           l.id,
                        'name',         l.name,
                        'country_code', l.country_code
                      )
                 FROM public.locations l
                WHERE l.id = p.home_location_id
             )
           ),
           'attribution', jsonb_build_object(
             'utm_source',                     p.utm_source,
             'utm_medium',                     p.utm_medium,
             'utm_campaign',                   p.utm_campaign,
             'utm_content',                    p.utm_content,
             'utm_term',                       p.utm_term,
             'signup_intent_kind',             p.signup_intent_kind,
             'signup_intent_id',               p.signup_intent_id,
             'registration_marketing_consent', p.registration_marketing_consent
           ),
           'gamers', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'birth_year',  gp.birth_year,
                        'gender',      gp.gender,
                        'minecraft',   EXISTS (
                                         SELECT 1
                                           FROM public.minecraft_accounts m
                                          WHERE m.user_id = gp.user_id
                                            AND m.minecraft_username IS NOT NULL
                                       ),
                        'roblox',      EXISTS (
                                         SELECT 1
                                           FROM public.roblox_accounts r
                                          WHERE r.user_id = gp.user_id
                                            AND r.roblox_username IS NOT NULL
                                       )
                      )
                      ORDER BY gp.birth_year, gp.user_id
                    )
               FROM public.parent_gamer pg
               JOIN public.gamer_profiles gp ON gp.user_id = pg.gamer_id
              WHERE pg.parent_id = p.id
           ), '[]'::jsonb),
           'participations', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',      part.id,
                        'status',  part.status,
                        'product', public.klaviyo_product_document(part.product_id)
                      )
                      ORDER BY part.signed_up_at, part.id
                    )
               FROM public.participations part
              WHERE part.customer_id = p.id
                AND part.status <> 'ended'::public.participation_status
           ), '[]'::jsonb),
           'subscriptions', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'participation_id',   fs.participation_id,
                        'current_period_end', fs.current_period_end
                      )
                      ORDER BY fs.created_at, fs.id
                    )
               FROM public.family_subscriptions fs
              WHERE fs.customer_id = p.id
                AND fs.ended_at IS NULL
           ), '[]'::jsonb),
           'payments', (
             SELECT jsonb_build_object(
                      'first_at',      min(pay.created_at),
                      'last_at',       max(pay.created_at),
                      'lifetime_cents', COALESCE((
                        SELECT jsonb_object_agg(per.currency, per.total)
                          FROM (
                            SELECT pay2.currency, sum(pay2.amount_cents) AS total
                              FROM public.payments pay2
                             WHERE pay2.customer_id = p.id
                               AND pay2.purpose <> 'reservation_duplicate'::public.payment_purpose
                             GROUP BY pay2.currency
                          ) AS per
                      ), '{}'::jsonb)
                    )
               FROM public.payments pay
              WHERE pay.customer_id = p.id
                AND pay.purpose <> 'reservation_duplicate'::public.payment_purpose
           )
         )
    FROM public.profiles p
   WHERE p.id = ANY (p_customer_ids)
     AND p.role = 'customer'::public.user_role;
$$;

COMMENT ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) IS 'The single definition of what Klaviyo is told about a parent: one row per named id that is a parent (role customer), and none for any other — a parent deleted, an account promoted to gedu, or one that was never a parent — which tells the sync to delete that Klaviyo profile, or never create it. `profile`: id, email, names, phone, locale, spoken_languages, currency, created_at, email_verified_at and home_location ({id, name, country_code}, null when unset; the canonical name only). `attribution`: the five utm_* values, signup_intent_kind and signup_intent_id, and registration_marketing_consent — all write-once. `gamers`: every linked gamer as {birth_year, gender, minecraft, roblox}, the last two whether a username is linked — no name and no birth month. `participations`: every seat the parent holds or waits for (an ended seat left out) as {id, status, product}, product being klaviyo_product_document. `subscriptions`: every subscription that has not ended with its seat as {participation_id, current_period_end}. `payments`: {first_at, last_at, lifetime_cents}, lifetime_cents an object of summed amount_cents per currency, refunded duplicates (reservation_duplicate) left out of all three. Gamer facts and the parent''s phone are in it, so it is for the service role alone.';

CREATE OR REPLACE FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.enqueue_klaviyo_profiles(ARRAY(
    SELECT p.id
      FROM public.profiles p
     WHERE p.home_location_id = p_location_id
    UNION
    SELECT part.customer_id
      FROM public.products pr
      JOIN public.participations part ON part.product_id = pr.id
     WHERE pr.location_id = p_location_id
  ));
$$;

COMMENT ON FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) IS 'Files in the Klaviyo profile outbox every parent whose home location this is, because a parent''s Klaviyo profile carries their home location''s name and country, and every parent holding a participation in a product at this location, because a product document carries its location''s name. A fan-out over one location''s parents and seats. Granted to nobody.';

CREATE OR REPLACE FUNCTION public.file_unbound_klaviyo_parents(p_customer_ids uuid[]) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_ids uuid[];
BEGIN
  -- A parent already filed is left as they are: filing again would reset a
  -- failing row's backoff every time somebody looked.
  SELECT coalesce(array_agg(p.id), '{}')
    INTO v_ids
    FROM public.profiles p
   WHERE p.id = ANY (p_customer_ids)
     AND p.role = 'customer'::public.user_role
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_links l
                      WHERE l.customer_id = p.id)
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_outbox o
                      WHERE o.customer_id = p.id);

  PERFORM public.file_klaviyo_profiles(v_ids);
  RETURN cardinality(v_ids);
END;
$$;

COMMENT ON FUNCTION public.file_unbound_klaviyo_parents(p_customer_ids uuid[]) IS 'Files in the Klaviyo profile outbox those of the named ids who are parents, neither bound in klaviyo_profile_links nor already filed, and answers how many it filed; the filing kicks the sync, whose profile sync binds them. The one place that decides an unbound parent may be filed. It is how a parent synced before the binding existed, whom no change would file, comes to be bound: file_unbound_klaviyo_parents_with_due_events passes it every parent with an event waiting, the parent''s email marketing in Settings passes it the parent on finding them unbound, and get_admin_klaviyo_profile_id passes it the parent an admin opens. Service role only.';

CREATE OR REPLACE FUNCTION public.enqueue_klaviyo_profiles(p_customer_ids uuid[]) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  -- Only customer rows. A gamer or a gedu is never in Klaviyo, so the role is
  -- read now rather than trusted from the caller. A row leaving customer, or
  -- deleted, is filed through file_klaviyo_profiles.
  SELECT public.file_klaviyo_profiles(ARRAY(
    SELECT p.id
      FROM public.profiles p
     WHERE p.id = ANY (p_customer_ids)
       AND p.role = 'customer'::public.user_role
  ));
$$;

COMMENT ON FUNCTION public.enqueue_klaviyo_profiles(p_customer_ids uuid[]) IS 'Files customer rows in the Klaviyo profile outbox through file_klaviyo_profiles: only ids whose profile exists with role customer. Called by the triggers on every table the Klaviyo snapshot reads, by unbind_klaviyo_profile, and by the sync for a parent whose bound Klaviyo profile no longer holds their address. Service role only.';

-- ---------------------------------------------------------------------------
-- 2. The Klaviyo profile trigger stops watching the column
-- ---------------------------------------------------------------------------

DROP TRIGGER profiles_klaviyo_parent_changed ON public.profiles;

CREATE TRIGGER profiles_klaviyo_parent_changed AFTER UPDATE ON public.profiles FOR EACH ROW WHEN ((((old.role = 'customer'::public.user_role) OR (new.role = 'customer'::public.user_role)) AND (((((((((((((((((((old.email IS DISTINCT FROM new.email) OR (old.first_name IS DISTINCT FROM new.first_name)) OR (old.last_name IS DISTINCT FROM new.last_name)) OR (old.phone IS DISTINCT FROM new.phone)) OR (old.locale IS DISTINCT FROM new.locale)) OR (old.spoken_languages IS DISTINCT FROM new.spoken_languages)) OR (old.home_location_id IS DISTINCT FROM new.home_location_id)) OR (old.currency IS DISTINCT FROM new.currency)) OR (old.email_verified_at IS DISTINCT FROM new.email_verified_at)) OR (old.role IS DISTINCT FROM new.role))) OR (old.utm_source IS DISTINCT FROM new.utm_source)) OR (old.utm_medium IS DISTINCT FROM new.utm_medium)) OR (old.utm_campaign IS DISTINCT FROM new.utm_campaign)) OR (old.utm_content IS DISTINCT FROM new.utm_content)) OR (old.utm_term IS DISTINCT FROM new.utm_term)) OR (old.signup_intent_kind IS DISTINCT FROM new.signup_intent_kind)) OR (old.signup_intent_id IS DISTINCT FROM new.signup_intent_id)) OR (old.registration_marketing_consent IS DISTINCT FROM new.registration_marketing_consent)))) EXECUTE FUNCTION public.klaviyo_parent_profile_changed();

-- ---------------------------------------------------------------------------
-- 3. user_list_entries stops carrying the column
-- ---------------------------------------------------------------------------

DROP VIEW public.user_list_entries;

CREATE VIEW public.user_list_entries WITH (security_invoker='true') AS
 SELECT id,
    email,
    email_verified_at,
    first_name,
    last_name,
    role,
    phone,
    currency,
    home_location_id,
    utm_source,
    utm_medium,
    utm_campaign,
    locale,
    spoken_languages,
    created_at,
    updated_at,
    COALESCE(( SELECT gd.certified
           FROM public.gedu_profiles gd
          WHERE (gd.user_id = p.id)), false) AS certified,
    COALESCE(( SELECT gd.criminal_record_check_passed
           FROM public.gedu_profiles gd
          WHERE (gd.user_id = p.id)), false) AS criminal_record_check_passed,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('id', g.id, 'first_name', g.first_name, 'last_name', g.last_name, 'email', g.email, 'email_verified_at', g.email_verified_at, 'role', g.role, 'created_at', g.created_at, 'sign_in', gpr.sign_in) ORDER BY g.created_at, g.id) AS jsonb_agg
           FROM ((public.parent_gamer pg
             JOIN public.profiles g ON ((g.id = pg.gamer_id)))
             LEFT JOIN public.gamer_profiles gpr ON ((gpr.user_id = g.id)))
          WHERE (pg.parent_id = p.id)), '[]'::jsonb) AS linked_gamers,
    concat_ws(' '::text, first_name, last_name, email, phone, ( SELECT mc.minecraft_username
           FROM public.minecraft_accounts mc
          WHERE (mc.user_id = p.id)), ( SELECT rb.roblox_username
           FROM public.roblox_accounts rb
          WHERE (rb.user_id = p.id)), ( SELECT string_agg(concat_ws(' '::text, g.first_name, g.last_name, g.email, g.phone, gmc.minecraft_username, grb.roblox_username), ' '::text) AS string_agg
           FROM (((public.parent_gamer pg
             JOIN public.profiles g ON ((g.id = pg.gamer_id)))
             LEFT JOIN public.minecraft_accounts gmc ON ((gmc.user_id = g.id)))
             LEFT JOIN public.roblox_accounts grb ON ((grb.user_id = g.id)))
          WHERE (pg.parent_id = p.id))) AS family_search_blob,
    ARRAY( SELECT gq.qualification
           FROM public.gedu_qualifications gq
          WHERE (gq.gedu_id = p.id)
          ORDER BY gq.qualification) AS qualifications,
    utm_content,
    utm_term,
    registration_marketing_consent,
    signup_intent_kind,
    signup_intent_id
   FROM public.profiles p
  WHERE ((role <> 'gamer'::public.user_role) OR (NOT (EXISTS ( SELECT 1
           FROM public.parent_gamer pg
          WHERE (pg.gamer_id = p.id)))));

COMMENT ON VIEW public.user_list_entries IS 'One row per entry of the admin user list: every non-gamer profile, plus any gamer with no parent link. A linked gamer is not a row — it rides inside its parent''s linked_gamers array, so the parent-child collapse happens in the database rather than in the browser from two whole-table reads. Carries every profiles column, the two gedu standing flags, the gedu''s qualifications, the children as JSON, and a family-wide search blob, so a page of 25 rows is one request and nothing a row renders needs a keyed follow-up read. SECURITY INVOKER, so RLS on profiles, parent_gamer, gamer_profiles, gedu_profiles, gedu_qualifications, minecraft_accounts and roblox_accounts governs it exactly as a direct read of those tables would — which also means a role granted SELECT here must hold SELECT on all seven, and that a caller who cannot see a link sees the child as a top-level row rather than as somebody''s. The FROM names one table and every derived value is a scalar subquery on purpose: that is what lets the newest page be an ordered index scan under a LIMIT, evaluating the children and the blob for the 25 rows it returns rather than for the whole table, and what lets an exact count skip them entirely. A join in the FROM would cost both.';

COMMENT ON COLUMN public.user_list_entries.certified IS 'Whether an admin has vouched for this educator, from the 1:1 gedu_profiles row; false for anyone who has none, so read it together with role. Carried here because the gedu picker filters and disables on it server-side and the users list marks it per row — the two reasons the whole-table certification read existed.';

COMMENT ON COLUMN public.user_list_entries.criminal_record_check_passed IS 'Whether an admin has recorded seeing an acceptable criminal record extract, from the same 1:1 row as certified and on the same terms. The flag only — never the _at or _by stamps, which name the admin who saw the document and belong to the detail page''s own narrower read, not to a list.';

COMMENT ON COLUMN public.user_list_entries.linked_gamers IS 'This family''s children, oldest first, as a JSON array of objects carrying id, first_name, last_name, email, email_verified_at, role, created_at and sign_in — everything the two list surfaces render or gate on per child, including the sign-in mode whose per-gamer lookup used to be thirty sequential keyed batches on the end of the list read. Empty array, never NULL. A child the caller''s RLS cannot see is simply absent, so an array is never a claim about somebody the caller could not have read directly.';

COMMENT ON COLUMN public.user_list_entries.family_search_blob IS 'Every string this family can be found by — name, email, phone and each game handle, for this person AND for every linked child — space-joined. Derived, never written, and never selected: the search filters on it and reads the other columns beside it, so it does not cross the wire. Family-wide rather than per-person because the list shows families: a hit on a child''s name or handle has to return the row the child is inside, and matching per person returned a row the page then collapsed away. The utm_* columns and email_verified_at are deliberately absent: those label where a family came from and when they verified, and neither is a name anyone should be findable by. The phone is the stored digits (E.164 without the +), which is why a needle reduced to its trailing digits matches a number typed either nationally or internationally without the search knowing any dialling rules.';

COMMENT ON COLUMN public.user_list_entries.qualifications IS 'The gedu qualifications this person holds, in the enum''s declared order, from gedu_qualifications; an empty array for anyone holding none, never NULL. Carried here, beside certified, because the admin gedu picker warns on a row lacking what the product being staffed requires.';

GRANT SELECT ON TABLE public.user_list_entries TO authenticated;
GRANT SELECT ON TABLE public.user_list_entries TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The create functions stop stamping it
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text DEFAULT NULL::text, p_home_location_id uuid DEFAULT NULL::uuid, p_marketing_consent boolean DEFAULT NULL::boolean, p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_signup_intent_kind text DEFAULT NULL::text, p_signup_intent_id uuid DEFAULT NULL::uuid, p_consent_document_slugs text[] DEFAULT '{}'::text[], p_expected_email text DEFAULT NULL::text) RETURNS void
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
    registration_marketing_consent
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
    p_marketing_consent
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

COMMENT ON FUNCTION public.create_parent(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_home_location_id uuid, p_marketing_consent boolean, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_signup_intent_kind text, p_signup_intent_id uuid, p_consent_document_slugs text[], p_expected_email text) IS 'Creates a parent account on an auth user that has no profile yet: the customer profile, its customer_profiles row, the named terms at their current versions (through record_account_consents, which files account_created) and the parent''s filing in the Klaviyo profile outbox, in one transaction. Its boundary is an atomic write across grant-locked tables, and it grants a role, so service_role only. The address is read from auth.users (raises no_data_found when the row is missing); email_verified_at is stamped when an identity of another provider than email on that user reports the same address verified. Names are trimmed, an empty phone is NULL, a home location that is not a row is NULL, the attribution and signup intent are stored as given (the profiles CHECKs refuse a malformed one, and a UTM tag that is not whole), and a malformed locale is refused (invalid_parameter_value). p_expected_email is the provider sign-up''s: when given, the auth row is locked and held to it by lock_clean_sign_up_row first (P0035 SIGN_UP_ROW_NOT_CLEAN), so the row checked is the row the account is created on; a password registration passes none, since its row holds a password by design. A second call for one user fails on the primary key (23505).';

CREATE OR REPLACE FUNCTION public.create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_expected_email text DEFAULT NULL::text) RETURNS void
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
    utm_source, utm_medium, utm_campaign, utm_content, utm_term
  )
  VALUES (
    p_user_id, v_email, 'gedu',
    regexp_replace(p_first_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    regexp_replace(p_last_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    p_locale,
    NULLIF(p_phone, ''),
    COALESCE(p_spoken_languages, '{}'),
    CASE WHEN public.auth_user_provider_verified_email(p_user_id, v_email) THEN now() END,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term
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

COMMENT ON FUNCTION public.create_gedu(p_user_id uuid, p_first_name text, p_last_name text, p_locale text, p_phone text, p_spoken_languages public.spoken_language[], p_location_ids uuid[], p_minecraft_username text, p_minecraft_uuid text, p_roblox_username text, p_roblox_user_id text, p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_expected_email text) IS 'Creates an uncertified gedu account on an auth user that has no profile yet: the gedu profile, its gedu_profiles row, coverage and the optional Minecraft and Roblox accounts, in one transaction. Its boundary is an atomic write across grant-locked tables, and it grants the gedu role, so service_role only. The address is read from auth.users (raises no_data_found when the row is missing), and email_verified_at is stamped when an identity of another provider than email reports the same address verified. Optional text arrives as '''' and is stored NULL. p_expected_email is the provider sign-up''s, held to the locked row by lock_clean_sign_up_row exactly as in create_parent (P0035 SIGN_UP_ROW_NOT_CLEAN); the Gedu registration form passes none. A gedu records no consents and is never filed in Klaviyo. A second call for one user fails on the primary key (23505).';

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
    id, email, role, first_name, last_name, locale
  )
  values (
    p_gamer_id, v_email, 'gamer',
    regexp_replace(p_first_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    regexp_replace(p_last_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    (select parent.locale from public.profiles parent where parent.id = p_parent_id)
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

-- ---------------------------------------------------------------------------
-- 5. The column
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles DROP COLUMN registration_completed_at;
