-- A dated seat is booked for one date. On a product that sells seats by
-- session (sells_seats_by_session) a family books one date of it, and an admin
-- enrols a gamer on one; the seat holds that date's product-local day, from
-- its start — or from the moment it is written, when that is on the day
-- itself — to its end. So the session's time of day can be edited under a
-- booking without moving it, and a gamer re-added on the day after an admin
-- removed them starts a new seat after the old one ended.
--
-- One gate, bookable_dated_seat, decides whether a date can be booked:
--
-- * for everyone: the plan holds a session on the date, as the product lists
--   it, never a date derived from a viewer's zone; booking the date has not
--   closed (dated_booking_closes_at) and not every group cancelled it; the
--   gamer holds no other date whose session has not ended (one upcoming
--   booking, upcoming_seat_id); and their last session is not one they were
--   on the register of and that nobody has marked them at, so a gamer never
--   looks booked into two;
-- * for a family alone: the session starts within the booking horizon, the
--   date has room (create_booking, per date), and the gamer was never marked
--   present at a session of the product — a trial is tried once.
--
-- A booking closes when its own date's session ends, so one under way can
-- still be booked — or at the end of the date's day, when the session runs
-- past midnight, since the seat holds that day alone. A gamer holds at most
-- one seat that holds its place: a dated seat written while another of the
-- enrollment still holds its day after its session ended ends that one at
-- once (start_seat). Until its session starts a dated seat is cancelled rather
-- than ended — deleted, with its booking recording the cancellation — and that
-- is the one seat ever deleted outside an erasure; an admin removing the gamer
-- once it has started brings the seat's end forward to now, and one whose
-- session has ended is left to end with its day. A dated seat is never
-- demoted, moved or switched. The admin dashboard counts a dated product's
-- seats per date, and reads the counts derived when read.

-- ---------------------------------------------------------------------------
-- How far ahead a family may book.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.trial_booking_horizon() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT interval '4 weeks';
$$;

COMMENT ON FUNCTION public.trial_booking_horizon() IS 'How far ahead of now a family may book a date of a product selling seats by session: create_booking refuses a session starting later (bookable_dated_seat), and get_session_seat_counts lists the dates up to it unless the admin asks for later weeks. The one statement of the horizon — the family booking UI reads it from here too, which is why anon and authenticated may call it. An admin enrolling a gamer on a trial has no horizon.';

REVOKE ALL ON FUNCTION public.trial_booking_horizon() FROM PUBLIC;
GRANT ALL ON FUNCTION public.trial_booking_horizon() TO anon;
GRANT ALL ON FUNCTION public.trial_booking_horizon() TO authenticated;
GRANT ALL ON FUNCTION public.trial_booking_horizon() TO service_role;

-- ---------------------------------------------------------------------------
-- When booking a date closes.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  -- The session a date names is the plan's first on it, as
  -- planned_session_period reads it. A seat holds the date's product-local
  -- day and no more, so a session running past midnight stops taking
  -- bookings when the day ends: a seat written later would start after the
  -- day it is for.
  SELECT LEAST(
           pl.ends_at,
           (p_session_date + 1)::timestamp AT TIME ZONE p.timezone
         )
    FROM public.products p
   CROSS JOIN LATERAL public.planned_session_dates(p.id, p_session_date, p_session_date) pl
   WHERE p.id = p_product_id
   ORDER BY pl.starts_at
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) IS 'The instant booking a date of a product selling seats by session closes: the earlier of the end of the session the plan holds on the date (its first, as planned_session_period reads it) and the end of the date''s product-local day, which is all a dated seat holds (dated_seat_period) — so a session under way can be booked, and one running past midnight stops being bookable at midnight. NULL when the plan holds no session on the date. The one statement of the rule: bookable_dated_seat refuses a date once it has passed by the clock, with the same "has already ended" refusal as a session over, and get_session_seat_counts, waitlist_entry_is_open, seat_offer_deadline and booking_closes_at all read it. SECURITY INVOKER over products and planned_session_dates, catalogue facts every caller, anon included, reads alike, so it answers every caller identically.';

REVOKE ALL ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) TO anon;
GRANT EXECUTE ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) TO service_role;

-- A product selling seats by session closes, as a whole, when booking its
-- last date does. Every other product is as it was.
CREATE OR REPLACE FUNCTION public.booking_closes_at(public.products) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  SELECT CASE
           -- An open-ended product never closes: a decision, not a NULL bound
           -- happening to plan nothing.
           WHEN ($1).end_date IS NULL THEN NULL
           -- A product booked a date at a time closes when booking its last
           -- date does: each date closes before the next one's day begins.
           WHEN public.sells_seats_by_session(($1).product_type) THEN
             public.dated_booking_closes_at(
               ($1).id,
               (SELECT max(planned.session_date)
                  FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned)
             )
           -- When its last planned session ends, so one under way can still be
           -- booked.
           ELSE (SELECT max(planned.ends_at)
                   FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned)
         END;
$_$;

COMMENT ON FUNCTION public.booking_closes_at(public.products) IS 'The instant this product stops taking bookings, as a computed field: the shop selects booking_closes_at beside the product''s columns, and create_booking and join_waitlist refuse a family''s signup once it has passed. A product is bookable while this is NULL or now() is before it. A product with an end date closes when its last planned session ends (the latest ends_at of planned_session_dates over its term, holidays left out), so one can be booked while its last session is under way, and one whose last session is over is closed though effective_status says running until its end date is over in its own zone. A product selling seats by session closes when booking its last planned date does (dated_booking_closes_at): that session''s end, or the end of its product-local day when the session runs past midnight. A product with an end date always plans a session, which ensure_product_plans_a_session holds at every write, so this is NULL only for an open-ended product — a club, or a trial, with no end date — which never closes as a whole; a trial''s dates still close one by one. Derived on every read, never stored, so a changed slot, term or holiday break moves it at once. SECURITY INVOKER over products, schedule_slots and product_holiday_breaks through planned_session_dates and dated_booking_closes_at, which every caller, anon included, reads alike, and otherwise decides from the row it is handed — so it answers every caller identically.';

-- ---------------------------------------------------------------------------
-- The seat that holds a booking up.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT public.is_held_seat(p_ended_at)
         -- A dated seat holds its day, but only a session still to end holds a
         -- booking up: a gamer marked absent at the end of today's session
         -- books again at once.
     AND (
           p_session_date IS NULL
        OR EXISTS (
             SELECT 1
               FROM public.planned_session_dates(p_product_id, p_session_date, p_session_date) pl
              WHERE pl.ends_at > clock_timestamp()
           )
         );
$$;

COMMENT ON FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) IS 'Internal: whether a seat on a product — dated p_session_date (NULL on a product that does not sell seats by session), ending at p_ended_at — holds a booking up: it holds its place (is_held_seat), and when dated, its date''s session has not ended by the clock. A dated seat holds its day to the end, but once its session is over it stops holding the gamer back from their next date or their next place in line. The one statement of the rule: upcoming_seat_id finds a participant''s seat by it, and validate_seat_has_no_waitlist_entry asks it of the seat being written. VOLATILE because it reads the clock. Granted to service_role alone, for the triggers that ask it as whoever writes; the SECURITY DEFINER writers call it as its owner.';

REVOKE ALL ON FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) TO service_role;

CREATE FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) RETURNS uuid
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT s.id
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.participant_id = p_participant_id
     AND public.holds_booking_up(s.product_id, s.session_date, s.ended_at)
   ORDER BY s.started_at
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) IS 'Internal: the participant''s seat on the product that holds a booking up — one that holds its place (is_held_seat), and on a product selling seats by session one whose date''s session has not ended by the clock — or NULL. The question the already-enrolled gates ask (holds_booking_up): create_booking''s, confirm_booking''s duplicate check, bookable_dated_seat''s one upcoming booking, join_waitlist''s, and validate_waitlist_entry_has_no_seat''s, so a seat and a place in line follow one rule. A dated seat holds its place until its day ends, but its session ending frees the gamer to book again or to wait for another date. Asked of the clock, as is_held_seat is, because the writers asking it hold the product lock and their now() predates it. Granted to service_role alone, for the trigger that asks it as whoever writes an entry; the SECURITY DEFINER seat writers call it as its owner.';

REVOKE ALL ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- What a booking of a date may not ask for.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_starts_at timestamptz;
BEGIN
  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a booking of trial % names the session it is for', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- The date as the product lists it: the plan holds a session on it, or
  -- planned_session_period refuses it.
  SELECT sp.starts_at INTO v_starts_at
    FROM public.planned_session_period(p_product_id, p_session_date) sp;
  -- The clock, not now(): the caller holds the product lock, and its now()
  -- predates it. Booking closes when the date's own session ends, or when
  -- its day does if the session runs past midnight: a seat holds the day
  -- alone, so one written after it would be refused by validate_dated_seat.
  IF public.dated_booking_closes_at(p_product_id, p_session_date) <= clock_timestamp() THEN
    RAISE EXCEPTION 'the session of trial % on % has already ended', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.product_session_is_cancelled(p_product_id, p_session_date) THEN
    RAISE EXCEPTION 'the session of trial % on % is cancelled', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  -- A family's own limits, which an admin overrides.
  IF NOT p_admin THEN
    IF v_starts_at > clock_timestamp() + public.trial_booking_horizon() THEN
      RAISE EXCEPTION 'the session of trial % on % is beyond the booking horizon', p_product_id, p_session_date
        USING ERRCODE = 'check_violation';
    END IF;
    -- Once per participant: marked present at a session of the product. A
    -- mark is written only for somebody on the session's register, so a
    -- present mark is a session they held a seat for and came to. An absent
    -- mark, or none, costs nothing.
    IF EXISTS (
      SELECT 1
        FROM public.session_attendance a
        JOIN public.group_sessions gs ON gs.id = a.session_id
        JOIN public.product_groups g ON g.id = gs.group_id
       WHERE g.product_id = p_product_id
         AND a.participant_id = p_participant_id
         AND a.status = 'present'
    ) THEN
      RAISE EXCEPTION 'participant % has already attended trial %', p_participant_id, p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- One upcoming booking at a time, admins included.
  IF public.upcoming_seat_id(p_product_id, p_participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'participant % already holds a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  -- The last session settled first, admins included: a dated seat whose
  -- session ran its course with the participant on its register — a
  -- placement of the seat overlapping the session of a group that ran it, the
  -- rule record_attendance marks by — and no mark for them on that date yet.
  -- Until a gedu marks them they would look booked into two sessions. A seat
  -- on no register, never placed or regrouped out before its session, can
  -- take no mark, and a session its group cancelled takes none; a seat an
  -- admin removed ended with a cause of its own. None of them holds them.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND s.session_date IS NOT NULL
       AND s.end_cause = 'session_over'
       AND EXISTS (
             SELECT 1
               FROM public.planned_session_dates(s.product_id, s.session_date, s.session_date) pl
              WHERE pl.ends_at <= clock_timestamp()
           )
       AND EXISTS (
             SELECT 1
               FROM public.product_groups g
              CROSS JOIN LATERAL public.group_placements_during(
                      g.id,
                      public.group_session_starts_at(g.id, s.session_date),
                      public.group_session_ends_at(g.id, s.session_date)
                    ) r
              WHERE g.product_id = p_product_id
                AND r.seat_id = s.id
                AND NOT public.group_session_is_cancelled(g.id, s.session_date)
           )
       AND NOT EXISTS (
             SELECT 1
               FROM public.session_attendance a
               JOIN public.group_sessions gs ON gs.id = a.session_id
               JOIN public.product_groups g ON g.id = gs.group_id
              WHERE g.product_id = p_product_id
                AND gs.session_date = s.session_date
                AND a.participant_id = p_participant_id
           )
  ) THEN
    RAISE EXCEPTION 'participant % has an earlier session of trial % with no attendance mark yet', p_participant_id, p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) IS 'Internal: refuses a booking of a date on a product that sells seats by session, for create_booking (p_admin false) and admin_enroll_participant (p_admin true). For everyone: a missing date and a date the plan holds no session on (planned_session_period; the date as the product lists it, never one derived from a viewer''s zone), a date whose booking has closed by the clock (dated_booking_closes_at: the date''s own session''s end, so one under way can be booked, or the end of its product-local day when the session runs past midnight), refused as a session that has already ended, and one every group cancelled (product_session_is_cancelled) are refused with check_violation; a participant holding a date whose session has not ended (upcoming_seat_id) with unique_violation, one upcoming booking at a time; and a participant with an earlier dated seat whose session ran its course with them on its register — a placement of the seat overlapping the session (group_placements_during over group_session_starts_at and group_session_ends_at) of a group that did not cancel it — and no attendance mark for them on its date yet, with check_violation, so they book again once it is marked; a seat regrouped out of every group before its session was on no register and holds nothing. For a family alone, overridden by an admin: a session starting beyond trial_booking_horizon() from the clock, and a participant marked present at a session of the product before (tried once), with check_violation. The seat cap, also the family''s alone, is create_booking''s, per date. The messages are matched by the booking route (trial-booking-refusal.ts), so a rewording rewords the patterns there. The caller holds the product lock. Granted to nobody: the SECURITY DEFINER seat writers call it.';

