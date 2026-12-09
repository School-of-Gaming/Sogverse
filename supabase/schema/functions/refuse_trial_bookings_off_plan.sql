--
-- Name: refuse_trial_bookings_off_plan(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_count integer;
BEGIN
  -- The product gate lock every seat writer takes, in id order: a booking in
  -- flight either commits before this count and is counted, or queues behind
  -- this writer and reads the plan it leaves.
  PERFORM 1
     FROM public.products p
    WHERE p.id = ANY (p_product_ids)
      AND p.product_type = 'trial'
    ORDER BY p.id
      FOR UPDATE;

  SELECT COALESCE(sum(public.trial_bookings_off_plan(p.id)), 0)::integer
    INTO v_count
    FROM public.products p
   WHERE p.id = ANY (p_product_ids)
     AND p.product_type = 'trial';

  IF v_count > 0 THEN
    RAISE EXCEPTION 'This change would move or remove the session of % trial %; cancel % first',
      v_count,
      CASE WHEN v_count = 1 THEN 'booking' ELSE 'bookings' END,
      CASE WHEN v_count = 1 THEN 'it' ELSE 'them' END
      USING ERRCODE = 'P0037';
  END IF;
END;
$$;


--
-- Name: FUNCTION refuse_trial_bookings_off_plan(p_product_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[]) IS 'Internal: the refusal every writer that can move or remove a session asks last, inside its own transaction — update_product (schedule slots, zone, term), set_product_holiday_calendars, cancel_session and update_holiday_calendar. Takes the product gate lock on each trial among p_product_ids, in id order, then counts their held seats whose session is off the plan (trial_bookings_off_plan) and raises P0037 naming that count when there are any, so the whole change rolls back and the admin cancels those bookings first. Nothing is fixed up silently. Products that are not trials are skipped. Granted to nobody.';


--
-- Name: FUNCTION refuse_trial_bookings_off_plan(p_product_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[]) FROM PUBLIC;


