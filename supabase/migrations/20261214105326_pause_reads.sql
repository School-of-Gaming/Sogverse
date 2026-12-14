-- What a pause means to the people who read about it (owner rulings,
-- 2026-12-14). My SOG is about sessions: a family and an educator are told the
-- first session the child can join again, never a billing date. An educator is
-- told nothing about a pause: they meet a planned absence, the gamer named as
-- not coming on each session ahead, rebuilt from the placements' pauses.
--
-- 1. seat_first_session_back_at answers that session, and the two readers
--    beside it (is_seat_pause_overdue, seat_pause_roster_document) answer
--    "paused now, and is the resumption overdue" for the admin groups panel.
-- 2. The family's reads: the subscription states carry a paused seat and an
--    overdue pause as a payment problem, and every planned session row says
--    whether the seat is paused throughout it, with the plan reaching the first
--    session back.
-- 3. The admin's read: each member and inbox seat on the admin groups panel
--    carries whether it is paused now, its first session back and whether the
--    pause is overdue.
-- 4. A club switch is refused while the seat has a pause not ended.

-- ---------------------------------------------------------------------------
-- The first session back, and the two readers beside it
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.seat_first_session_back_at(p_seat_id uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT planned.starts_at
    FROM public.seat_pauses p
    JOIN public.seats s     ON s.id  = p.seat_id
    JOIN public.products pr ON pr.id = s.product_id
         -- The seat's group now: its placement holding a place. An unplaced
         -- seat has no session to come back to.
    JOIN public.seat_placements pl
      ON pl.seat_id = s.id
     AND public.is_held_placement(pl.ended_at)
   CROSS JOIN LATERAL (
         SELECT public.seat_pause_effective_end(p.resumes_at, p.ended_at) AS until
       ) AS e
         -- From the day the pause starts to a year past its effective end:
         -- the session after it is inside unless a year of the group's
         -- sessions is cancelled, and a term ending sooner clips the span.
   CROSS JOIN LATERAL public.planned_group_sessions(
         pr.id,
         (p.started_at AT TIME ZONE pr.timezone)::date,
         (e.until AT TIME ZONE pr.timezone)::date + 366
       ) AS planned
   WHERE p.seat_id = p_seat_id
     -- A pause not ended with an end in sight: its planned resume, still
     -- ahead or within the grace past it. One with none, or one whose grace
     -- ran out without the pause ending, has no session back yet.
     AND p.ended_at IS NULL
     AND isfinite(e.until)
     -- A session under way when the pause starts is not one the child comes
     -- back to.
     AND planned.starts_at >= p.started_at
     -- A session that runs: not cancelled by the group (a holiday is never in
     -- the plan).
     AND NOT (pl.group_id = ANY (planned.cancelled_group_ids))
     AND (s.ended_at  IS NULL OR planned.starts_at < s.ended_at)
     AND (pl.ended_at IS NULL OR planned.starts_at < pl.ended_at)
     AND NOT public.seat_paused_throughout(s.id, planned.starts_at, planned.ends_at)
   ORDER BY planned.starts_at
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) IS 'The start instant of the first session the seat''s participant can join again after its pause: for a pause not ended with an end in sight (seat_pause_effective_end: its planned resume, resumes_at, still ahead or within the grace past it, seat_pause_resume_grace), the first planned session of the seat''s group now (its placement holding a place, is_held_placement) that starts at or after the pause''s start, runs — on the plan (planned_group_sessions: the schedule inside the term, less the holiday breaks) and not cancelled by the group — falls within the seat and the placement, and is not paused throughout (seat_paused_throughout). The answer a family and an educator are shown instead of any billing date. NULL when the seat has no such pause (none, ended, no planned resume, or one whose grace ran out — the resumption payment failed and the child stays paused until Stripe resumes it), when the seat is unplaced, or when the group has no such session within a year of the planned resume or before the term ends. A pause scheduled ahead answers too. Granted to service_role; the SECURITY DEFINER readers call it.';

REVOKE ALL ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) TO service_role;

CREATE FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT public.is_seat_paused(p_seat_id)
     AND EXISTS (
           SELECT 1
             FROM public.seat_pauses p
            WHERE p.seat_id = p_seat_id
              AND p.ended_at IS NULL
              AND p.resumes_at + public.seat_pause_resume_grace() <= now()
         );
$$;

COMMENT ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) IS 'Whether the seat is paused now (is_seat_paused) past its planned resume: the pause has started and not ended, and its resumes_at has passed by more than the grace (seat_pause_resume_grace) the webhook''s report of an on-time resume lags by. Stripe keeps a subscription paused until the resumption payment succeeds, so this is a payment problem, derived when read and stored nowhere. Shown to the family and to an admin, never to an educator. Granted to service_role; the SECURITY DEFINER readers call it.';

REVOKE ALL ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) TO service_role;

CREATE FUNCTION public.seat_pause_roster_document(p_seat_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object(
           'paused',                paused.now,
           'first_session_back_at', CASE WHEN paused.now
                                         THEN public.seat_first_session_back_at(p_seat_id)
                                    END
         )
    FROM (SELECT public.is_seat_paused(p_seat_id) AS now) AS paused;
$$;

COMMENT ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) IS 'A seat''s pause as a roster shows it, merged into each member and inbox seat of the admin groups snapshot: {paused, first_session_back_at} — paused is whether the seat is paused now (is_seat_paused), and first_session_back_at the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused now or when there is none to name. An overdue pause is the snapshot''s own key beside it. Granted to service_role; the SECURITY DEFINER readers call it.';

