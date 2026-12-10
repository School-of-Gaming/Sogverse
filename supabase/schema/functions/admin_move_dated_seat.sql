--
-- Name: admin_move_dated_seat(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    uuid;
  v_seat          public.seats;
  v_session_ends  timestamptz;
  v_group_id      uuid;
  v_removed       jsonb;
  v_seat_id       uuid;
  v_enrollment_id uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The seat is read again under it, so a cancel that deleted it meanwhile is
  -- seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A seat on any other product is open-ended and moves between products
  -- (admin_move_seat), never between dates.
  IF v_seat.session_date IS NULL THEN
    RAISE EXCEPTION 'seat % is not booked for a date, so it has no date to move to', p_seat_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a move of seat % names the date it moves to', p_seat_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Only a booking that still holds its date moves: a seat someone removed or
  -- cancelled has ended with a cause of its own, and one whose session has
  -- ended ran as it was booked. The session is asked of now(), as end_seat
  -- asks it, so the two never disagree about which seat is still to be had.
  IF NOT public.is_held_seat(v_seat.ended_at)
     OR v_seat.end_cause IS DISTINCT FROM 'session_over'::public.seat_end_cause THEN
    RAISE EXCEPTION 'seat % has ended (%) — only a booking still held can be moved',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT sp.ends_at INTO v_session_ends
    FROM public.planned_session_period(v_product_id, v_seat.session_date) sp;
  IF v_session_ends <= now() THEN
    RAISE EXCEPTION 'the session of seat % on % has already ended, so it stays as it ran',
      p_seat_id, v_seat.session_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- A sheet pressed twice: the seat is already on the date.
  IF v_seat.session_date = p_session_date THEN
    RETURN jsonb_build_object(
      'kind',       'noop',
      'seat_id',    p_seat_id,
      'product_id', v_product_id
    );
  END IF;

  -- The group the booking is in, which the new date's seat is placed in too;
  -- a seat in the unassigned inbox stays there.
  SELECT sp.group_id INTO v_group_id
    FROM public.seat_placements sp
   WHERE sp.seat_id = p_seat_id
     AND public.is_held_placement(sp.ended_at)
   ORDER BY sp.started_at DESC
   LIMIT 1;

  -- The old date goes first, so the gates below see the participant holding
  -- no upcoming date: deleted with its placement while its session has not
  -- started, ended now with its placement once it has. Either way Klaviyo
  -- hears a cancelled event with reason moved — end_seat files it itself for
  -- a seat it deletes — and the booking is not cancelled.
  v_removed := public.end_seat(p_seat_id, 'moved', (SELECT auth.uid()));

  -- The new date as an admin books it (bookable_dated_seat): on the plan, its
  -- session not ended and not cancelled by every group, the participant's
  -- last session marked. No booking horizon and no seat cap: an admin
  -- overrides both. A refusal rolls the whole move back, the old date with it.
  PERFORM public.bookable_dated_seat(v_product_id, v_seat.participant_id, p_session_date, true);

  -- The same enrollment (start_seat finds it), the same payer, and the same
  -- booking, which the move carries on rather than cancels. The enrolled
  -- event it files carries the new session's start.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      v_product_id, v_seat.participant_id, v_seat.customer_id,
      v_seat.booking_id, 'moved', (SELECT auth.uid()), v_group_id,
      p_session_date
    ) st;

  RETURN jsonb_build_object(
    'kind',              'moved',
    'product_id',        v_product_id,
    'from_seat_id',      p_seat_id,
    'from_session_date', v_seat.session_date,
    'from_deleted',      (v_removed->>'kind') = 'cancelled_before_start',
    'seat_id',           v_seat_id,
    'enrollment_id',     v_enrollment_id,
    'session_date',      p_session_date,
    'group_id',          v_group_id
  );
END;
$$;


--
-- Name: FUNCTION admin_move_dated_seat(p_seat_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) IS 'Admin-gated move of a booked date to another date of the same product, on a product selling seats by session, in one transaction under the product lock and with no mail. The seat must still hold its date — not ended with a cause of its own, its session not ended by now() — or it is refused with check_violation, as is a seat with no date and a move naming none; a missing seat raises no_data_found, and a move to the date it already holds answers kind=noop. The seat goes through end_seat with cause moved: deleted with its placement while its session has not started, ended now with its placement once it is under way, and either way Klaviyo hears a cancelled event with reason moved while the booking is not cancelled. The target date is then held to the gates of an admin''s booking of it (bookable_dated_seat: on the plan, its session not ended, not cancelled by every group, the participant''s last session marked; no booking horizon and no seat cap), whose refusals roll the whole move back. A seat for the date starts through start_seat in the participant''s enrollment — cause moved, started_by the admin, the old seat''s customer and booking, placed in the group the old seat held a place in or left unassigned with it — and Klaviyo hears an enrolled event carrying the new session''s start. Answers kind=moved with product_id, from_seat_id, from_session_date, from_deleted (whether the old seat was deleted rather than ended), seat_id, enrollment_id, session_date and group_id.';


--
-- Name: FUNCTION admin_move_dated_seat(p_seat_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) TO service_role;


