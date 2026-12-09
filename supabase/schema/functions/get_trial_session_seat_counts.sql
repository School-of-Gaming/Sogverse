--
-- Name: get_trial_session_seat_counts(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer DEFAULT 0) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         public.count_held_seats(p.id, pl.starts_at, pl.ends_at),
         public.product_session_is_cancelled(p.id, pl.session_date)
    FROM public.products p
         -- The list's end: the booking horizon, and the admin's later weeks.
   CROSS JOIN LATERAL (
         SELECT now() + public.trial_booking_horizon()
                      + make_interval(weeks => p_weeks_past_horizon) AS ends_at
         ) AS span
   CROSS JOIN LATERAL public.planned_session_dates(
           p.id,
           (now() AT TIME ZONE p.timezone)::date,
           (span.ends_at AT TIME ZONE p.timezone)::date
         ) AS pl
   WHERE p.id = p_product_id
     AND p.product_type = 'trial'
     AND pl.starts_at > now()
     AND pl.starts_at <= span.ends_at
   ORDER BY pl.starts_at;
$$;


--
-- Name: FUNCTION get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) IS 'A trial''s sessions ahead: every planned session (planned_session_dates) starting after now and no later than trial_booking_horizon() from now — the window create_booking admits — or, for the admin enrolling a gamer, who has no horizon, p_weeks_past_horizon weeks later than that; 0, the default, is the family''s window. Each comes with held_count, the seats booked on it (count_held_seats over the session''s period, which is what its seat cap is measured against), and cancelled, whether every group has it off (product_session_is_cancelled), which create_booking refuses. No rows for a product that is not a trial. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included, and the span is the plan''s own, clamped where planned_session_dates clamps it. A live view subscribes to product_seat_changes and reads this again.';


--
-- Name: FUNCTION get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO anon;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;