REVOKE ALL ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- The family's reads
-- ---------------------------------------------------------------------------

DROP FUNCTION public.get_my_enrollment_subscription_states();

CREATE FUNCTION public.get_my_enrollment_subscription_states() RETURNS TABLE(enrollment_id uuid, seat_id uuid, status text, current_period_end timestamp with time zone, cancel_at timestamp with time zone, paused boolean, payment_problem boolean, first_session_back_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id,
         s.id,
         fs.status,
         fs.current_period_end,
         fs.cancel_at,
         pause.paused,
         -- A card declined, or a pause whose resumption payment has not gone
         -- through: both are a payment the family has to sort out.
         (fs.status = 'past_due' OR pause.overdue) AS payment_problem,
         CASE WHEN pause.paused THEN public.seat_first_session_back_at(s.id) END
    FROM public.family_subscriptions fs
    JOIN public.seats s ON s.id = fs.seat_id
   CROSS JOIN LATERAL (
         SELECT public.is_seat_paused(s.id)        AS paused,
                public.is_seat_pause_overdue(s.id) AS overdue
         ) AS pause
   WHERE (fs.status IN ('past_due', 'canceling')
          OR (pause.paused AND fs.status <> 'cancelled'))
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         );
$$;

COMMENT ON FUNCTION public.get_my_enrollment_subscription_states() IS 'The billing-state signals on My SOG''s cards: for every seat live now (is_live_seat) that the caller pays for or holds, its subscription when it is past_due or canceling, or when the seat is paused now (is_seat_paused) and the subscription not cancelled, as {enrollment_id, seat_id, status, current_period_end, cancel_at, paused, payment_problem, first_session_back_at} — the card is the enrollment''s, and the badge belongs to its live seat''s subscription. cancel_at is the instant Stripe will end the subscription, the access-until date of a canceling one, which always has it; a past_due one may have it or not. A paused subscription is stored active, so a paused row''s status is whatever the subscription''s is. paused is whether the seat is paused now; payment_problem is true when the subscription is past_due or the pause is overdue (is_seat_pause_overdue: its planned resume and the grace past it passed without it ending, which is a resumption payment not yet made); first_session_back_at is the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused or when there is none to name — a pause''s billing dates are not carried. No money. SECURITY DEFINER because a gamer has no policy on family_subscriptions, narrowed to the caller''s own seats; takes no argument, so the set is defined by auth.uid() alone.';

REVOKE ALL ON FUNCTION public.get_my_enrollment_subscription_states() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO service_role;

DROP FUNCTION public.get_my_planned_sessions();

CREATE FUNCTION public.get_my_planned_sessions() RETURNS TABLE(enrollment_id uuid, session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, cancelled boolean, paused boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id,
         planned.session_date,
         planned.starts_at,
         planned.ends_at,
         -- An unplaced seat has no group, so nothing is cancelled for it.
         COALESCE(pl.group_id = ANY (planned.cancelled_group_ids), false) AS cancelled,
         -- A pause of the seat covering the whole session, one scheduled ahead
         -- included: the session is shown, and not joined.
         public.seat_paused_throughout(s.id, planned.starts_at, planned.ends_at) AS paused
    FROM public.seats s
    JOIN public.products pr ON pr.id = s.product_id
         -- The seat's group now: its placement holding a place, if it has one.
    LEFT JOIN public.seat_placements pl
      ON pl.seat_id = s.id
     AND public.is_held_placement(pl.ended_at)
         -- The product-local today, and the product-local date the seat became
         -- the family's in its group: the placement's start, or the seat's own
         -- on an unplaced seat. A placement never starts before its seat, so
         -- GREATEST is the placement's start whenever there is one. It is the
         -- moment the prep window counts its sessions from.
   CROSS JOIN LATERAL (
         SELECT (now() AT TIME ZONE pr.timezone)::date AS today,
                (GREATEST(s.started_at, pl.started_at)
                   AT TIME ZONE pr.timezone)::date    AS seat_day
         ) AS local
         -- A cancelled membership's paid-through date: the product-local date
         -- of the `canceling` subscription's cancel_at, the instant Stripe ends
         -- it and the family's access ends. NULL on anything else.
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
         -- date so a winding-down membership's last covered session is in, to
         -- the day a seat with a known end ends, so a date booked beyond the
         -- horizon is in, and to the first session back from a pause, so a
         -- long pause's plan still names the session after it.
         public.session_plan_horizon(
           pr.id,
           pl.group_id,
           GREATEST(
             (fs.cancel_at AT TIME ZONE pr.timezone)::date,
             (s.ended_at AT TIME ZONE pr.timezone)::date,
             (public.seat_first_session_back_at(s.id) AT TIME ZONE pr.timezone)::date
           )
         )
       ) AS planned
   WHERE public.is_held_seat(s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         )
         -- The sessions the seat's period overlaps: none that ended before it
         -- started, and none that start after it ends. A dated seat is the
         -- day of its one session, so that date is its whole plan — named by
         -- its date, since a session late the night before runs into its day.
     AND planned.ends_at > s.started_at
     AND (s.ended_at IS NULL OR planned.starts_at < s.ended_at)
     AND (s.session_date IS NULL OR planned.session_date = s.session_date)
   ORDER BY s.enrollment_id, planned.session_date, planned.starts_at;
