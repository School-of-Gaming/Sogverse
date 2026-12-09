--
-- Name: start_seat(uuid, uuid, uuid, uuid, public.seat_start_cause, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid) RETURNS record
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_enrollment_id uuid;
  v_seat_id       uuid;
BEGIN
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
  -- transaction that started it. A second open seat on the enrollment is
  -- refused by uq_seats_open_per_enrollment, and a seat beside a waitlist
  -- entry by validate_seat_has_no_waitlist_entry, both with unique_violation.
  INSERT INTO public.seats (
    enrollment_id, product_id, participant_id, customer_id, booking_id,
    started_at, start_cause, started_by
  ) VALUES (
    v_enrollment_id, p_product_id, p_participant_id, p_customer_id, p_booking_id,
    now(), p_cause, p_actor_id
  )
  RETURNING id INTO v_seat_id;

  -- A group named in the same step places the seat from its first instant. A
  -- group of another product is refused by the placement's composite foreign
  -- key on product_groups (id, product_id).
  IF p_group_id IS NOT NULL THEN
    INSERT INTO public.seat_placements (
      seat_id, group_id, product_id, started_at, start_cause, started_by
    ) VALUES (
      v_seat_id, p_group_id, p_product_id, now(), 'with_seat', p_actor_id
    );
  END IF;

  seat_id := v_seat_id;
  enrollment_id := v_enrollment_id;
END;
$$;


--
-- Name: FUNCTION start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid) IS 'Internal: the one way a seat starts. Inserts the participant''s enrollment on the product if this is their first seat there, then a seat in it starting at now() with p_cause, p_actor_id as started_by (NULL when the system acts) and p_booking_id, and — when p_group_id is given — a placement in that group from the same instant, cause with_seat. Returns the seat''s and the enrollment''s ids. now() rather than clock_timestamp() because is_live_seat reads now(), so the seat is live inside the transaction that started it. The caller holds the product row FOR UPDATE and has made every refusal of its own; a second open seat on the enrollment, a seat beside a waitlist entry of the participant on the product and a group of another product are refused by the tables. Granted to nobody: the SECURITY DEFINER writers call it.';


--
-- Name: FUNCTION start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid) FROM PUBLIC;


