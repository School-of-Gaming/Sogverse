--
-- Name: start_seat(uuid, uuid, uuid, uuid, public.seat_start_cause, uuid, uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_ends_at timestamp with time zone DEFAULT NULL::timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid) RETURNS record
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_enrollment_id uuid;
  v_seat_id       uuid;
  v_starts_at     timestamptz;
BEGIN
  -- A trial seat is one session, so a writer that has no session to give it —
  -- a move onto a trial — is refused here, at the one way a seat starts.
  IF p_ends_at IS NULL AND EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = p_product_id
       AND p.product_type = 'trial'
  ) THEN
    RAISE EXCEPTION 'a seat on trial % is one session, and starts only from a booking or an enrolment naming it', p_product_id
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
  -- transaction that started it. A trial seat names its session's start
  -- instead. A second open seat on the enrollment is refused by
  -- uq_seats_open_per_enrollment, an overlapping one by validate_seat_periods,
  -- and a seat beside a waitlist entry by validate_seat_has_no_waitlist_entry.
  v_starts_at := COALESCE(p_starts_at, now());
  INSERT INTO public.seats (
    enrollment_id, product_id, participant_id, customer_id, booking_id,
    started_at, start_cause, started_by, ended_at, end_cause
  ) VALUES (
    v_enrollment_id, p_product_id, p_participant_id, p_customer_id, p_booking_id,
    v_starts_at, p_cause, p_actor_id, p_ends_at,
    CASE WHEN p_ends_at IS NOT NULL THEN 'session_over'::public.seat_end_cause END
  )
  RETURNING id INTO v_seat_id;
  -- A group named in the same step places the seat for the whole of it. A
  -- group of another product is refused by the placement's composite foreign
  -- key on product_groups (id, product_id).
  IF p_group_id IS NOT NULL THEN
    INSERT INTO public.seat_placements (
      seat_id, group_id, product_id, started_at, start_cause, started_by,
      ended_at, end_cause
    ) VALUES (
      v_seat_id, p_group_id, p_product_id, v_starts_at, 'with_seat', p_actor_id,
      p_ends_at,
      CASE WHEN p_ends_at IS NOT NULL THEN 'seat_ended'::public.placement_end_cause END
    );
  END IF;
  seat_id := v_seat_id;
  enrollment_id := v_enrollment_id;
END;
$$;


--
-- Name: FUNCTION start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid) IS 'Internal: the one way a seat starts. Inserts the participant''s enrollment on the product if this is their first seat there, then a seat in it with p_cause, p_actor_id as started_by (NULL when the system acts) and p_booking_id, and — when p_group_id is given — a placement in that group for the same period, cause with_seat. The period is [now(), open) for every seat but a trial''s, which is the one session it was booked for: [p_starts_at, p_ends_at), ending with cause session_over and its placement with seat_ended. A seat on a trial without that period is refused with check_violation, so no writer can start an open-ended one. Returns the seat''s and the enrollment''s ids. now() rather than clock_timestamp() because is_live_seat reads now(), so a seat is live inside the transaction that started it. The caller holds the product row FOR UPDATE and has made every refusal of its own; a second open seat on the enrollment, an overlapping one, a seat beside a waitlist entry of the participant on the product and a group of another product are refused by the tables. Granted to nobody: the SECURITY DEFINER writers call it.';


--
-- Name: FUNCTION start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid) FROM PUBLIC;