$$;

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat holding its place (is_held_seat) — as the buyer or as the one in the seat — started or still to start, placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the seat''s group has cancelled that date and false on an unplaced seat, and `paused` true when one pause of the seat covers the whole session (seat_paused_throughout) — a pause under way or scheduled ahead, and, once a planned resume and the grace past it have passed without the pause ending, every session from then on. A paused session is listed, not dropped: the card shows it as paused and offers no Join. So a date booked weeks ahead has its card''s plan from booking. An enrollment holds at most one seat that holds its place, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled, and no billing date. Only the sessions the seat''s period overlaps: none that ended before the seat started and none starting after a seat with a known end ends, and of a dated seat only the sessions on its date (seats.session_date), so its plan is its one booked session. The span runs from the day before the earlier of the product-local today and the product-local date of the placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s cancel_at falls on, the instant Stripe ends it, to the date a seat with a known end ends, and to the date of the seat''s first session back from a pause (seat_first_session_back_at). That span holds the four things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; the first session back from a pause, however long the pause; and the prep window, the second session starting at or after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a club seat''s moment is never after now, while a dated seat''s plan is its one session whatever its moment. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, and seat_pauses, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';

REVOKE ALL ON FUNCTION public.get_my_planned_sessions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO service_role;

-- ---------------------------------------------------------------------------
-- The documents, replaced in place (CREATE OR REPLACE): signatures, security
-- and grants as they were.
-- ---------------------------------------------------------------------------

--
-- Name: get_my_family_product_feed(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE OR REPLACE FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) RETURNS jsonb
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
  v_own_dates      date[];
  v_back_date      date;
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

  -- A product selling seats by session is booked a date at a time, and its
  -- group meets families who each come to their own date. The page is about
  -- this group's sessions the enrollment was on the register of, and no
  -- others: a date of its seats counts where a placement of its seats in THIS
  -- group overlaps the group's session on that date (group_placements_during
  -- over group_session_starts_at and group_session_ends_at, the register
  -- rule). A date booked but placed in another group, or in none, is another
  -- group's session, and the reports and cancellations of a session the
  -- enrollment held no seat for, earlier or later, are other families'. An
  -- empty list, never NULL, on such a product, so a page with no date left
  -- in this group lists nothing; NULL on any other product, which leaves every
  -- list below as it was.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    SELECT COALESCE(array_agg(DISTINCT s.session_date ORDER BY s.session_date), '{}')
      INTO v_own_dates
      FROM public.seats s
     WHERE s.enrollment_id = p_enrollment_id
       AND EXISTS (
             SELECT 1
               FROM public.group_placements_during(
                      v_group_id,
                      public.group_session_starts_at(v_group_id, s.session_date),
                      public.group_session_ends_at(v_group_id, s.session_date)
                    ) r
               JOIN public.seats rs ON rs.id = r.seat_id
              WHERE rs.enrollment_id = p_enrollment_id
           );
  END IF;

  -- A page whose placement has ended keeps its group as far as the placement
  -- went: up to the instant it ended, and no further (owner ruling,
  -- 2026-11-03: reports up to the day they left). A seat that ends ends its
  -- placement at the same instant, so an enrollment with no live seat stops
  -- where its last placed seat ended. Not raised to a subscription's
  -- paid-through date: a seat Stripe cancels ends at its cancel_at anyway, and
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
    'fallback_ordinal', public.fallback_ordinal(g),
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
  -- what travels — except on a product selling seats by session, whose
  -- enrollment reads only its own sessions of this group (above).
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
         -- A dated enrollment: its own sessions of this group alone.
         AND (v_own_dates IS NULL OR s.session_date = ANY (v_own_dates))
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
     AND (v_own_dates IS NULL OR sc.session_date = ANY (v_own_dates))
     AND (v_access_end IS NULL
          OR sc.session_date <= (v_access_end AT TIME ZONE (
               SELECT p.timezone FROM public.products p WHERE p.id = v_product_id
             ))::date);

  -- The product-local date a cancelled membership is paid through: the
  -- `canceling` subscription's cancel_at on the seat the page's placement
  -- belongs to, the instant Stripe ends it and the family's access ends, which
  -- the page also reads (as its access-until) to clamp the list. NULL on
  -- anything else, which leaves the horizon as it is.
  SELECT (fs.cancel_at AT TIME ZONE p.timezone)::date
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

  -- The product-local date of the first session back from a pause of the
  -- page's seat, so a long pause's plan still names the session after it.
  -- NULL when there is none, which leaves the horizon as it is; an ended
  -- placement's seat has no pause still to end.
  IF v_access_end IS NULL THEN
    SELECT (public.seat_first_session_back_at(v_seat_id) AT TIME ZONE p.timezone)::date
      INTO v_back_date
      FROM public.products p WHERE p.id = v_product_id;
  END IF;

  -- The plan's span, which the holiday breaks share: the product's start to
  -- its horizon for THIS group, raised to the paid-through date and to the
  -- first session back.
  SELECT p.start_date INTO v_start_date
    FROM public.products p WHERE p.id = v_product_id;
  v_horizon := public.session_plan_horizon(
    v_product_id, v_group_id, GREATEST(v_paid_through, v_back_date)
  );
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
  -- A dated enrollment's plan is its own dates in this group.
  IF v_own_dates IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(planned.entry ORDER BY planned.ord), '[]'::jsonb)
      INTO v_planned
      FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord)
     WHERE (planned.entry->>'session_date')::date = ANY (v_own_dates);
  END IF;
  -- Each plan row says whether the page's seat is paused throughout it
  -- (seat_paused_throughout): listed, shown as paused, not joined.
  SELECT COALESCE(
           jsonb_agg(
             planned.entry || jsonb_build_object(
               'paused', public.seat_paused_throughout(
                           v_seat_id,
                           (planned.entry->>'starts_at')::timestamptz,
                           (planned.entry->>'ends_at')::timestamptz
                         )
             )
             ORDER BY planned.ord
           ),
           '[]'::jsonb
         )
    INTO v_planned
    FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord);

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


