-- What a pause means to the people who read about it (owner rulings,
-- 2026-12-14). My SOG is about sessions: a family and an educator are told the
-- first session the child can join again, never a billing date.
--
-- 1. seat_first_session_back_at answers that session, and the two readers
--    beside it (is_seat_pause_overdue, seat_pause_roster_document) answer
--    "paused now, and is the resumption overdue" for the documents.
-- 2. The family's reads: the subscription states carry a paused seat and an
--    overdue pause as a payment problem, and every planned session row says
--    whether the seat is paused throughout it, with the plan reaching the first
--    session back.
-- 3. The staff's reads: each roster member, and each member and inbox seat on
--    the admin groups panel, carries whether it is paused now and its first
--    session back; the admin's also whether the pause is overdue.
-- 4. A pause change stamps its seat's product, as a seat change does.
-- 5. A club switch is refused while the seat has a pause not ended.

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
         -- From the day the pause starts to a year past its planned resume:
         -- the session after it is inside unless a year of the group's
         -- sessions is cancelled, and a term ending sooner clips the span.
   CROSS JOIN LATERAL public.planned_group_sessions(
         pr.id,
         (p.started_at AT TIME ZONE pr.timezone)::date,
         (p.resumes_at AT TIME ZONE pr.timezone)::date + 366
       ) AS planned
   WHERE p.seat_id = p_seat_id
     -- A pause not ended whose planned resume is still ahead. One with none,
     -- or one that passed without the pause ending, has no session back yet.
     AND p.ended_at IS NULL
     AND p.resumes_at > now()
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

COMMENT ON FUNCTION public.seat_first_session_back_at(p_seat_id uuid) IS 'The start instant of the first session the seat''s participant can join again after its pause: for a pause not ended whose planned resume (resumes_at) is still ahead, the first planned session of the seat''s group now (its placement holding a place, is_held_placement) that starts at or after the pause''s start, runs — on the plan (planned_group_sessions: the schedule inside the term, less the holiday breaks) and not cancelled by the group — falls within the seat and the placement, and is not paused throughout (seat_paused_throughout). The answer a family and an educator are shown instead of any billing date. NULL when the seat has no such pause (none, ended, no planned resume, or one that passed — the resumption payment failed and the child stays paused until Stripe resumes it), when the seat is unplaced, or when the group has no such session within a year of the planned resume or before the term ends. A pause scheduled ahead answers too. Granted to service_role; the SECURITY DEFINER readers call it.';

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
              AND p.resumes_at <= now()
         );
$$;

COMMENT ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) IS 'Whether the seat is paused now (is_seat_paused) past its planned resume: the pause has started and not ended, and its resumes_at has passed. Stripe keeps a subscription paused until the resumption payment succeeds, so this is a payment problem, derived when read and stored nowhere. Shown to the family and to an admin, never to an educator. Granted to service_role; the SECURITY DEFINER readers call it.';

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

COMMENT ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) IS 'A seat''s pause as a roster shows it, merged into each member of the staff documents: {paused, first_session_back_at} — paused is whether the seat is paused now (is_seat_paused), and first_session_back_at the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused now or when there is none to name. Nothing about billing: an overdue pause is the admin documents'' own key. Granted to service_role; the SECURITY DEFINER readers call it.';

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

COMMENT ON FUNCTION public.get_my_enrollment_subscription_states() IS 'The billing-state signals on My SOG''s cards: for every seat live now (is_live_seat) that the caller pays for or holds, its subscription when it is past_due or canceling, or when the seat is paused now (is_seat_paused) and the subscription not cancelled, as {enrollment_id, seat_id, status, current_period_end, cancel_at, paused, payment_problem, first_session_back_at} — the card is the enrollment''s, and the badge belongs to its live seat''s subscription. cancel_at is the instant Stripe will end the subscription, the access-until date of a canceling one, which always has it; a past_due one may have it or not. A paused subscription is stored active, so a paused row''s status is whatever the subscription''s is. paused is whether the seat is paused now; payment_problem is true when the subscription is past_due or the pause is overdue (is_seat_pause_overdue: its planned resume passed without it ending, which is a resumption payment not yet made); first_session_back_at is the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused or when there is none to name — a pause''s billing dates are not carried. No money. SECURITY DEFINER because a gamer has no policy on family_subscriptions, narrowed to the caller''s own seats; takes no argument, so the set is defined by auth.uid() alone.';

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

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat holding its place (is_held_seat) — as the buyer or as the one in the seat — started or still to start, placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the seat''s group has cancelled that date and false on an unplaced seat, and `paused` true when one pause of the seat covers the whole session (seat_paused_throughout) — a pause under way or scheduled ahead, and, once a planned resume has passed without the pause ending, every session from then on. A paused session is listed, not dropped: the card shows it as paused and offers no Join. So a date booked weeks ahead has its card''s plan from booking. An enrollment holds at most one seat that holds its place, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled, and no billing date. Only the sessions the seat''s period overlaps: none that ended before the seat started and none starting after a seat with a known end ends, and of a dated seat only the sessions on its date (seats.session_date), so its plan is its one booked session. The span runs from the day before the earlier of the product-local today and the product-local date of the placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s cancel_at falls on, the instant Stripe ends it, to the date a seat with a known end ends, and to the date of the seat''s first session back from a pause (seat_first_session_back_at). That span holds the four things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; the first session back from a pause, however long the pause; and the prep window, the second session starting at or after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a club seat''s moment is never after now, while a dated seat''s plan is its one session whatever its moment. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, and seat_pauses, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';

REVOKE ALL ON FUNCTION public.get_my_planned_sessions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO service_role;

