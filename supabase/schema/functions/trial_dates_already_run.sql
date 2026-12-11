--
-- Name: trial_dates_already_run(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trial_dates_already_run(p_product_ids uuid[]) RETURNS date[]
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- A seat holding its place that holds no booking up is a dated seat whose
  -- session has ended while its day runs on: today's, after it ran.
  SELECT COALESCE(array_agg(DISTINCT s.session_date ORDER BY s.session_date), '{}'::date[])
    FROM public.seats s
   WHERE s.product_id = ANY (p_product_ids)
     AND s.session_date IS NOT NULL
     AND public.is_held_seat(s.ended_at)
     AND NOT public.holds_booking_up(s.product_id, s.session_date, s.ended_at);
$$;


--
-- Name: FUNCTION trial_dates_already_run(p_product_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.trial_dates_already_run(p_product_ids uuid[]) IS 'Internal: the dates, ascending and each once, of the dated seats on the products named that hold their place (is_held_seat) while their session has ended (holds_booking_up asks the plan): bookings no cancellation can free, which hold their day until midnight. Read by each writer that can move or remove a session before it changes anything, while the plan still holds those sessions, and handed to refuse_trial_bookings_off_plan, which names those dates apart. VOLATILE because it reads the clock. Granted to nobody.';


--
-- Name: FUNCTION trial_dates_already_run(p_product_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trial_dates_already_run(p_product_ids uuid[]) FROM PUBLIC;