--
-- Name: FUNCTION get_my_family_product_feed(p_enrollment_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) IS 'One round trip for a family club/camp/event page, scoped to ONE enrollment — one participant on one product, across every seat they have held on it: the product shell, the group name and its family-facing note, the venue on in-person and hybrid products, the first names of the gedus teaching the group now (current assignment periods only), the group''s full stored session history with reports and PHOTOS, the participant''s own attendance marks, and that participant''s own creations. The group is the one of the enrollment''s latest placement, of whichever seat; a gamer who left and rejoined reads one page, carrying their marks from every seat, since a mark belongs to the participant. Each session carries updated_by and the last editor''s first name — last editor of the SESSION, not author of the report: an attendance mark or a staff-note edit moves it. The name travels per session because a past session''s editor may no longer teach the group. Each session also carries `images`: {id, width, height} per photo, ordered by (created_at, id), the same shape the gedu and admin documents carry because one shared gallery renders all three, and never the uploader, which is safeguarding audit. `creations` is a TOP-LEVEL array of {title, url} — this participant''s own, in this group, and structurally incapable of holding anybody else''s because it is not a map keyed by participant. It is the one staff-authored family-facing field that carries links, an owner-approved exception to the link-free rule session reports follow, and the render side parses each URL and degrades to the title as plain text when it is not http(s). Empty array when there is nothing, so the card renders on emptiness and never on null. `planned_sessions` is the product''s plan from start_date to session_plan_horizon for this group (planned_sessions_document), raised to the product-local date a `canceling` subscription''s cancel_at falls on — on the seat of the latest placement; the instant Stripe ends it, which is the access-until instant the page clamps the list at — and to the date of the first session back from a pause of that seat (seat_first_session_back_at), as {session_date, starts_at, ends_at, paused} rows, paused true where one pause of that seat covers the whole session (seat_paused_throughout), so a paused session is listed, shown as paused and not joined, while the stored sessions and their reports travel whatever the pause; the cancellations stay their own list, and leave out any on a holiday date. `holiday_breaks` is holiday_breaks_document over the same span: each break of a calendar the product follows, with its name in every locale and the plan rows it withdrew. When the latest placement has ENDED — its seat ended, so the enrollment holds no live seat, or the seat left the group — the page stops there: its stored sessions stop at those starting before the placement''s ended_at — never raised to a subscription''s cancel_at — its cancellations stop at that instant''s product-local date, and its plan at the instant itself — a session later on the day it ended is not listed. On a product selling seats by session (sells_seats_by_session) the page is about the enrollment''s own sessions of its group alone — a date its seats were booked for (seats.session_date) counts only where a placement of the enrollment''s seats in that group overlaps the group''s session on the date, the register rule (group_placements_during over group_session_starts_at and group_session_ends_at): its stored sessions, its cancellations and its plan list those dates and no other, so a family never reads the reports of another family''s date of the same group, nor the group''s session on a date the enrollment spent in another group or in none. Self-scoping — the caller must be the enrollment''s participant (a child, or a parent holding a seat of their own) or a parent linked to them; an enrollment never placed in a group has no page and answers P0002; an id that is no enrollment and an enrollment belonging to another family are refused identically (42501), so it cannot be used as an oracle for enrollment ids. An old link''s seat id is turned into its enrollment by resolve_my_enrollment first. Carries no gedu note of any scope, no roster, no other participant''s marks or creations, no parent email, no material link, no requires_gamer_creations flag and no owed/completeness state.';


--
-- Name: FUNCTION get_my_family_product_feed(p_enrollment_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) TO service_role;


