-- A subscription scheduled to end stores the instant Stripe will end it, and
-- that instant is the access-until date a family sees (owner ruling,
-- 2026-12-11: an admin who sets a custom end date in Stripe expects Sogverse to
-- show exactly that date).
--
-- A cancellation from Stripe's customer portal ends the subscription at the end
-- of its paid period, so current_period_end used to stand in for the end. A
-- date staff set in Stripe's dashboard is another instant, and the period end
-- then moves a month forward at every renewal while the subscription runs on
-- to the date staff chose.
--
-- 1. family_subscriptions.cancel_at, written by the Stripe webhook from the
--    subscription's own cancel_at in the same write as its status. Every
--    canceling row already stored came from a cancellation at the end of a
--    paid period, so it is backfilled from current_period_end exactly. A CHECK
--    then holds every canceling row to having one.
--
-- 2. The three reads of when a cancelling family's access ends read it:
--    get_my_enrollment_subscription_states returns it beside the period end,
--    and get_my_family_product_feed and get_my_planned_sessions raise their
--    plans to its product-local date.

-- ---------------------------------------------------------------------------
-- 1. The column
-- ---------------------------------------------------------------------------

ALTER TABLE public.family_subscriptions
  ADD COLUMN cancel_at timestamp with time zone;

COMMENT ON COLUMN public.family_subscriptions.cancel_at IS 'The instant Stripe will end this subscription, which is when the family''s access ends: Stripe''s own cancel_at, written by the Stripe webhook in the same write as status. NULL when the subscription is not scheduled to end. The same instant as current_period_end for a cancellation at the end of a paid period (the customer portal''s), and a different one when staff set an end date in Stripe. Required on a canceling row (chk_family_subscriptions_canceling_has_cancel_at); a past_due or cancelled row may carry one or not.';

-- Only cancel_at is written, so neither Klaviyo trigger (status,
-- current_period_end) fires, and no canceling row is an ended one the terminal
-- trigger refuses.
UPDATE public.family_subscriptions
   SET cancel_at = current_period_end
 WHERE status = 'canceling';

ALTER TABLE public.family_subscriptions
  ADD CONSTRAINT chk_family_subscriptions_canceling_has_cancel_at
  CHECK (status <> 'canceling' OR cancel_at IS NOT NULL);

DO $$
DECLARE
  v_offenders integer;
BEGIN
  SELECT count(*)
    INTO v_offenders
    FROM public.family_subscriptions
   WHERE status = 'canceling'
     AND cancel_at IS NULL;

  IF v_offenders > 0 THEN
    RAISE EXCEPTION 'family_subscriptions has % canceling rows with no cancel_at', v_offenders
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. The readers
-- ---------------------------------------------------------------------------

-- Its RETURNS TABLE gains a column, so it is dropped and created again, with its
-- grants and comment.
DROP FUNCTION public.get_my_enrollment_subscription_states();

CREATE FUNCTION public.get_my_enrollment_subscription_states() RETURNS TABLE(enrollment_id uuid, seat_id uuid, status text, current_period_end timestamp with time zone, cancel_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id, s.id, fs.status, fs.current_period_end, fs.cancel_at
    FROM public.family_subscriptions fs
    JOIN public.seats s ON s.id = fs.seat_id
   WHERE fs.status IN ('past_due', 'canceling')
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         );
$$;

COMMENT ON FUNCTION public.get_my_enrollment_subscription_states() IS 'The billing-state signals on My SOG''s cards: for every seat live now (is_live_seat) that the caller pays for or holds, its subscription when it is past_due or canceling, as {enrollment_id, seat_id, status, current_period_end, cancel_at} — the card is the enrollment''s, and the badge belongs to its live seat''s subscription. cancel_at is the instant Stripe will end the subscription, the access-until date of a canceling one, which always has it; a past_due one may have it or not. No money. SECURITY DEFINER because a gamer has no policy on family_subscriptions, narrowed to the caller''s own seats; takes no argument, so the set is defined by auth.uid() alone.';

REVOKE ALL ON FUNCTION public.get_my_enrollment_subscription_states() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_enrollment_subscription_states() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_enrollment_subscription_states() TO service_role;

-- The feed's paid-through date comes from cancel_at. Otherwise unchanged;
-- CREATE OR REPLACE keeps its privileges as they were.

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
  -- A dated enrollment's plan is its own dates in this group.
  IF v_own_dates IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(planned.entry ORDER BY planned.ord), '[]'::jsonb)
      INTO v_planned
      FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord)
     WHERE (planned.entry->>'session_date')::date = ANY (v_own_dates);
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