-- ---------------------------------------------------------------------------
-- A pause change stamps its seat's product
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.note_seat_pause_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_seat_id := OLD.seat_id;
  ELSE
    v_seat_id := NEW.seat_id;
  END IF;
  -- A pause deleted with its seat finds no seat, and the seat's own delete
  -- has stamped the product already; so has a product being deleted.
  INSERT INTO public.product_seat_changes (product_id, changed_at)
  SELECT p.id, clock_timestamp()
    FROM public.seats s
    JOIN public.products p ON p.id = s.product_id
   WHERE s.id = v_seat_id
  ON CONFLICT (product_id) DO UPDATE SET changed_at = EXCLUDED.changed_at;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.note_seat_pause_change() IS 'Trigger on seat_pauses (insert, update, delete): stamps the product_seat_changes row of the pause''s seat''s product with the clock, as note_product_seat_change does for a seat, so a view subscribed to the product''s stamp reads its roster again when a participant pauses or resumes. Writes nothing when the seat or its product is gone. Granted to nobody.';

REVOKE ALL ON FUNCTION public.note_seat_pause_change() FROM PUBLIC;

CREATE TRIGGER trg_seat_pauses_note_seat_change
  AFTER INSERT OR DELETE OR UPDATE ON public.seat_pauses
  FOR EACH ROW EXECUTE FUNCTION public.note_seat_pause_change();

