-- A UTM tag is one object, stored whole or not at all.
--
-- The five utm_* columns on profiles and on bookings used to be independent:
-- each NULL unless the link carried that part, so a row with all five NULL
-- said nothing about why — the visitor had not accepted marketing cookies, or
-- had and arrived with no tag. Now the five are one object:
--
--   * all five NULL: no tag was captured, because marketing cookies were not
--     accepted at the moment of capture;
--   * all five strings: a tag was captured, '' standing for a part the link
--     did not carry, so a visitor who accepted and arrived untagged is five ''.
--
-- One CHECK per table holds the five together. The per-column format CHECKs on
-- profiles admit '' beside the value rules they already had.
--
-- The backfill gives every row with any part its missing parts as '', and
-- leaves an all-NULL row as it is. Updating a parent's columns fires the
-- Klaviyo profile trigger, and that is kept on purpose: the profile's
-- sog_utm_* properties go from null to "" for those parts, which is a real
-- change to what Klaviyo is told, filed as one outbox row per affected parent
-- and one kick for the whole migration. Nothing watches bookings' columns, and
-- the unsent enrolled and waitlisted events carry the tag as it stood when they
-- were filed, so their facts get the same backfill.

-- ---------------------------------------------------------------------------
-- profiles: the format CHECKs admit '', then the backfill, then the object
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles
  DROP CONSTRAINT profiles_utm_source_format,
  DROP CONSTRAINT profiles_utm_medium_format,
  DROP CONSTRAINT profiles_utm_campaign_format,
  DROP CONSTRAINT profiles_utm_content_format,
  DROP CONSTRAINT profiles_utm_term_format;

UPDATE public.profiles
   SET utm_source   = COALESCE(utm_source,   ''),
       utm_medium   = COALESCE(utm_medium,   ''),
       utm_campaign = COALESCE(utm_campaign, ''),
       utm_content  = COALESCE(utm_content,  ''),
       utm_term     = COALESCE(utm_term,     '')
 WHERE num_nonnulls(utm_source, utm_medium, utm_campaign, utm_content, utm_term)
       BETWEEN 1 AND 4;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_utm_source_format CHECK (
    utm_source IS NULL OR utm_source = '' OR (
      btrim(utm_source) <> ''
      AND char_length(btrim(utm_source)) <= 200
      AND utm_source !~ '[[:cntrl:]]'
      AND left(btrim(utm_source), 1) <> ALL (ARRAY['=', '+', '-', '@', chr(9), chr(13)])
    )
  ),
  ADD CONSTRAINT profiles_utm_medium_format CHECK (
    utm_medium IS NULL OR utm_medium = '' OR (
      btrim(utm_medium) <> ''
      AND char_length(btrim(utm_medium)) <= 200
      AND utm_medium !~ '[[:cntrl:]]'
      AND left(btrim(utm_medium), 1) <> ALL (ARRAY['=', '+', '-', '@', chr(9), chr(13)])
    )
  ),
  ADD CONSTRAINT profiles_utm_campaign_format CHECK (
    utm_campaign IS NULL OR utm_campaign = '' OR (
      btrim(utm_campaign) <> ''
      AND char_length(btrim(utm_campaign)) <= 200
      AND utm_campaign !~ '[[:cntrl:]]'
      AND left(btrim(utm_campaign), 1) <> ALL (ARRAY['=', '+', '-', '@', chr(9), chr(13)])
    )
  ),
  ADD CONSTRAINT profiles_utm_content_format CHECK (
    utm_content IS NULL OR utm_content = '' OR (
      btrim(utm_content) <> ''
      AND char_length(btrim(utm_content)) <= 200
      AND utm_content !~ '[[:cntrl:]]'
      AND left(btrim(utm_content), 1) <> ALL (ARRAY['=', '+', '-', '@', chr(9), chr(13)])
    )
  ),
  ADD CONSTRAINT profiles_utm_term_format CHECK (
    utm_term IS NULL OR utm_term = '' OR (
      btrim(utm_term) <> ''
      AND char_length(btrim(utm_term)) <= 200
      AND utm_term !~ '[[:cntrl:]]'
      AND left(btrim(utm_term), 1) <> ALL (ARRAY['=', '+', '-', '@', chr(9), chr(13)])
    )
  ),
  ADD CONSTRAINT profiles_utm_whole_or_absent CHECK (
    num_nulls(utm_source, utm_medium, utm_campaign, utm_content, utm_term) IN (0, 5)
  );

