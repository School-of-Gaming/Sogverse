--
-- Name: confirm_booking(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text DEFAULT NULL::text) RETURNS jsonb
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
  v_starts_at         TIMESTAMPTZ;
  v_ends_at           TIMESTAMPTZ;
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
  -- yet be live to it. The tables refuse a second open seat and a seat beside
  -- an entry as the backstop.
  SELECT s.id INTO v_existing_seat_id
    FROM public.seats s
   WHERE s.product_id = v_booking.product_id
     AND s.participant_id = v_booking.participant_id
     AND public.is_held_seat(s.ended_at);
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
  -- A trial booking names its session, and the seat is that session. Every
  -- other booking's seat starts now and stays open.
  IF v_booking.session_date IS NOT NULL THEN
    SELECT sp.starts_at, sp.ends_at INTO v_starts_at, v_ends_at
      FROM public.planned_session_period(v_booking.product_id, v_booking.session_date) sp;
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
  -- paid one the webhook confirms included.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      v_booking.product_id, v_booking.participant_id, v_booking.customer_id,
      p_booking_id, 'booked', v_booking.customer_id, v_group_id,
      v_starts_at, v_ends_at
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


--
-- Name: FUNCTION confirm_booking(p_booking_id uuid, p_checkout_session_id text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) IS 'Turns a booking into a seat: the one path, called in the same transaction for a free or external booking and from the Stripe webhook for a paid one. Locks the product, then the booking. A booking already settled returns kind=settled with idempotent=true and the seat_id and enrollment_id of the seat it confirmed, both NULL if that seat has ended, and writes nothing, so a redelivered event never puts a seat back. A booking already duplicate returns kind=duplicate_payment again. A session id other than the one the booking stores raises check_violation, and that includes passing one to a booking that stores none. If the participant holds a seat on the product that holds its place (is_held_seat, not is_live_seat, because the transaction''s now() predates the lock), or has a waitlist entry there, the booking becomes duplicate and returns kind=duplicate_payment with existing_seat_id and existing_waitlist_entry_id, one of them set (both NULL on a repeat if what was there has since gone). Otherwise it starts the seat through start_seat — cause booked, started_by the booking''s customer, in the participant''s enrollment on the product, created if it is their first — placed automatically when the product charges nothing and has exactly one group, and returns kind=settled with seat_id, enrollment_id and idempotent=false. Every return carries the booking''s booking_id, customer_id, participant_id, product_id, purchase_shape and currency, so the webhook reads nothing from Stripe metadata. Deliberately audience-ungated: validation happened before the money, and an after-money recorder refusing would strand a charge with no seat. Nor does it ask the booking window, for the same reason: a Checkout started before booking_closes_at and paid after it is honoured, since create_booking checked the window when the parent committed. service_role only: it has no auth.uid() and trusts the calling route.';


--
-- Name: FUNCTION confirm_booking(p_booking_id uuid, p_checkout_session_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) TO service_role;