--
-- Name: get_trainee_group_feed(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE OR REPLACE FUNCTION public.get_trainee_group_feed(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    uuid;
  v_timezone      text;
  v_today         date;
  v_product       jsonb;
  v_group         jsonb;
  v_site          jsonb;
  v_roster        jsonb;
  v_sessions      jsonb;
  v_gedus         jsonb;
  v_cancellations jsonb;
  v_trainees      jsonb;
  v_start_date    date;
  v_horizon       date;
BEGIN
  -- Guard-first, in the shape get_gedu_group_feed uses: an admin or a gedu
  -- past the first statement, everyone else refused on it.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. A gedu reads this only for a group they hold a
  -- trainee seat on — an assigned gedu reads the full document instead. An
  -- admin passes outright, so the trainee's view can be previewed.
  IF NOT public.is_admin()
     AND NOT public.gedu_trains_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT g.product_id, p.timezone, p.start_date
    INTO v_product_id, v_timezone, v_start_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The plan's span, which the holiday breaks share.
  v_horizon := public.session_plan_horizon(v_product_id, p_group_id);

  -- Ages are counted on the product's own calendar day.
  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- The shell, the material link included: a trainee prepares from the same
  -- material the session is run from.
  SELECT jsonb_build_object(
    'id',                       p.id,
    'product_type',             p.product_type,
    'billing_mode',             p.billing_mode,
    'timezone',                 p.timezone,
    'start_date',               p.start_date,
    'end_date',                 p.end_date,
    'delivery_mode',            p.delivery_mode,
    'voice_room_mode',          p.voice_room_mode,
    'external_voice_url',       p.external_voice_url,
    'material_url',             psd.material_url,
    'requires_gamer_creations', p.requires_gamer_creations,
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
  LEFT JOIN public.product_staff_details psd ON psd.product_id = p.id
  WHERE p.id = v_product_id;

  -- The public note only. The staff note does not travel at all.
  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'fallback_ordinal', public.fallback_ordinal(g),
    'public_note', g.public_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = p_group_id;

  -- The venue on in-person and hybrid products, without its staff note.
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

  -- The roster of the group now (group_members_now), keyed by participant_id
  -- like the gedu document's. An age rather than a birth year and month, no
  -- contact address of any kind, and whether a staff note exists rather than
  -- what it says. `creations` is always empty: a gamer sees only their own.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_roster
    FROM (
      SELECT jsonb_build_object(
        'participant_id',     m.participant_id,
        'first_name',         gmp.first_name,
        'seat_started_at',    m.seat_started_at,
        'placed_at',          m.placed_at,
        'age', CASE WHEN gprof.birth_year IS NOT NULL THEN
                 EXTRACT(YEAR FROM age(v_today::timestamp,
                                       make_date(gprof.birth_year, gprof.birth_month, 1)::timestamp))::integer
               END,
        'gender',             gprof.gender,
        'minecraft_username', mca.minecraft_username,
        'minecraft_uuid',     mca.minecraft_uuid,
        'roblox_username',    rba.roblox_username,
        'roblox_user_id',     rba.roblox_user_id,
        -- A note row exists only while it holds text (the table's CHECK).
        'has_note',           (gn.participant_id IS NOT NULL),
        'creations',          '[]'::jsonb,
        -- The seat's pauses as the session document carries them, so the
        -- trainee's registers, built from the members now, leave a member
        -- off a session a pause covers.
        'pauses',             public.seat_pauses_document(m.seat_id)
      ) AS entry
        FROM public.group_members_now(p_group_id) m
        JOIN public.profiles gmp                ON gmp.id        = m.participant_id
        LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
        LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
        LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
        LEFT JOIN public.gamer_group_notes gn
               ON gn.group_id       = p_group_id
              AND gn.participant_id = m.participant_id
    ) AS roster_rows;

  -- Every stored session the group's families are shown, newest first: the
  -- family-facing report, its photos, when it was mailed and who last touched
  -- the row. No staff note, and an empty register — a gamer sees only their
  -- own mark. A record kept under a cancellation does not travel, as on the
  -- family document; the cancellation below does.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',                s.id,
        'session_date',      s.session_date,
        'starts_at',         s.starts_at,
        'ends_at',           s.ends_at,
        'report',            s.report,
        'report_emailed_at', s.report_emailed_at,
        'updated_by',        s.updated_by,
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
        'attendance', '{}'::jsonb
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = p_group_id
         AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
    ) AS session_rows;

  -- Every assignment period the group has had, ended ones included, as the
  -- gedu document names them.
  SELECT COALESCE(
           jsonb_agg(entry ORDER BY first_name, started_at, period_id),
           '[]'::jsonb
         )
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name,
        'role',       ga.role,
        'started_at', ga.started_at,
        'ended_at',   ga.ended_at
      ) AS entry,
      pr.first_name,
      ga.started_at,
      ga.id AS period_id
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = p_group_id
    ) AS gedu_rows;

  -- The cancelled sessions in effect, in the staff documents' shape with the
  -- detail left null: that a session is off, never why. One on a holiday is
  -- not listed — that date carries its break alone.
  SELECT COALESCE(
           jsonb_agg(
             public.session_cancellation_document(sc, false)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = p_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date);

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('id', pr.id, 'first_name', pr.first_name)
             ORDER BY t.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_trainees
    FROM public.gedu_group_trainees t
    JOIN public.profiles pr ON pr.id = t.gedu_id
   WHERE t.group_id = p_group_id;

  RETURN jsonb_build_object(
    'product',       v_product,
    'group',         v_group,
    'site',          v_site,
    'roster',        v_roster,
    'sessions',      v_sessions,
    'gedus',         v_gedus,
    -- A trainee is nobody's substitute and nobody's absence is theirs to know.
    'substitutions', '[]'::jsonb,
    'cancellations', v_cancellations,
    'trainees',      v_trainees,
    -- The plan and the final session, as the gedu document carries them: the
    -- schedule is no secret from anyone on the group, and nor are the holiday
    -- breaks over the same span.
    'planned_sessions', public.planned_sessions_document(v_product_id, v_horizon),
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon),
    'final_session_date', public.group_final_session_date(p_group_id)
  );
END;
$$;


--
-- Name: FUNCTION get_trainee_group_feed(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) IS 'The trainee''s group workspace: the same document get_gedu_group_feed serves, with everything a trainee may not see ABSENT from the wire rather than blanked, so the same page body renders it. A trainee sees what a gamer on the group sees, plus the material link and the roster. Guard-first on assert_role (an admin or a gedu), then gedu_trains_group as a second 42501; an admin passes outright, to preview the trainee''s view. Carries: the product shell with material_url; the group''s public note (never gedu_note); the site''s name, address and public note (never gedu_note); a roster row per member of the group now (group_members_now) with participant_id, first_name, seat_started_at, placed_at, an integer `age` (never the birth year or month), gender, both game identities, `has_note` (whether a staff note exists, never its text or editor) and `creations` always []; no parent_email or participant_email. Every stored session a family is shown — a record kept under a cancellation does not travel — with report, report_emailed_at, updated_by and updated_by_first_name, images, and `attendance` always {}; never gedu_note, created_at, created_by or updated_at. `gedus` as get_gedu_group_feed carries them — every assignment period, ended ones included, as {id, first_name, role, started_at, ended_at}; `substitutions` always []; `cancellations` in session_cancellation_document''s shape with the admin-only detail null, none on a holiday date; `trainees` as {id, first_name}; `planned_sessions`, `holiday_breaks` and `final_session_date` as get_gedu_group_feed carries them. Photo-consent answers are not on it and the trainee cannot read them elsewhere: their read policy asks gedu_teaches_gamer, which has no trainee arm. Its product shell carries billing_mode, as get_gedu_group_feed''s does. Each roster row carries `pauses`, every pause of the member''s seat as [{started_at, until}] (seat_pauses_document, the shape group_placements_document carries), so the client leaves a paused member off the registers it builds from the roster; until is the planned resume while it is ahead, as on the gedu''s document.';


--
-- Name: FUNCTION get_trainee_group_feed(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) TO service_role;


--
-- Name: get_product_groups_with_details(uuid); Type: FUNCTION; Schema: public; Owner: -
--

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
        'fallback_ordinal', public.fallback_ordinal(pg),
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
                        'note_updated_by_first_name', ned.first_name,
                        -- A pause whose planned resume passed without it
                        -- ending: the resumption payment is outstanding.
                        'pause_overdue', public.is_seat_pause_overdue(m.seat_id)
                      )
                   -- Paused now, and the first session back.
                   || public.seat_pause_roster_document(m.seat_id)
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
                ),
                'pause_overdue', public.is_seat_pause_overdue(u.seat_id)
              )
           -- An unplaced seat may be paused too; it has no session to come
           -- back to, so its first session back is NULL.
           || public.seat_pause_roster_document(u.seat_id)
           ORDER BY u.seat_started_at, u.seat_id
         ), '[]'::jsonb)
    INTO v_unassigned
    FROM public.unplaced_seats_now(p_product_id) u
    JOIN public.seats s ON s.id = u.seat_id
    LEFT JOIN public.family_subscriptions fs
           ON fs.seat_id = u.seat_id
          AND fs.status <> 'cancelled';

  -- The open waitlist, line by line: a product selling seats by session keeps
  -- one line per date, so the entries are ordered by their date and then in
  -- each line's order (waitlisted_at, id), and a position is the index within
  -- the date's run + 1, computed client-side — never stored. An entry whose
  -- date's session has ended waits for nothing and is left out
  -- (waitlist_entry_is_open). An entry holds no
  -- seat, so it carries no subscription. has_payment_marker decides something
  -- here: a demote files the ended seat's booking on the entry, so a family
  -- that paid and was later demoted has a paid shape, where one that only ever
  -- queued has none. The two seat-offer stamps are read by the waitlist card,
  -- and beside them seat_offer_deadline, the instant the offer lapses, from
  -- seat_offer_deadline(): the card compares it with the clock and never
  -- derives a deadline of its own.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(w.participant_id, w.customer_id)
           || jsonb_build_object(
                'waitlist_entry_id', w.id,
                'session_date',      w.session_date,
                'waitlisted_at',     w.waitlisted_at,
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = w.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                ),
                'seat_offer_sent_at',            w.seat_offer_sent_at,
                'seat_offer_expiry_notified_at', w.seat_offer_expiry_notified_at,
                'seat_offer_deadline',           public.seat_offer_deadline(w)
              )
           ORDER BY w.session_date NULLS FIRST, w.waitlisted_at, w.id
         ), '[]'::jsonb)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id
     AND public.waitlist_entry_is_open(w.product_id, w.session_date);

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'groups',     v_groups,
    'unassigned', v_unassigned,
    'waitlist',   v_waitlist
  );
