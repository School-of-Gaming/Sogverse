--
-- Name: admin_remove_seat(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_product_id uuid;
  v_live_sub        text;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_seat_product_id
    FROM public.seats WHERE id = p_seat_id;
  IF NOT FOUND OR v_seat_product_id IS DISTINCT FROM p_product_id THEN
    RAISE EXCEPTION 'seat % is not on product %',
      p_seat_id, p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A LIVE subscription, not merely a row — see demote_to_waitlist for the
  -- whole reasoning; the two refusals are deliberately one predicate. The
  -- stakes here are the sharper of the two: removal is the ONLY exit a seat has
  -- once its subscription is dead (there is nothing left for the family to
  -- cancel), so counting a `cancelled` row as live left the seat permanently
  -- occupied with no instruction that could ever free it.
  --
  -- Still refused for anything that can bill: ending the seat ends its
  -- family_subscriptions row too, and a live subscription would carry on
  -- charging a family whose seat the database says is over.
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

  RETURN public.end_seat(p_seat_id, 'admin_removed', (SELECT auth.uid()));
END;
$$;


--
-- Name: FUNCTION admin_remove_seat(p_product_id uuid, p_seat_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) IS 'Admin-gated un-enrollment through end_seat, with cause admin_removed and the acting admin as actor, returning end_seat''s answer. A seat holding its place now ends, keeping the seat and its placements as history (kind=cancelled) — on a dated seat whose session is under way, by bringing the end it was written with forward to now. A dated seat whose session has not started is cancelled instead: its booking records the admin as cancelled_by, and the seat and its placement are deleted (kind=cancelled_before_start). A seat already ended, and a dated seat whose session is over, answer kind=noop. Refuses a seat that is not on the named product (no_data_found), or one with a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — which must be cancelled through Stripe first, or ending the seat would leave it billing (object_not_in_prerequisite_state). A dunning-dead subscription is stored as ''cancelled'' and does NOT refuse: counting it would leave the seat with no admin exit. A waitlist entry is removed by admin_remove_waitlist_entry instead.';


--
-- Name: FUNCTION admin_remove_seat(p_product_id uuid, p_seat_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) TO service_role;