REVOKE ALL ON FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- A seat starts for a date.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.end_passed_dated_seat(p_product_id uuid, p_participant_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_id      uuid;
  v_session_date date;
  v_ends_at      timestamptz;
BEGIN
  -- A dated seat holds its day to the end, after its session ended too, so a
  -- gamer booking or waiting for their next date that day would hold two
  -- places: the earlier seat ends now, with the cause it was written with.
  -- Never before its session's end, so the period still overlaps the session
  -- it was for and no register changes, and never after the day it holds — a
  -- seat still holding its place has not reached that. Its placement holding
  -- a place ends with it. A participant holds at most one such seat.
  SELECT s.id, s.session_date
    INTO v_seat_id, v_session_date
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.participant_id = p_participant_id
     AND s.session_date IS NOT NULL
     AND public.is_held_seat(s.ended_at)
     AND NOT public.holds_booking_up(s.product_id, s.session_date, s.ended_at);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  -- The plan holds a held seat's date (refuse_trial_bookings_off_plan).
  SELECT GREATEST(now(), sp.ends_at) INTO v_ends_at
    FROM public.planned_session_period(p_product_id, v_session_date) sp;
  UPDATE public.seat_placements
     SET ended_at  = v_ends_at,
         end_cause = 'seat_ended'
   WHERE seat_id = v_seat_id
     AND ended_at > v_ends_at;
  UPDATE public.seats
     SET ended_at = v_ends_at
   WHERE id = v_seat_id;
END;
$$;

COMMENT ON FUNCTION public.end_passed_dated_seat(p_product_id uuid, p_participant_id uuid) IS 'Internal: ends the participant''s dated seat on the product that still holds its place (is_held_seat) after its session ended (not holds_booking_up) — the day a dated seat holds outlasts its session — at the later of now() and that session''s end (planned_session_period), keeping its cause session_over and its ended_by NULL, with its placement holding a place (seat_ended). So the participant holds at most one seat on the product that holds its place, and never a seat beside a place in line, while the ended period still overlaps the session it was for and every register stays as it was. A session_over end files no Klaviyo event. start_seat calls it before writing a dated seat — a booking, an admin''s enrolment, an accepted offer, a promotion, a move to another date — and join_waitlist before filing a date''s place in line; both hold the product lock. A no-op when there is no such seat. Granted to nobody: the SECURITY DEFINER writers call it.';

REVOKE ALL ON FUNCTION public.end_passed_dated_seat(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;

DROP FUNCTION public.start_seat(uuid, uuid, uuid, uuid, public.seat_start_cause, uuid, uuid);

CREATE FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date DEFAULT NULL::date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid) RETURNS record
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_enrollment_id uuid;
  v_seat_id       uuid;
  v_starts_at     timestamptz;
  v_ends_at       timestamptz;
  v_group_id      uuid := p_group_id;
BEGIN
  -- A seat on a product selling seats by session is one date, so a writer
  -- with no date to give it — a move or a promotion onto one — is refused
  -- here, at the one way a seat starts. A date on any other product is
  -- refused by validate_dated_seat.
  IF p_session_date IS NULL AND EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = p_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    RAISE EXCEPTION 'a seat on product % is one date, and starts only from a booking or an enrolment naming it', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- The participant's enrollment on the product, written with their first
  -- seat: a rejoin, a promotion after a demote and a second booking after
  -- leaving all add a seat to the one enrollment.
  INSERT INTO public.enrollments (product_id, participant_id)
  VALUES (p_product_id, p_participant_id)
  ON CONFLICT ON CONSTRAINT enrollments_participant_id_product_id_key DO NOTHING;
  SELECT e.id INTO v_enrollment_id
    FROM public.enrollments e
   WHERE e.participant_id = p_participant_id
     AND e.product_id = p_product_id;
  -- now(), never clock_timestamp(): is_live_seat reads now(), so a seat
  -- stamped later than the transaction's start would not be live inside the
  -- transaction that started it. A dated seat holds its date's day, from its
  -- start or, written on the day itself, from now — so a seat ended earlier
  -- that day by an admin is followed rather than overlapped — to its end. A
  -- second open seat on the enrollment is refused by
  -- uq_seats_open_per_enrollment, an overlapping one by validate_seat_periods,
  -- a seat beside a waitlist entry by validate_seat_has_no_waitlist_entry,
  -- and a date off the plan by validate_dated_seat.
  IF p_session_date IS NULL THEN
    v_starts_at := now();
  ELSE
    SELECT d.starts_at, d.ends_at INTO v_starts_at, v_ends_at
      FROM public.dated_seat_period(p_product_id, p_session_date) d;
    v_starts_at := GREATEST(v_starts_at, now());
    -- At most one seat of the enrollment holds its place: a dated seat whose
    -- session is over, still holding the rest of its day, ends now.
    PERFORM public.end_passed_dated_seat(p_product_id, p_participant_id);
  END IF;
  INSERT INTO public.seats (
    enrollment_id, product_id, participant_id, customer_id, booking_id,
    session_date, started_at, start_cause, started_by, ended_at, end_cause
  ) VALUES (
    v_enrollment_id, p_product_id, p_participant_id, p_customer_id, p_booking_id,
    p_session_date, v_starts_at, p_cause, p_actor_id, v_ends_at,
    CASE WHEN v_ends_at IS NOT NULL THEN 'session_over'::public.seat_end_cause END
  )
  RETURNING id INTO v_seat_id;
  -- A dated seat is placed in its product's group: a product selling seats
  -- by session has exactly one, so no placement is left to decide. Any other
  -- seat is placed by a group named in the same step, for the whole of it. A
  -- group of another product is refused by the placement's composite foreign
  -- key on product_groups (id, product_id).
  IF p_session_date IS NOT NULL AND v_group_id IS NULL THEN
    SELECT g.id INTO v_group_id
      FROM public.product_groups g
     WHERE g.product_id = p_product_id;
  END IF;
  IF v_group_id IS NOT NULL THEN
    INSERT INTO public.seat_placements (
      seat_id, group_id, product_id, started_at, start_cause, started_by,
      ended_at, end_cause
    ) VALUES (
      v_seat_id, v_group_id, p_product_id, v_starts_at, 'with_seat', p_actor_id,
      v_ends_at,
      CASE WHEN v_ends_at IS NOT NULL THEN 'seat_ended'::public.placement_end_cause END
    );
  END IF;
  seat_id := v_seat_id;
  enrollment_id := v_enrollment_id;
  group_id := v_group_id;
END;
$$;

COMMENT ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid) IS 'Internal: the one way a seat starts. Inserts the participant''s enrollment on the product if this is their first seat there, then a seat in it with p_cause, p_actor_id as started_by (NULL when the system acts) and p_booking_id, and a placement for the same period, cause with_seat: in p_group_id when it is given, and on a dated seat otherwise in its product''s group, since a product selling seats by session has exactly one — so every dated seat starts placed, and only a seat of another product given no group starts in the unassigned inbox. The period is [now(), open) for every seat but a dated one: on a product selling seats by session (sells_seats_by_session) the seat carries p_session_date and holds that date''s product-local day (dated_seat_period), from its start or, written on the day itself, from now(), to its end, ending with cause session_over and its placement with seat_ended. Writing one first ends the participant''s dated seat on the product that still holds its day after its session ended (end_passed_dated_seat), so the enrollment holds at most one seat that holds its place; every path writing a dated seat — a booking, an admin''s enrolment, an accepted offer, a promotion, a move to another date — comes through here. A seat on such a product without a date is refused with check_violation, so no writer can start an open-ended one. Returns the seat''s and the enrollment''s ids, and the group it was placed in (NULL when none). now() rather than clock_timestamp() because is_live_seat reads now(), so a seat is live inside the transaction that started it. The caller holds the product row FOR UPDATE and has made every refusal of its own; a second open seat on the enrollment, an overlapping one, a seat beside a waitlist entry of the participant on the product, a date on another product or off the plan, and a group of another product are refused by the tables. Granted to nobody: the SECURITY DEFINER writers call it.';

REVOKE ALL ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The family path, the confirmation and the admin path.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.create_booking(uuid, uuid, uuid, text, text, text[], text, text, text, text, text, boolean);

