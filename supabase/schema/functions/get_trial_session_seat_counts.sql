--
-- Name: get_trial_session_seat_counts(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         public.count_held_seats(p.id, pl.starts_at, pl.ends_at),
         public.product_session_is_cancelled(p.id, pl.session_date)
    FROM public.products p
   CROSS JOIN LATERAL public.planned_session_dates(
           p.id,
           (now() AT TIME ZONE p.timezone)::date,
           ((now() + public.trial_booking_horizon()) AT TIME ZONE p.timezone)::date
         ) AS pl
   WHERE p.id = p_product_id
     AND p.product_type = 'trial'
     AND pl.starts_at > now()
     AND pl.starts_at <= now() + public.trial_booking_horizon()
   ORDER BY pl.starts_at;
$$;


--
-- Name: FUNCTION get_trial_session_seat_counts(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) IS 'A trial''s sessions a family may book now: every planned session (planned_session_dates) starting after now and no later than trial_booking_horizon() from now — the window create_booking admits — each with held_count, the seats booked on it (count_held_seats over the session''s period, which is what its seat cap is measured against), and cancelled, whether every group has it off (product_session_is_cancelled), which create_booking refuses. No rows for a product that is not a trial. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included. A live view subscribes to product_seat_changes and reads this again.';


--
-- Name: FUNCTION get_trial_session_seat_counts(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) TO anon;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) TO service_role;