COMMENT ON TABLE public.product_seat_changes IS 'Per product, when a seat on it last started or ended, a waitlist entry was last filed or left, or a pause of one of its seats was last written — word that the product''s seat counts, or who on it is paused, may have changed, for a view to subscribe to live (it is in the supabase_realtime publication) and then read again. It carries no count: the counts are derived when read, by get_product_seat_counts and get_session_seat_counts. Written only by the triggers on seats, waitlist_entries and seat_pauses; a product nobody has booked has no row. Public like the counts it announces.';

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
-- Name: get_gedu_group_feed(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE OR REPLACE FUNCTION public.get_gedu_group_feed(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
  v_product    jsonb;
  v_group      jsonb;
  v_site       jsonb;
  v_roster     jsonb;
  v_placements jsonb;
  v_sessions   jsonb;
  v_gedus      jsonb;
  v_substitutions     jsonb;
  v_cancellations     jsonb;
  v_trainees          jsonb;
  v_temporary_seat    jsonb;
  v_viewer     uuid    := (SELECT auth.uid());
  v_is_admin   boolean;
  v_start_date date;
  v_horizon    date;
BEGIN
  -- Guard-first, in the shape set_group_notes established and the authorization
  -- spine reads: the role half admits an admin or a gedu and refuses everyone
  -- else on the first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. An admin passes it outright — the admin group details
  -- page renders this same document for any group of any product, which is what
  -- makes it the same surface as the gedu workspace rather than a second one.
  --
  -- For a GEDU this is unchanged: v1 shows them only their OWN group's feed.
  -- Peer-group feeds are not a schema restriction — relaxing this to "any group
  -- on a product the caller is assigned to" is a change to this predicate alone,
  -- and nothing downstream assumes the caller teaches the group they are
  -- reading, which is exactly what the admin path above now relies on.
  v_is_admin := public.is_admin();

  IF NOT v_is_admin
     AND NOT public.gedu_teaches_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT g.product_id, p.start_date INTO v_product_id, v_start_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The plan's span, which the holiday breaks share.
  v_horizon := public.session_plan_horizon(v_product_id, p_group_id);

  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    'billing_mode', p.billing_mode,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    -- Gedu-only, and stored somewhere only this function and an admin can
    -- reach. This document is never served to a parent or a gamer.
    'material_url', psd.material_url,
    -- Staff-facing only, and the one thing a client needs before it can
    -- decide that the final session owes creations: the condition is derived on
    -- the client from this flag, the schedule and the roster's creations, so no
    -- document carries an "owed" field of its own.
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

  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'fallback_ordinal', public.fallback_ordinal(g),
    'public_note', g.public_note,
    'gedu_note',   g.gedu_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = p_group_id;

  -- The venue, on in-person and hybrid products. An online municipality club carries a
  -- location_id too (a municipality, by CHECK), so "has a location" is the
  -- wrong test and would put a site-notes panel on a club that has no building.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes,
    'gedu_note',   ssd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd       ON sd.location_id  = l.id
  LEFT JOIN public.site_staff_details ssd ON ssd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- The roster: the members of the group now (group_members_now). Who was
  -- on a past session's register is the `placements` list below, not this.
  -- `seat_started_at` travels with each row so the client can tell someone
  -- who joined last week from one who has been here all term.
  --
  -- The identity key is `participant_id`. Every row on this roster is whoever
  -- holds the seat, and that can be an adult — the
  -- birth year and month / gender / game-account columns below simply come back NULL
  -- for one, which is the deliberate empty the row renders rather than a gap.
  --
  -- Both platforms travel, and neither implies the other: a child may
  -- have given one handle, both, or none. Which one a surface draws is decided
  -- by the product's topic, which this document does not carry — the page takes
  -- it from get_gedu_assigned_product.
  --
  -- `seat_started_at` and `placed_at` answer two different questions and
  -- both travel: the first is when the member's seat on the PRODUCT began,
  -- the second when it entered THIS GROUP, and a member moved between two
  -- groups of one product has a fresh second and an unchanged first.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_roster
    FROM (
      SELECT jsonb_build_object(
        'participant_id',     m.participant_id,
        'first_name',         gmp.first_name,
        'seat_started_at',    m.seat_started_at,
        'birth_year',         gprof.birth_year,
        'birth_month',        gprof.birth_month,
        'gender',             gprof.gender,
        'minecraft_username', mca.minecraft_username,
        'minecraft_uuid',     mca.minecraft_uuid,
        'roblox_username',    rba.roblox_username,
        'roblox_user_id',     rba.roblox_user_id,
        -- Every gamer account is created by a parent who signed up with an
        -- email, so on a CHILD row this is non-null in practice. An ADULT row
        -- has no parent link at all, so it is NULL there and the wire contract
        -- allows it — the address for that row is the one below.
        'parent_email', (
          SELECT pp.email
            FROM public.parent_gamer pgm
            JOIN public.profiles pp ON pp.id = pgm.parent_id
           WHERE pgm.gamer_id = m.participant_id
           ORDER BY pgm.created_at ASC NULLS LAST, pgm.id ASC
           LIMIT 1
        ),
        -- The adult's own address, and NULL on every child row. Deliberately
        -- not "the participant's email whoever they are": a gamer's profile
        -- email is the synthetic @gamer.sogverse.internal handle, which is not
        -- a mailbox and must never reach a copy-email affordance. The role
        -- check is what makes "adult seat" mean the ROLE, not id
        -- equality alone: a hand-written row with a gamer's id transposed into
        -- customer_id satisfies the equality but is not a customer, and yields
        -- NULL here rather than leaking the synthetic handle.
        'participant_email',
          CASE WHEN m.participant_id = m.customer_id
                AND gmp.role = 'customer' THEN gmp.email END,
        -- The staff-only flair, in parity with
        -- get_gedu_assigned_product's roster — the two shapes are kept
        -- identical on purpose, and this is the copy the page renders.
        -- placed_at is when the member's open placement in this group began.
        'placed_at',                  m.placed_at,
        'note',                       gn.note,
        'note_updated_by_first_name', ned.first_name,
        -- The one field on this roster that is NOT staff-only: the
        -- member's own family reads the same list on their product page. It
        -- rides here because the roster is where the per-gamer dialog is opened
        -- from, and because the client derives the final session's fourth
        -- completeness condition by tallying it against this same roster.
        -- Always an array, never null.
        'creations',                  COALESCE(gc.creations, '[]'::jsonb)
      )
      -- Whether the member is paused now, and their first session back.
      -- Nothing about billing.
      || public.seat_pause_roster_document(m.seat_id) AS entry
        FROM public.group_members_now(p_group_id) m
        JOIN public.profiles gmp                ON gmp.id        = m.participant_id
        LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
        LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
        LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
        -- Keyed on exactly (group_id, participant_id), so this cannot fan the
        -- row out; profiles.id behind it is a primary key.
        LEFT JOIN public.gamer_group_notes gn
               ON gn.group_id       = p_group_id
              AND gn.participant_id = m.participant_id
        LEFT JOIN public.profiles ned           ON ned.id        = gn.updated_by
        -- Same key, same guarantee.
        LEFT JOIN public.gamer_group_creations gc
               ON gc.group_id       = p_group_id
              AND gc.participant_id = m.participant_id
    ) AS roster_rows;

  -- Every placement period the group has had, ended ones included: the input
  -- the client places each session's register from, by the overlap rule
  -- group_placements_during states — placed before the session ended and not
  -- moved out or gone before it started — so a member who has since left or
  -- moved is still on the sessions they were placed for, and one placed after
  -- a session is not on it. First name only, in the shape of `gedus`.
  SELECT public.group_placements_document(p_group_id) INTO v_placements;

  -- Every stored row for the group, newest first — including rows the schedule
  -- no longer projects. An orphan is history, not a mistake.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',               s.id,
        'session_date',     s.session_date,
        'starts_at',        s.starts_at,
        'ends_at',          s.ends_at,
        'report',           s.report,
        'gedu_note',        s.gedu_note,
        'created_at',       s.created_at,
        'updated_at',       s.updated_at,
        'created_by',       s.created_by,
        'updated_by',       s.updated_by,
        -- When this session's report was mailed to the group's families, and
        -- NULL until it has been. The card renders the sent line from
        -- it and decides whether to offer the button, so it has to travel with
        -- the session rather than be read separately.
        --
        -- Its partner column `report_emailed_by` deliberately stays OFF the
        -- wire: it is an audit trail for staff, nothing renders it, and the
        -- card's author chip is `updated_by_first_name` above.
        'report_emailed_at', s.report_emailed_at,
        -- The last editor's first name, for the author chip on the card.
        --
        -- LEFT-JOIN-shaped on purpose: NULL when nothing has stamped the row
        -- yet, and NULL again if the profile has gone. The FK is ON DELETE SET
        -- NULL, so the second case cannot arise from a deleted profile — it is
        -- written this way so the shape survives any future relaxation rather
        -- than because it is reachable today.
        --
        -- This is the LAST TOUCHER of the whole session, not the report's
        -- author: an attendance correction or a staff-note edit moves it.
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        -- The session's photos. `created_by` is deliberately NOT on the
        -- wire — it is safeguarding audit, it gates nothing and nothing renders
        -- it, exactly like report_emailed_by above. Ordered by (created_at, id):
        -- the stamp is clock_timestamp() taken under the session row's lock and
        -- the id breaks a sub-tick tie, so every surface draws the same order.
        -- The URL is derived from the id by one helper rather than stored.
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        -- Sparse map keyed by participant id. A roster member absent from this
        -- object is UNMARKED, which is a different claim from 'absent'.
        'attendance', COALESCE((
          SELECT jsonb_object_agg(a.participant_id, a.status)
            FROM public.session_attendance a
           WHERE a.session_id = s.id
        ), '{}'::jsonb)
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = p_group_id
         -- A row on a holiday does not travel: that date carries its break
         -- and nothing else, and the row is back as it was when the break goes.
         AND NOT public.group_session_date_is_holiday(s.group_id, s.session_date)
    ) AS session_rows;

  -- The group's STAFF: every assignment period it has had, ended ones
  -- included, each with its role and its bounds. The client's staffing
  -- derivation needs two inputs — who was assigned at the session and in what
  -- role, and the non-withdrawn requests for the date — and this is the first
  -- of them; it places each session in the period containing its start, so a
  -- past session keeps the gedu who held the group then. First name only,
  -- exactly as every other staff list on this surface: a workspace names
  -- colleagues, it does not carry their records.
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

  -- Every NON-WITHDRAWN substitution request on the group, unbounded — exactly as this
  -- document already returns every stored session row. A withdrawn request is
  -- history that changes nothing about who is expected, so it is the one status
  -- that does not travel. The client merges these onto its entries by date; a
  -- projected date with no session row carries its requests like any other.
  --
  -- `reason` and `reason_note` ride only for an ADMIN. This document is served
  -- to an admin too (the admin group details page renders the gedu workspace's
  -- body), so the flag is the CALLER's role rather than a property of the RPC —
  -- which is what keeps a `sick` category, which is health data about a
  -- contractor, off a colleague's screen while the one document stays one
  -- document.
  SELECT COALESCE(
           jsonb_agg(
             public.substitution_request_document(r, v_is_admin, v_viewer, true)
             ORDER BY r.session_date DESC, r.created_at, r.id
           ),
           '[]'::jsonb
         )
    INTO v_substitutions
    FROM public.session_substitution_requests r
   WHERE r.group_id = p_group_id
     AND r.status <> 'withdrawn'::public.substitution_request_status;

  -- Cancellation: the group's cancelled sessions in effect, newest first —
  -- including one over a kept record the schedule no longer projects, which
  -- the feed draws as cancelled in the record's place rather than as the
  -- record. The reason, who cancelled and when ride for an ADMIN caller
  -- only, keyed to the caller exactly as a substitution reason is: a gedu
  -- learns that the session is off and nothing about why. One on a holiday is
  -- not listed: that date carries its break alone.
  SELECT COALESCE(
           jsonb_agg(
             public.session_cancellation_document(sc, v_is_admin)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = p_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date);

  -- The group's trainees in the order they were placed, drawn as
  -- Trainee-marked chips after the gedus. A trainee is not staff, so they
  -- are not in `gedus` above and never in the staffing derivation.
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

  -- The reader's TEMPORARY SEAT on the group, or NULL where they hold it
  -- outright: an admin, or a gedu with a current period on it, may write and
  -- mail every session. Anyone else reached this document through
  -- gedu_substitutes_group, and the page offers them only what the database
  -- admits:
  --
  -- * `writes_every_session` — whether a live substitution writes every
  --   session of the group (gedu_writes_group_session).
  -- * `session_dates` — the dates they may mail, and the only ones they may
  --   write unless a substitution writes every session: the dates they
  --   substitute (gedu_holds_unexpired_substitution, the card's own test) and
  --   the dates they still hold through an ended assignment
  --   (gedu_unexpired_ended_assignment_dates).
  -- * `voice_dates` — the dates whose room admits them, which are the
  --   substitution dates alone. is_voice_group_member and the voice token
  --   route admit a current period on the product, a live substitution on its
  --   date and a trainee seat; an ended assignment is none of them, so its
  --   windowed dates are writes and mail, never a room.
  -- * `teaches_product` — whether they hold a current period on any group of
  --   the product, which admits them to every room of it, this one included,
  --   whatever their seat on this group.
  --
  -- The window is the database's; the page never derives one.
  IF NOT v_is_admin
     AND NOT EXISTS (
           SELECT 1
             FROM public.gedu_group_assignments ga
            WHERE ga.group_id = p_group_id
              AND ga.gedu_id  = v_viewer
              AND ga.ended_at IS NULL
         ) THEN
    WITH substituted AS (
      SELECT DISTINCT r.session_date
        FROM public.session_substitution_requests r
       WHERE r.group_id      = p_group_id
         AND r.substitute_id = v_viewer
         AND r.status        = 'substituted'::public.substitution_request_status
         AND public.gedu_holds_unexpired_substitution(v_viewer, p_group_id, r.session_date)
    ),
    held AS (
      SELECT s.session_date FROM substituted s
      UNION
      SELECT e.session_date
        FROM public.gedu_unexpired_ended_assignment_dates(v_viewer, p_group_id) e
    )
    SELECT jsonb_build_object(
             'writes_every_session',
             public.gedu_holds_live_substitution_on_group(p_group_id),
             'session_dates',
             COALESCE(
               (SELECT jsonb_agg(h.session_date ORDER BY h.session_date) FROM held h),
               '[]'::jsonb
             ),
             'voice_dates',
             COALESCE(
               (SELECT jsonb_agg(s.session_date ORDER BY s.session_date) FROM substituted s),
               '[]'::jsonb
             ),
             'teaches_product',
             EXISTS (
               SELECT 1
                 FROM public.gedu_group_assignments ga
                WHERE ga.product_id = v_product_id
                  AND ga.gedu_id    = v_viewer
                  AND ga.ended_at IS NULL
             )
           )
      INTO v_temporary_seat;
  END IF;

  RETURN jsonb_build_object(
    'product',  v_product,
    'group',    v_group,
    'site',     v_site,
    'roster',   v_roster,
    'placements', v_placements,
    'sessions', v_sessions,
    'gedus',    v_gedus,
    'substitutions',   v_substitutions,
    'cancellations', v_cancellations,
    'trainees',      v_trainees,
    -- The plan from the product's start to this group's horizon: the end
    -- date of a dated product, the eighth unfinished session the group has
    -- not cancelled on an open-ended one. Plain plan rows; the cancellations
    -- above are laid over them by date.
    'planned_sessions', public.planned_sessions_document(v_product_id, v_horizon),
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above.
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon),
    -- The run's last session the group has not cancelled, NULL on an
    -- open-ended product: the session that owes creations.
    'final_session_date', public.group_final_session_date(p_group_id),
    -- NULL, or what the reader's temporary seat reaches; see above.
    'viewer_temporary_seat', v_temporary_seat
  );
END;
$$;


--
-- Name: FUNCTION get_gedu_group_feed(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) IS 'One round trip for a group workspace: product shell (with the gedu-only material link, read from product_staff_details), group notes, site notes on in-person and hybrid products, the roster of the group now (group_members_now), every placement period the group has had (`placements`), and every stored session row with its sparse attendance map and its photos — except a row on a holiday date, which carries its break and nothing else. Carries the product''s planned sessions beside its schedule parameters: `planned_sessions`, the plan from start_date to this group''s session_plan_horizon (planned_sessions_document), so the group''s next running session is inside however many dates ahead of it the group cancelled, as plain {session_date, starts_at, ends_at} rows with no cancellation folded in; `holiday_breaks`, holiday_breaks_document over the same span — each break of a calendar the product follows, with its name in every locale and the plan rows it withdrew; and `final_session_date`, this group''s group_final_session_date — NULL on an open-ended product. `cancellations` lists the cancellations in effect, none on a holiday date. Open to an ADMIN as well as to the assigned gedu, guard-first on assert_role with the ownership question as a second 42501 — the same shape set_group_notes uses. The admin caller is the product page''s per-group GROUP DETAILS page, which renders the gedu workspace''s page body unchanged: one body fed by one document is what keeps the two surfaces one surface, where a second admin-shaped RPC would have started drifting field by field. An admin passes the ownership half outright; a gedu is shown only their OWN group''s feed, and a customer or a gamer is refused on the first statement, which is what keeps the material link and the three staff notes off every family surface. Each roster row is keyed by participant_id (whoever holds the seat, child or adult), carries both game identities (minecraft_username/minecraft_uuid and roblox_username/roblox_user_id, independent of each other and drawn according to the product''s topic, which this document does not carry), and carries two contact fields and never both: parent_email for a child (their linked parent), participant_email for an adult seat (their own address, NULL on child rows because a gamer profile''s email is a synthetic non-mailbox). Each roster row carries seat_started_at (when the member''s seat on the product began) and the staff-only flair — placed_at (when the member''s open placement in THIS group began, as against seat_started_at), note and note_updated_by_first_name — in deliberate parity with get_gedu_assigned_product''s roster, which is the parity the page depends on because it renders this copy. Each roster row additionally carries `creations` (always an array, [] when there is no row) — the one roster field that is NOT staff-only, since the member''s own family reads the same list — and the product shell carries requires_gamer_creations, because the final session''s fourth completeness condition is derived on the CLIENT from that flag, the schedule and this roster''s creations; no document carries an "owed" field. `placements` (group_placements_document) lists every placement period of the group, ended ones included, as {participant_id, first_name, started_at, ended_at}: the client places each session''s register from it by the overlap rule group_placements_during states, so a member who has since left or moved is still on the sessions they were placed for and one placed after a session is not on it; the same register gedu_assignment_summaries and record_attendance use. Each session row carries report_emailed_at — when its report was mailed to the families, NULL until it was — and never report_emailed_by, which is audit and renders nowhere. Each session row also carries `images`: {id, width, height} per photo, ordered by (created_at, id), with the uploader deliberately off the wire for the same reason the sender is. The key sits directly on the session rather than under a versioned name, because the gedu contracts schema is tolerant of unknown keys. The document carries two more members, both of them inputs to the client-side staffing derivation rather than answers from it: `gedus`, every assignment period the group has had, ended ones included, as {id, first_name, role, started_at, ended_at}, so the client places each session in the period containing its start and a past session keeps the gedu who held the group then; and `substitutions`, every NON-WITHDRAWN substitution request on the group, unbounded, in the one shape substitution_request_document defines and every substitution write returns. Withdrawn is the one status that does not travel, because it changes nothing about who is expected. The client merges substitutions onto its entries by date, and a projected date with no session row carries its requests like any other. `reason` and `reason_note` ride for an ADMIN caller only — this document is served to an admin too, so the flag is the CALLER''s role rather than a property of the RPC, which is what keeps a `sick` category off a colleague''s screen while the one document stays one document. `offer_count` rides for an admin and for the requester themselves. The GATE is gedu_teaches_group, which admits a live substitution on the group, so a sub opens the workspace they are substituting. It is the ONE caller that asks substitution_request_document to reveal the requester explicitly. The workspace is reached only by staff on the group and its session card''s staffing line names who is away; the REASON rides on the admin flag alone, so a colleague learns that somebody is absent and never that it was `sick`. `trainees` names the group''s trainee seats as {id, first_name} in placement order, drawn as Trainee-marked chips after the group''s gedus on every workspace shell; a trainee is not in `gedus`, and a trainee cannot read this document — gedu_teaches_group has no trainee arm, and their own read is get_trainee_group_feed. `viewer_temporary_seat` is NULL for an admin and for a gedu holding a current period on the group, who write and mail every session; for anyone else — a substitute, or a gedu taken off the group and still in its window — it is {writes_every_session, session_dates, voice_dates, teaches_product}: whether a live substitution lets them write every session (gedu_writes_group_session); the dates they hold the group for — the dates they substitute and the dates their ended assignment still holds — which are the only sessions they may mail; the dates whose voice room admits them, which are the substitution dates alone, because is_voice_group_member admits an ended assignment to no room; and whether they hold a current period on any group of the product, which admits them to every room of it, this one included. The page reads the window from here and never derives one. The product shell carries its billing_mode, so the workspace tells a free product from a paid one without a second read. Each roster row also carries paused (the member is paused now, is_seat_paused) and first_session_back_at (the start of the first session they can join again, seat_first_session_back_at; NULL when not paused or none to name), merged in from seat_pause_roster_document: a paused member keeps their place on the roster, and nothing about billing travels.';


--
-- Name: FUNCTION get_gedu_group_feed(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_gedu_group_feed(p_group_id uuid) TO service_role;


--
-- Name: get_gedu_assigned_product(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE OR REPLACE FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_caller_id   UUID := (SELECT auth.uid());
  v_my_group_id UUID;
  v_product     JSONB;
  v_groups      JSONB;
BEGIN
  PERFORM public.assert_role('gedu');

  -- This RPC is the door to the whole workspace, so its gate and its "which
  -- group is mine" resolution are ONE question and are answered together. A
  -- substitution has no assignment row to resolve a group from, which is why the
  -- resolution had to be widened alongside the gate rather than only the gate.
  IF p_group_id IS NOT NULL THEN
    -- An explicit group: the substitution card's link carries one, so a gedu substituting
    -- a SIBLING group of a product they already teach lands in the right
    -- workspace instead of their own group's. It must belong to this product
    -- and be one the caller is currently assigned to or substitutes on —
    -- gedu_teaches_group is exactly that pair of questions.
    SELECT g.id
      INTO v_my_group_id
      FROM product_groups g
     WHERE g.id         = p_group_id
       AND g.product_id = p_product_id
       AND public.gedu_teaches_group(g.id);
  ELSE
    -- The caller's current period on this product; there is at most one.
    SELECT group_id
      INTO v_my_group_id
      FROM gedu_group_assignments
     WHERE product_id = p_product_id
       AND gedu_id    = v_caller_id
       AND ended_at IS NULL
     LIMIT 1;

    -- No current assignment on this product: a pure substitution. Resolve the substituted group,
    -- deterministically ordered so two live substitutions on one product answer the
    -- same way every call. (The card always sends p_group_id, so this arm is
    -- the fallback for a bare link rather than the normal path.)
    IF v_my_group_id IS NULL THEN
      SELECT g.id
        INTO v_my_group_id
        FROM product_groups g
       WHERE g.product_id = p_product_id
         AND public.gedu_substitutes_group(g.id)
       ORDER BY g.created_at, g.id
       LIMIT 1;
    END IF;
  END IF;

  IF v_my_group_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    -- Which game identity this product's surfaces are about, if any. The enum
    -- travels as its text value; the mapping from a topic to a platform is a
    -- client-side decision (minecraft_java -> Minecraft, roblox_studio ->
    -- Roblox, everything else -> no game identity), deliberately not encoded
    -- here: a topic gaining or losing a platform is a product decision, not a
    -- schema change.
    'topic',        p.topic,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    -- In shell parity with get_gedu_group_feed's, for the same reason the
    -- rosters are in parity: the page composes both documents.
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'locale',      pt.locale,
                 'name',        pt.name,
                 'description', pt.short_description,
                 'voice_join_instructions', pt.voice_join_instructions
               )
             )
        FROM product_translations pt
       WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'weekday',          ss.weekday,
                 'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
                 'duration_minutes', ss.duration_minutes
               )
               ORDER BY ss.weekday, ss.start_time
             )
        FROM schedule_slots ss
       WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM products p
  WHERE p.id = p_product_id;

  IF v_product IS NULL THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
           jsonb_agg(g ORDER BY g->>'created_at', g->>'id'),
           '[]'::jsonb
         )
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',            pg.id,
        'name',          pg.name,
        'fallback_ordinal', public.fallback_ordinal(pg),
        'created_at',    pg.created_at,
        'is_my_group',   (pg.id = v_my_group_id),
        -- The register of the group's next session, the one its Join names,
        -- whoever is on it — named for the participant rather than for a
        -- gamer, because an adult parent can hold a seat and a gamer-shaped
        -- name would be a lie the badge repeats on screen.
        'participant_count',   public.group_session_register_size(
                                 pg.id, public.group_next_session_date(pg.id)
                               ),
        -- The group's staff now — current periods only — each with their
        -- assignment ROLE, primary or assistant. Every read that LISTS a
        -- group's staff carries it, because "who is on this group" and "in what
        -- capacity" are one answer, and the role is a pay CLASS rather than a
        -- figure.
        'gedus', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         gp.id,
                     'first_name', gp.first_name,
                     'role',       ga.role
                   )
                   ORDER BY gp.first_name
                 )
            FROM gedu_group_assignments ga
            JOIN profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        'roster',
          CASE WHEN pg.id = v_my_group_id THEN
            COALESCE((
              SELECT jsonb_agg(
                       jsonb_build_object(
                         'participant_id',     m.participant_id,
                         'first_name',         gmp.first_name,
                         'birth_year',         gprof.birth_year,
                         'birth_month',        gprof.birth_month,
                         'gender',             gprof.gender,
                         'minecraft_username', mca.minecraft_username,
                         'minecraft_uuid',     mca.minecraft_uuid,
                         'roblox_username',    rba.roblox_username,
                         'roblox_user_id',     rba.roblox_user_id,
                         'parent_email',       (
                           SELECT pp.email
                             FROM parent_gamer pgm
                             JOIN profiles pp ON pp.id = pgm.parent_id
                            WHERE pgm.gamer_id = m.participant_id
                            ORDER BY pgm.created_at ASC NULLS LAST,
                                     pgm.id           ASC
                            LIMIT 1
                         ),
                         -- Shape parity with get_gedu_group_feed, which is the
                         -- copy every rendered roster actually comes from. Kept
                         -- deliberately rather than left out: one roster shape
                         -- with two definitions is how the two drift, and the
                         -- next reader would delete the wrong one. Do not
                         -- remove this as unused. The role check keeps it in
                         -- step with the feed: an id transposition yields NULL
                         -- rather than a gamer's synthetic handle.
                         'participant_email',
                           CASE WHEN m.participant_id = m.customer_id
                                 AND gmp.role = 'customer'
                                THEN gmp.email END,
                         -- The staff-only flair. Emitted for every roster row,
                         -- note or no note. When the member was placed in the
                         -- group is a FACT and the clubs-only newcomer rule is
                         -- a PRESENTATION rule applied client-side, so nothing
                         -- here is nulled out by product type.
                         'placed_at',                  m.placed_at,
                         'note',                       gn.note,
                         'note_updated_by_first_name', ned.first_name,
                         -- In parity with the feed's roster. Always an array,
                         -- never null.
                         'creations',                  COALESCE(gc.creations, '[]'::jsonb)
                       )
                       -- In parity with the feed's roster: paused now, and the
                       -- first session back.
                       || public.seat_pause_roster_document(m.seat_id)
                       ORDER BY gmp.first_name
                     )
                FROM public.group_members_now(pg.id) m
                JOIN profiles gmp              ON gmp.id        = m.participant_id
                LEFT JOIN gamer_profiles gprof  ON gprof.user_id = m.participant_id
                LEFT JOIN minecraft_accounts mca ON mca.user_id  = m.participant_id
                LEFT JOIN roblox_accounts rba    ON rba.user_id   = m.participant_id
                -- Keyed on exactly (group_id, participant_id), so this cannot
                -- fan the row out; profiles.id behind it is a primary key.
                LEFT JOIN public.gamer_group_notes gn
                       ON gn.group_id       = pg.id
                      AND gn.participant_id = m.participant_id
                LEFT JOIN public.profiles ned ON ned.id = gn.updated_by
                -- Same key, same guarantee.
                LEFT JOIN public.gamer_group_creations gc
                       ON gc.group_id       = pg.id
                      AND gc.participant_id = m.participant_id
            ), '[]'::jsonb)
          ELSE NULL
          END
      ) AS g
        FROM product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  RETURN jsonb_build_object(
    'product',     v_product,
    'my_group_id', v_my_group_id,
    'groups',      v_groups,
    -- The plan to the caller's group's horizon and its final session, in parity with
    -- get_gedu_group_feed's, for the reason the shell and the roster are in
    -- parity: the page composes both documents.
    'planned_sessions', public.planned_sessions_document(
                          p_product_id, public.session_plan_horizon(p_product_id, v_my_group_id)
                        ),
    'final_session_date', public.group_final_session_date(v_my_group_id)
  );
