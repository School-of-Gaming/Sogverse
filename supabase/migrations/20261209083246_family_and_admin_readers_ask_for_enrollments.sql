-- The family-side, admin and Klaviyo readers ask for enrollments, seats and
-- waitlist entries.
--
-- WHAT THIS CHANGES
--
--  1. The Klaviyo trigger path: a product's and a location's parents are every
--     customer of a seat on it, live or ended, and of a waitlist entry on it;
--     an attendance mark's parent is the customer of the seat that put the
--     participant on the session's register (group_placements_during).
--  2. get_klaviyo_parent_snapshots describes the seats held now
--     (is_live_seat) as `seats`, the places in line as `waitlist_entries`, and
--     each open subscription by its `seat_id`.
--  3. The family product page is keyed by enrollment: get_my_family_product_feed
--     takes p_enrollment_id and shows the group of the enrollment's latest
--     placement. resolve_my_enrollment turns a seat id in an old link into its
--     enrollment.
--  4. My SOG's per-card reads are per enrollment:
--     get_my_enrollment_subscription_states replaces
--     get_my_participation_subscription_states, and get_my_planned_sessions
--     answers per enrollment from its live seat's live placement. The cards
--     themselves are a plain read of the family's enrollments under their
--     policies.
--  5. The waitlist positions are of waitlist entries.
--  6. unplaced_seats_now: the live seats of a product placed in no group — the
--     unassigned inbox — asked by the groups panel and the admin dashboard.
--  7. get_product_groups_with_details: groups with their members now, the
--     inbox and the waitlist, each member and inbox item a seat and each
--     waitlist item an entry.
--  8. get_admin_dashboard counts live seats, the inbox and live offers.
--  9. Comments that still named participations or the writers they replaced.

-- ---------------------------------------------------------------------------
-- 1. The Klaviyo trigger path
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enqueue_klaviyo_parents_of_product(p_product_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.enqueue_klaviyo_profiles(ARRAY(
    SELECT s.customer_id
      FROM public.seats s
     WHERE s.product_id = p_product_id
    UNION
    SELECT w.customer_id
      FROM public.waitlist_entries w
     WHERE w.product_id = p_product_id
  ));
$$;

COMMENT ON FUNCTION public.enqueue_klaviyo_parents_of_product(p_product_id uuid) IS 'Files in the Klaviyo profile outbox every parent paying for a seat on a product — live or ended — or holding a waitlist entry on it, because a parent''s Klaviyo profile lists their products by name, topic, type and dates. A fan-out over one product''s seats and waitlist entries. Granted to nobody.';

REVOKE ALL ON FUNCTION public.enqueue_klaviyo_parents_of_product(p_product_id uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.enqueue_klaviyo_profiles(ARRAY(
    SELECT p.id
      FROM public.profiles p
     WHERE p.home_location_id = p_location_id
    UNION
    SELECT s.customer_id
      FROM public.products pr
      JOIN public.seats s ON s.product_id = pr.id
     WHERE pr.location_id = p_location_id
    UNION
    SELECT w.customer_id
      FROM public.products pr
      JOIN public.waitlist_entries w ON w.product_id = pr.id
     WHERE pr.location_id = p_location_id
  ));
$$;

COMMENT ON FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) IS 'Files in the Klaviyo profile outbox every parent whose home location this is, because a parent''s Klaviyo profile carries their home location''s name and country, and every parent paying for a seat — live or ended — or holding a waitlist entry on a product at this location, because a product document carries its location''s name. A fan-out over one location''s parents, seats and waitlist entries. Granted to nobody.';

REVOKE ALL ON FUNCTION public.enqueue_klaviyo_parents_of_location(p_location_id uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.klaviyo_attendance_marked() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_group_id     uuid;
  v_session_date date;
  v_starts_at    timestamp with time zone;
  v_product_id   uuid;
  v_customer_id  uuid;
BEGIN
  SELECT gs.group_id, gs.session_date, gs.starts_at, g.product_id
    INTO v_group_id, v_session_date, v_starts_at, v_product_id
    FROM public.group_sessions gs
    JOIN public.product_groups g ON g.id = gs.group_id
   WHERE gs.id = NEW.session_id;

  -- The parent is the customer of the seat that put the participant on the
  -- session's register, whether or not it has moved or ended since; the
  -- latest-started when they held two over one session. With none there is
  -- nobody to tell.
  SELECT s.customer_id
    INTO v_customer_id
    FROM public.group_placements_during(
           v_group_id,
           public.group_session_starts_at(v_group_id, v_session_date),
           public.group_session_ends_at(v_group_id, v_session_date)
         ) r
    JOIN public.seats s ON s.id = r.seat_id
   WHERE r.participant_id = NEW.participant_id
   ORDER BY s.started_at DESC, s.id
   LIMIT 1;

  IF v_customer_id IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM public.enqueue_klaviyo_event(
    'session'::public.klaviyo_event_kind,
    NEW.id, v_customer_id, v_product_id,
    NEW.recorded_at,
    public.klaviyo_seat_holder_facts(NEW.participant_id, v_customer_id)
      || jsonb_build_object(
           'attended',          NEW.status = 'present',
           'session_date',      v_session_date,
           'session_starts_at', v_starts_at
         ),
    'session:' || NEW.session_id::text || ':' || NEW.participant_id::text || ':' || NEW.status
  );

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_attendance_marked() IS 'Trigger on session_attendance, after an insert or a change of status: files a session event for the parent of the seat that put the participant on the session''s register (group_placements_during over group_session_starts_at and group_session_ends_at; the latest-started of two; none, nothing filed), under the unique id `session:<session id>:<participant id>:<status>`, occurring at the mark''s recorded_at, with attended, the session''s session_date and session_starts_at, and klaviyo_seat_holder_facts. A deleted mark files nothing. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_attendance_marked() FROM PUBLIC;

-- The event filer's own body names where a seat's parent comes from.
CREATE OR REPLACE FUNCTION public.enqueue_klaviyo_event(p_kind public.klaviyo_event_kind, p_source_id uuid, p_customer_id uuid, p_product_id uuid, p_occurred_at timestamp with time zone, p_facts jsonb DEFAULT '{}'::jsonb, p_unique_id text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Only a parent's events: a seat a gamer holds is its parent's
  -- (seats.customer_id, waitlist_entries.customer_id), and every other source
  -- names the parent directly.
  IF NOT EXISTS (
       SELECT 1
         FROM public.profiles p
        WHERE p.id = p_customer_id
          AND p.role = 'customer'::public.user_role
     ) THEN
    RETURN;
  END IF;

  INSERT INTO public.klaviyo_event_outbox (
    kind, source_id, customer_id, product_id, occurred_at, facts, unique_id
  )
  VALUES (
    p_kind, p_source_id, p_customer_id, p_product_id, p_occurred_at,
    COALESCE(p_facts, '{}'::jsonb),
    COALESCE(p_unique_id, p_kind::text || ':' || p_source_id::text)
  )
  ON CONFLICT (unique_id) DO NOTHING;

  IF FOUND THEN
    PERFORM public.kick_klaviyo_sync_once();
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_klaviyo_event(p_kind public.klaviyo_event_kind, p_source_id uuid, p_customer_id uuid, p_product_id uuid, p_occurred_at timestamp with time zone, p_facts jsonb, p_unique_id text) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- 2. What Klaviyo is told about a parent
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
           -- The seats the parent pays for that are live now. An ended seat is
           -- history, which the lists and the events keep.
           'seats', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',            s.id,
                        'enrollment_id', s.enrollment_id,
                        'product',       public.klaviyo_product_document(s.product_id)
                      )
                      ORDER BY s.started_at, s.id
                    )
               FROM public.seats s
              WHERE s.customer_id = p.id
                AND public.is_live_seat(s.started_at, s.ended_at)
           ), '[]'::jsonb),
           'waitlist_entries', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',      w.id,
                        'product', public.klaviyo_product_document(w.product_id)
                      )
                      ORDER BY w.waitlisted_at, w.id
                    )
               FROM public.waitlist_entries w
              WHERE w.customer_id = p.id
           ), '[]'::jsonb),
           'subscriptions', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'seat_id',            fs.seat_id,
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