CREATE FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product               public.products;
  v_closes_at             TIMESTAMPTZ;
  v_seats_taken           INTEGER;
  v_is_parent             BOOLEAN;
  v_booking_id            UUID;
  v_open_sessions         JSONB;
  v_confirmed             JSONB;
  v_starts_at             TIMESTAMPTZ;
  v_ends_at               TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- WHO IS IN THE SEAT, and whether this product admits them.
  --
  -- Plain `=`, deliberately not `IS NOT DISTINCT FROM`: two NULL ids are not a
  -- self seat, they are a caller with nothing to say, and the NULL comparison
  -- drops them into the ELSE branch where the parent-link check refuses them.
  -- Fail-closed falls out of the operator rather than out of a guard somewhere
  -- above.
  IF p_participant_id = p_customer_id THEN
    -- The adult's own seat. This function has no auth.uid() (service_role
    -- only), so "self" can only mean participant = the customer the route
    -- pinned to the session user — which is the same footing the parent-link
    -- check has always stood on.
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    -- Somebody else's seat. The parent-link requirement is what keeps "a
    -- parent can never enroll another adult" true: an unlinked adult fails here
    -- exactly as an unlinked child does.
    SELECT EXISTS (
      SELECT 1 FROM public.parent_gamer
      WHERE parent_id = p_customer_id AND gamer_id = p_participant_id
    ) INTO v_is_parent;
    IF NOT v_is_parent THEN
      RAISE EXCEPTION 'customer % is not the parent of gamer %', p_customer_id, p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;

    IF NOT v_product.for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- The booking window, booking_closes_at: open until the product's last
  -- session ends, and for ever on an open-ended club.
  v_closes_at := public.booking_closes_at(v_product);
  IF v_closes_at IS NOT NULL AND now() >= v_closes_at THEN
    RAISE EXCEPTION 'product is not accepting signups: booking has closed'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_product.registration_opens_at IS NOT NULL
     AND v_product.registration_opens_at > NOW() THEN
    RAISE EXCEPTION 'registration has not yet opened'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_currency NOT IN ('eur', 'gbp', 'usd') THEN
    RAISE EXCEPTION 'unsupported currency: %', p_currency
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_purchase_shape NOT IN (
    'subscription_monthly', 'single_payment', 'free', 'external'
  ) THEN
    RAISE EXCEPTION 'unsupported purchase shape: %', p_purchase_shape
      USING ERRCODE = 'check_violation';
  END IF;

  -- The already-enrolled gate. It has to refuse exactly what confirm_booking
  -- conflicts on — a seat that holds its place, or a place in line — or a
  -- signup can pass here, take the parent's money, and then be refused at
  -- confirmation with nothing to show for it. On a product selling seats by
  -- session that is a date whose session has not ended (upcoming_seat_id), so
  -- a gamer holds one upcoming booking at a time.
  IF public.upcoming_seat_id(p_product_id, p_participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'gamer % already holds a seat on this product', p_participant_id
      USING ERRCODE = 'unique_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.waitlist_entries w
     WHERE w.product_id = p_product_id
       AND w.participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'gamer % is already on this product''s waitlist', p_participant_id
      USING ERRCODE = 'unique_violation';
  END IF;

  -- THE PERIOD the seat would hold. A product selling seats by session is
  -- booked for one date, within the booking horizon (bookable_dated_seat), and
  -- the seat holds that date's day; any other product takes no date, and its
  -- seat starts now and stays open.
  IF public.sells_seats_by_session(v_product.product_type) THEN
    PERFORM public.bookable_dated_seat(p_product_id, p_participant_id, p_session_date, false);
    SELECT d.starts_at, d.ends_at INTO v_starts_at, v_ends_at
      FROM public.dated_seat_period(p_product_id, p_session_date) d;
  ELSIF p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so a booking names no date', p_product_id
      USING ERRCODE = 'check_violation';
  ELSE
    v_starts_at := now();
  END IF;

  -- Seat-count gate, for every shape, so an explicit cap on a no-charge product
  -- (the schema permits it, incl. municipality clubs) is honored. A parent's own
  -- seat counts here like anybody else's: the cap is on seats, not on children.
  -- Measured over the seat's period, so a dated product is full per date.
  IF v_product.seat_count IS NOT NULL THEN
    v_seats_taken := public.count_held_seats(p_product_id, v_starts_at, v_ends_at);
    IF v_seats_taken >= v_product.seat_count THEN
      RETURN jsonb_build_object('kind', 'full');
    END IF;
  END IF;

  -- THE ENROLMENT CONDITIONS. Every gate above has passed and a seat is
  -- available, so this signup is one the platform will accept — which is
  -- precisely when the product's required consents bind. Raises check_violation
  -- naming any document the caller did not agree to; otherwise writes one
  -- acceptance row per required document at that document's current version.
  -- Runs for EVERY purchase shape, the paid ones included: the parent agreed
  -- here, so the record belongs here. A no-op for the overwhelming majority of
  -- products, which require nothing.
  --
  -- The customer is BOTH the agreeing party and the actor on this path:
  -- a parent enrolling their own child ticked the boxes themselves, which is
  -- exactly what distinguishes these rows from the ones an admin writes through
  -- admin_enroll_participant.
  PERFORM public.record_required_consents(
    p_product_id, p_customer_id, p_participant_id, p_customer_id,
    p_consented_documents
  );

  IF p_purchase_shape = 'free' AND v_product.billing_mode <> 'free' THEN
    RAISE EXCEPTION 'product is not free'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Municipality clubs are invoiced off-platform: no Stripe, nothing to confirm
  -- later. Gated on billing_mode so a paid product can never be registered
  -- without payment.
  IF p_purchase_shape = 'external' AND v_product.billing_mode <> 'external_contract' THEN
    RAISE EXCEPTION 'product is not externally contracted'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Read before the new booking exists, so these are the OTHER bookings' Sessions.
  -- By (product, participant): a second guardian booking the same child counts.
  SELECT COALESCE(jsonb_agg(b.stripe_checkout_session_id), '[]'::jsonb)
    INTO v_open_sessions
    FROM public.bookings b
    WHERE b.product_id = p_product_id
      AND b.participant_id = p_participant_id
      AND b.status = 'pending'
      AND b.stripe_checkout_session_id IS NOT NULL
      AND b.checkout_closes_at > now();

  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, purchase_shape, currency,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    school_of_gaming_marketing_opt_in, session_date
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, p_purchase_shape, p_currency,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in, p_session_date
  )
  RETURNING id INTO v_booking_id;

  IF p_purchase_shape IN ('free', 'external') THEN
    v_confirmed := public.confirm_booking(v_booking_id);
    RETURN jsonb_build_object(
      'kind', CASE p_purchase_shape WHEN 'free' THEN 'free_active' ELSE 'external_active' END,
      'seat_id', v_confirmed->'seat_id',
      'enrollment_id', v_confirmed->'enrollment_id'
    );
  END IF;

  -- Paid shapes. The booking waits for the money and holds no seat. The caller
  -- expires the open Sessions listed here and creates the new one.
  RETURN jsonb_build_object(
    'kind', 'pending',
    'booking_id', v_booking_id,
    'open_checkout_sessions', v_open_sessions
  );
END;
$$;

COMMENT ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) IS 'The family self-enrollment gate: validates one signup against the product (audience, the booking window booking_closes_at, registration opening, currency, purchase shape, a seat that holds its place or a waitlist entry already there, the date asked for, seat cap), records the required consents and writes the booking with the parent''s UTM tag, School of Gaming answer and date. A product that sells seats by session (sells_seats_by_session) is booked for one date: p_session_date is required for one and refused for any other product, and bookable_dated_seat refuses a date the plan holds no session on, one whose session has ended, one starting beyond trial_booking_horizon(), one every group cancelled, a participant marked present at a session of the product before, and one with an earlier session not yet marked; a date whose session has not ended refuses a second booking (upcoming_seat_id), so a gamer holds one upcoming booking at a time, and the cap is per date, count_held_seats over the date''s day. Free and external bookings are settled in the same transaction and return kind=free_active or kind=external_active with the seat_id and enrollment_id confirm_booking started. Paid shapes return kind=pending with booking_id and open_checkout_sessions, the session ids of any other pending booking for this product and participant whose Session is still open, for the route to expire; the seat waits for the Stripe webhook to call confirm_booking, and a pending booking holds no seat. A full product (count_held_seats at the cap) returns kind=full before any of it, because nobody enrolled. Holds the product row FOR UPDATE from its first statement, which is what makes the seat-cap count race-free against a concurrent signup. record_required_consents runs for EVERY purchase shape, because the parent agreed here, and an acceptance behind an abandoned Checkout is a harmless true statement; it names p_customer_id as accepted_by as well as customer, which tells these rows apart from the ones admin_enroll_participant writes. service_role only: this function has no auth.uid() and trusts the calling route to have pinned p_customer_id to the session user, and to pass the UTM tag only under marketing cookie consent.';