END;
$$;


--
-- Name: FUNCTION get_gedu_assigned_product(p_product_id uuid, p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) IS 'One round trip for a gedu opening a product they have a seat on: the product shell, which group is theirs, and every group on the product with its participant_count and gedus. participant_count is the register of the group''s next session — the one its Join names (group_next_session_date) — by the overlap rule (group_session_register_size): one rule for every product, so on a club it is the group now unless somebody joins or leaves before that session, and on a product selling seats by session the seats booked for that date; 0 for a group with no session ahead. The roster — the members of the group now — rides only on the caller''s own group and is keyed by participant_id — the same shape get_gedu_group_feed serves, kept in parity on purpose even though the rendered roster always comes from the feed''s fresher copy. The shell carries the product''s topic (which decides whether a game identity is shown at all, and which one) and each roster entry carries roblox_username/roblox_user_id beside the Minecraft pair. Each roster entry also carries the staff-only flair — placed_at (when the member''s open placement in the group began), note and note_updated_by_first_name — emitted unconditionally, because when a member was placed is a fact and the clubs-only newcomer rule is applied by the client. Each roster entry carries `creations` too (always an array, [] when there is no row) and the shell carries requires_gamer_creations, both in parity with get_gedu_group_feed for the same reason every other field is: the page composes both documents. THIS IS THE DOOR A SUBSTITUTION COMES THROUGH, and both halves of it are widened rather than only the gate: p_group_id is optional and, when given, must name a group of this product that the caller is currently assigned to or substitutes on — which is what lets a gedu substituting a SIBLING group of a product they already teach land in the right workspace instead of their own group''s. Without it the group of the caller''s current assignment period is resolved, and a caller with no current period on the product falls back to their substituted group, deterministically ordered. A caller with neither is refused with 42501. `gedus` lists each group''s staff now, current periods only, and each entry additionally carries the assignment `role`. The document also carries `planned_sessions`, read to the resolved group''s session_plan_horizon, and that group''s `final_session_date`, in parity with get_gedu_group_feed. Each roster row also carries paused (the member is paused now, is_seat_paused) and first_session_back_at (the start of the first session they can join again, seat_first_session_back_at; NULL when not paused or none to name), merged in from seat_pause_roster_document: a paused member keeps their place on the roster, and nothing about billing travels.';


