--
-- Name: trial_bookings_off_plan(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trial_bookings_off_plan(p_product_id uuid) RETURNS integer
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT count(*)::integer
    FROM public.seats s
    JOIN public.products p ON p.id = s.product_id
         -- The session's key: its product-local date, the day it starts on.
   CROSS JOIN LATERAL (
         SELECT (s.started_at AT TIME ZONE p.timezone)::date AS session_date
         ) AS d
   WHERE s.product_id = p_product_id
     AND p.product_type = 'trial'
     AND public.is_held_seat(s.ended_at)
     AND NOT (
           -- The plan still holds a session with exactly the seat's period.
           EXISTS (
             SELECT 1
               FROM public.planned_session_dates(p.id, d.session_date, d.session_date) pl
              WHERE pl.starts_at = s.started_at
                AND pl.ends_at = s.ended_at
           )
           -- Not every group cancelled it, as a booking in the inbox reads it.
       AND NOT public.product_session_is_cancelled(p.id, d.session_date)
           -- And the group the seat is placed in did not cancel it.
       AND NOT EXISTS (
             SELECT 1
               FROM public.seat_placements sp
              WHERE sp.seat_id = s.id
                AND public.is_held_placement(sp.ended_at)
                AND public.group_session_is_cancelled(sp.group_id, d.session_date)
           )
         );
$$;


--
-- Name: FUNCTION trial_bookings_off_plan(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.trial_bookings_off_plan(p_product_id uuid) IS 'Internal: how many seats on a trial hold their place (is_held_seat — booked and still to come, or under way) while their session is no longer a planned, running session with exactly the seat''s start and end: the plan (planned_session_dates, which leaves out holidays) holds no session on the seat''s product-local date with that period, every group cancelled it, or the group the seat is placed in cancelled it. Zero for any product but a trial, whose seats carry no session. Read by refuse_trial_bookings_off_plan at the end of each writer that can move or remove a session. VOLATILE because is_held_seat reads the clock. Granted to nobody.';


--
-- Name: FUNCTION trial_bookings_off_plan(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trial_bookings_off_plan(p_product_id uuid) FROM PUBLIC;


