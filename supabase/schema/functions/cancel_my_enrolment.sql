--
-- Name: cancel_my_enrolment(uuid, public.leaving_reason, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason DEFAULT NULL::public.leaving_reason, p_comment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid          uuid;
  v_product_id   uuid;
  v_status       public.participation_status;
  v_comment      text;
  v_sub_id       text;
  v_customer_id  text;
  v_sub_status   text;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Keyed to the adult who holds the seat (customer_id: a child's parent, or
  -- the adult on their own seat), never to the row's existence: someone
  -- else's seat is answered exactly like one that never existed.
  SELECT product_id INTO v_product_id
    FROM public.participations
   WHERE id = p_participation_id
     AND customer_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- Re-read under the lock: an admin removal or a subscription ending can land
  -- between the read above and the lock.
  SELECT status INTO v_status
    FROM public.participations
   WHERE id = p_participation_id
     AND customer_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Only a held seat is cancelled here. A place in line has its own leave, and
  -- an ended seat has nothing left to cancel.
  IF v_status <> 'active'::public.participation_status THEN
    RETURN jsonb_build_object('kind', 'not_active', 'status', v_status::text);
  END IF;

  -- A live subscription is one that can still bill: any status but cancelled,
  -- the predicate admin_remove_participation and demote_to_waitlist share. A
  -- dunning-dead one is stored cancelled and bills nobody, so its seat ends
  -- here like a free one.
  SELECT stripe_subscription_id, stripe_customer_id, status
    INTO v_sub_id, v_customer_id, v_sub_status
    FROM public.family_subscriptions
   WHERE participation_id = p_participation_id
     AND status <> 'cancelled';

  -- A seat bought through a subscription Checkout whose subscription row has
  -- not landed yet: the webhook confirms the seat first and writes the row
  -- after. Ending it now would leave the subscription that arrives next
  -- billing a family whose seat is over, so the parent is asked to try again.
  IF v_sub_id IS NULL AND EXISTS (
    SELECT 1
      FROM public.participations p
      JOIN public.bookings b ON b.id = p.booking_id
     WHERE p.id = p_participation_id
       AND b.purchase_shape = 'subscription_monthly'
       AND NOT EXISTS (
         SELECT 1 FROM public.family_subscriptions fs
          WHERE fs.participation_id = p_participation_id
       )
  ) THEN
    RETURN jsonb_build_object('kind', 'subscription_pending');
  END IF;

  v_comment := NULLIF(btrim(p_comment), '');
  IF p_reason IS NOT NULL OR v_comment IS NOT NULL THEN
    INSERT INTO public.leaving_feedback (participation_id, reason, comment, given_by)
    VALUES (p_participation_id, p_reason, v_comment, v_uid);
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

  PERFORM public.end_participation(p_participation_id, 'parent_left');

  RETURN jsonb_build_object('kind', 'ended', 'product_id', v_product_id);
END;
$$;


--
-- Name: FUNCTION cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) IS 'A parent cancels a seat they hold, from My SOG. Crosses the grant lock on participations and leaving_feedback for the adult the seat belongs to (customer_id = auth.uid()); a seat that is not theirs, or not there, answers kind=not_found alike. Under the product lock: a seat that is not active answers kind=not_active with its status and changes nothing. A seat bought through a subscription Checkout whose subscription row has not arrived yet answers kind=subscription_pending and changes nothing. Otherwise the reason and comment (trimmed, empty as none) are written to leaving_feedback when either is given, and then: a seat with a live subscription (any family_subscriptions status but cancelled) is left as it is and answers kind=subscription with stripe_subscription_id, stripe_customer_id and subscription_status, for the caller to open the portal on; any other seat ends through end_participation with reason parent_left and answers kind=ended with product_id. Calls nothing outside the database.';


--
-- Name: FUNCTION cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) TO service_role;