COMMENT ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) IS 'The single definition of what Klaviyo is told about a parent: one row per named id that is a parent (role customer), and none for any other — a parent deleted, an account promoted to gedu, or one that was never a parent — which tells the sync to delete that Klaviyo profile, or never create it. `profile`: id, email, names, phone, locale, spoken_languages, currency, created_at, email_verified_at and home_location ({id, name, country_code}, null when unset; the canonical name only). `attribution`: the five utm_* values, signup_intent_kind and signup_intent_id, and registration_marketing_consent — all write-once. `gamers`: every linked gamer as {birth_year, gender, minecraft, roblox}, the last two whether a username is linked — no name and no birth month. `seats`: every seat the parent pays for that is live now (is_live_seat) as {id, enrollment_id, product}, product being klaviyo_product_document; an ended seat is left out. `waitlist_entries`: every place in line the parent holds as {id, product}, in line order. `subscriptions`: every subscription that has not ended with its seat as {seat_id, current_period_end}. `payments`: {first_at, last_at, lifetime_cents}, lifetime_cents an object of summed amount_cents per currency, refunded duplicates (reservation_duplicate) left out of all three. Gamer facts and the parent''s phone are in it, so it is for the service role alone.';

REVOKE ALL ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The family product page, by enrollment
-- ---------------------------------------------------------------------------

DROP FUNCTION public.get_my_family_product_feed(uuid);

CREATE FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_participant_id uuid;
  v_group_id       uuid;
  v_seat_id        uuid;
  v_product_id     uuid;
  v_participant    jsonb;
  v_product        jsonb;
  v_group          jsonb;
  v_site           jsonb;
  v_gedus          jsonb;
  v_sessions       jsonb;
  v_creations      jsonb;
  v_cancellations  jsonb;
  v_paid_through   date;
  v_start_date     date;
  v_horizon        date;
  v_access_end     timestamptz;
  v_planned        jsonb;
BEGIN
  -- No caller, no answer. This function is scoped entirely to auth.uid(); with
  -- no uid there is nobody for it to be scoped TO, so there is no correct
  -- document to return and the only safe reply is a refusal. Checked FIRST and
  -- on its own, rather than folded into the predicate below, where a NULL uid
  -- would disappear into a larger boolean expression instead of refusing.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT e.participant_id, e.product_id
    INTO v_participant_id, v_product_id
    FROM public.enrollments e
   WHERE e.id = p_enrollment_id;

  -- An enrollment that does not exist and one belonging to another family
  -- answer IDENTICALLY, on purpose. Distinguishing them would turn this
  -- function into an oracle for "is this a real enrollment id", which is a
  -- question no caller has a right to ask about a row that is not theirs.
  --
  -- The first arm is also what admits a PARENT'S OWN ENROLLMENT with no
  -- change: the participant is the caller, so it matches directly and the
  -- parent-link fallback is never reached.
  --
  -- `IS NOT DISTINCT FROM`, not `=`: the equality form is only safe here
  -- because of the guard above, and a predicate whose correctness depends on a
  -- check twenty lines away is one edit away from being wrong again. This form
  -- is false — never NULL — for every input, so the IF cannot be skipped.
  IF v_participant_id IS NULL
     OR NOT (v_participant_id IS NOT DISTINCT FROM v_uid
             OR public.is_parent_of(v_participant_id))
  THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- The page is about the group of the enrollment's latest placement, whichever
  -- of its seats that placement belongs to: a member moved between groups
  -- reads the group they are in, and a gamer who left and rejoined reads the
  -- group of their latest seat. Its end, when it has one, is where the page
  -- stops (below).
  SELECT pl.group_id, pl.seat_id, pl.ended_at
    INTO v_group_id, v_seat_id, v_access_end
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE s.enrollment_id = p_enrollment_id
   ORDER BY pl.started_at DESC, pl.id DESC
   LIMIT 1;

  -- An enrollment never placed in a group (bought, awaiting a group) has no
  -- feed and no page: the sessions, the gedus and the group note all hang off
  -- the group. A DIFFERENT error from the refusal above, and deliberately so —
  -- the caller owns this enrollment, so there is nothing to conceal from them,
  -- and the client renders both as not-found anyway. `no_data_found` is P0002,
  -- which PostgREST maps to a 404; the refusals above are 42501, which it maps
  -- to a 403.
  IF v_group_id IS NULL THEN
    RAISE EXCEPTION 'Enrollment % has never been placed in a group', p_enrollment_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A page whose placement has ended keeps its group as far as the placement
  -- went: up to the instant it ended, and no further (owner ruling,
  -- 2026-11-03: reports up to the day they left). A seat that ends ends its
  -- placement at the same instant, so an enrollment with no live seat stops
  -- where its last placed seat ended. Not raised to a subscription's
  -- paid-through date: a seat Stripe cancels ends at its period end anyway, and
  -- an admin's removal is immediate, so its page must not go on listing
  -- sessions the child no longer attends. NULL while the placement is open,
  -- which leaves every list below as it was.

  -- Whoever holds the seat. The page is participant-scoped and reachable by
  -- URL, so it cannot get the name from a dashboard card it was not opened
  -- from. This is the caller's own child, or the caller themselves — the
  -- ownership check above is what makes that true.
  SELECT jsonb_build_object(
    'id',         pr.id,
    'first_name', pr.first_name
  )
  INTO v_participant
  FROM public.profiles pr WHERE pr.id = v_participant_id;

  -- The product shell. Names live in product_translations, not on `products`,
  -- so the translations array IS the name. `material_url` lives on
  -- product_staff_details and this query does not join it. The requirement flag
  -- is not selected either, and its absence here is the enforcement: it
  -- is staff-facing, and a family sees nothing different on a flagged product.
  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ) ORDER BY pt.locale)
        FROM public.product_translations pt WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  WHERE p.id = v_product_id;

  -- The group's family-facing half. `gedu_note` is not selected, and its
  -- absence here is the enforcement — not a filter somewhere downstream. The id
  -- travels because the voice-room href and the feed's entry keys are built
  -- from it.
  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'public_note', g.public_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = v_group_id;

  -- The venue, in-person and hybrid products — same test as the gedu feed, and for
  -- the same reason: an online municipality club carries a location_id (a
  -- municipality, by CHECK), so "has a location" would put an address on a club
  -- with no building. site_staff_details is not joined at all.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd ON sd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- Who teaches this group now — current periods only — by first name.
  -- Nothing else about them: not the surname, not the email, not the
  -- verification state. A family is being told who they are with, which is a
  -- first name's worth of information.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name
      ) AS entry
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = v_group_id
         AND ga.ended_at IS NULL
    ) AS gedu_rows;

  -- THIS participant's creations in THIS group, and nobody else's. A
  -- flat array on the document rather than a map keyed by participant, so
  -- another child's work has nowhere to live here BY TYPE — the same move
  -- `attendance` makes below, where the gedu feed carries a map and this
  -- document carries one answer. Empty array when there is no row, so the card
  -- renders on "is this empty" and never on "is this null".
  SELECT COALESCE(
           (SELECT c.creations
              FROM public.gamer_group_creations c
             WHERE c.group_id       = v_group_id
               AND c.participant_id = v_participant_id),
           '[]'::jsonb
         )
    INTO v_creations;

  -- The group's whole stored history, newest first — including sessions that
  -- predate this participant's enrolment, and including rows the schedule no
  -- longer projects. There is deliberately no window here: what is stored is
  -- what travels.
  --
  -- `report` and nothing else of the two note fields. `attendance` is ONE
  -- answer — this participant's — rather than the gedu feed's map over the
  -- roster, which is what makes another child's mark structurally unreachable
  -- rather than merely unrendered. NULL means unmarked, which is a third state
  -- and not the same claim as 'absent'.
  --
  -- The two `updated_by*` keys ride on every session, and the name travels per
  -- session rather than being resolved against `gedus` above because the sets
  -- genuinely differ: the gedu who wrote up September may not teach the group in
  -- November, and resolving against the current list would leave the oldest
  -- reports unsigned. It is the last editor of the SESSION, not the report's
  -- author — an attendance mark moves it — which is a limitation this document
  -- states rather than hides.
  --
  -- `images` has the same shape as the gedu and admin documents' —
  -- {id, width, height}, ordered by (created_at, id) — because one shared
  -- gallery component renders them all. The uploader does not travel: it is
  -- safeguarding audit, and a family surface is the last place for it.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',           s.id,
        'session_date', s.session_date,
        'starts_at',    s.starts_at,
        'ends_at',      s.ends_at,
        'report',       s.report,
        'updated_by',   s.updated_by,
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        'attendance', (
          SELECT a.status
            FROM public.session_attendance a
           WHERE a.session_id = s.id
             AND a.participant_id   = v_participant_id
        )
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = v_group_id
         -- Cancellation: a record kept under a cancellation does not travel. A
         -- family is told the session is off, and a report on it would say
         -- otherwise; a restore brings the row back here as it was.
         AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
         -- An ended placement: nothing that started after it ended.
         AND (v_access_end IS NULL OR s.starts_at < v_access_end)
    ) AS session_rows;

  -- Cancellation: the group's cancelled sessions in effect, newest first, as a
  -- date and NOTHING ELSE. The reason and who cancelled are admin-only; a
  -- family is told the session is off, not why. One kept over a record the
  -- schedule no longer projects travels too, and the record beside it does
  -- not (above): the family has no instants to draw it at, so the date
  -- simply stops being shown rather than showing the report. One on a holiday
  -- is not listed: that date carries its break and nothing else, and the
  -- cancellation is listed again if the break goes.
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('session_date', sc.session_date)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = v_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date)
     AND (v_access_end IS NULL
          OR sc.session_date <= (v_access_end AT TIME ZONE (
               SELECT p.timezone FROM public.products p WHERE p.id = v_product_id
             ))::date);

  -- The product-local date a cancelled membership is paid through: the
  -- `canceling` subscription's current_period_end on the seat the page's
  -- placement belongs to, the instant the family's access ends, which the page
  -- also reads (as its access-until) to clamp the list. NULL on anything else,
  -- which leaves the horizon as it is.
  SELECT (fs.current_period_end AT TIME ZONE p.timezone)::date
    INTO v_paid_through
    FROM public.family_subscriptions fs
    JOIN public.products p ON p.id = v_product_id
   WHERE fs.seat_id = v_seat_id
     AND fs.status = 'canceling';

  -- An ended placement's access stops at the product-local date it ended.
  IF v_access_end IS NOT NULL THEN
    SELECT (v_access_end AT TIME ZONE p.timezone)::date
      INTO v_paid_through
      FROM public.products p WHERE p.id = v_product_id;
  END IF;

  -- The plan's span, which the holiday breaks share: the product's start to
  -- its horizon for THIS group, raised to the paid-through date.
  SELECT p.start_date INTO v_start_date
    FROM public.products p WHERE p.id = v_product_id;
  v_horizon := public.session_plan_horizon(v_product_id, v_group_id, v_paid_through);
  -- For an ended placement the paid-through date is a ceiling as well as a
  -- floor: the plan stops where the access did.
  IF v_access_end IS NOT NULL THEN
    v_horizon := LEAST(v_horizon, v_paid_through);
  END IF;

  v_planned := public.planned_sessions_document(v_product_id, v_horizon);
  -- The horizon is a date, and an ended placement ended at an instant: a
  -- session later on the day it ended is not the family's to join. The plan
  -- keeps only what started before that instant, in its own order.
  IF v_access_end IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(planned.entry ORDER BY planned.ord), '[]'::jsonb)
      INTO v_planned
      FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord)
     WHERE (planned.entry->>'starts_at')::timestamptz < v_access_end;
  END IF;

  RETURN jsonb_build_object(
    'participant', v_participant,
    'product',     v_product,
    'group',       v_group,
    'site',        v_site,
    'gedus',       v_gedus,
    'creations',   v_creations,
    'sessions',    v_sessions,
    'cancellations', v_cancellations,
    -- The plan from the product's start to its horizon for THIS group — the
    -- eighth session that has not ended and that the group has not cancelled,
    -- on an open-ended product — raised to the paid-through date, so a cancelled membership's
    -- plan reaches the last session the family may still attend. Plain plan
    -- rows; the cancellations above are laid over them by date. An ended
    -- placement's plan stops at the instant it ended.
    'planned_sessions', v_planned,
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above.
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon)
  );
