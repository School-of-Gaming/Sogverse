--
-- Name: refuse_trial_bookings_off_plan(uuid[], date[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_dates    date[];
  v_upcoming date[];
  v_run      date[];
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
    -- Two lists, so the admin is told which bookings to cancel and which
    -- dates only the next day frees.
    SELECT COALESCE(array_agg(d ORDER BY d) FILTER (WHERE d <> ALL (p_already_run)), '{}'::date[]),
           COALESCE(array_agg(d ORDER BY d) FILTER (WHERE d = ANY (p_already_run)), '{}'::date[])
      INTO v_upcoming, v_run
      FROM unnest(v_dates) AS d;
    RAISE EXCEPTION 'This change would take away booked trial dates: upcoming [%], already run [%]; cancel the upcoming bookings first, and make the change after the day of those already run',
      array_to_string(v_upcoming, ', '), array_to_string(v_run, ', ')
      USING ERRCODE = 'P0037';
  END IF;
END;
$$;


--
-- Name: FUNCTION refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]) IS 'Internal: the refusal every writer that can move or remove a session asks last, inside its own transaction — update_product (schedule slots, term, calendars), set_product_holiday_calendars, cancel_session and update_holiday_calendar. Takes the product gate lock on each product among p_product_ids that sells seats by session, in id order, then collects their held dated seats'' dates that are off the plan (trial_bookings_off_plan) and, when there are any, raises P0037 naming them in two lists, each YYYY-MM-DD joined by commas and either possibly empty: upcoming, the bookings the admin cancels first, and already run, those among p_already_run — the dates whose sessions had run when the writer began (trial_dates_already_run), which hold their day until midnight and which no cancellation can free. The whole change rolls back; nothing is fixed up silently. The message is parsed by trial-bookings-off-plan.ts, so a rewording rewords the pattern there. Products whose seats carry no date are skipped. Granted to nobody.';


--
-- Name: FUNCTION refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]) FROM PUBLIC;