--
-- Name: FUNCTION get_gedu_assigned_product(p_product_id uuid, p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) TO service_role;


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
        'creations',          '[]'::jsonb
      )
      -- Paused now, and the first session back, as the gedu roster carries.
      || public.seat_pause_roster_document(m.seat_id) AS entry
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

COMMENT ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) IS 'The trainee''s group workspace: the same document get_gedu_group_feed serves, with everything a trainee may not see ABSENT from the wire rather than blanked, so the same page body renders it. A trainee sees what a gamer on the group sees, plus the material link and the roster. Guard-first on assert_role (an admin or a gedu), then gedu_trains_group as a second 42501; an admin passes outright, to preview the trainee''s view. Carries: the product shell with material_url; the group''s public note (never gedu_note); the site''s name, address and public note (never gedu_note); a roster row per member of the group now (group_members_now) with participant_id, first_name, seat_started_at, placed_at, an integer `age` (never the birth year or month), gender, both game identities, `has_note` (whether a staff note exists, never its text or editor) and `creations` always []; no parent_email or participant_email. Every stored session a family is shown — a record kept under a cancellation does not travel — with report, report_emailed_at, updated_by and updated_by_first_name, images, and `attendance` always {}; never gedu_note, created_at, created_by or updated_at. `gedus` as get_gedu_group_feed carries them — every assignment period, ended ones included, as {id, first_name, role, started_at, ended_at}; `substitutions` always []; `cancellations` in session_cancellation_document''s shape with the admin-only detail null, none on a holiday date; `trainees` as {id, first_name}; `planned_sessions`, `holiday_breaks` and `final_session_date` as get_gedu_group_feed carries them. Photo-consent answers are not on it and the trainee cannot read them elsewhere: their read policy asks gedu_teaches_gamer, which has no trainee arm. Its product shell carries billing_mode, as get_gedu_group_feed''s does. Each roster row also carries paused (the member is paused now, is_seat_paused) and first_session_back_at (the start of the first session they can join again, seat_first_session_back_at; NULL when not paused or none to name), merged in from seat_pause_roster_document: a paused member keeps their place on the roster, and nothing about billing travels.';