REVOKE ALL ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id        UUID;
  v_billing_mode      public.billing_mode;
  v_booking           public.bookings;
  v_facts             JSONB;
  v_duplicate         JSONB;
  v_existing_seat_id  UUID;
  v_existing_entry_id UUID;
  v_group_id          UUID;
  v_seat_id           UUID;
  v_enrollment_id     UUID;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking % does not exist', p_booking_id
      USING ERRCODE = 'no_data_found';
  END IF;
  -- The product before the booking: the lock order every seat writer follows.
  SELECT billing_mode INTO v_billing_mode
    FROM public.products WHERE id = v_product_id FOR UPDATE;
  SELECT * INTO v_booking
    FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
  -- What the webhook needs for every later write, so it reads none of it from
  -- Stripe's metadata.
  v_facts := jsonb_build_object(
    'booking_id',     v_booking.id,
    'customer_id',    v_booking.customer_id,
    'participant_id', v_booking.participant_id,
    'product_id',     v_booking.product_id,
    'purchase_shape', v_booking.purchase_shape,
    'currency',       v_booking.currency
  );
  -- A settled booking answers as it did and writes nothing: a redelivered
  -- event after the seat ended must not put the seat back. seat_id is NULL
  -- then: an ended seat is kept as history, but it is not one to confirm.
  IF v_booking.status = 'settled' THEN
    SELECT s.id, s.enrollment_id INTO v_seat_id, v_enrollment_id
      FROM public.seats s
     WHERE s.booking_id = p_booking_id
       AND s.start_cause = 'booked'
       AND public.is_held_seat(s.ended_at);
    RETURN v_facts || jsonb_build_object(
      'kind', 'settled',
      'seat_id', v_seat_id,
      'enrollment_id', v_enrollment_id,
      'idempotent', TRUE
    );
  END IF;
  -- Already in: a seat that holds its place, or a place in line. Not
  -- is_live_seat: this transaction's now() predates the product lock, so a
  -- seat a concurrent confirmation started while this one queued would not
  -- yet be live to it. On a product selling seats by session, a seat whose
  -- session has ended no longer holds a booking up (upcoming_seat_id). The
  -- tables refuse a second open seat, an overlapping one and a seat beside an
  -- entry as the backstop.
  v_existing_seat_id := public.upcoming_seat_id(v_booking.product_id, v_booking.participant_id);
  SELECT w.id INTO v_existing_entry_id
    FROM public.waitlist_entries w
   WHERE w.product_id = v_booking.product_id
     AND w.participant_id = v_booking.participant_id;
  v_duplicate := v_facts || jsonb_build_object(
    'kind', 'duplicate_payment',
    'existing_seat_id', v_existing_seat_id,
    'existing_waitlist_entry_id', v_existing_entry_id
  );
  IF v_booking.status = 'duplicate' THEN
    RETURN v_duplicate;
  END IF;
  -- Only the Session the booking holds confirms it. The checkout route stores
  -- the id before the parent receives the Checkout URL, so a booking holding
  -- none was never paid through Stripe, and a free or external one passes none.
  IF v_booking.stripe_checkout_session_id IS DISTINCT FROM p_checkout_session_id THEN
    RAISE EXCEPTION 'checkout session % is not the one booking % holds', p_checkout_session_id, p_booking_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_existing_seat_id IS NOT NULL OR v_existing_entry_id IS NOT NULL THEN
    UPDATE public.bookings
       SET status = 'duplicate',
           settled_at = now()
     WHERE id = p_booking_id;
    RETURN v_duplicate;
  END IF;
  -- AUTOMATIC PLACEMENT. A no-charge product with exactly one group has no
  -- placement decision left in it, so the seat goes straight into that group
  -- instead of into the unassigned inbox; zero groups has nowhere to put
  -- anyone, and two or more is a real decision that stays a human's. NULL out
  -- of this read is the unassigned inbox. Safe against a concurrent group edit
  -- because the product row is held FOR UPDATE, the lock the group editor takes.
  -- LIMIT 2 because the question is "exactly one?", not "how many?".
  IF public.is_no_charge(v_billing_mode) THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
      INTO v_group_id
      FROM (
        SELECT id FROM public.product_groups
         WHERE product_id = v_booking.product_id
         LIMIT 2
      ) g;
  END IF;
  -- The booking's customer made the booking, so they started the seat, the
  -- paid one the webhook confirms included. A booking of a date starts the
  -- seat for that date's day; every other booking's seat starts now and stays
  -- open.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      v_booking.product_id, v_booking.participant_id, v_booking.customer_id,
      p_booking_id, 'booked', v_booking.customer_id, v_group_id,
      v_booking.session_date
    ) st;
  UPDATE public.bookings
     SET status = 'settled',
         settled_at = now()
   WHERE id = p_booking_id;
  RETURN v_facts || jsonb_build_object(
    'kind', 'settled',
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'idempotent', FALSE
  );
END;
$$;

COMMENT ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) IS 'Turns a booking into a seat: the one path, called in the same transaction for a free or external booking and from the Stripe webhook for a paid one. Locks the product, then the booking. A booking already settled returns kind=settled with idempotent=true and the seat_id and enrollment_id of the seat it confirmed, both NULL if that seat has ended, and writes nothing, so a redelivered event never puts a seat back. A booking already duplicate returns kind=duplicate_payment again. A session id other than the one the booking stores raises check_violation, and that includes passing one to a booking that stores none. If the participant holds a seat on the product that holds its place (upcoming_seat_id: is_held_seat, not is_live_seat, because the transaction''s now() predates the lock, and on a product selling seats by session one whose session has not ended), or has a waitlist entry there, the booking becomes duplicate and returns kind=duplicate_payment with existing_seat_id and existing_waitlist_entry_id, one of them set (both NULL on a repeat if what was there has since gone). Otherwise it starts the seat through start_seat — cause booked, started_by the booking''s customer, in the participant''s enrollment on the product, created if it is their first, for the booking''s date on a product selling seats by session and from now open-ended on any other — placed automatically when the product charges nothing and has exactly one group, and returns kind=settled with seat_id, enrollment_id and idempotent=false. Every return carries the booking''s booking_id, customer_id, participant_id, product_id, purchase_shape and currency, so the webhook reads nothing from Stripe metadata. Deliberately audience-ungated: validation happened before the money, and an after-money recorder refusing would strand a charge with no seat. Nor does it ask the booking window, for the same reason: a Checkout started before booking_closes_at and paid after it is honoured, since create_booking checked the window when the parent committed. service_role only: it has no auth.uid() and trusts the calling route.';

REVOKE ALL ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) TO service_role;

DROP FUNCTION public.admin_enroll_participant(uuid, uuid);

CREATE FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type     public.product_type;
  v_billing_mode     public.billing_mode;
  v_for_gamers       boolean;
  v_for_parents      boolean;
  v_participant_role public.user_role;
  v_customer_id      uuid;
  v_seat_id          uuid;
  v_enrollment_id    uuid;
  v_auto_group_id    uuid;
  v_required_slugs   text[];
  v_booking_id       uuid;
BEGIN
  PERFORM public.assert_admin();
  -- FOR UPDATE: the automatic placement below counts this product's groups, and
  -- the lock is what stops that count from being taken against a group list
  -- another admin is in the middle of changing. Same lock, same order (product,
  -- then seats) as every other seat writer.
  SELECT product_type, billing_mode, for_gamers, for_parents
    INTO v_product_type, v_billing_mode, v_for_gamers, v_for_parents
    FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;
  -- The one shape whose seat cannot exist without a Stripe subscription, which
  -- comp-enrollment has no way to create. Every other combination — free clubs
  -- included — is the free camp and free event this function writes.
  IF v_product_type = 'consumer_club' AND v_billing_mode = 'paid' THEN
    RAISE EXCEPTION 'admin enrollment is not supported for subscription-billed consumer clubs'
      USING ERRCODE = 'check_violation';
  END IF;
  -- This function derives the customer rather than being told one, so "is this
  -- a self seat" is decided from the participant's ROLE. A `customer` profile
  -- is an adult taking a seat on their own account; every other role (and a
  -- participant who does not exist at all, whose role reads NULL and so fails
  -- this comparison) goes down the child path and is resolved through the
  -- parent link.
  SELECT role INTO v_participant_role
    FROM public.profiles WHERE id = p_participant_id;
  IF v_participant_role = 'customer' THEN
    IF NOT v_for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An adult pays for their own seat: they are the customer AND the
    -- participant.
    v_customer_id := p_participant_id;
  ELSE
    -- One parent per gamer is the current model; where a gamer somehow has
    -- several links, the oldest wins so the choice is deterministic rather than
    -- whatever the planner returned. Multi-parent reckoning is future work.
    SELECT parent_id INTO v_customer_id
      FROM public.parent_gamer
      WHERE gamer_id = p_participant_id
      ORDER BY created_at ASC
      LIMIT 1;
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'gamer % has no linked parent', p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT v_for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- THE DATE: a product selling seats by session is enrolled for one date the
  -- admin chose, refused as the family path refuses it but for the booking
  -- horizon, the seat limit and the once-per-trial rule; any other product
  -- takes no date, and its seat starts now and stays open.
  IF public.sells_seats_by_session(v_product_type) THEN
    PERFORM public.bookable_dated_seat(p_product_id, p_participant_id, p_session_date, true);
  ELSIF p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so an enrolment names no date', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- A DATED SEAT IS BOOKED, whoever books it, so cancelling one before its
  -- session is recorded on its booking either way. The admin's booking is
  -- settled at once and carries no purchase, no UTM tag and no marketing
  -- answer: it is the admin's request, not a family's visit or a family's
  -- answer. Every other product's comp-enrollment writes no booking.
  IF public.sells_seats_by_session(v_product_type) THEN
    INSERT INTO public.bookings (
      product_id, participant_id, customer_id, status, settled_at, session_date
    ) VALUES (
      p_product_id, p_participant_id, v_customer_id, 'settled', now(), p_session_date
    )
    RETURNING id INTO v_booking_id;
  END IF;
  -- AUTOMATIC PLACEMENT. A no-charge product with exactly one group has no
  -- placement decision left in it. A paid camp or event still lands in the
  -- unassigned inbox — money on the seat is what separates the two, and this
  -- function serves both.
  IF public.is_no_charge(v_billing_mode) THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
      INTO v_auto_group_id
      FROM (
        SELECT id FROM public.product_groups
         WHERE product_id = p_product_id
         LIMIT 2
      ) g;
  END IF;
  -- "Already enrolled" is the tables' to refuse, with unique_violation, which
  -- the route maps to 409: a second open seat in the enrollment, or a seat
  -- beside the participant's waitlist entry. A dated seat is never open, so
  -- its one upcoming booking at a time is refused above.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      p_product_id, p_participant_id, v_customer_id, v_booking_id,
      'admin_enrolled', (SELECT auth.uid()), v_auto_group_id,
      p_session_date
    ) st;
  -- THE ENROLMENT CONDITIONS. The seat exists, so the product's
  -- required consents bind to it exactly as they would on a family signup —
  -- but the admin is not prompted and is never refused. Every required slug is
  -- supplied automatically from the product's own requirement set, so the gate
  -- passes by construction and its job here is the WRITE rather than the check;
  -- the family stays the customer, and the acting admin is stamped as the one
  -- who performed the act. A product requiring nothing leaves v_required_slugs
  -- NULL and the call is a no-op, which is every product but one.
  SELECT array_agg(prc.document_slug ORDER BY prc.document_slug)
    INTO v_required_slugs
    FROM public.product_required_consents prc
   WHERE prc.product_id = p_product_id;
  PERFORM public.record_required_consents(
    p_product_id, v_customer_id, p_participant_id, (SELECT auth.uid()),
    v_required_slugs
  );
  RETURN jsonb_build_object(
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'customer_id', v_customer_id
  );
END;
$$;

COMMENT ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated comp-enrollment: starts a seat for a participant on a product (start_seat, cause admin_enrolled, started_by the acting admin), in their enrollment there, created if it is their first, bypassing payment, seat caps and registration windows by design. Returns seat_id, enrollment_id and customer_id. Refuses only a paid consumer club — the one shape whose seat requires a Stripe subscription this function cannot create; free clubs enroll like any free camp or event. A product that sells seats by session (sells_seats_by_session) is enrolled for one date: p_session_date is required for one and refused for any other product, and bookable_dated_seat refuses what the family path refuses except the booking horizon, the seat limit and the once-per-trial rule, which an admin overrides — a date with no planned session, one whose session has ended or that every group cancelled, a gamer already holding a date whose session has not ended, and one with an earlier session behind them, placed in a group that did not cancel it and not yet marked at it, who is enrolled again once it is marked. Such an enrolment is booked: it writes the seat''s booking first, settled at once, with the session_date and no purchase shape, currency, UTM tag or marketing answer, since it is the admin''s request rather than a family''s visit, so a dated seat an admin enrolled is cancelled before its session on its booking exactly as a family''s is. Every other product''s comp-enrollment writes no booking. It enforces the audience: a customer profile takes a seat as their own customer and needs for_parents, anyone else is resolved through the parent link and needs for_gamers. It places the seat automatically, for the seat''s period, when the product charges nothing (billing_mode free or external_contract) AND has exactly one group, matching the family self-enrollment path; a PAID camp or event lands in the unassigned inbox, as does any product with zero or several groups, and whether the single group has a gedu assigned is not consulted. That placement is why the product read takes FOR UPDATE — the group count has to be taken under the same lock the group editor holds. A participant who already holds a seat on the product, or waits on its waitlist, is refused by the tables with unique_violation. It is the THIRD door into record_required_consents, and the only one that neither prompts nor refuses: admins are trusted, a comp-enrollment is arranged with the family off-platform, so every slug in the product''s requirement set is supplied automatically and the acceptance rows are written on the family''s behalf — customer_id the family''s, accepted_by the acting admin''s auth.uid(). It runs AFTER the seat starts, so an acceptance exists only where a seat does. There is no consent argument on this function or on the route above it: nothing about the Add button''s behaviour differs on a consent-requiring product.';