END;
$$;

COMMENT ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) IS 'One round trip for a family club/camp/event page, scoped to ONE enrollment — one participant on one product, across every seat they have held on it: the product shell, the group name and its family-facing note, the venue on in-person and hybrid products, the first names of the gedus teaching the group now (current assignment periods only), the group''s full stored session history with reports and PHOTOS, the participant''s own attendance marks, and that participant''s own creations. The group is the one of the enrollment''s latest placement, of whichever seat; a gamer who left and rejoined reads one page, carrying their marks from every seat, since a mark belongs to the participant. Each session carries updated_by and the last editor''s first name — last editor of the SESSION, not author of the report: an attendance mark or a staff-note edit moves it. The name travels per session because a past session''s editor may no longer teach the group. Each session also carries `images`: {id, width, height} per photo, ordered by (created_at, id), the same shape the gedu and admin documents carry because one shared gallery renders all three, and never the uploader, which is safeguarding audit. `creations` is a TOP-LEVEL array of {title, url} — this participant''s own, in this group, and structurally incapable of holding anybody else''s because it is not a map keyed by participant. It is the one staff-authored family-facing field that carries links, an owner-approved exception to the link-free rule session reports follow, and the render side parses each URL and degrades to the title as plain text when it is not http(s). Empty array when there is nothing, so the card renders on emptiness and never on null. `planned_sessions` is the product''s plan from start_date to session_plan_horizon for this group (planned_sessions_document), raised to the product-local date a `canceling` subscription''s current_period_end falls on — on the seat of the latest placement; the paid-through instant the page clamps the list at — as plain {session_date, starts_at, ends_at} rows; the cancellations stay their own list, and leave out any on a holiday date. `holiday_breaks` is holiday_breaks_document over the same span: each break of a calendar the product follows, with its name in every locale and the plan rows it withdrew. When the latest placement has ENDED — its seat ended, so the enrollment holds no live seat, or the seat left the group — the page stops there: its stored sessions stop at those starting before the placement''s ended_at — never raised to a subscription''s current_period_end — its cancellations stop at that instant''s product-local date, and its plan at the instant itself — a session later on the day it ended is not listed. Self-scoping — the caller must be the enrollment''s participant (a child, or a parent holding a seat of their own) or a parent linked to them; an enrollment never placed in a group has no page and answers P0002; an id that is no enrollment and an enrollment belonging to another family are refused identically (42501), so it cannot be used as an oracle for enrollment ids. An old link''s seat id is turned into its enrollment by resolve_my_enrollment first. Carries no gedu note of any scope, no roster, no other participant''s marks or creations, no parent email, no material link, no requires_gamer_creations flag and no owed/completeness state.';

REVOKE ALL ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) TO service_role;

CREATE FUNCTION public.resolve_my_enrollment(p_id uuid) RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_enrollment_id  uuid;
  v_participant_id uuid;
BEGIN
  -- No caller, nobody to scope the answer to: refused, as the page read is.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- An enrollment id names itself; a seat id — what a link minted before pages
  -- were per enrollment carries — names the enrollment it is a period of. The
  -- two id spaces never meet: both are random uuids.
  SELECT e.id, e.participant_id
    INTO v_enrollment_id, v_participant_id
    FROM public.enrollments e
   WHERE e.id = p_id;

  IF v_enrollment_id IS NULL THEN
    SELECT s.enrollment_id, s.participant_id
      INTO v_enrollment_id, v_participant_id
      FROM public.seats s
     WHERE s.id = p_id;
  END IF;

  -- The family page's ownership rule: the participant, or a parent linked to
  -- them. An id that is neither and one belonging to another
  -- family are refused identically, so this is no oracle for ids.
  IF v_participant_id IS NULL
     OR NOT (v_participant_id IS NOT DISTINCT FROM v_uid
             OR public.is_parent_of(v_participant_id))
  THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN v_enrollment_id;
END;
$$;

COMMENT ON FUNCTION public.resolve_my_enrollment(p_id uuid) IS 'The enrollment an id in a family page''s URL means: an enrollment id names itself, and a seat id — what links minted before the page was per enrollment carry, emailed ones included — names the enrollment it is a period of, so the route can redirect an old link to the page. Self-scoping on get_my_family_product_feed''s own rule: the caller must be the enrollment''s participant or a parent linked to them; an unknown id and another family''s are refused identically (42501). Says nothing about whether the enrollment has a page: the page read answers that.';