COMMENT ON COLUMN public.profiles.utm_source IS 'Marketing provenance: the utm_source of the link this account arrived through. The five utm_* columns are one tag, whole or absent (profiles_utm_whole_or_absent): all five NULL when no tag was captured, because the visitor had not accepted marketing cookies when the account was made; all five strings when one was, '''' for a part the link did not carry — five '''' for a visitor who accepted and arrived with no tag. Written once and never updatable — there is deliberately no UPDATE grant, at any level, for any role but service_role. The one write is handle_new_user() from the signup metadata, except for an account created by an identity provider (Google), whose round trip carries no signup metadata: there it is the registration-completion route that makes it. Case is preserved, because Vercel reports UTM values case-sensitively. Labels only: it grants nothing, is never used for profiling or to decide what anyone is shown or charged, and gamer rows always hold NULL.';
COMMENT ON COLUMN public.profiles.utm_medium IS 'Marketing provenance: the utm_medium of the link this account arrived through, '''' when the link carried none. Part of the one tag utm_source describes: whole or absent, write-once, no UPDATE grant, case preserved, NULL on every gamer row.';
COMMENT ON COLUMN public.profiles.utm_campaign IS 'Marketing provenance: the utm_campaign of the link this account arrived through, '''' when the link carried none. Part of the one tag utm_source describes. This is the single "utm parameter" a partner data export reports on, and campaigns issued to or for a partner are prefixed with the partner''s slug and a hyphen (lynx-summer-a, rblx-launch) — a naming convention, not a constraint, and one that cannot be retrofitted because the value is immutable once written.';
COMMENT ON COLUMN public.profiles.utm_content IS 'Marketing provenance: the utm_content of the link this account arrived through, '''' when the link carried none. Part of the one tag utm_source describes: whole or absent, write-once, no UPDATE grant, case preserved, NULL on every gamer row.';
COMMENT ON COLUMN public.profiles.utm_term IS 'Marketing provenance: the utm_term of the link this account arrived through, '''' when the link carried none. Part of the one tag utm_source describes: whole or absent, write-once, no UPDATE grant, case preserved, NULL on every gamer row.';

-- ---------------------------------------------------------------------------
-- bookings: the backfill, then the object
-- ---------------------------------------------------------------------------

UPDATE public.bookings
   SET utm_source   = COALESCE(utm_source,   ''),
       utm_medium   = COALESCE(utm_medium,   ''),
       utm_campaign = COALESCE(utm_campaign, ''),
       utm_content  = COALESCE(utm_content,  ''),
       utm_term     = COALESCE(utm_term,     '')
 WHERE num_nonnulls(utm_source, utm_medium, utm_campaign, utm_content, utm_term)
       BETWEEN 1 AND 4;

ALTER TABLE public.bookings
  ADD CONSTRAINT chk_bookings_utm_whole_or_absent CHECK (
    num_nulls(utm_source, utm_medium, utm_campaign, utm_content, utm_term) IN (0, 5)
  );