REVOKE ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- A dated seat is cancelled before its session, and removed during it.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_seat_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- An erasure deletes any seat, the cascade from its enrollment included.
  IF current_setting('sogverse.erasure', true) = 'on' THEN
    RETURN OLD;
  END IF;
  -- A dated seat whose session has not started by the writer's now() held no
  -- place anybody was taught in, so it has no history to keep: a booking
  -- cancelled before its session. Any other seat starts when it is written.
  IF OLD.session_date IS NOT NULL
     AND (SELECT sp.starts_at
            FROM public.planned_session_period(OLD.product_id, OLD.session_date) sp) > now() THEN
    RETURN OLD;
  END IF;
  -- Every other seat is history: a product or a profile that still holds one
  -- is refused rather than taking it with them.
  RAISE EXCEPTION 'seat % is history and is ended, not deleted; only an erasure deletes it',
    OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;

COMMENT ON FUNCTION public.guard_seat_delete() IS 'BEFORE DELETE trigger on seats: a seat is history, so deleting it is refused (restrict_violation) unless the transaction set sogverse.erasure to on, or the seat is a dated seat (seats.session_date) whose session has not started by the deleting transaction''s now() (planned_session_period) — a booking cancelled before its session, which held no place anybody was taught in. The cascade from its enrollment counts, so a product or a profile holding a started seat cannot be deleted outside an erasure. Granted to nobody.';

REVOKE ALL ON FUNCTION public.guard_seat_delete() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.validate_seat_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a seat''s start does not move (seat %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An end is set once, except that an end still to come may be brought
    -- forward to the writer's instant: an admin removing a gamer from a trial
    -- session under way. An end already passed, an end moved later or taken
    -- away, and an end brought back before now are refused, so no session
    -- that has happened changes who held a seat at it.
    IF OLD.ended_at IS NOT NULL
       AND NEW.ended_at IS DISTINCT FROM OLD.ended_at
       AND NOT (NEW.ended_at IS NOT NULL
                AND OLD.ended_at > clock_timestamp()
                AND NEW.ended_at < OLD.ended_at
                AND NEW.ended_at >= now()) THEN
      RAISE EXCEPTION 'a seat ends once (seat % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- A missing start and an end at or before the start are the NOT NULL's and
  -- the CHECK's to refuse, under their own names; a range cannot be built from
  -- either.
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  -- Every write about one enrollment's seats queues behind the others, so two
  -- racing writers cannot each find the other absent.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('enrollment_seats:' || NEW.enrollment_id::text, 0)
  );
  -- Two OPEN seats overlap as well, and are left to the partial unique index,
  -- which refuses them with a unique_violation.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.enrollment_id = NEW.enrollment_id
       AND s.id <> NEW.id
       AND NOT (s.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(s.started_at, s.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'enrollment % already holds a seat overlapping [%, %)',
      NEW.enrollment_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_periods() IS 'Trigger on seats: no two seats of one enrollment overlap, closed ones included, refused with exclusion_violation — the constraint btree_gist would otherwise express. Two open seats are left to uq_seats_open_per_enrollment and its unique_violation. Also refuses moving a seat''s start and moving an end once set (check_violation): a seat ends once, except that an end still to come by the clock may be brought forward to no earlier than the writer''s now(), which is how an admin removes a gamer from a trial session under way. Takes a transaction-scoped advisory lock on the enrollment, so racing writers queue rather than each finding the other absent. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_seat_periods() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_seat                    public.seats;
  v_stripe_subscription_id  text;
  v_session_starts_at       timestamptz;
  v_session_ends_at         timestamptz;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The seat is read again under it, so two concurrent ends see one another,
  -- and a cancel that deleted it meanwhile is seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;

  -- A seat ends once: one gone, or ended by the clock, answers noop, so a
  -- redelivered Stripe deletion writes nothing.
  IF NOT FOUND OR NOT public.is_held_seat(v_seat.ended_at) THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A dated seat is the day of one session, and that session decides: one
  -- that has run its course is left as it ran, its seat ending with the day as
  -- it was written to, since the gamer was booked and the session happened.
  -- The plan holds a held seat's date, which refuse_trial_bookings_off_plan
  -- keeps so.
  IF v_seat.session_date IS NOT NULL THEN
    SELECT sp.starts_at, sp.ends_at INTO v_session_starts_at, v_session_ends_at
      FROM public.planned_session_period(v_seat.product_id, v_seat.session_date) sp;
    IF v_session_ends_at <= now() THEN
      RETURN jsonb_build_object('kind', 'noop');
    END IF;
  END IF;

  -- Not started yet: a dated booking cancelled before its session. The seat
  -- held no place anybody was taught in, so it is deleted with its placement,
  -- and its booking records the cancellation — the family's, or the one an
  -- admin's enrolment wrote, since every dated seat is booked. Klaviyo heard
  -- enrolled when the seat was written, so it hears cancelled now; filed here
  -- because the row that would otherwise announce it is the one being deleted.
  -- A seat on any other product starts when it is written, so none is ever
  -- before its start.
  IF v_session_starts_at > now() THEN
    UPDATE public.bookings
       SET cancelled_at = now(),
           cancelled_by = p_actor_id
     WHERE id = v_seat.booking_id;

    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      v_seat.id, v_seat.customer_id, v_seat.product_id,
      now(),
      public.klaviyo_seat_holder_facts(v_seat.participant_id, v_seat.customer_id)
        || jsonb_build_object('reason', p_cause::text)
    );

    DELETE FROM public.seats WHERE id = p_seat_id;

    RETURN jsonb_build_object(
      'kind', 'cancelled_before_start',
      'product_id', v_product_id,
      'reason', p_cause::text
    );
  END IF;

  SELECT stripe_subscription_id INTO v_stripe_subscription_id
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id;

  -- One instant for all three, now() as every seat writer stamps. The
  -- placement holding the seat's place ends first — an open one, or one
  -- written to run to a trial's end still to come — since a seat may not end
  -- while a placement of it is open or runs past its end.
  UPDATE public.seat_placements
     SET ended_at  = now(),
         end_cause = 'seat_ended',
         ended_by  = p_actor_id
   WHERE seat_id = p_seat_id
     AND (ended_at IS NULL OR ended_at > now());

  UPDATE public.seats
     SET ended_at  = now(),
         end_cause = p_cause,
         ended_by  = p_actor_id
   WHERE id = p_seat_id;

  UPDATE public.family_subscriptions
     SET status   = 'cancelled',
         ended_at = now()
   WHERE seat_id = p_seat_id;

  RETURN jsonb_build_object(
    'kind', 'cancelled',
    'product_id', v_product_id,
    'stripe_subscription_id', v_stripe_subscription_id,
    'reason', p_cause::text
  );
END;
$$;

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless; so does a dated seat (seats.session_date) whose session has ended by now(), which is left to end with its day as it was written to. A dated seat whose session has not started by now() — a booking cancelled before its session — is cancelled: its booking — every dated seat has one, the family''s or the one an admin''s enrolment wrote — gets cancelled_at now() and cancelled_by p_actor_id, a Klaviyo cancelled event is filed with p_cause as reason, and the seat is deleted with its placement (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a dated seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat and its placements are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

REVOKE ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason DEFAULT NULL::public.leaving_reason, p_comment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid          uuid;
  v_product_id   uuid;
  v_seat_id      uuid;
  v_session_date date;
  v_session      record;
  v_comment      text;
  v_sub_id       text;
  v_customer_id  text;
  v_sub_status   text;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Keyed to the adult who pays for a seat of the enrollment (customer_id: a
  -- child's parent, or the adult on their own seat), never to the
  -- enrollment's existence: someone else's enrollment is answered exactly like
  -- one that never existed.
  SELECT e.product_id INTO v_product_id
    FROM public.enrollments e
   WHERE e.id = p_enrollment_id
     AND EXISTS (
       SELECT 1 FROM public.seats s
        WHERE s.enrollment_id = e.id
          AND s.customer_id = v_uid
     );

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- The seat of the enrollment this parent holds a place with, read under the
  -- lock: an admin removal or a subscription ending can land between the read
  -- above and the lock. Holding its place, started or not, so a date booked
  -- for a session still to come is found too. An enrollment holds at most one
  -- seat that holds its place (start_seat ends a dated one whose session is
  -- over when the next is written); the latest started is taken all the same,
  -- so the pick never rests on row order. A place in line has its own leave,
  -- and an enrollment whose seats have all ended has nothing left to cancel.
  SELECT s.id, s.session_date
    INTO v_seat_id, v_session_date
    FROM public.seats s
   WHERE s.enrollment_id = p_enrollment_id
     AND s.customer_id = v_uid
     AND public.is_held_seat(s.ended_at)
   ORDER BY s.started_at DESC, s.id DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_active');
  END IF;

  -- A dated seat is the day of one session. Booked for a session still to
  -- come, the booking is cancelled and the seat goes, through end_seat. No
  -- leaving feedback is kept, since it would name a seat that no longer
  -- exists, and no try is used: only a present mark at a session uses it.
  -- Once the session has started it runs its course, and only an admin can
  -- take the gamer out of it.
  IF v_session_date IS NOT NULL THEN
    SELECT sp.starts_at INTO v_session
      FROM public.planned_session_period(v_product_id, v_session_date) sp;
    IF v_session.starts_at > now() THEN
      PERFORM public.end_seat(v_seat_id, 'parent_left', v_uid);
      RETURN jsonb_build_object('kind', 'booking_cancelled', 'product_id', v_product_id);
    END IF;
    RETURN jsonb_build_object('kind', 'session_started');
  END IF;

  -- A live subscription is one that can still bill: any status but cancelled,
  -- the predicate admin_remove_seat and demote_to_waitlist share. A
  -- dunning-dead one is stored cancelled and bills nobody, so its seat ends
  -- here like a free one.
  SELECT stripe_subscription_id, stripe_customer_id, status
    INTO v_sub_id, v_customer_id, v_sub_status
    FROM public.family_subscriptions
   WHERE seat_id = v_seat_id
     AND status <> 'cancelled';

  -- A seat bought through a subscription Checkout whose subscription row has
  -- not landed yet: the webhook confirms the seat first and writes the row
  -- after. Ending it now would leave the subscription that arrives next
  -- billing a family whose seat is over, so the parent is asked to try again.
  IF v_sub_id IS NULL AND EXISTS (
    SELECT 1
      FROM public.seats s
      JOIN public.bookings b ON b.id = s.booking_id
     WHERE s.id = v_seat_id
       AND b.purchase_shape = 'subscription_monthly'
       AND NOT EXISTS (
         SELECT 1 FROM public.family_subscriptions fs
          WHERE fs.seat_id = v_seat_id
       )
  ) THEN
    RETURN jsonb_build_object('kind', 'subscription_pending');
  END IF;

  v_comment := NULLIF(btrim(p_comment), '');
  IF p_reason IS NOT NULL OR v_comment IS NOT NULL THEN
    INSERT INTO public.leaving_feedback (seat_id, reason, comment, given_by)
    VALUES (v_seat_id, p_reason, v_comment, v_uid);
  END IF;

  -- The seat stays until Stripe says the subscription is gone; the caller
  -- sends the parent to the portal to cancel it.
  IF v_sub_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'kind', 'subscription',
      'stripe_subscription_id', v_sub_id,
      'stripe_customer_id', v_customer_id,
      'subscription_status', v_sub_status
    );
  END IF;

  PERFORM public.end_seat(v_seat_id, 'parent_left', v_uid);

  RETURN jsonb_build_object('kind', 'ended', 'product_id', v_product_id);
END;
$$;

COMMENT ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) IS 'A parent cancels an enrollment from My SOG: the seat of it they hold a place with — an enrollment holds at most one, and the latest started is taken. Crosses the grant lock on seats, bookings and leaving_feedback for the adult who pays for a seat of the enrollment (customer_id = auth.uid()); an enrollment that is not theirs, or not there, answers kind=not_found alike. Under the product lock: an enrollment on which the caller holds no seat holding its place (is_held_seat) answers kind=not_active and changes nothing. A trial seat whose session has not started is cancelled through end_seat with cause parent_left — the booking records the parent as cancelled_by, the seat and its placement are deleted — and answers kind=booking_cancelled with product_id; the reason and comment are not kept, since they would name a seat that is gone. A trial seat whose session has started answers kind=session_started and changes nothing: only an admin can take the gamer out of it. A seat bought through a subscription Checkout whose subscription row has not arrived yet answers kind=subscription_pending and changes nothing. Otherwise the reason and comment (trimmed, empty as none) are written to leaving_feedback against the seat when either is given, and then: a seat with a live subscription (any family_subscriptions status but cancelled) is left as it is and answers kind=subscription with stripe_subscription_id, stripe_customer_id and subscription_status, for the caller to open the portal on, and the Stripe webhook ends it when the subscription goes; any other seat ends through end_seat with cause parent_left and the parent as ended_by, and answers kind=ended with product_id. Calls nothing outside the database.';

REVOKE ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO service_role;

COMMENT ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) IS 'Admin-gated un-enrollment through end_seat, with cause admin_removed and the acting admin as actor, returning end_seat''s answer. A seat holding its place now ends, keeping the seat and its placements as history (kind=cancelled) — on a dated seat whose session is under way, by bringing the end it was written with forward to now. A dated seat whose session has not started is cancelled instead: its booking records the admin as cancelled_by, and the seat and its placement are deleted (kind=cancelled_before_start). A seat already ended, and a dated seat whose session is over, answer kind=noop. Refuses a seat that is not on the named product (no_data_found), or one with a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — which must be cancelled through Stripe first, or ending the seat would leave it billing (object_not_in_prerequisite_state). A dunning-dead subscription is stored as ''cancelled'' and does NOT refuse: counting it would leave the seat with no admin exit. A waitlist entry is removed by admin_remove_waitlist_entry instead.';