REVOKE ALL ON FUNCTION public.resolve_my_enrollment(p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.resolve_my_enrollment(p_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.resolve_my_enrollment(p_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. My SOG's per-card reads, per enrollment
-- ---------------------------------------------------------------------------

DROP FUNCTION public.get_my_participation_subscription_states();

CREATE FUNCTION public.get_my_enrollment_subscription_states() RETURNS TABLE(enrollment_id uuid, seat_id uuid, status text, current_period_end timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id, s.id, fs.status, fs.current_period_end
    FROM public.family_subscriptions fs
    JOIN public.seats s ON s.id = fs.seat_id
   WHERE fs.status IN ('past_due', 'canceling')
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         );
$$;

COMMENT ON FUNCTION public.get_my_enrollment_subscription_states() IS 'The billing-state signals on My SOG''s cards: for every seat live now (is_live_seat) that the caller pays for or holds, its subscription when it is past_due or canceling, as {enrollment_id, seat_id, status, current_period_end} — the card is the enrollment''s, and the badge belongs to its live seat''s subscription. No money. SECURITY DEFINER because a gamer has no policy on family_subscriptions, narrowed to the caller''s own seats; takes no argument, so the set is defined by auth.uid() alone.';

REVOKE ALL ON FUNCTION public.get_my_enrollment_subscription_states() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO service_role;

DROP FUNCTION public.get_my_planned_sessions();

CREATE FUNCTION public.get_my_planned_sessions() RETURNS TABLE(enrollment_id uuid, session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, cancelled boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id,
         planned.session_date,
         planned.starts_at,
         planned.ends_at,
         -- An unplaced seat has no group, so nothing is cancelled for it.
         COALESCE(pl.group_id = ANY (planned.cancelled_group_ids), false) AS cancelled
    FROM public.seats s
    JOIN public.products pr ON pr.id = s.product_id
         -- The live seat's group now: its open placement, if it has one.
    LEFT JOIN public.seat_placements pl
      ON pl.seat_id = s.id
     AND pl.ended_at IS NULL
         -- The product-local today, and the product-local date the seat became
         -- the family's in its group: the live placement's start, or the
         -- seat's own on an unplaced seat. A placement never starts before its
         -- seat, so GREATEST is the placement's start whenever there is one.
         -- It is the moment the prep window counts its sessions from.
   CROSS JOIN LATERAL (
         SELECT (now() AT TIME ZONE pr.timezone)::date AS today,
                (GREATEST(s.started_at, pl.started_at)
                   AT TIME ZONE pr.timezone)::date    AS seat_day
         ) AS local
         -- A cancelled membership's paid-through date: the product-local date
         -- of the `canceling` subscription's current_period_end, the instant
         -- the family's access ends. NULL on anything else.
    LEFT JOIN public.family_subscriptions fs
      ON fs.seat_id = s.id
     AND fs.status = 'canceling'
   CROSS JOIN LATERAL public.planned_group_sessions(
         pr.id,
         -- From the day before the earlier of today and the seat's day: the
         -- day before so a session still running past midnight is in, and back
         -- to the seat's day so the prep window's sessions are in however long
         -- ago the seat was placed.
         LEAST(local.today, local.seat_day) - 1,
         -- To the plan's horizon for this group, raised to the paid-through
         -- date so a winding-down membership's last covered session is in.
         public.session_plan_horizon(
           pr.id,
           pl.group_id,
           (fs.current_period_end AT TIME ZONE pr.timezone)::date
         )
       ) AS planned
   WHERE public.is_live_seat(s.started_at, s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         )
   ORDER BY s.enrollment_id, planned.session_date, planned.starts_at;
$$;

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat live now (is_live_seat) — as the buyer or as the one in the seat — placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the live seat''s group has cancelled that date and false on an unplaced seat. An enrollment holds at most one live seat, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled. The span runs from the day before the earlier of the product-local today and the product-local date of the live placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s current_period_end falls on. That span holds the three things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; and the prep window, the second session starting after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a seat''s moment is never after now. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';

REVOKE ALL ON FUNCTION public.get_my_planned_sessions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Waitlist positions, of waitlist entries
-- ---------------------------------------------------------------------------

DROP FUNCTION public.get_my_waitlist_positions();

CREATE FUNCTION public.get_my_waitlist_positions() RETURNS TABLE(waitlist_entry_id uuid, waitlist_position integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT mine.id,
         -- Count the entries ordered at-or-before this one by (waitlisted_at,
         -- id): the line's one order, recomputed live, so it shrinks as people
         -- ahead of them leave. waitlisted_at is NOT NULL, so neither
         -- comparison can go three-valued and swallow a peer.
         (SELECT COUNT(*)::integer
            FROM public.waitlist_entries peer
           WHERE peer.product_id = mine.product_id
             AND (peer.waitlisted_at < mine.waitlisted_at
                  OR (peer.waitlisted_at = mine.waitlisted_at
                      AND peer.id <= mine.id)))
    FROM public.waitlist_entries mine
   WHERE mine.customer_id    = (SELECT auth.uid())
      OR mine.participant_id = (SELECT auth.uid());
$$;

COMMENT ON FUNCTION public.get_my_waitlist_positions() IS 'Every place in line the caller is party to (the purchasing parent or the one waiting), in one snapshot, as {waitlist_entry_id, waitlist_position}. SECURITY DEFINER to count past the caller''s RLS; returns only their own entry ids and an integer each.';

REVOKE ALL ON FUNCTION public.get_my_waitlist_positions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_waitlist_positions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_waitlist_positions() TO service_role;

DROP FUNCTION public.get_waitlist_position(uuid);

CREATE FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_product_id     uuid;
  v_participant_id uuid;
  v_customer_id    uuid;
  v_waitlisted_at  timestamptz;
  v_position       integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT w.product_id, w.participant_id, w.customer_id, w.waitlisted_at
    INTO v_product_id, v_participant_id, v_customer_id, v_waitlisted_at
    FROM public.waitlist_entries w
   WHERE w.id = p_waitlist_entry_id;

  -- An unknown entry, or one the caller is not party to (the purchasing parent
  -- or the one waiting): no position. NULL rather than a refusal, so the
  -- answer does not say whether the id exists.
  IF NOT FOUND
     OR (v_uid <> v_customer_id AND v_uid <> v_participant_id) THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*)::integer INTO v_position
    FROM public.waitlist_entries w
   WHERE w.product_id = v_product_id
     AND (w.waitlisted_at < v_waitlisted_at
          OR (w.waitlisted_at = v_waitlisted_at AND w.id <= p_waitlist_entry_id));

  RETURN v_position;
END;
$$;

COMMENT ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) IS 'The caller''s place in line on one waitlist entry: the count of the product''s entries ordered at-or-before it by (waitlisted_at, id). Owner-authorized — the purchasing parent or the one waiting — and NULL for an entry that does not exist or is not the caller''s, so it says nothing about ids that are not theirs. SECURITY DEFINER to count past the caller''s RLS; returns only the integer.';

REVOKE ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. The unassigned inbox
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.unplaced_seats_now(p_product_id uuid) RETURNS TABLE(seat_id uuid, participant_id uuid, customer_id uuid, seat_started_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id, s.participant_id, s.customer_id, s.started_at
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND NOT EXISTS (
           SELECT 1
             FROM public.seat_placements pl
            WHERE pl.seat_id = s.id
              AND pl.ended_at IS NULL
         );
$$;

COMMENT ON FUNCTION public.unplaced_seats_now(p_product_id uuid) IS 'Internal: a product''s unassigned inbox — the seats on it live now (is_live_seat) with no open placement in any of its groups — each with its participant, the customer who pays for it and when the seat started. The counterpart of group_members_now, and the one rule the groups panel and the admin dashboard ask. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.unplaced_seats_now(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.unplaced_seats_now(p_product_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. The groups panel
-- ---------------------------------------------------------------------------

-- Who a chip on the panel is about, the same for a member, an inbox seat and
-- a waitlist entry.
CREATE FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object(
           'participant_id',                 gmp.id,
           'participant_first_name',         gmp.first_name,
           'participant_birth_year',         gprof.birth_year,
           'participant_birth_month',        gprof.birth_month,
           'participant_gender',             gprof.gender,
           'participant_minecraft_username', mca.minecraft_username,
           'participant_minecraft_uuid',     mca.minecraft_uuid,
           -- The Roblox pair, on the same terms as the Minecraft one next to
           -- it: both are LEFT-joined, both are null on a person who has never
           -- given that platform a handle, and neither implies the other. The
           -- chip shows whichever the product's topic is about.
           'participant_roblox_username',    rba.roblox_username,
           'participant_roblox_user_id',     rba.roblox_user_id,
           -- The contact behind a CHILD's place, which is what these three
           -- describe — not the participant. All three come from the one
           -- parent the join below picks, and the email is that parent's real
           -- address. An adult has no linked parent, so all three are NULL
           -- there and its address is participant_email instead.
           'parent_first_name',              parent.first_name,
           'parent_last_name',               parent.last_name,
           'parent_email',                   parent.email,
           -- An adult's own address, NULL on every child: a gamer profile's
           -- email is the synthetic @gamer.sogverse.internal handle, not a
           -- mailbox. The role check makes "adult" the ROLE, not the id
           -- equality alone — a transposed id yields NULL, not a leak.
           'participant_email',
             CASE WHEN gmp.id = p_customer_id
                   AND gmp.role = 'customer'
                  THEN gmp.email END
         )
    FROM public.profiles gmp
    LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = gmp.id
    LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = gmp.id
    -- user_id is this table's primary key, so this cannot fan the row out any
    -- more than the Minecraft join above it can.
    LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = gmp.id
    LEFT JOIN LATERAL (
      SELECT pp.first_name, pp.last_name, pp.email
        FROM public.parent_gamer pgm
        JOIN public.profiles pp ON pp.id = pgm.parent_id
       WHERE pgm.gamer_id = gmp.id
       ORDER BY pgm.created_at ASC NULLS LAST, pgm.id ASC
       LIMIT 1
    ) parent ON true
   WHERE gmp.id = p_participant_id;
$$;

COMMENT ON FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) IS 'Internal: who one chip of the admin groups panel is about — the participant''s first name, birth year and month, gender, Minecraft and Roblox identities, the first-linked parent''s first and last name and real email (NULL on an adult), and participant_email, the adult''s own address when the participant is the paying customer (NULL on every child, whose profile email is a synthetic handle). One shape for a member, an inbox seat and a waitlist entry. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.get_product_groups_with_details(p_product_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_groups     jsonb;
  v_unassigned jsonb;
  v_waitlist   jsonb;
BEGIN
  PERFORM public.assert_admin();

  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id) THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(jsonb_agg(g ORDER BY g->>'created_at', g->>'id'), '[]'::jsonb)
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',            pg.id,
        'name',          pg.name,
        'created_at',    pg.created_at,
        -- One pill per CURRENT period: the panel edits who is on the group now,
        -- and an ended period is history it has no control over. The
        -- assignment ROLE rides each pill, which is what the groups panel's
        -- role select reads and writes back through apply_group_changes. This
        -- panel is the permanent-assignment editor; the session-card staffing
        -- editor is a different tool and deliberately does not link to it.
        'gedus', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         gp.id,
                     'first_name', gp.first_name,
                     'email',      gp.email,
                     'role',       ga.role
                   )
                   ORDER BY ga.created_at, gp.id
                 )
            FROM public.gedu_group_assignments ga
            JOIN public.profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        -- The group's trainee seats, which the panel places and removes
        -- through apply_group_changes. No role: a trainee is not paid.
        'trainees', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         tp.id,
                     'first_name', tp.first_name,
                     'email',      tp.email
                   )
                   ORDER BY t.created_at, tp.id
                 )
            FROM public.gedu_group_trainees t
            JOIN public.profiles tp ON tp.id = t.gedu_id
           WHERE t.group_id = pg.id
        ), '[]'::jsonb),
        -- The seats placed in the group now, in the order they were placed.
        'members', COALESCE((
          SELECT jsonb_agg(
                   public.group_panel_person_document(m.participant_id, m.customer_id)
                   || jsonb_build_object(
                        'seat_id',         m.seat_id,
                        'enrollment_id',   s.enrollment_id,
                        'seat_started_at', m.seat_started_at,
                        'placed_at',       m.placed_at,
                        -- The demote/remove dialogs' condition, resolved
                        -- server-side so the panel needs no round trip per
                        -- chip. The join leaves a cancelled subscription out,
                        -- so this is "live", not "ever existed".
                        'has_live_subscription', (fs.id IS NOT NULL),
                        -- The promote dialog's condition: money once arrived
                        -- for this seat.
                        'has_payment_marker', EXISTS (
                          SELECT 1 FROM public.bookings paid
                           WHERE paid.id = s.booking_id
                             AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                        ),
                        -- The staff-only note on the member in this group.
                        'note',                       gn.note,
                        'note_updated_by_first_name', ned.first_name
                      )
                   ORDER BY m.placed_at, m.seat_id
                 )
            FROM public.group_members_now(pg.id) m
            JOIN public.seats s ON s.id = m.seat_id
            -- seat_id is UNIQUE there, so this cannot fan the row out.
            LEFT JOIN public.family_subscriptions fs
                   ON fs.seat_id = m.seat_id
                  AND fs.status <> 'cancelled'
            -- Keyed on exactly (group_id, participant_id), so this cannot fan
            -- the row out; profiles.id behind it is a primary key.
            LEFT JOIN public.gamer_group_notes gn
                   ON gn.group_id       = pg.id
                  AND gn.participant_id = m.participant_id
            LEFT JOIN public.profiles ned ON ned.id = gn.updated_by
        ), '[]'::jsonb)
      ) AS g
        FROM public.product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  -- The unassigned inbox: live seats with no open placement, oldest first.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(u.participant_id, u.customer_id)
           || jsonb_build_object(
                'seat_id',               u.seat_id,
                'enrollment_id',         s.enrollment_id,
                'seat_started_at',       u.seat_started_at,
                'has_live_subscription', (fs.id IS NOT NULL),
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = s.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                )
              )
           ORDER BY u.seat_started_at, u.seat_id
         ), '[]'::jsonb)
    INTO v_unassigned
    FROM public.unplaced_seats_now(p_product_id) u
    JOIN public.seats s ON s.id = u.seat_id
    LEFT JOIN public.family_subscriptions fs
           ON fs.seat_id = u.seat_id
          AND fs.status <> 'cancelled';

  -- The waitlist, in the line's order (waitlisted_at, id); a position is the
  -- array index + 1, computed client-side — never stored. An entry holds no
  -- seat, so it carries no subscription. has_payment_marker decides something
  -- here: a demote files the ended seat's booking on the entry, so a family
  -- that paid and was later demoted has a paid shape, where one that only ever
  -- queued has none. The two seat-offer stamps are read by the waitlist card;
  -- whether an offer is LIVE is derived on the reader's side from sent_at plus
  -- the five-day window.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(w.participant_id, w.customer_id)
           || jsonb_build_object(
                'waitlist_entry_id', w.id,
                'waitlisted_at',     w.waitlisted_at,
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = w.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                ),
                'seat_offer_sent_at',            w.seat_offer_sent_at,
                'seat_offer_expiry_notified_at', w.seat_offer_expiry_notified_at
              )
           ORDER BY w.waitlisted_at, w.id
         ), '[]'::jsonb)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id;

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'groups',     v_groups,
    'unassigned', v_unassigned,
    'waitlist',   v_waitlist
  );