END;
$$;


--
-- Name: FUNCTION get_product_groups_with_details(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) IS 'Admin-gated snapshot behind the product Groups panel: each group with its current gedus (one per current assignment period, each with its role, which the panel''s per-pill role select reads and writes back through apply_group_changes), its trainees ({id, first_name, email}, in placement order) and its `members`, the seats placed in it now (group_members_now) in placement order; `unassigned`, the live seats with no open placement (unplaced_seats_now), oldest first; and `waitlist`, the product''s open waitlist entries (waitlist_entry_is_open), ordered by the date each waits for and then in the line''s (waitlisted_at, id) order, so each date''s line is one run. Every item carries the person it is about (group_panel_person_document): participant_* (whoever holds the place, Minecraft and Roblox identities included, so the panel can show whichever the product''s topic is about — the topic itself is not emitted, since the page holds the product row), the first-linked parent''s parent_first_name/parent_last_name/parent_email on a child, and participant_email on an adult. A member and an inbox item are a SEAT: seat_id, enrollment_id, seat_started_at, has_live_subscription (its subscription, a cancelled one left out, so live rather than ever-existed) and has_payment_marker (its booking is a paid shape — money once arrived for it); a member adds placed_at (when it entered this group) and the staff-only note with note_updated_by_first_name. A waitlist item is an ENTRY: waitlist_entry_id, session_date (the date it waits for, on a product selling seats by session, else NULL), waitlisted_at, has_payment_marker (the booking it joined with, or the one of the seat a demote ended) and the two seat-offer stamps, seat_offer_sent_at and seat_offer_expiry_notified_at; an entry holds no seat, so it carries no subscription. Beside them the item carries seat_offer_deadline, the instant the offer lapses, from seat_offer_deadline(); NULL on an entry never offered a seat. This panel is the PERMANENT assignment editor; the session card''s staffing editor is a different tool, and nothing links the two, deliberately. A member and an inbox item also carry paused (the seat is paused now, is_seat_paused), first_session_back_at (the start of the first session the participant can join again, seat_first_session_back_at; NULL when not paused, unplaced or none to name) and pause_overdue (is_seat_pause_overdue: paused past its planned resume, so the resumption payment is outstanding), so an admin can answer a family about either.';


