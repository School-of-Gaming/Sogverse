--
-- Name: refresh_product_seat_counts(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refresh_product_seat_counts(p_product_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_active     INTEGER;
  v_waitlist   INTEGER;
BEGIN
  -- is_held_seat, as the cap is measured: a trigger runs inside the writer's
  -- transaction, whose now() predates the product lock, so "live now" would
  -- leave out a seat another writer started while this one queued and the
  -- stored count would come out one short, and count one another writer
  -- ended while it queued.
  SELECT COUNT(*)
    INTO v_active
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at);

  SELECT COUNT(*)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id;

  INSERT INTO public.product_seat_counts (
    product_id, active_count, waitlist_count, updated_at
  )
  VALUES (p_product_id, v_active, v_waitlist, NOW())
  ON CONFLICT (product_id) DO UPDATE SET
    active_count    = EXCLUDED.active_count,
    waitlist_count  = EXCLUDED.waitlist_count,
    updated_at      = EXCLUDED.updated_at;
END;
$$;


--
-- Name: FUNCTION refresh_product_seat_counts(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refresh_product_seat_counts(p_product_id uuid) IS 'Rewrites a product''s product_seat_counts row: active_count the seats that hold their place (is_held_seat, the rule the seat cap is measured by), waitlist_count its waitlist entries. Called by the triggers on seats and waitlist_entries. service_role only.';


--
-- Name: FUNCTION refresh_product_seat_counts(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refresh_product_seat_counts(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.refresh_product_seat_counts(p_product_id uuid) TO service_role;