COMMENT ON COLUMN public.bookings.utm_source IS 'The utm_source of the visit that led to this booking. The five utm_* columns are one tag, whole or absent (chk_bookings_utm_whole_or_absent): all five NULL when none was captured — the request carried no marketing cookie consent, or the booking was made by an admin or a partner — and all five strings when one was, '''' for a part the visit''s tag did not carry. Written once, by create_booking or join_waitlist, under the same server-side marketing consent gate the account''s own UTM columns are written under: the routes read the values from the request and clean them with the UTM module''s sanitiser (src/lib/utm.ts). Case preserved. Read by the Klaviyo enrolled and waitlisted events through participations.booking_id; a label that grants nothing.';
COMMENT ON COLUMN public.bookings.utm_medium IS 'The utm_medium of the visit that led to this booking, '''' when its tag carried none. Part of the one tag utm_source describes.';
COMMENT ON COLUMN public.bookings.utm_campaign IS 'The utm_campaign of the visit that led to this booking, '''' when its tag carried none. Part of the one tag utm_source describes.';
COMMENT ON COLUMN public.bookings.utm_content IS 'The utm_content of the visit that led to this booking, '''' when its tag carried none. Part of the one tag utm_source describes.';
COMMENT ON COLUMN public.bookings.utm_term IS 'The utm_term of the visit that led to this booking, '''' when its tag carried none. Part of the one tag utm_source describes.';

-- ---------------------------------------------------------------------------
-- The unsent events that carry a booking's tag
-- ---------------------------------------------------------------------------

UPDATE public.klaviyo_event_outbox o
   SET facts = o.facts || jsonb_build_object(
         'utm_source',   COALESCE(o.facts->>'utm_source',   ''),
         'utm_medium',   COALESCE(o.facts->>'utm_medium',   ''),
         'utm_campaign', COALESCE(o.facts->>'utm_campaign', ''),
         'utm_content',  COALESCE(o.facts->>'utm_content',  ''),
         'utm_term',     COALESCE(o.facts->>'utm_term',     '')
       )
 WHERE o.kind IN ('enrolled'::public.klaviyo_event_kind, 'waitlisted'::public.klaviyo_event_kind)
   AND num_nonnulls(o.facts->>'utm_source', o.facts->>'utm_medium', o.facts->>'utm_campaign',
                    o.facts->>'utm_content', o.facts->>'utm_term')
       BETWEEN 1 AND 4;

-- ---------------------------------------------------------------------------
-- handle_new_user: the signup metadata's tag, whole or absent
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
DECLARE
  profile_first_name   TEXT;
  profile_last_name    TEXT;
  provider_full_name   TEXT;
  provider_name_parts  TEXT[];
  utm_source_raw       TEXT;
  utm_medium_raw       TEXT;
  utm_campaign_raw     TEXT;
  utm_content_raw      TEXT;
  utm_term_raw         TEXT;
  utm_source_value     TEXT;
  utm_medium_value     TEXT;
  utm_campaign_value   TEXT;
  utm_content_value    TEXT;
  utm_term_value       TEXT;
  intent_kind_raw      TEXT;
  intent_id_raw        TEXT;
  intent_kind_value    TEXT;
  intent_id_value      UUID;
  registration_value   TIMESTAMPTZ;
  locale_value         TEXT;
BEGIN
  -- Every name is trimmed of whitespace of every kind first, because the
  -- profiles CHECKs refuse it at either edge. A first name of nothing but
  -- whitespace is then '' and counts as absent.
  profile_first_name := NULLIF(regexp_replace(NEW.raw_user_meta_data->>'first_name', '^[[:space:]\u00A0\u200B\uFEFF]+|[[:space:]\u00A0\u200B\uFEFF]+$', '', 'g'), '');

  IF profile_first_name IS NOT NULL THEN
    -- The sign-up sent its own name, so the last name is the one it sent too.
    profile_last_name := COALESCE(
      regexp_replace(NEW.raw_user_meta_data->>'last_name', '^[[:space:]\u00A0\u200B\uFEFF]+|[[:space:]\u00A0\u200B\uFEFF]+$', '', 'g'),
      ''
    );
  ELSE
    -- An identity provider (Google) sends one whole name instead, as
    -- `full_name` and `name`. It is split at the last whitespace, everything
    -- before it the first name and the last word the last name. A single word
    -- is a first name alone.
    provider_full_name := COALESCE(
      NULLIF(regexp_replace(NEW.raw_user_meta_data->>'full_name', '^[[:space:]\u00A0\u200B\uFEFF]+|[[:space:]\u00A0\u200B\uFEFF]+$', '', 'g'), ''),
      NULLIF(regexp_replace(NEW.raw_user_meta_data->>'name', '^[[:space:]\u00A0\u200B\uFEFF]+|[[:space:]\u00A0\u200B\uFEFF]+$', '', 'g'), '')
    );

    provider_name_parts := regexp_match(provider_full_name, '^(.*)[[:space:]\u00A0\u200B\uFEFF](.*)$');

    IF provider_name_parts IS NULL THEN
      profile_first_name := provider_full_name;
      profile_last_name  := '';
    ELSE
      profile_first_name := regexp_replace(provider_name_parts[1], '^[[:space:]\u00A0\u200B\uFEFF]+|[[:space:]\u00A0\u200B\uFEFF]+$', '', 'g');
      profile_last_name  := provider_name_parts[2];
    END IF;

    -- A provider's name is not ours to shape, and a CHECK refusing it would
    -- fail the person's sign-in. No name, or one the profiles CHECKs would
    -- refuse, gives the stand-in whole, never half of each. A part is never
    -- empty, because the whole name was trimmed before the split, so length
    -- is the only rule a part can break.
    IF profile_first_name IS NULL
       OR char_length(profile_first_name) > 32
       OR char_length(profile_last_name) > 32 THEN
      profile_first_name := 'New User';
      profile_last_name  := '';
    END IF;
  END IF;

  -- The UTM tag is one object, stored whole or not at all
  -- (profiles_utm_whole_or_absent). The signup metadata carries it as all
  -- five keys or none: none when the visitor had not accepted marketing
  -- cookies, all five when they had, a part the link did not carry sent as
  -- ''. So any part present means a tag was captured, and all five are
  -- written as strings; none present leaves all five NULL.
  --
  -- Each part is sanitised here, in the body, rather than left to the CHECKs:
  -- a malformed value must cost this family nothing at all, so it degrades to
  -- '', the tag stays whole, and the signup succeeds. Trim first, then test
  -- the trimmed value, and store the trimmed value, so what the CHECK sees is
  -- what was tested. An absent key arrives NULL, `btrim(NULL)` is NULL, and
  -- every comparison is then NULL, so its CASE falls through to ''.
  utm_source_raw   := NEW.raw_user_meta_data->>'utm_source';
  utm_medium_raw   := NEW.raw_user_meta_data->>'utm_medium';
  utm_campaign_raw := NEW.raw_user_meta_data->>'utm_campaign';
  utm_content_raw  := NEW.raw_user_meta_data->>'utm_content';
  utm_term_raw     := NEW.raw_user_meta_data->>'utm_term';

  IF num_nonnulls(utm_source_raw, utm_medium_raw, utm_campaign_raw,
                  utm_content_raw, utm_term_raw) > 0 THEN
    utm_source_value := CASE
      WHEN btrim(utm_source_raw) <> ''
       AND char_length(btrim(utm_source_raw)) <= 200
       AND utm_source_raw !~ '[[:cntrl:]]'
       AND left(btrim(utm_source_raw), 1) NOT IN ('=', '+', '-', '@', chr(9), chr(13))
        THEN btrim(utm_source_raw)
      ELSE ''
    END;

    utm_medium_value := CASE
      WHEN btrim(utm_medium_raw) <> ''
       AND char_length(btrim(utm_medium_raw)) <= 200
       AND utm_medium_raw !~ '[[:cntrl:]]'
       AND left(btrim(utm_medium_raw), 1) NOT IN ('=', '+', '-', '@', chr(9), chr(13))
        THEN btrim(utm_medium_raw)
      ELSE ''
    END;

    utm_campaign_value := CASE
      WHEN btrim(utm_campaign_raw) <> ''
       AND char_length(btrim(utm_campaign_raw)) <= 200
       AND utm_campaign_raw !~ '[[:cntrl:]]'
       AND left(btrim(utm_campaign_raw), 1) NOT IN ('=', '+', '-', '@', chr(9), chr(13))
        THEN btrim(utm_campaign_raw)
      ELSE ''
    END;

    utm_content_value := CASE
      WHEN btrim(utm_content_raw) <> ''
       AND char_length(btrim(utm_content_raw)) <= 200
       AND utm_content_raw !~ '[[:cntrl:]]'
       AND left(btrim(utm_content_raw), 1) NOT IN ('=', '+', '-', '@', chr(9), chr(13))
        THEN btrim(utm_content_raw)
      ELSE ''
    END;

    utm_term_value := CASE
      WHEN btrim(utm_term_raw) <> ''
       AND char_length(btrim(utm_term_raw)) <= 200
       AND utm_term_raw !~ '[[:cntrl:]]'
       AND left(btrim(utm_term_raw), 1) NOT IN ('=', '+', '-', '@', chr(9), chr(13))
        THEN btrim(utm_term_raw)
      ELSE ''
    END;
  END IF;

  -- The signup intent: a kind we do not know, or an id that is not a uuid,
  -- degrades the pair to NULL rather than failing the signup, and the pair is
  -- kept whole or not at all. Only the shape is checked here — the register
  -- route decided the meaning from the row before it sent it.
  intent_kind_raw := NEW.raw_user_meta_data->>'signup_intent_kind';
  intent_id_raw   := NEW.raw_user_meta_data->>'signup_intent_id';

  IF intent_kind_raw IN ('product', 'municipality_club', 'landing_page')
     AND intent_id_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    intent_kind_value := intent_kind_raw;
    intent_id_value   := intent_id_raw::uuid;
  END IF;

  -- A password account arrives whole: every route that creates one supplies
  -- the name, the terms acceptance and the consents in the same request, so it
  -- is registered the moment it exists. Any other provider (Google) arrives
  -- with none of that, and stays unregistered until a completion route has it.
  -- The provider is read from app metadata, which only the auth server writes;
  -- user metadata is the caller's and could claim anything.
  registration_value := CASE
    WHEN NEW.raw_app_meta_data->>'provider' = 'email' THEN now()
    ELSE NULL
  END;

  -- The locale, split on the same test. Every route and script that creates a
  -- password account knows the language it is creating it in, so one that
  -- arrives without a well-formed locale is a caller's bug: the account is
  -- refused, unlike a malformed utm value above, because a guess stored here
  -- would be the language the person is then mailed and shown the site in.
  -- The value is checked exactly as sent, untrimmed: every caller sends an
  -- exact code, so padding is as much a caller's bug as any other shape.
  -- An identity provider (Google) carries no locale of ours, so the account
  -- takes 'en' as a placeholder while it is unregistered; the completion
  -- route writes the reader's locale over it.
  IF NEW.raw_app_meta_data->>'provider' = 'email' THEN
    locale_value := NEW.raw_user_meta_data->>'locale';

    IF locale_value IS NULL OR locale_value !~ '^[a-z]{2,3}(-[a-z]{2})?$' THEN
      RAISE EXCEPTION 'handle_new_user: a password account needs its UI locale, got %; pass locale in user_metadata',
        COALESCE(quote_literal(NEW.raw_user_meta_data->>'locale'), 'none')
        USING ERRCODE = '22023';
    END IF;
  ELSE
    locale_value := 'en';
  END IF;

  INSERT INTO public.profiles (
    id, email, role, first_name, last_name,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    signup_intent_kind, signup_intent_id,
    registration_completed_at, locale
  )
  VALUES (
    NEW.id, NEW.email, 'customer', profile_first_name, profile_last_name,
    utm_source_value, utm_medium_value, utm_campaign_value,
    utm_content_value, utm_term_value,
    intent_kind_value, intent_id_value,
    registration_value, locale_value
  );

  INSERT INTO public.customer_profiles (user_id) VALUES (NEW.id);

  RETURN NEW;
END;
$_$;