--
-- Name: FUNCTION get_product_groups_with_details(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) TO service_role;


--
-- Name: admin_switch_club(uuid, uuid, text, uuid, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE OR REPLACE FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_source_product_id   uuid;
  v_seat                public.seats;
  v_locked              integer;
  v_target_type         public.product_type;
  v_target_mode         public.billing_mode;
  v_live_sub            text;
  v_live_price          text;
  v_group_id            uuid;
  v_target_seat_id      uuid;
  v_target_enrollment_id uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id
    INTO v_source_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A trial seat is the one session it was booked for: it is cancelled
  -- (admin_remove_seat), never switched. Asked of the product's seat shape, as
  -- every rule about a dated seat is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_source_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    RAISE EXCEPTION 'seat % is a trial''s booked session, which is cancelled, never switched', p_seat_id
      USING ERRCODE = 'P0036';
  END IF;

  -- Refused BEFORE the lock below, not after: the lock reads both products in
  -- one `IN` list, and a target equal to the source collapses that list to a
  -- single row — which would surface as "the target does not exist" and send an
  -- admin looking for a missing product instead of telling them the seat is
  -- already there.
  IF p_target_product_id = v_source_product_id THEN
    RAISE EXCEPTION 'seat % is already on product % — a switch needs a different target (same product)',
      p_seat_id, p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- BOTH product rows, locked in ONE statement ORDERED BY id. Two admins
  -- switching in opposite directions (a seat from A to B while another goes from
  -- B to A) take the same two locks; taking them in the order the ids sort in
  -- means both transactions queue on the same row first, so one waits rather
  -- than the pair deadlocking. The order is the whole point of the ORDER BY —
  -- it is not a presentation choice and must not be dropped.
  --
  -- The source is locked as well as the target because a seat ends there: its
  -- seat counts and its group list are read by every other seat writer under
  -- this same lock.
  SELECT count(*)
    INTO v_locked
    FROM (
      SELECT id
        FROM public.products
       WHERE id IN (v_source_product_id, p_target_product_id)
       ORDER BY id
         FOR UPDATE
    ) locked;
  -- The source exists by foreign key, so a missing row can only be the target.
  IF v_locked < 2 THEN
    RAISE EXCEPTION 'target product % does not exist', p_target_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- THE SEAT, READ UNDER THE LOCKS, against what the route's check saw. A seat
  -- never changes product, so a source other than the expected one is a check
  -- made against another seat's product.
  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;

  IF v_seat.product_id IS DISTINCT FROM p_expected_source_product_id THEN
    RAISE EXCEPTION 'seat % is on product %, not the % the switch was checked against — the seat has moved',
      p_seat_id, v_seat.product_id, p_expected_source_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- The switch ends the seat, and a seat ends once. One that has already been
  -- switched or moved is the stale dialog pressed again — a second admin, or a
  -- sheet that has not refetched — and by then the caller has moved the money,
  -- so it is refused as the seat having moved, the refusal the route answers
  -- with a conflict.
  IF v_seat.ended_at IS NOT NULL THEN
    IF v_seat.end_cause IN ('club_switched', 'moved') THEN
      RAISE EXCEPTION 'seat % ended when it went to another product (%) — the seat has moved',
        p_seat_id, v_seat.end_cause
        USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'seat % has ended (%) and is not active — only an active seat can be moved',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  -- A pause not ended, under way or scheduled ahead: what a switch does to a
  -- pause is not decided (owner, 2026-12-14), so until it is the seat is not
  -- switched. Read under the product lock, which sync_seat_pause takes too.
  IF EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = p_seat_id
       AND p.ended_at IS NULL
  ) THEN
    RAISE EXCEPTION 'seat % has a pause that has not ended — the seat is paused',
      p_seat_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- A LIVE subscription, in exactly the sense admin_remove_seat and
  -- demote_to_waitlist mean it: a family_subscriptions row whose status is
  -- anything but `cancelled`. The predicate is deliberately the same one, read
  -- from the opposite side — those two refuse BECAUSE a subscription is live,
  -- and this one refuses because none is. A seat with nothing to bill is
  -- admin_move_seat's, and there is no price to swap.
  SELECT stripe_subscription_id, stripe_price_id
    INTO v_live_sub, v_live_price
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id
     AND status <> 'cancelled';
  IF v_live_sub IS NULL THEN
    RAISE EXCEPTION 'seat % has no live subscription to move',
      p_seat_id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- THE PRICE, against what the check read. `IS DISTINCT FROM` because the
  -- stored id is nullable and a null on either side is still a disagreement.
  -- What this catches is the case a Stripe idempotency key cannot: a replayed
  -- update answers the caller with the stored response of the FIRST request
  -- without touching the subscription, so a stale dialog can believe it moved
  -- a price that is no longer where it thought it was.
  IF v_live_price IS DISTINCT FROM p_expected_stripe_price_id THEN
    RAISE EXCEPTION 'subscription % is on price %, not the % the switch was checked against — the price has changed',
      v_live_sub, v_live_price, p_expected_stripe_price_id
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT product_type, billing_mode
    INTO v_target_type, v_target_mode
    FROM public.products
   WHERE id = p_target_product_id;

  -- Asked through the shared predicate rather than spelled out as a
  -- `product_type` comparison, so the panel's picker and this refusal cannot
  -- drift apart. The billing_mode half is stated as well as implied: the money
  -- condition is what this refusal is about, and a reader should not have to
  -- open the predicate to see it.
  IF v_target_mode <> 'paid'
     OR NOT public.is_subscription_shaped(v_target_type, v_target_mode) THEN
    RAISE EXCEPTION 'product % is not a paid subscription club — there is no subscription price to move to',
      p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_group_id IS NOT NULL THEN
    -- THE ADMIN'S OWN PLACEMENT, and the one thing that has to be true about
    -- it. Read under the target's lock taken above, so the group list cannot
    -- change between this check and the write. A group of the SOURCE is the
    -- mistake this refuses in practice — the dialog is opened from the source
    -- club's panel. The placement's foreign key would refuse it as well; this
    -- check comes first so a foreign group and an unknown one are refused with
    -- the one message the switch route recognises, which matters because by
    -- then the route has already moved the Stripe subscription.
    PERFORM 1
       FROM public.product_groups
      WHERE id = p_group_id
        AND product_id = p_target_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'group % is not a group of the target product % — a switched seat can only land in a group of the club it moves to',
        p_group_id, p_target_product_id
        USING ERRCODE = 'check_violation';
    END IF;

    v_group_id := p_group_id;
  ELSE
    -- THE SHARED PLACEMENT RULE, applied to the TARGET, and still the
    -- answer whenever the admin names no group. A no-charge product with
    -- exactly one group has no placement decision left in it; anything else
    -- lands in the unassigned inbox. A paid target — which the refusal above
    -- has just guaranteed — therefore always resolves to NULL, and the rule is
    -- written out anyway rather than short-circuited to NULL, so placement
    -- stays ONE rule with one home instead of two that agree today. LIMIT 2
    -- because the question is "exactly one?", not "how many?".
    IF public.is_no_charge(v_target_mode) THEN
      SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
        INTO v_group_id
        FROM (
          SELECT id FROM public.product_groups
           WHERE product_id = p_target_product_id
           LIMIT 2
        ) g;
    END IF;
  END IF;

  -- THE SEAT ON THE TARGET, in the participant's enrollment there (created if
  -- this is their first seat on it), paid for by the same customer and placed
  -- in the chosen group from its first instant. It carries the source seat's
  -- booking, the purchase the participant's place descends from (its UTM tag
  -- and payment marker go on reading through it). A
  -- participant already holding an open seat on the target, or waiting in its
  -- line, is refused by the tables with 23505 — deliberately not pre-checked
  -- here: the commit route pre-flights it with a plain read before it touches
  -- Stripe. Nothing group-scoped travels: attendance marks, creations and feed
  -- history belong to the old group and stay there.
  SELECT st.seat_id, st.enrollment_id
    INTO v_target_seat_id, v_target_enrollment_id
    FROM public.start_seat(
      p_target_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
      'club_switched', (SELECT auth.uid()), v_group_id
    ) st;

  -- The subscription follows the seat it now pays for, with the price the
  -- route has moved it onto, and NOTHING else on the row changes — its
  -- currency and its Stripe customer are properties of the subscription, which
  -- has not moved. Moved before the old seat ends, because ending a seat
  -- cancels the subscription row still on it. Payments stay on the old seat:
  -- they paid for it.
  UPDATE public.family_subscriptions
     SET seat_id         = v_target_seat_id,
         stripe_price_id = p_stripe_price_id
   WHERE seat_id = p_seat_id;

  -- The old seat ends at the same instant the new one starts, with its
  -- placement, and keeps its history.
  PERFORM public.end_seat(p_seat_id, 'club_switched', (SELECT auth.uid()));

  RETURN jsonb_build_object(
    'source_seat_id',         p_seat_id,
    'target_seat_id',         v_target_seat_id,
    'target_enrollment_id',   v_target_enrollment_id,
    'source_product_id',      v_seat.product_id,
    'target_product_id',      p_target_product_id,
    'group_id',               v_group_id,
    'stripe_subscription_id', v_live_sub
  );