COMMENT ON FUNCTION public.enqueue_klaviyo_event(p_kind public.klaviyo_event_kind, p_source_id uuid, p_customer_id uuid, p_product_id uuid, p_occurred_at timestamp with time zone, p_facts jsonb, p_unique_id text) IS 'Files one event in the Klaviyo event outbox — unless the parent is not a customer, or an event with the same unique id is already waiting — and then, once per transaction, the kick. p_unique_id is Klaviyo''s unique id for it, `<kind>:<source id>` when omitted. Called by the triggers that see an event happen, and by end_seat for the cancelled event of a dated seat it deletes before its session, whose row cannot announce it. Granted to nobody.';

COMMENT ON TABLE public.seats IS 'A seat held on a product, as a PERIOD within its enrollment: [started_at, ended_at), ended_at NULL while it is open. Live now is is_live_seat(started_at, ended_at), never ended_at IS NULL alone, because a period may start or end at an instant still in the future; the seat cap and the writers'' gates ask instead whether a seat holds its place, is_held_seat(ended_at). On a product that sells seats by session a seat is one date (session_date) and holds that date''s product-local day. A seat that ends is kept, so the history of who held a seat in which club survives; leaving and rejoining adds a new seat to the same enrollment. The one seat deleted outside an erasure is a dated seat whose session has not started yet — a booking cancelled before its session, whose booking records the cancellation (guard_seat_delete). No two seats of one enrollment overlap, closed ones included, and at most one is open (validate_seat_periods and uq_seats_open_per_enrollment); at most one holds its place, since start_seat ends a dated seat whose session is over when the enrollment''s next is written; its start never moves and its end is set once, except that an end still to come may be brought forward. A club switch or a move ends the seat and starts one on the other product''s enrollment, so a seat never changes product. product_id and participant_id are its enrollment''s, carried because capacity, rosters and policies filter on them, and held equal to it by the composite foreign key. A seat may not end while a placement of it is open or runs past its end (validate_seat_end_after_placements), and no seat that holds its place exists beside a waitlist entry of the same participant on the product (validate_seat_has_no_waitlist_entry). A product or a profile still holding a started seat is not deleted outside an erasure.';

COMMENT ON COLUMN public.seats.ended_at IS 'The instant the seat ended, exclusive. NULL while it is open; a dated seat is written with its day''s end. Set once; the one move is an end still to come brought forward to now, when an admin removes a gamer from a dated session under way. Its placement ends at the same instant.';

-- ---------------------------------------------------------------------------
-- A dated seat is never demoted, moved or switched.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.demote_to_waitlist(p_seat_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id UUID;
  v_seat       public.seats;
  v_live_sub   TEXT;
  v_entry_id   UUID;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seat not found' USING ERRCODE = 'P0002';
  END IF;

  -- A trial seat is the one session it was booked for: it is cancelled
  -- (admin_remove_seat), never demoted. Asked of the product's seat shape, as
  -- every rule about a dated seat is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    RAISE EXCEPTION 'seat % is a trial''s booked session, which is cancelled, never demoted', p_seat_id
      USING ERRCODE = 'P0036';
  END IF;

  -- The product gate lock, as every seat writer takes it.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- A LIVE subscription, not merely a row. seat_id is UNIQUE here and
  -- stripe_subscription_id is NOT NULL, so at most one row can match — but the
  -- webhook updates status in place instead of deleting, and a subscription
  -- Stripe gave up dunning (`unpaid`, stored as `cancelled`) never fires
  -- subscription.deleted. Treating that dead row as live made this refusal
  -- permanent: the seat could never be waitlisted, and the family had nothing
  -- left to cancel. `cancelled` is the only terminal value; past_due,
  -- incomplete and canceling can all still bill and still refuse.
  --
  -- What is being protected: a demote ends the seat and its subscription row
  -- with it, while Stripe would go on billing a family who is only waiting.
  --
  -- Refused for the operation, not for the seat's current state — so this
  -- precedes the idempotent noop below.
  SELECT stripe_subscription_id INTO v_live_sub
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id
     AND status <> 'cancelled';
  IF v_live_sub IS NOT NULL THEN
    RAISE EXCEPTION
      'seat % still has live Stripe subscription %',
      p_seat_id, v_live_sub
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;

  -- Idempotent: this seat already went to the waitlist (a double-click, or a
  -- panel that has not refetched).
  IF v_seat.end_cause = 'demoted_to_waitlist' THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  IF NOT public.is_held_seat(v_seat.ended_at) THEN
    RAISE EXCEPTION 'only a seat held now can be moved to the waitlist (seat % ended: %)',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  -- The seat ends, its placement with it, then the entry is filed: no entry
  -- exists beside a seat that has not ended.
  PERFORM public.end_seat(p_seat_id, 'demoted_to_waitlist', (SELECT auth.uid()));

  -- Back of the line: clock_timestamp() under the gate lock is monotonic with
  -- real ordering, the rule for every cross-transaction ordering key. The
  -- entry carries the seat's booking, the payment marker a later promotion
  -- reads, and the booking the seat a promotion starts carries in turn.
  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, booking_id, waitlisted_at
  ) VALUES (
    v_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
    clock_timestamp()
  )
  RETURNING id INTO v_entry_id;

  RETURN jsonb_build_object(
    'kind', 'demoted',
    'seat_id', p_seat_id,
    'waitlist_entry_id', v_entry_id,
    'product_id', v_product_id
  );
END;
$$;

COMMENT ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) IS 'Admin-gated demotion of a seat held now to the back of the product waitlist, under the product gate lock: ends the seat through end_seat (cause demoted_to_waitlist, ended_by the acting admin), which ends its placement at the same instant, then files a waitlist entry stamped with clock_timestamp() carrying the seat''s booking. Returns kind=demoted with seat_id, waitlist_entry_id and product_id. Refuses any seat carrying a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — on any product type, because ending the seat ends its subscription row while Stripe would go on billing; raised with object_not_in_prerequisite_state, the errcode admin_remove_seat uses for the same condition. A ''cancelled'' row is explicitly not live: dunning-exhausted subscriptions are stored that way and never fire subscription.deleted, so counting them would hold the seat hostage forever. A seat already demoted answers kind=noop; one ended any other way raises check_violation; one that does not exist raises P0002. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';

