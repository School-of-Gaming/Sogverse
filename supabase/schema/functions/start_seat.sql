--
-- Name: start_seat(uuid, uuid, uuid, uuid, public.seat_start_cause, uuid, uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid) IS 'Internal: the one way a seat starts. Inserts the participant''s enrollment on the product if this is their first seat there, then a seat in it with p_cause, p_actor_id as started_by (NULL when the system acts) and p_booking_id, and a placement for the same period, cause with_seat: in p_group_id when it is given, and on a dated seat otherwise in its product''s group, since a product selling seats by session has exactly one — so every dated seat starts placed, and only a seat of another product given no group starts in the unassigned inbox. The period is [now(), open) for every seat but a dated one: on a product selling seats by session (sells_seats_by_session) the seat carries p_session_date and holds that date''s product-local day (dated_seat_period), from its start or, written on the day itself, from now(), to its end, ending with cause session_over and its placement with seat_ended. Writing one first ends the participant''s dated seat on the product that still holds its day after its session ended (end_passed_dated_seat), so the enrollment holds at most one seat that holds its place; every path writing a dated seat — a booking, an admin''s enrolment, an accepted offer, a promotion, a move to another date — comes through here. A seat on such a product without a date is refused with check_violation, so no writer can start an open-ended one. Returns the seat''s and the enrollment''s ids, and the group it was placed in (NULL when none). now() rather than clock_timestamp() because is_live_seat reads now(), so a seat is live inside the transaction that started it. The caller holds the product row FOR UPDATE and has made every refusal of its own; a second open seat on the enrollment, an overlapping one, a seat beside a waitlist entry of the participant on the product, a date on another product or off the plan, and a group of another product are refused by the tables. Granted to nobody: the SECURITY DEFINER writers call it.';


--
-- Name: FUNCTION start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_session_date date, OUT seat_id uuid, OUT enrollment_id uuid, OUT group_id uuid) FROM PUBLIC;