--
-- Name: FUNCTION get_trainee_group_feed(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trainee_group_feed(p_group_id uuid) TO service_role;


--
-- Name: get_trainee_assigned_product(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE OR REPLACE FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_my_group_id uuid;
  v_timezone    text;
  v_today       date;
  v_product     jsonb;
  v_groups      jsonb;
BEGIN
  PERFORM public.assert_role('gedu');

  -- The caller's trainee group on this product. There is at most one (the
  -- table is UNIQUE on gedu and product), so a named group only has to agree
  -- with it.
  SELECT t.group_id
    INTO v_my_group_id
    FROM public.gedu_group_trainees t
   WHERE t.product_id = p_product_id
     AND t.gedu_id    = (SELECT auth.uid())
     AND (p_group_id IS NULL OR t.group_id = p_group_id);

  IF v_my_group_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id',                       p.id,
    'product_type',             p.product_type,
    'topic',                    p.topic,
    'timezone',                 p.timezone,
    'start_date',               p.start_date,
    'end_date',                 p.end_date,
    'delivery_mode',            p.delivery_mode,
    'voice_room_mode',          p.voice_room_mode,
    'external_voice_url',       p.external_voice_url,
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ))
        FROM public.product_translations pt
       WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss
       WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  ), p.timezone
  INTO v_product, v_timezone
  FROM public.products p
  WHERE p.id = p_product_id;

  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- Every group of the product, ordered as get_gedu_assigned_product orders
  -- them. A sibling group is shown by name only, so the trainee can see it
  -- exists (its voice room, locked): its size, its staff and its members are
  -- nothing a gamer on this group is shown. The caller's own group carries the
  -- rest, and its roster is the trainee workspace document's, row for row.
  SELECT COALESCE(
           jsonb_agg(g ORDER BY g->>'created_at', g->>'id'),
           '[]'::jsonb
         )
    INTO v_groups
    FROM (
      SELECT CASE WHEN pg.id <> v_my_group_id THEN
        jsonb_build_object(
          'id',          pg.id,
          'name',        pg.name,
          'fallback_ordinal', public.fallback_ordinal(pg),
          'created_at',  pg.created_at,
          'is_my_group', false
        )
      ELSE jsonb_build_object(
        'id',          pg.id,
        'name',        pg.name,
        'fallback_ordinal', public.fallback_ordinal(pg),
        'created_at',  pg.created_at,
        'is_my_group', true,
        -- The register of the group's next session, as on the gedu's read.
        'participant_count', public.group_session_register_size(
                               pg.id, public.group_next_session_date(pg.id)
                             ),
        'gedus', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',         gp.id,
                   'first_name', gp.first_name,
                   'role',       ga.role
                 ) ORDER BY gp.first_name)
            FROM public.gedu_group_assignments ga
            JOIN public.profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        'roster', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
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
                   'has_note',           (gn.participant_id IS NOT NULL),
                   'creations',          '[]'::jsonb
                 )
                 || public.seat_pause_roster_document(m.seat_id)
                 ORDER BY gmp.first_name)
            FROM public.group_members_now(pg.id) m
            JOIN public.profiles gmp                ON gmp.id        = m.participant_id
            LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
            LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
            LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
            LEFT JOIN public.gamer_group_notes gn
                   ON gn.group_id       = pg.id
                  AND gn.participant_id = m.participant_id
        ), '[]'::jsonb)
      ) END AS g
        FROM public.product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  RETURN jsonb_build_object(
    'product',     v_product,
    'my_group_id', v_my_group_id,
    'groups',      v_groups,
    -- As get_gedu_assigned_product carries them, for the trainee's own group.
    'planned_sessions', public.planned_sessions_document(
                          p_product_id, public.session_plan_horizon(p_product_id, v_my_group_id)
                        ),
    'final_session_date', public.group_final_session_date(v_my_group_id)
  );