REVOKE ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_source_product_id    uuid;
  v_seat                 public.seats;
  v_locked               integer;
  v_target_type          public.product_type;
  v_target_mode          public.billing_mode;
  v_for_gamers           boolean;
  v_for_parents          boolean;
  v_participant_role     public.user_role;
  v_live_sub             text;
  v_group_id             uuid;
  v_required_slugs       text[];
  v_target_seat_id       uuid;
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
  -- (admin_remove_seat), never moved. Asked of the product's seat shape, as
  -- every rule about a dated seat is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_source_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    RAISE EXCEPTION 'seat % is a trial''s booked session, which is cancelled, never moved', p_seat_id
      USING ERRCODE = 'P0036';
  END IF;

  -- Refused BEFORE the lock below, not after: the lock reads both products in
  -- one `IN` list, and a target equal to the source collapses that list to a
  -- single row — which would surface as "the target does not exist" and send an
  -- admin looking for a missing product instead of telling them the seat is
  -- already there.
  IF p_target_product_id = v_source_product_id THEN
    RAISE EXCEPTION 'seat % is already on product % — a move needs a different target (same product)',
      p_seat_id, p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- BOTH product rows, locked in ONE statement ORDERED BY id. Two admins
  -- moving seats in opposite directions (one from A to B while another goes
  -- from B to A) take the same two locks; taking them in the order the ids sort
  -- in means both transactions queue on the same row first, so one waits rather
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

  -- THE SEAT, READ UNDER THE LOCKS, against what the panel saw when the sheet
  -- was opened. A seat never changes product, so a source other than the
  -- expected one is a check made against another seat's product.
  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;

  IF v_seat.product_id IS DISTINCT FROM p_expected_source_product_id THEN
    RAISE EXCEPTION 'seat % is on product %, not the % the move was checked against — the seat has moved',
      p_seat_id, v_seat.product_id, p_expected_source_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- The move ends the seat, and a seat ends once. One already switched or
  -- moved is a stale sheet pressed again, and moving the seat it became from
  -- wherever it now is would be a move nobody asked for.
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

  -- A LIVE subscription, in exactly the sense admin_switch_club and
  -- admin_remove_seat mean it: a family_subscriptions row whose status is
  -- anything but `cancelled`. This is the opposite side of the club switch's
  -- refusal — a seat with a monthly charge on it moves only with that charge,
  -- through the switch, which moves the Stripe subscription first. Ending the
  -- seat here would cancel its row while Stripe goes on billing.
  SELECT stripe_subscription_id
    INTO v_live_sub
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id
     AND status <> 'cancelled';
  IF v_live_sub IS NOT NULL THEN
    RAISE EXCEPTION 'seat % has the live subscription % — it moves through the club switch',
      p_seat_id, v_live_sub
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  SELECT product_type, billing_mode, for_gamers, for_parents
    INTO v_target_type, v_target_mode, v_for_gamers, v_for_parents
    FROM public.products
   WHERE id = p_target_product_id;

  -- Asked through the shared predicate, so the panel's picker and this refusal
  -- cannot drift apart. A seat on a subscription-shaped product cannot exist
  -- without a monthly Stripe subscription, which a move with no money in it
  -- has no way to create.
  IF public.is_subscription_shaped(v_target_type, v_target_mode) THEN
    RAISE EXCEPTION 'product % is a subscription club — a seat there needs a subscription this move cannot create',
      p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- THE AUDIENCE, decided exactly as admin_enroll_participant decides it: from
  -- the participant's ROLE. A `customer` profile is an adult on their own
  -- account and needs a product open to parents; every other role is a child
  -- and needs one open to gamers. The customer is not re-derived here — the
  -- new seat names the old one's.
  SELECT role INTO v_participant_role
    FROM public.profiles WHERE id = v_seat.participant_id;

  IF v_participant_role = 'customer' THEN
    IF NOT v_for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_target_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT v_for_gamers THEN
    RAISE EXCEPTION 'product % is not open to gamers', p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_group_id IS NOT NULL THEN
    -- THE ADMIN'S OWN PLACEMENT, and the one thing that has to be true about
    -- it. Read under the target's lock taken above, so the group list cannot
    -- change between this check and the write. A group of the SOURCE is the
    -- mistake this refuses in practice — the sheet is opened from the source
    -- product's panel. The placement's foreign key would refuse it as well;
    -- this check names it in the message the route recognises.
    PERFORM 1
       FROM public.product_groups
      WHERE id = p_group_id
        AND product_id = p_target_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'group % is not a group of the target product % — a moved seat can only land in a group of the product it moves to',
        p_group_id, p_target_product_id
        USING ERRCODE = 'check_violation';
    END IF;

    v_group_id := p_group_id;
  ELSE
    -- THE SHARED PLACEMENT RULE, applied to the TARGET, and the answer whenever
    -- the admin names no group. A no-charge product with exactly one group has
    -- no placement decision left in it; anything else — a paid camp or event
    -- included — lands in the unassigned inbox. LIMIT 2 because the question
    -- is "exactly one?", not "how many?".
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
  -- this is their first seat on it), for the same customer, placed in the
  -- chosen group from its first instant. It carries the source seat's booking,
  -- the purchase the participant's place descends from. A participant
  -- already holding an open seat on the target, or waiting in its line, is
  -- refused by the tables with 23505 — deliberately not pre-checked. Nothing
  -- group-scoped travels: attendance marks, creations and feed history belong
  -- to the old group and stay there.
  SELECT st.seat_id, st.enrollment_id
    INTO v_target_seat_id, v_target_enrollment_id
    FROM public.start_seat(
      p_target_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
      'moved', (SELECT auth.uid()), v_group_id
    ) st;

  -- The old seat ends at the same instant, with its placement, and keeps its
  -- history. A cancelled subscription row stays on it.
  PERFORM public.end_seat(p_seat_id, 'moved', (SELECT auth.uid()));

  -- THE TARGET'S ENROLMENT CONDITIONS, recorded exactly as a comp-enrolment
  -- records them: every slug in the target's requirement set is supplied
  -- automatically, on the family's behalf — customer_id the family's,
  -- accepted_by the acting admin. A move is arranged with the family
  -- off-platform just as a comp-enrolment is. A target requiring nothing
  -- leaves v_required_slugs NULL and the call is a no-op. It runs after the
  -- seat starts so an acceptance exists only where the seat now does.
  SELECT array_agg(prc.document_slug ORDER BY prc.document_slug)
    INTO v_required_slugs
    FROM public.product_required_consents prc
   WHERE prc.product_id = p_target_product_id;

  PERFORM public.record_required_consents(
    p_target_product_id, v_seat.customer_id, v_seat.participant_id, (SELECT auth.uid()),
    v_required_slugs
  );

  RETURN jsonb_build_object(
    'source_seat_id',       p_seat_id,
    'target_seat_id',       v_target_seat_id,
    'target_enrollment_id', v_target_enrollment_id,
    'source_product_id',    v_seat.product_id,
    'target_product_id',    p_target_product_id,
    'group_id',             v_group_id,
    'customer_id',          v_seat.customer_id,
    'participant_id',       v_seat.participant_id
  );
END;
$$;

COMMENT ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) IS 'Admin-gated move of a seat with nothing to bill: ends one open seat that carries no live subscription — a free or municipality seat, or a paid one-time camp or event — and starts one on any product that is not subscription-shaped (is_subscription_shaped false: free and municipality clubs, and every camp and event, paid or free). No money moves. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins moving seats in opposite directions from deadlocking. The new seat starts through start_seat, cause moved, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause moved, ended_by the acting admin, at the same instant, with its placement. Refusals, each with its errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is a subscription club, the target is not open to the participant''s audience (a customer profile needs for_parents, any other role for_gamers — the rule admin_enroll_participant applies), or p_group_id names a group that is not the target''s (check_violation); the seat carries a live subscription — a family_subscriptions row whose status is anything but cancelled — and so moves through admin_switch_club instead (object_not_in_prerequisite_state). p_group_id is the admin''s placement on the target; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target: a no-charge product with exactly one group places the seat there, anything else lands it in the unassigned inbox. Seat cap, age range, region lock, product status and end date are deliberately NOT enforced: admins are trusted, in the posture the club switch and comp-enrolment already take. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505. After the seat starts, the target''s required consents are recorded through record_required_consents exactly as admin_enroll_participant records them: every required slug supplied automatically, customer_id the family''s, accepted_by the acting admin. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id, customer_id and participant_id. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';

REVOKE ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) TO service_role;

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

COMMENT ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) IS 'Admin-gated club switch, database half: ends one open, SUBSCRIBED seat and starts one on another paid consumer club, and moves its family_subscriptions row to the new seat with the price id the route has already moved the Stripe subscription onto. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins switching in opposite directions from deadlocking. The new seat starts through start_seat, cause club_switched, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause club_switched, ended_by the acting admin, at the same instant, with its placement. The subscription row moves before the old seat ends, so it is never cancelled; payments and leaving feedback stay on the old seat. Refusals, each with its own errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is not a paid subscription-shaped club, p_group_id names a group that is not the target''s, or the live subscription no longer carries p_expected_stripe_price_id (the price has changed) (check_violation); the seat carries no live subscription — a family_subscriptions row whose status is anything but cancelled, the same predicate admin_remove_seat refuses ON (object_not_in_prerequisite_state). The two expected-state arguments bind the write to what the commit route actually read: Stripe replays a reused idempotency key without touching the subscription, so a stale dialog can believe it moved a price it did not. p_group_id is the admin''s placement on the target, chosen in the same dialog as the switch; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target, which for a paid target is always the unassigned inbox. Seat cap, age range, region lock, product status and required consents are deliberately NOT enforced: admins are trusted and the panel raises each as a picker warning. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505 and the commit route pre-flights it with a plain read before touching Stripe. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id and stripe_subscription_id. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';