END;
$$;

COMMENT ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) IS 'Admin-gated snapshot behind the product Groups panel: each group with its current gedus (one per current assignment period, each with its role, which the panel''s per-pill role select reads and writes back through apply_group_changes), its trainees ({id, first_name, email}, in placement order) and its `members`, the seats placed in it now (group_members_now) in placement order; `unassigned`, the live seats with no open placement (unplaced_seats_now), oldest first; and `waitlist`, the product''s waitlist entries in the line''s (waitlisted_at, id) order. Every item carries the person it is about (group_panel_person_document): participant_* (whoever holds the place, Minecraft and Roblox identities included, so the panel can show whichever the product''s topic is about — the topic itself is not emitted, since the page holds the product row), the first-linked parent''s parent_first_name/parent_last_name/parent_email on a child, and participant_email on an adult. A member and an inbox item are a SEAT: seat_id, enrollment_id, seat_started_at, has_live_subscription (its subscription, a cancelled one left out, so live rather than ever-existed) and has_payment_marker (its booking is a paid shape — money once arrived for it); a member adds placed_at (when it entered this group) and the staff-only note with note_updated_by_first_name. A waitlist item is an ENTRY: waitlist_entry_id, waitlisted_at, has_payment_marker (the booking it joined with, or the one of the seat a demote ended) and the two seat-offer stamps, seat_offer_sent_at and seat_offer_expiry_notified_at; an entry holds no seat, so it carries no subscription. Whether an offer is LIVE is derived on the reader''s side from sent_at plus the five-day window. This panel is the PERMANENT assignment editor; the session card''s staffing editor is a different tool, and nothing links the two, deliberately.';

REVOKE ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 8. The admin dashboard
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_admin_dashboard() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_gedu_tasks jsonb;
  v_attention jsonb;
  v_schedule  jsonb;
