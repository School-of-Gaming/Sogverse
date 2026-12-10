--
-- Name: refuse_trial_bookings_off_plan(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_dates date[];
BEGIN
  -- The product gate lock every seat writer takes, in id order: a booking in
  -- flight either commits before this read and is counted, or queues behind
  -- this writer and reads the plan it leaves.
  PERFORM 1
     FROM public.products p
    WHERE p.id = ANY (p_product_ids)
      AND public.sells_seats_by_session(p.product_type)
    ORDER BY p.id
      FOR UPDATE;

  SELECT COALESCE(array_agg(DISTINCT d ORDER BY d), '{}'::date[])
    INTO v_dates
    FROM public.products p
   CROSS JOIN LATERAL unnest(public.trial_bookings_off_plan(p.id)) AS d
   WHERE p.id = ANY (p_product_ids)
     AND public.sells_seats_by_session(p.product_type);

  IF cardinality(v_dates) > 0 THEN
    RAISE EXCEPTION 'This change would take away booked trial dates: %; cancel those bookings first',
      array_to_string(v_dates, ', ')
      USING ERRCODE = 'P0037';
  END IF;
END;
$$;


--
-- Name: FUNCTION refuse_trial_bookings_off_plan(p_product_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[]) IS 'Internal: the refusal every writer that can move or remove a session asks last, inside its own transaction — update_product (schedule slots, term), set_product_holiday_calendars, cancel_session and update_holiday_calendar. Takes the product gate lock on each product among p_product_ids that sells seats by session, in id order, then collects their held dated seats'' dates that are off the plan (trial_bookings_off_plan) and raises P0037 naming those dates, as YYYY-MM-DD joined by commas, when there are any, so the whole change rolls back and the admin cancels those bookings first. Nothing is fixed up silently. The message is parsed by trial-bookings-off-plan.ts, so a rewording rewords the pattern there. Products whose seats carry no date are skipped. Granted to nobody.';


--
-- Name: FUNCTION refuse_trial_bookings_off_plan(p_product_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[]) FROM PUBLIC;