END;
$$;


--
-- Name: FUNCTION admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) IS 'Admin-gated club switch, database half: ends one open, SUBSCRIBED seat and starts one on another paid consumer club, and moves its family_subscriptions row to the new seat with the price id the route has already moved the Stripe subscription onto. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins switching in opposite directions from deadlocking. The new seat starts through start_seat, cause club_switched, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause club_switched, ended_by the acting admin, at the same instant, with its placement. The subscription row moves before the old seat ends, so it is never cancelled; payments and leaving feedback stay on the old seat. Refusals, each with its own errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is not a paid subscription-shaped club, p_group_id names a group that is not the target''s, or the live subscription no longer carries p_expected_stripe_price_id (the price has changed) (check_violation); the seat carries no live subscription — a family_subscriptions row whose status is anything but cancelled, the same predicate admin_remove_seat refuses ON (object_not_in_prerequisite_state). The two expected-state arguments bind the write to what the commit route actually read: Stripe replays a reused idempotency key without touching the subscription, so a stale dialog can believe it moved a price it did not. p_group_id is the admin''s placement on the target, chosen in the same dialog as the switch; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target, which for a paid target is always the unassigned inbox. Seat cap, age range, region lock, product status and required consents are deliberately NOT enforced: admins are trusted and the panel raises each as a picker warning. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505 and the commit route pre-flights it with a plain read before touching Stripe. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id and stripe_subscription_id. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead. A seat with a pause not ended, under way or scheduled ahead, is refused (check_violation, the seat is paused) until the pause ends or is removed: what a switch does to a pause is not decided, and the commit route pre-flights it before Stripe is touched.';


--
-- Name: FUNCTION admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) TO service_role;