BEGIN
  PERFORM public.assert_admin();

  -- ---------------------------------------------------------------------------
  -- 1. The Gedu tasks: every educator with something open for an admin, once.
  --
  -- Two things put a Gedu here, and a Gedu holding both is still one entry,
  -- carrying both facts: an admin reads the section by person, and a person
  -- listed twice reads as two people.
  --
  --   * `certification`  — the Gedu is not certified yet. The object carries the
  --                        standings an admin certifies against, and is NULL
  --                        once the Gedu is certified, so a standing is never
  --                        shipped for a decision that is no longer open.
  --   * `team_profile_awaiting_review` — the Gedu's team profile is marked
  --                        ready (`opted_in`) and not yet public (`approved`).
  --                        The CHECK on team_profiles makes approved imply
  --                        opted_in, so this is the one state in which making
  --                        it public is an admin's to do. Only a Gedu's: an
  --                        admin's own profile is made public by admins who
  --                        already know it is there.
  --
  -- An INNER JOIN to gedu_profiles, deliberately. A gedu with no
  -- `gedu_profiles` row is a data error, and a LEFT JOIN would read that
  -- missing row as `certified = false` — offering a broken account a Certify
  -- whose write lands on the row that is not there. Missing means excluded.
  --
  -- `contract_accepted_at` is the candidate's standing against the
  -- CURRENT contract version, or NULL. It informs the certification decision and
  -- does not gate it — an unsigned candidate is still certifiable, and the admin
  -- is the one who decides what to make of the gap.
  --
  -- Standing is judged on the BASE version: a version string is
  -- `<base>/<language>` and the languages of one version are the same agreement,
  -- so signing either makes a candidate current. min() because a candidate may
  -- hold both languages' rows — the first signature is the moment they agreed,
  -- and a scalar subquery would error rather than answer.
  --
  -- `criminal_record_check_at` is when an admin recorded seeing this
  -- candidate's criminal record extract, or NULL if none has been recorded. The
  -- flag beside it is deliberately not shipped: the stamp is non-NULL exactly
  -- when the flag is true, so a second field could only ever contradict the
  -- first. It informs the decision on the same terms as the contract stamp and
  -- gates nothing either.
  -- ---------------------------------------------------------------------------
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'id',         pr.id,
               'first_name', pr.first_name,
               'last_name',  pr.last_name,
               'created_at', pr.created_at,
               'certification', CASE WHEN gp.certified THEN NULL ELSE
                 jsonb_build_object(
                   'contract_accepted_at', (
                     SELECT min(ca.accepted_at)
                       FROM public.gedu_contract_acceptances ca
                      WHERE ca.gedu_id = pr.id
                        AND split_part(ca.contract_version, '/', 1) = (
                              SELECT split_part(v.version, '/', 1)
                                FROM public.gedu_contract_versions v
                               ORDER BY v.created_at DESC, v.version DESC
                               LIMIT 1
                            )
                   ),
                   'criminal_record_check_at', gp.criminal_record_check_at
                 )
               END,
               'team_profile_awaiting_review', COALESCE(tp.opted_in AND NOT tp.approved, false)
             )
             ORDER BY pr.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_gedu_tasks
    FROM public.profiles pr
    JOIN public.gedu_profiles gp ON gp.user_id = pr.id
    LEFT JOIN public.team_profiles tp ON tp.user_id = pr.id
   WHERE pr.role = 'gedu'
     AND (gp.certified = false
          OR (tp.opted_in AND NOT tp.approved));

  -- ---------------------------------------------------------------------------
  -- 2. The attention queue: live products with at least one thing wrong.
  --
  -- Seven kinds of wrong, and each is stated as the fact rather than as a
  -- sentence — the page words them, because the wording is translated copy.
  --
  --   * `unassigned_count`  — live seats sitting in no group
  --                           (unplaced_seats_now). A child enrolled and nobody
  --                           looking after them is the worst of these.
  --   * `groups_without_gedu` — a group with members now (group_members_now)
  --                           and no educator assigned.
  --   * `waitlist`          — people queueing while seats stand open AND those
  --                           seats have not all been offered to somebody. Only
  --                           meaningful on a capped product with the queue
  --                           switched on. NULL when there is nothing to say.
  --   * `empty_groups_without_gedu` — a group with no educator AND no member
  --                           now. An admin pre-building next term's groups
  --                           has not made a mistake, which is why this is a
  --                           SEPARATE and LOWER-ranked kind rather than part
  --                           of the one above — but it is still a loose end
  --                           somebody has to come back to, so it is named
  --                           rather than carved out of the group check.
  --   * `missing_gedu_fee`  — NULL, not zero. Zero is a volunteer session, which
  --                           is a decision somebody made; NULL is a blank field.
  --                           The assistant fee is never flagged — NULL there
  --                           means "no assistant", which is the ordinary case.
  --   * `missing_municipality_fee` — municipality clubs only; the CHECK already
  --                           forbids the column elsewhere.
  --   * `missing_invoice_customer` — municipality clubs only, on the same terms
  --                           as the fee beside it: the link is nullable because
  --                           a club is created before anybody has agreed who
  --                           pays for it, and by the time it starts both the
  --                           fee and the buyer are meant to be set. A club with
  --                           neither is one nobody can raise an invoice for, so
  --                           the omission belongs in the same queue as the fee's.
  --
  -- A product with none of them is not in the list at all.
  -- ---------------------------------------------------------------------------
  SELECT COALESCE(jsonb_agg(a.doc ORDER BY a.product_id), '[]'::jsonb)
    INTO v_attention
    FROM (
      WITH candidate AS (
        SELECT p.*
          FROM public.products p
         WHERE public.effective_status(p.id) IN ('pending', 'running')
      )
      SELECT c.id AS product_id,
             jsonb_build_object(
               'id',                  c.id,
               'product_type',        c.product_type,
               'translations',        tr.items,
               'unassigned_count',    ua.n,
               'groups_without_gedu', gw.items,
               'empty_groups_without_gedu', eg.items,
               'waitlist',
                 CASE WHEN wl.open_seats IS NOT NULL
                      THEN jsonb_build_object(
                             'waitlist_count',   wl.waitlist_count,
                             'open_seats',       wl.open_seats,
                             -- How many of those open seats already have a
                             -- family thinking about them. Emitted so
                             -- the page can say why the number of open seats
                             -- and the size of the queue do not by themselves
                             -- explain the flag.
                             'live_offer_count', wl.live_offer_count
                           )
                 END,
               'missing_gedu_fee', (c.primary_gedu_fee_cents IS NULL),
               'missing_municipality_fee',
                 (c.product_type = 'municipality_club'
                  AND c.municipality_fee_cents IS NULL),
               'missing_invoice_customer',
                 (c.product_type = 'municipality_club'
                  AND c.invoice_customer_id IS NULL)
             ) AS doc
        FROM candidate c
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('locale', pt.locale, 'name', pt.name)
                            ORDER BY pt.locale
                          )
                     FROM public.product_translations pt
                    WHERE pt.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) tr
        CROSS JOIN LATERAL (
          SELECT count(*) AS n
            FROM public.unplaced_seats_now(c.id)
        ) ua
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('id', g.id, 'name', g.name)
                            ORDER BY g.name, g.id
                          )
                     FROM public.product_groups g
                    WHERE g.product_id = c.id
                      AND EXISTS (SELECT 1 FROM public.group_members_now(g.id))
                      AND NOT EXISTS (
                            SELECT 1 FROM public.gedu_group_assignments ga
                             WHERE ga.group_id = g.id
                               AND ga.ended_at IS NULL
                          )
                 ), '[]'::jsonb) AS items
        ) gw
        -- The same question asked of the OTHER half of the unstaffed groups:
        -- no educator, and nobody in it either. Deliberately a second
        -- lateral with an inverted membership test rather than a flag on the one
        -- above, because the page ranks the two differently and one wire fact per
        -- kind of wrong is what its ranking maps over. The EXISTS / NOT EXISTS
        -- pair is what makes the two arrays disjoint: no group can be in both,
        -- and a group somebody teaches now is in neither. Only a current period
        -- staffs a group: one whose gedus have all been taken off is unstaffed.
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('id', g.id, 'name', g.name)
                            ORDER BY g.name, g.id
                          )
                     FROM public.product_groups g
                    WHERE g.product_id = c.id
                      AND NOT EXISTS (SELECT 1 FROM public.group_members_now(g.id))
                      AND NOT EXISTS (
                            SELECT 1 FROM public.gedu_group_assignments ga
                             WHERE ga.group_id = g.id
                               AND ga.ended_at IS NULL
                          )
                 ), '[]'::jsonb) AS items
        ) eg
        -- The waitlist flag asks "is there something for an admin to do here",
        -- not "is this product in an interesting state". An open seat
        -- that has already been offered to a family is being dealt with, so it
        -- is subtracted before the comparison; a product whose every open seat
        -- carries a live offer drops out of the queue entirely. When that family
        -- declines, or the five days run out, the live count falls and the flag
        -- comes back on its own — which is exactly why the count is derived
        -- from the stamp rather than stored anywhere.
        LEFT JOIN LATERAL (
          SELECT psc.waitlist_count,
                 c.seat_count - psc.active_count AS open_seats,
                 lo.n                            AS live_offer_count
            FROM public.product_seat_counts psc
            CROSS JOIN LATERAL (
              SELECT count(*)::integer AS n
                FROM public.waitlist_entries po
               WHERE po.product_id = c.id
                 AND po.seat_offer_sent_at IS NOT NULL
                 AND po.seat_offer_sent_at + interval '5 days' > now()
            ) lo
           WHERE psc.product_id = c.id
             AND c.waitlist_enabled
             AND psc.waitlist_count > 0
             AND c.seat_count IS NOT NULL
             AND psc.active_count < c.seat_count
             AND (c.seat_count - psc.active_count) > lo.n
        ) wl ON true
       WHERE ua.n > 0
          OR jsonb_array_length(gw.items) > 0
          OR jsonb_array_length(eg.items) > 0
          OR wl.open_seats IS NOT NULL
          OR c.primary_gedu_fee_cents IS NULL
          OR (c.product_type = 'municipality_club'
              AND c.municipality_fee_cents IS NULL)
          OR (c.product_type = 'municipality_club'
              AND c.invoice_customer_id IS NULL)
    ) a;

  -- ---------------------------------------------------------------------------
  -- 3. The schedule set: the calendar facts the page resolves weeks from.
  --
  -- Slots carry the weekday exactly as the column stores it (0 = Monday) and the
  -- start time as a bare HH:MM wall clock in the product's own zone — the admin
  -- schedule is deliberately read in the zone it was authored in.
  --
  -- The sessions themselves are `planned_sessions`: planned_group_sessions over
  -- the product's window, [window_start, window_end), as rows of
  -- {session_date, starts_at, ends_at, cancelled_group_ids}. Cancellation is per
  -- (group, date) and the schedule is per product, so each product also carries
  -- `group_ids`, every group the product has (not only groups some other fact
  -- mentions), and the page decides each date from the two: a date every group
  -- cancelled is a cancelled date; a date some cancelled still runs for the rest.
  -- Beside them ride the product's `holiday_breaks` over the same window, each
  -- with the sessions it withdrew; a planned date is never a holiday, so no
  -- cancellation above is on one.
  -- ---------------------------------------------------------------------------
  SELECT COALESCE(jsonb_agg(s.doc ORDER BY s.product_id), '[]'::jsonb)
    INTO v_schedule
    FROM (
      WITH candidate AS (
        SELECT p.*, w.window_start, w.window_end
          FROM public.products p
          CROSS JOIN LATERAL (
            SELECT (now() AT TIME ZONE p.timezone)::date - 30 AS window_start,
                   ((now() AT TIME ZONE p.timezone)::date
                     + INTERVAL '4 months')::date             AS window_end
          ) w
         WHERE (
                 public.effective_status(p.id) IN ('pending', 'running')
              OR (p.end_date IS NOT NULL
                  AND p.end_date >= w.window_start
                  AND p.end_date <  w.window_end)
               )
      )
      SELECT c.id AS product_id,
             jsonb_build_object(
               'id',             c.id,
               'product_type',   c.product_type,
               'translations',   tr.items,
               'timezone',       c.timezone,
               'start_date',     c.start_date,
               'end_date',       c.end_date,
               'seat_count',     c.seat_count,
               'active_count',   COALESCE(psc.active_count, 0),
               'waitlist_count', COALESCE(psc.waitlist_count, 0),
               'schedule_slots', sl.items,
               'group_ids',      gr.items,
               'planned_sessions', pl.items,
               'holiday_breaks', public.holiday_breaks_document(
                                   c.id, c.window_start, c.window_end - 1
                                 )
             ) AS doc
        FROM candidate c
        LEFT JOIN public.product_seat_counts psc ON psc.product_id = c.id
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('locale', pt.locale, 'name', pt.name)
                            ORDER BY pt.locale
                          )
                     FROM public.product_translations pt
                    WHERE pt.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) tr
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object(
                              'weekday',          ss.weekday,
                              'start_time',       to_char(ss.start_time, 'HH24:MI'),
                              'duration_minutes', ss.duration_minutes
                            )
                            ORDER BY ss.weekday, ss.start_time
                          )
                     FROM public.schedule_slots ss
                    WHERE ss.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) sl
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(g.id ORDER BY g.id)
                     FROM public.product_groups g
                    WHERE g.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) gr
        -- The window's end is exclusive and the plan's span is inclusive.
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object(
                              'session_date',        planned.session_date,
                              'starts_at',           planned.starts_at,
                              'ends_at',             planned.ends_at,
                              'cancelled_group_ids', to_jsonb(planned.cancelled_group_ids)
                            )
                            ORDER BY planned.session_date, planned.starts_at
                          )
                     FROM public.planned_group_sessions(
                            c.id, c.window_start, c.window_end - 1
                          ) AS planned
                 ), '[]'::jsonb) AS items
        ) pl
    ) s;

  RETURN jsonb_build_object(
    'gedu_tasks',         v_gedu_tasks,
    'attention_products', v_attention,
    'schedule_products',  v_schedule
  );