REVOKE ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Klaviyo: enrolled says when the family signed up, and which session.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.klaviyo_seat_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_booking public.bookings;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_klaviyo_profiles(ARRAY[OLD.customer_id]);
    RETURN NULL;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY[NEW.customer_id]);

  -- A seat written: one enrolled event per seat, on a product of any billing
  -- mode, at the instant it was written — the booking or the admin's act, and
  -- the seat's start on every seat but a trial's, which is written at booking
  -- with its session's start still ahead. The marketing answer was given with the booking, so
  -- only the seat the booking itself confirmed carries it: a promoted seat, an
  -- accepted offer, a switch or a move records null, or the drain would
  -- subscribe a parent who may have unsubscribed since. The UTM tag is the
  -- visit that made the seat's booking, read on every seat written. A dated
  -- seat is booked for one session, whose start a reminder before the session
  -- is built on; every other seat has none.
  IF TG_OP = 'INSERT' THEN
    -- No row for a seat with no booking, which leaves every answer null.
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.created_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE WHEN NEW.start_cause = 'booked'::public.seat_start_cause
                                      THEN v_booking.school_of_gaming_marketing_opt_in
                                 END,
             'session_starts_at', CASE WHEN NEW.session_date IS NOT NULL
                                      THEN (SELECT sp.starts_at
                                              FROM public.planned_session_period(
                                                     NEW.product_id, NEW.session_date
                                                   ) sp)
                                 END
           )
    );
  END IF;

  -- A seat ending: one cancelled event per seat, at its end, with why. A
  -- switch and a move end the seat as a move off the product, which the event
  -- calls moved whichever admin action it was. The booking's tag and answer
  -- belong to the moment of booking, so they are not repeated here. A trial
  -- seat is written with its session's end, and a session running its course
  -- is nobody leaving, so it files no cancelled event; an admin removing the
  -- gamer during it brings that end forward with a cause of its own, which
  -- does.
  IF NEW.ended_at IS NOT NULL
     AND NEW.end_cause <> 'session_over'::public.seat_end_cause
     AND (TG_OP = 'INSERT' OR OLD.end_cause IS DISTINCT FROM NEW.end_cause) THEN
    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.ended_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'reason', CASE
                         WHEN NEW.end_cause IN ('club_switched'::public.seat_end_cause,
                                                'moved'::public.seat_end_cause)
                         THEN 'moved'
                         ELSE NEW.end_cause::text
                       END
           )
    );
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>`. enrolled when a seat is written, on a product of any billing mode, at its created_at — the instant the family booked or the admin acted, which is the seat''s start on every product but a trial, whose seat is written at booking with its session still ahead — with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes), and session_starts_at, the start of the session a dated seat was booked for (planned_session_period on seats.session_date), and null on every other seat. cancelled when a seat ends with a cause other than the one it had, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. A trial seat, written with its session''s end (session_over), files no cancelled event: its session running its course is nobody leaving; an admin removing the gamer during it brings the end forward as admin_removed, which does. A deleted seat files only its parent: a trial seat deleted before its session has its cancelled event filed by end_seat, and an erased one is leaving Klaviyo altogether. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_seat_changed() FROM PUBLIC;

COMMENT ON COLUMN public.klaviyo_event_outbox.facts IS 'The facts of the moment, as they stood when the event was filed. enrolled: seat_holder (parent or gamer), gamer_birth_year and gamer_gender (null on a parent''s own seat), the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the seat''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the booking itself, null on every later activation and on a move), and session_starts_at (the seat''s start on a trial, its booked session''s start; null on every other product). session: attended, session_date, session_starts_at, and the same seat_holder, gamer_birth_year and gamer_gender. cancelled: the same seat_holder, gamer_birth_year and gamer_gender, and reason (the seat''s end_reason, or moved when a held seat moved to another product and the event names the product it left). waitlisted: the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the row''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the waitlist join itself, null when a seat is demoted onto the waitlist). Empty for account_created and seat_offered.';

-- An enrolment filed before this migration and not yet sent goes out with the
-- property too, null: no dated seat existed before it.
UPDATE public.klaviyo_event_outbox e
   SET facts = e.facts || jsonb_build_object('session_starts_at', NULL)
 WHERE e.kind = 'enrolled'::public.klaviyo_event_kind
   AND NOT e.facts ? 'session_starts_at';

-- ---------------------------------------------------------------------------
-- The dates a product sells, with their counts.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer DEFAULT 0) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         (SELECT public.count_held_seats(p.id, d.starts_at, d.ends_at)
            FROM public.dated_seat_period(p.id, pl.session_date) d),
         public.product_session_is_cancelled(p.id, pl.session_date)
    FROM public.products p
         -- The list's end: the booking horizon, and the admin's later weeks.
   CROSS JOIN LATERAL (
         SELECT now() + public.trial_booking_horizon()
                      + make_interval(weeks => p_weeks_past_horizon) AS ends_at
         ) AS span
   CROSS JOIN LATERAL public.planned_session_dates(
           p.id,
           (now() AT TIME ZONE p.timezone)::date,
           (span.ends_at AT TIME ZONE p.timezone)::date
         ) AS pl
   WHERE p.id = p_product_id
     AND public.sells_seats_by_session(p.product_type)
         -- A session under way can still be booked: booking a date closes when
         -- its session ends, or at the end of its day when it runs past
         -- midnight (dated_booking_closes_at).
     AND public.dated_booking_closes_at(p.id, pl.session_date) > now()
     AND pl.starts_at <= span.ends_at
   ORDER BY pl.starts_at;
$$;

COMMENT ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) IS 'The dates a product selling seats by session (sells_seats_by_session) can be booked for now: every planned session (planned_session_dates) from the product-local today whose booking has not closed (dated_booking_closes_at) — one under way included, since booking a date closes when its session ends, or at the end of its product-local day when the session runs past midnight — and starts no later than trial_booking_horizon() from now, the window create_booking admits; or, for the admin enrolling a gamer, who has no horizon, p_weeks_past_horizon weeks later than that (0, the default, is the family''s window). Each comes with its date, its instants, held_count — the seats held on the date (count_held_seats over its product-local day, dated_seat_period), which is what its seat cap is measured against — and cancelled, whether every group has it off (product_session_is_cancelled), which booking refuses. The date is the product''s own key: a viewer in another zone books it as listed. No rows for any other product. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included, and the span is the plan''s own, clamped where planned_session_dates clamps it. A live view subscribes to product_seat_changes and reads this again.';

REVOKE ALL ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO anon;
GRANT EXECUTE ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;

-- ---------------------------------------------------------------------------
-- The admin dashboard reads the counts derived when read, per date on a
-- product selling seats by session.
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
        -- declines, or the offer's deadline passes (seat_offer_deadline), the
        -- live count falls and the flag comes back on its own — which is
        -- exactly why the count is derived from the stamp rather than stored
        -- anywhere.
        LEFT JOIN LATERAL (
          SELECT psc.waitlist_count,
                 c.seat_count - psc.held_count AS open_seats,
                 lo.n                            AS live_offer_count
            FROM public.get_product_seat_counts(ARRAY[c.id]) psc
            CROSS JOIN LATERAL (
              SELECT count(*)::integer AS n
                FROM public.waitlist_entries po
               WHERE po.product_id = c.id
                 AND po.seat_offer_sent_at IS NOT NULL
                 AND public.seat_offer_deadline(po) > now()
            ) lo
           WHERE psc.product_id = c.id
             AND c.waitlist_enabled
             AND psc.waitlist_count > 0
             AND c.seat_count IS NOT NULL
             AND psc.held_count < c.seat_count
             AND (c.seat_count - psc.held_count) > lo.n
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
  -- {session_date, starts_at, ends_at, cancelled_group_ids, held_count}.
  -- `held_count` is what the session's chip counts against the product's cap:
  -- on a product selling seats by session, whose cap is per date, the seats
  -- held on that date (count_held_seats over its day); on every other product
  -- its held seats, the same number on each session. Cancellation is per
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
               'active_count',   psc.held_count,
               'waitlist_count', psc.waitlist_count,
               'schedule_slots', sl.items,
               'group_ids',      gr.items,
               'planned_sessions', pl.items,
               'holiday_breaks', public.holiday_breaks_document(
                                   c.id, c.window_start, c.window_end - 1
                                 )
             ) AS doc
        FROM candidate c
        CROSS JOIN LATERAL public.get_product_seat_counts(ARRAY[c.id]) psc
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
                              'cancelled_group_ids', to_jsonb(planned.cancelled_group_ids),
                              -- A dated seat is one date, so the cap is per
                              -- date and a session counts the seats held on
                              -- its day; every other product's seats are all
                              -- of its sessions'.
                              'held_count',
                                CASE WHEN public.sells_seats_by_session(c.product_type)
                                     THEN (SELECT public.count_held_seats(c.id, d.starts_at, d.ends_at)
                                             FROM public.dated_seat_period(c.id, planned.session_date) d)
                                     ELSE psc.held_count
                                END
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

COMMENT ON FUNCTION public.get_admin_dashboard() IS 'The whole admin dashboard in one document: the Gedu tasks (one entry per Gedu who is uncertified or whose team profile is marked ready and not yet public, never two entries for one Gedu), live products carrying at least one ops issue, and the calendar facts the schedule and coming-up feed resolve weeks from. Admin-only, guard-first on assert_admin. Each Gedu task carries certification, NULL once the Gedu is certified and otherwise the standings the decision is made against, and team_profile_awaiting_review, true while the Gedu''s team profile is marked ready (opted_in) and not yet public (approved); an admin''s own team profile is never listed. The certification standings are contract_accepted_at — when they accepted the current gedu contract, or NULL — which informs the certification decision without gating it; that standing is judged on the version''s BASE, so either equally binding language of the current version counts, and a candidate holding both carries the earlier of the two signatures. Beside it is criminal_record_check_at — when an admin recorded seeing their criminal record extract, or NULL — which informs the same decision on the same terms and gates nothing either; the flag beside it is not shipped because the stamp is non-NULL exactly when the flag is true. The waitlist attention item asks whether there is something for an admin to DO rather than what state the product is in: an open seat that already carries a live seat offer is subtracted, so a product whose every open seat has been offered drops out of the queue, and a decline or an expiry raises it again on its own. The count rides in the emitted object as live_offer_count so the page can explain the absence. An unstaffed group with NO member now is named too, in its own empty_groups_without_gedu array beside groups_without_gedu, and can put a product in the queue by itself: an admin pre-building next term has not made a mistake, and that reasoning decides the item''s RANK on the page rather than hiding it. The two arrays are disjoint by construction and neither holds a group somebody is currently assigned to — a group whose every assignment period has ended is unstaffed. Both product sections ask effective_status() and nothing else: there is no stored status to pre-filter on, so the derived answer is the only lifecycle test either candidate set makes, and every date window is computed in the product''s own timezone. Each attention candidate also carries missing_invoice_customer — municipality clubs only, true when the club names no Fennoa invoice customer, and false everywhere else by construction because the CHECK forbids the column on any other product type. It puts a club in the queue on its own, exactly as the municipality fee beside it does: the link is nullable because a club is created before anybody has agreed who pays for it, and by the time it starts both the fee and the buyer are meant to be set, so a club still missing one is an admin omission rather than an ordinary state. The two are the bottom of the page''s ranking and sit together there, because both are a blank field on one form with one consequence — a month of invoices that cannot be written for that buyer. Each schedule product also carries group_ids, every group it has, and planned_sessions, planned_group_sessions over its window [product-local today - 30 days, + 4 months) as {session_date, starts_at, ends_at, cancelled_group_ids, held_count} rows, soonest first — held_count being the seats the session''s chip counts against the cap: on a product selling seats by session those held on its date (count_held_seats over dated_seat_period), on any other the product''s held seats — so the page places each session at its start instant and can tell a date every group cancelled from one only some did, and holiday_breaks, holiday_breaks_document over the same window (each break of a calendar the product follows, with its name in every locale and the sessions it withdrew). Product names are shipped as the whole product_translations array because which one to read is a property of the reader, exactly as every other admin surface treats them.';

REVOKE ALL ON FUNCTION public.get_admin_dashboard() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_admin_dashboard() TO authenticated;
GRANT ALL ON FUNCTION public.get_admin_dashboard() TO service_role;
