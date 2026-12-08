--
-- Name: end_seat(uuid, public.seat_end_cause, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_ended_at                timestamptz;
  v_stripe_subscription_id  text;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The end is read again under it, so two concurrent ends see one another.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT ended_at INTO v_ended_at
    FROM public.seats
   WHERE id = p_seat_id;

  -- A seat ends once: one already ended answers noop, so a redelivered Stripe
  -- deletion writes nothing.
  IF v_ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  SELECT stripe_subscription_id INTO v_stripe_subscription_id
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id;

  -- One instant for all three, now() as every seat writer stamps. The live
  -- placement ends first: a seat may not end while a placement of it is open.
  UPDATE public.seat_placements
     SET ended_at  = now(),
         end_cause = 'seat_ended',
         ended_by  = p_actor_id
   WHERE seat_id = p_seat_id
     AND ended_at IS NULL;

  UPDATE public.seats
     SET ended_at  = now(),
         end_cause = p_cause,
         ended_by  = p_actor_id
   WHERE id = p_seat_id;

  UPDATE public.family_subscriptions
     SET status   = 'cancelled',
         ended_at = now()
   WHERE seat_id = p_seat_id;

  RETURN jsonb_build_object(
    'kind', 'cancelled',
    'product_id', v_product_id,
    'stripe_subscription_id', v_stripe_subscription_id,
    'reason', p_cause::text
  );
END;
$$;


--
-- Name: FUNCTION end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, at one instant, now(): the seat''s live placement ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does), and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal. The seat and its placements are kept, so the family reads the feed up to that day. A seat already ended, or not there at all, answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless. Otherwise answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';


--
-- Name: FUNCTION end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) TO service_role;