COMMENT ON FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) IS 'One round trip for a family club/camp/event page, scoped to ONE enrollment — one participant on one product, across every seat they have held on it: the product shell, the group name and its family-facing note, the venue on in-person and hybrid products, the first names of the gedus teaching the group now (current assignment periods only), the group''s full stored session history with reports and PHOTOS, the participant''s own attendance marks, and that participant''s own creations. The group is the one of the enrollment''s latest placement, of whichever seat; a gamer who left and rejoined reads one page, carrying their marks from every seat, since a mark belongs to the participant. Each session carries updated_by and the last editor''s first name — last editor of the SESSION, not author of the report: an attendance mark or a staff-note edit moves it. The name travels per session because a past session''s editor may no longer teach the group. Each session also carries `images`: {id, width, height} per photo, ordered by (created_at, id), the same shape the gedu and admin documents carry because one shared gallery renders all three, and never the uploader, which is safeguarding audit. `creations` is a TOP-LEVEL array of {title, url} — this participant''s own, in this group, and structurally incapable of holding anybody else''s because it is not a map keyed by participant. It is the one staff-authored family-facing field that carries links, an owner-approved exception to the link-free rule session reports follow, and the render side parses each URL and degrades to the title as plain text when it is not http(s). Empty array when there is nothing, so the card renders on emptiness and never on null. `planned_sessions` is the product''s plan from start_date to session_plan_horizon for this group (planned_sessions_document), raised to the product-local date a `canceling` subscription''s cancel_at falls on — on the seat of the latest placement; the instant Stripe ends it, which is the access-until instant the page clamps the list at — as plain {session_date, starts_at, ends_at} rows; the cancellations stay their own list, and leave out any on a holiday date. `holiday_breaks` is holiday_breaks_document over the same span: each break of a calendar the product follows, with its name in every locale and the plan rows it withdrew. When the latest placement has ENDED — its seat ended, so the enrollment holds no live seat, or the seat left the group — the page stops there: its stored sessions stop at those starting before the placement''s ended_at — never raised to a subscription''s cancel_at — its cancellations stop at that instant''s product-local date, and its plan at the instant itself — a session later on the day it ended is not listed. On a product selling seats by session (sells_seats_by_session) the page is about the enrollment''s own sessions of its group alone — a date its seats were booked for (seats.session_date) counts only where a placement of the enrollment''s seats in that group overlaps the group''s session on the date, the register rule (group_placements_during over group_session_starts_at and group_session_ends_at): its stored sessions, its cancellations and its plan list those dates and no other, so a family never reads the reports of another family''s date of the same group, nor the group''s session on a date the enrollment spent in another group or in none. Self-scoping — the caller must be the enrollment''s participant (a child, or a parent holding a seat of their own) or a parent linked to them; an enrollment never placed in a group has no page and answers P0002; an id that is no enrollment and an enrollment belonging to another family are refused identically (42501), so it cannot be used as an oracle for enrollment ids. An old link''s seat id is turned into its enrollment by resolve_my_enrollment first. Carries no gedu note of any scope, no roster, no other participant''s marks or creations, no parent email, no material link, no requires_gamer_creations flag and no owed/completeness state.';

-- The planned sessions' horizon comes from cancel_at. Otherwise unchanged;
-- CREATE OR REPLACE keeps its privileges as they were.

CREATE OR REPLACE FUNCTION public.get_my_planned_sessions() RETURNS TABLE(enrollment_id uuid, session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, cancelled boolean)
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
         -- date so a winding-down membership's last covered session is in, and
         -- to the day a seat with a known end ends, so a date booked
         -- beyond the horizon is in.
         public.session_plan_horizon(
           pr.id,
           pl.group_id,
           GREATEST(
             (fs.cancel_at AT TIME ZONE pr.timezone)::date,
             (s.ended_at AT TIME ZONE pr.timezone)::date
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

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat holding its place (is_held_seat) — as the buyer or as the one in the seat — started or still to start, placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the seat''s group has cancelled that date and false on an unplaced seat. So a date booked weeks ahead has its card''s plan from booking. An enrollment holds at most one seat that holds its place, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled. Only the sessions the seat''s period overlaps: none that ended before the seat started and none starting after a seat with a known end ends, and of a dated seat only the sessions on its date (seats.session_date), so its plan is its one booked session. The span runs from the day before the earlier of the product-local today and the product-local date of the placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s cancel_at falls on, the instant Stripe ends it, and to the date a seat with a known end ends. That span holds the three things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; and the prep window, the second session starting at or after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a club seat''s moment is never after now, while a dated seat''s plan is its one session whatever its moment. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';
