--
-- Name: demote_to_waitlist(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id UUID;
  v_dated      BOOLEAN;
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

  -- The product gate lock, as every seat writer takes it.
  SELECT public.sells_seats_by_session(p.product_type) INTO v_dated
    FROM public.products p
   WHERE p.id = v_product_id
     FOR UPDATE;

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

  -- THE DATE. A product selling seats by session keeps one line per date, and
  -- the place is filed in the line of the date the admin names, one a family
  -- could wait for (refuse_closed_line). Any other product's line names no
  -- date.
  IF v_dated THEN
    IF p_session_date IS NULL THEN
      RAISE EXCEPTION 'a demotion of seat % names the date whose line it joins', p_seat_id
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.refuse_closed_line(v_product_id, p_session_date);
  ELSIF p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so a place in its line names no date', v_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Read again under the lock: a booking cancelled meanwhile is gone.
  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seat not found' USING ERRCODE = 'P0002';
  END IF;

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

  -- A dated seat whose session has ended ran as it was booked, though it holds
  -- the rest of its day: it holds no booking up, and is not sent back to wait.
  IF NOT public.holds_booking_up(v_product_id, v_seat.session_date, v_seat.ended_at) THEN
    RAISE EXCEPTION 'the session of seat % on % has already ended, so it stays as it ran',
      p_seat_id, v_seat.session_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- The seat ends, its placement with it, then the entry is filed: no entry
  -- exists beside a seat that holds a booking up. A dated seat whose session
  -- has not started is deleted instead, and end_seat files its cancelled
  -- event with this cause, leaving its booking uncancelled for the entry to
  -- carry.
  PERFORM public.end_seat(p_seat_id, 'demoted_to_waitlist', (SELECT auth.uid()));

  -- Back of the line: clock_timestamp() under the gate lock is monotonic with
  -- real ordering, the rule for every cross-transaction ordering key. The
  -- entry carries the seat's booking, the payment marker a later promotion
  -- reads, and the booking the seat a promotion starts carries in turn.
  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, booking_id, waitlisted_at,
    session_date
  ) VALUES (
    v_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
    clock_timestamp(), p_session_date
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


--
-- Name: FUNCTION demote_to_waitlist(p_seat_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) IS 'Admin-gated demotion of a seat to the back of its product''s waitlist, under the product gate lock: ends the seat through end_seat (cause demoted_to_waitlist, ended_by the acting admin), which ends its placement at the same instant, then files a waitlist entry stamped with clock_timestamp() carrying the seat''s booking. On a product that sells seats by session the entry waits for p_session_date, the date the admin names — the seat''s own or another — which must be one a family could wait for (refuse_closed_line: on the plan, booking it not closed, not cancelled by every group); a missing date, and any date on another product, is refused with check_violation, as each of those gates is. There a seat whose session has not started is deleted by end_seat rather than ended, its booking left uncancelled for the entry to carry and its Klaviyo cancelled event filed with reason demoted_to_waitlist; a seat whose session is under way ends now; one whose session has ended holds no booking up (holds_booking_up) and is refused with check_violation. Returns kind=demoted with seat_id, waitlist_entry_id and product_id. Refuses any seat carrying a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — on any product type, because ending the seat ends its subscription row while Stripe would go on billing; raised with object_not_in_prerequisite_state, the errcode admin_remove_seat uses for the same condition. A ''cancelled'' row is explicitly not live: dunning-exhausted subscriptions are stored that way and never fire subscription.deleted, so counting them would hold the seat hostage forever. A seat already demoted and ended answers kind=noop; one ended any other way raises check_violation; one that does not exist, a deleted one included, raises P0002.';


--
-- Name: FUNCTION demote_to_waitlist(p_seat_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) TO service_role;