END;
$$;


--
-- Name: FUNCTION get_trainee_assigned_product(p_product_id uuid, p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) IS 'The trainee''s door to a product: get_gedu_assigned_product''s document for a gedu holding a TRAINEE seat on it, refused with 42501 otherwise (gedu-only on its first statement). p_group_id is optional and, when given, must be the caller''s trainee group. The shell is the gedu one''s (topic included). `groups` holds every group of the product, ordered by created_at then id. A sibling group carries {id, name, created_at, is_my_group: false} and nothing else — its name is shown so the trainee can see it exists, but its size, staff and members are nothing a gamer on this group is shown. The caller''s own group carries is_my_group true, participant_count (the register of its next session, as get_gedu_assigned_product counts it), `gedus` as {id, first_name, role} for its staff now (current periods only), and the same redacted roster get_trainee_group_feed serves: an integer `age` instead of the birth year and month, `has_note` instead of the note, `creations` always [], and no contact address. It also carries `planned_sessions`, read to the trainee group''s session_plan_horizon, and that group''s `final_session_date`, as get_gedu_assigned_product does. Each roster row also carries paused (the member is paused now, is_seat_paused) and first_session_back_at (the start of the first session they can join again, seat_first_session_back_at; NULL when not paused or none to name), merged in from seat_pause_roster_document: a paused member keeps their place on the roster, and nothing about billing travels.';


--
-- Name: FUNCTION get_trainee_assigned_product(p_product_id uuid, p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) TO service_role;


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