END;
$$;


--
-- Name: FUNCTION get_admin_dashboard(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_admin_dashboard() IS 'The whole admin dashboard in one document: the Gedu tasks (one entry per Gedu who is uncertified or whose team profile is marked ready and not yet public, never two entries for one Gedu), live products carrying at least one ops issue, and the calendar facts the schedule and coming-up feed resolve weeks from. Admin-only, guard-first on assert_admin. Each Gedu task carries certification, NULL once the Gedu is certified and otherwise the standings the decision is made against, and team_profile_awaiting_review, true while the Gedu''s team profile is marked ready (opted_in) and not yet public (approved); an admin''s own team profile is never listed. The certification standings are contract_accepted_at — when they accepted the current gedu contract, or NULL — which informs the certification decision without gating it; that standing is judged on the version''s BASE, so either equally binding language of the current version counts, and a candidate holding both carries the earlier of the two signatures. Beside it is criminal_record_check_at — when an admin recorded seeing their criminal record extract, or NULL — which informs the same decision on the same terms and gates nothing either; the flag beside it is not shipped because the stamp is non-NULL exactly when the flag is true. The waitlist attention item asks whether there is something for an admin to DO rather than what state the product is in: an open seat that already carries a live seat offer is subtracted, so a product whose every open seat has been offered drops out of the queue, and a decline or an expiry raises it again on its own. The count rides in the emitted object as live_offer_count so the page can explain the absence. An unstaffed group with NO member now is named too, in its own empty_groups_without_gedu array beside groups_without_gedu, and can put a product in the queue by itself: an admin pre-building next term has not made a mistake, and that reasoning decides the item''s RANK on the page rather than hiding it. The two arrays are disjoint by construction and neither holds a group somebody is currently assigned to — a group whose every assignment period has ended is unstaffed. Both product sections ask effective_status() and nothing else: there is no stored status to pre-filter on, so the derived answer is the only lifecycle test either candidate set makes, and every date window is computed in the product''s own timezone. Each attention candidate also carries missing_invoice_customer — municipality clubs only, true when the club names no Fennoa invoice customer, and false everywhere else by construction because the CHECK forbids the column on any other product type. It puts a club in the queue on its own, exactly as the municipality fee beside it does: the link is nullable because a club is created before anybody has agreed who pays for it, and by the time it starts both the fee and the buyer are meant to be set, so a club still missing one is an admin omission rather than an ordinary state. The two are the bottom of the page''s ranking and sit together there, because both are a blank field on one form with one consequence — a month of invoices that cannot be written for that buyer. Each schedule product also carries group_ids, every group it has, and planned_sessions, planned_group_sessions over its window [product-local today - 30 days, + 4 months) as {session_date, starts_at, ends_at, cancelled_group_ids} rows, soonest first, so the page places each session at its start instant and can tell a date every group cancelled from one only some did, and holiday_breaks, holiday_breaks_document over the same window (each break of a calendar the product follows, with its name in every locale and the sessions it withdrew). Product names are shipped as the whole product_translations array because which one to read is a property of the reader, exactly as every other admin surface treats them.';


--
-- Name: FUNCTION get_admin_dashboard(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_admin_dashboard() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_admin_dashboard() TO authenticated;
GRANT ALL ON FUNCTION public.get_admin_dashboard() TO service_role;



-- ---------------------------------------------------------------------------
-- 9. Comments that named participations
-- ---------------------------------------------------------------------------

COMMENT ON COLUMN public.bookings.utm_source IS 'The utm_source of the visit that led to this booking. The five utm_* columns are one tag, whole or absent (chk_bookings_utm_whole_or_absent): all five NULL when none was captured — the request carried no marketing cookie consent, or the booking was made by an admin or a partner — and all five strings when one was, '''' for a part the visit''s tag did not carry. Written once, by create_booking or join_waitlist, exactly as the calling route passes it — a partial tag is refused by the CHECK, never completed — under the same server-side marketing consent gate the account''s own UTM columns are written under: the routes read the values from the request and clean them with the UTM module''s sanitiser (src/lib/utm.ts). Case preserved. Read by the Klaviyo enrolled and waitlisted events through seats.booking_id and waitlist_entries.booking_id; a label that grants nothing.';

COMMENT ON COLUMN public.consent_acceptances.customer_id IS 'The adult who agreed — the purchasing customer, taken from the enrolment in hand rather than from anything the caller supplied separately. Same FK and same cascade as seats.customer_id.';

COMMENT ON COLUMN public.consent_acceptances.participant_id IS 'Whose seat the agreement conditions: the child being enrolled, or the adult themselves on a product whose audience admits parents (participant_id = customer_id is what a self seat looks like, exactly as on seats).';

COMMENT ON COLUMN public.consent_acceptances.product_id IS 'The product enrolled onto. ON DELETE CASCADE, matching enrollments: a deleted product takes its seats with it, and an agreement to conditions of an enrolment that no longer exists conditions nothing.';

COMMENT ON FUNCTION public.can_read_product(p_product_id uuid) IS 'Read predicate behind the products SELECT policy and the seven satellite tables that defer to it: translations, prices, schedule slots, marketing consents, gamer photo consents, required consents, holiday calendars. True for ANY product that exists; false only for an id no product has. Every product is readable by direct link forever, by owner decision (2026-09-15): a parent following a link to a term that ended should land on the product''s page and read that it is over, with the product''s own picture in the link preview, rather than meet a not-found page and the site''s default card — and the crawler that renders that preview holds no session either. is_visible governs LISTING alone — the browse queries apply it, alongside their own date filters — so a finished or unlisted product is absent from the shop and present at its URL. Whether a place can be BOUGHT is decided somewhere else entirely: the term dates, the seat cap and the registration window. The former arms — an admin, a party to a seat or a waitlist entry, an assigned gedu, and the term test that used to bound the public one — are removed rather than left dormant: with the public answer true for every product none of them could decide anything, and a security predicate whose branches cannot decide is one the next reader has to reason about for nothing. It remains a function rather than a USING (true) written into each policy, so those eight policies keep ONE predicate to tighten if the decision is ever revisited, and it remains SECURITY DEFINER because it runs inside the products SELECT policy and must not depend on the caller''s own RLS.';

COMMENT ON FUNCTION public.is_subscription_shaped(p_type public.product_type, p_mode public.billing_mode) IS 'Whether an active seat on this product cannot exist without a monthly Stripe subscription: true for a consumer club that charges, false for everything else. Every other shape is either no-charge or paid once — out of band or through Checkout — so an admin action on it leaves no recurring charge unaccounted for. The named home of the question admin_switch_club asks of a switch target and admin_enroll_participant refuses on. Kept in lockstep with isSubscriptionShaped in src/lib/constants/billing.ts, which the admin groups panel reads to decide whether to offer comp-enrollment and whether a promotion needs the never-paid dialog.';

COMMENT ON FUNCTION public.klaviyo_product_changed() IS 'Trigger on products (topic, type, billing mode, delivery mode, spoken language, location, dates, zone) and product_translations (a name written, changed or removed): files in the Klaviyo profile outbox every parent paying for a seat on the product, live or ended, or holding a waitlist entry on it. Granted to nobody.';

COMMENT ON FUNCTION public.record_required_consents(p_product_id uuid, p_customer_id uuid, p_participant_id uuid, p_accepted_by uuid, p_consented_documents text[]) IS 'The enrolment-consent gate, and the only writer of consent_acceptances. Loads the product''s required document slugs, refuses the enrolment with check_violation unless the caller''s array covers ALL of them (naming the missing ones), and then writes one acceptance row per REQUIRED slug at that slug''s CURRENT version — the row with the greatest created_at, resolved server-side and never supplied by a caller. A product requiring nothing is a no-op, including when slugs are sent anyway. Carries no EXECUTE grant for any role, because every caller is SECURITY DEFINER and already holds the privilege as the owner. An array containing a NULL element is refused before anything else happens, and the missing-set test is a two-valued NOT EXISTS rather than `NOT (r = ANY (...))`: the ANY form answers SQL NULL — which NOT turns into NULL, not true — whenever the array holds a NULL and nothing matches, so ARRAY[NULL] would pass the gate for every required document and record acceptances nobody had given. It takes p_accepted_by, the profile that PERFORMED the act, and has FOUR callers: create_booking and join_waitlist pass their own p_customer_id, because the parent ticked the boxes themselves, and admin_enroll_participant and admin_move_seat pass the acting admin''s auth.uid() while leaving customer_id the family''s. These consents are NON-REVOCABLE enrolment conditions — see the consent_acceptances table comment.';

COMMENT ON COLUMN public.klaviyo_event_outbox.source_id IS 'The row the event is about: the parent''s profile id for account_created, a seat for enrolled and cancelled, a waitlist entry for waitlisted and seat_offered, a session_attendance row for session.';

COMMENT ON COLUMN public.klaviyo_event_outbox.occurred_at IS 'When it happened, taken from the source row: the profile''s creation, the seat''s start or end, the waitlist entry''s waitlisting or seat offer, the attendance mark''s recorded_at — and, for the pair a seat''s move to another product files, the moment of the move.';

COMMENT ON COLUMN public.products.region_lock_country IS 'Optional ISO 3166-1 alpha-2 country code this product is locked to; NULL means not locked, and is the ordinary case. ENFORCEMENT IS UI-ONLY BY DESIGN: nothing in this database refuses a seat on a locked product. A family''s location is self-attested and editable by them at any time, so a server-side block would check a value the blocked party can rewrite — an obstacle, never a guarantee. The shop''s signup panel reads this column and tells a parent outside the country that the product is not for them; that is the whole mechanism. Two accepted consequences: a determined parent can restate their location and enrol, and a parent who moves after enroling keeps their seat, because the lock gates the enrolment decision and is never re-run against an existing one. The CHECK constrains the shape only (two uppercase letters). WHICH countries may be chosen is the seeded half of SUPPORTED_COUNTRIES in the application config, enforced by the write contract and the admin picker, because that list changes as location rows are seeded and an enum here would both need a migration per country and turn an already-stored lock into a violation the day one is un-seeded. Unrelated to the municipality-club country binding, which constrains a muni club''s location pickers and says nothing about who may enrol.';

COMMENT ON TYPE public.seat_start_cause IS 'Why a seat started, one value per writer. booked: confirm_booking turned a booking into the seat (a free or external booking through create_booking, a paid one through the Stripe webhook). admin_enrolled: admin_enroll_participant. promoted_from_waitlist: promote_from_waitlist. seat_offer_accepted: the family accepted a seat offer (respond_seat_offer). club_switched: admin_switch_club started it on the club switched to. moved: admin_move_seat started it on the product moved to. adopted: a Stripe subscription created outside Sogverse was adopted onto it by hand. unknown: a seat copied in from before seats were periods whose start cannot be told.';

COMMENT ON COLUMN public.leaving_feedback.given_by IS 'The parent who gave the feedback, from auth.uid() inside cancel_my_enrollment and never from a caller. ON DELETE SET NULL rather than cascading: the seat already says which family it was, and the feedback stays the family''s answer if the account that typed it is removed while the seat is not. NULL therefore means that account has since been removed, never unknown at the time.';

COMMENT ON FUNCTION public.klaviyo_family_subscription_changed() IS 'Trigger on family_subscriptions, after an insert, a delete, or an update of status or current_period_end that changes it: files the parent in the Klaviyo profile outbox. It files no event: the seat ending is the event, filed by klaviyo_seat_changed. Granted to nobody.';
