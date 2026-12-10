--
-- Name: trial_bookings_off_plan(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trial_bookings_off_plan(p_product_id uuid) RETURNS date[]
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT COALESCE(array_agg(DISTINCT s.session_date ORDER BY s.session_date), '{}'::date[])
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.session_date IS NOT NULL
     AND public.is_held_seat(s.ended_at)
     AND NOT (
           -- The plan still holds a session on the date, at whatever time.
           EXISTS (
             SELECT 1
               FROM public.planned_session_dates(s.product_id, s.session_date, s.session_date)
           )
           -- Not every group cancelled it, as a booking in the inbox reads it.
       AND NOT public.product_session_is_cancelled(s.product_id, s.session_date)
           -- And the group the seat is placed in did not cancel it.
       AND NOT EXISTS (
             SELECT 1
               FROM public.seat_placements sp
              WHERE sp.seat_id = s.id
                AND public.is_held_placement(sp.ended_at)
                AND public.group_session_is_cancelled(sp.group_id, s.session_date)
           )
         );
$$;


--
-- Name: FUNCTION trial_bookings_off_plan(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.trial_bookings_off_plan(p_product_id uuid) IS 'Internal: the dates, ascending and each once, of the dated seats on a product (seats.session_date) that hold their place (is_held_seat) while their date is no longer a planned, running session: the plan (planned_session_dates, which leaves out holidays) holds no session on it, every group cancelled it, or the group the seat is placed in cancelled it. A session moved to another time of the same day keeps its date, so its bookings are not off the plan. Empty for any product whose seats carry no date. Read by refuse_trial_bookings_off_plan at the end of each writer that can move or remove a session. VOLATILE because is_held_seat reads the clock. Granted to nobody.';


--
-- Name: FUNCTION trial_bookings_off_plan(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trial_bookings_off_plan(p_product_id uuid) FROM PUBLIC;


