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
  -- On the plan, booking it not closed, not cancelled by every group.
  PERFORM public.refuse_closed_date(p_product_id, p_session_date);
  -- A family's own limits, which an admin overrides.
  IF NOT p_admin THEN
    -- The date as the product lists it, which refuse_closed_date has found
    -- on the plan.
    SELECT sp.starts_at INTO v_starts_at
      FROM public.planned_session_period(p_product_id, p_session_date) sp;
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
  -- The last session settled first, admins included.
  PERFORM public.refuse_unmarked_session(p_product_id, p_participant_id);
END;
$$;


--
-- Name: FUNCTION bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) IS 'Internal: refuses a booking of a date on a product that sells seats by session, for create_booking and join_waitlist (p_admin false), and for the writers that override a family''s own limits, admin_enroll_participant, promote_from_waitlist, admin_move_dated_seat and respond_seat_offer (p_admin true). For everyone: a missing date, with check_violation; a date that can no longer be booked (refuse_closed_date: the plan holds no session on it, its booking has closed by the clock, or every group cancelled it), with check_violation; a participant holding a date whose session has not ended (upcoming_seat_id), with unique_violation, one upcoming booking at a time; and a participant whose last session ran with them on its register and is not marked yet (refuse_unmarked_session), with check_violation. For a family alone, overridden by an admin: a session starting beyond trial_booking_horizon() from the clock, and a participant marked present at a session of the product before (tried once), with check_violation. The seat cap, also the family''s alone, is create_booking''s, per date. The messages are matched by the booking route (trial-booking-refusal.ts) and the admin routes (dated-seat-refusal.ts), so a rewording rewords the patterns there. The caller holds the product lock. Granted to nobody: the SECURITY DEFINER seat writers call it.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: FUNCTION bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.bookable_dated_seat(p_product_id uuid, p_participant_id uuid, p_session_date date, p_admin boolean) FROM PUBLIC;


