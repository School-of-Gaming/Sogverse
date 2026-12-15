--
-- Name: cancel_my_enrollment(uuid, public.leaving_reason, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason DEFAULT NULL::public.leaving_reason, p_comment text DEFAULT NULL::text) RETURNS jsonb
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


--
-- Name: FUNCTION cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) IS 'A parent cancels an enrollment from My SOG: the seat of it they hold a place with — an enrollment holds at most one, and the latest started is taken. Crosses the grant lock on seats, bookings and leaving_feedback for the adult who pays for a seat of the enrollment (customer_id = auth.uid()); an enrollment that is not theirs, or not there, answers kind=not_found alike. Under the product lock: an enrollment on which the caller holds no seat holding its place (is_held_seat) answers kind=not_active and changes nothing. A trial seat whose session has not started is cancelled through end_seat with cause parent_left — the booking records the parent as cancelled_by, the seat and its placement are deleted — and answers kind=booking_cancelled with product_id; the reason and comment are not kept, since they would name a seat that is gone. A trial seat whose session has started answers kind=session_started and changes nothing: only an admin can take the gamer out of it. A seat bought through a subscription Checkout whose subscription row has not arrived yet answers kind=subscription_pending and changes nothing. Otherwise the reason and comment (trimmed, empty as none) are written to leaving_feedback against the seat when either is given, and then: a seat with a live subscription (any family_subscriptions status but cancelled) is left as it is and answers kind=subscription with stripe_subscription_id, stripe_customer_id and subscription_status, for the caller to open the portal on, and the Stripe webhook ends it when the subscription goes; any other seat ends through end_seat with cause parent_left and the parent as ended_by, and answers kind=ended with product_id. Calls nothing outside the database.';


--
-- Name: FUNCTION cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO service_role;


