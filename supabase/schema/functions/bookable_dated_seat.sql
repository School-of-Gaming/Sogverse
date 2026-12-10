--
-- Name: bookable_dated_seat(uuid, uuid, date, boolean); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) IS 'Internal: refuses a booking of a date on a product that sells seats by session, for create_booking (p_admin false) and admin_enroll_participant (p_admin true). For everyone: a missing date and a date the plan holds no session on (planned_session_period; the date as the product lists it, never one derived from a viewer''s zone), a date whose booking has closed by the clock (dated_booking_closes_at: the date''s own session''s end, so one under way can be booked, or the end of its product-local day when the session runs past midnight), refused as a session that has already ended, and one every group cancelled (product_session_is_cancelled) are refused with check_violation; a participant holding a date whose session has not ended (upcoming_seat_id) with unique_violation, one upcoming booking at a time; and a participant with an earlier dated seat whose session ran its course with them on its register — a placement of the seat overlapping the session (group_placements_during over group_session_starts_at and group_session_ends_at) of a group that did not cancel it — and no attendance mark for them on its date yet, with check_violation, so they book again once it is marked; a seat regrouped out of every group before its session was on no register and holds nothing. For a family alone, overridden by an admin: a session starting beyond trial_booking_horizon() from the clock, and a participant marked present at a session of the product before (tried once), with check_violation. The seat cap, also the family''s alone, is create_booking''s, per date. The messages are matched by the booking route (trial-booking-refusal.ts), so a rewording rewords the patterns there. The caller holds the product lock. Granted to nobody: the SECURITY DEFINER seat writers call it.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: FUNCTION bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) FROM PUBLIC;


