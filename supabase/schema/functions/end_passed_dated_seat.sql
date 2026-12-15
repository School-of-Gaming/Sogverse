--
-- Name: end_passed_dated_seat(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION end_passed_dated_seat(p_product_id uuid, p_participant_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.end_passed_dated_seat(p_product_id uuid, p_participant_id uuid) IS 'Internal: ends the participant''s dated seat on the product that still holds its place (is_held_seat) after its session ended (not holds_booking_up) — the day a dated seat holds outlasts its session — at the later of now() and that session''s end (planned_session_period), keeping its cause session_over and its ended_by NULL, with its placement holding a place (seat_ended). So the participant holds at most one seat on the product that holds its place, and never a seat beside a place in line, while the ended period still overlaps the session it was for and every register stays as it was. A session_over end files no Klaviyo event. start_seat calls it before writing a dated seat — a booking, an admin''s enrolment, an accepted offer, a promotion, a move to another date — and join_waitlist before filing a date''s place in line; both hold the product lock. A no-op when there is no such seat. Granted to nobody: the SECURITY DEFINER writers call it.';


--
-- Name: FUNCTION end_passed_dated_seat(p_product_id uuid, p_participant_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.end_passed_dated_seat(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;


