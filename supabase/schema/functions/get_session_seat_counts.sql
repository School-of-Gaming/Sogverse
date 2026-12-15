--
-- Name: get_session_seat_counts(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer DEFAULT 0) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, waitlist_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         (SELECT public.count_held_seats(p.id, d.starts_at, d.ends_at)
            FROM public.dated_seat_period(p.id, pl.session_date) d),
         -- The date's line: every entry waiting for it, which is open while its
         -- session has not ended, as every session listed here has not.
         (SELECT count(*)::integer
            FROM public.waitlist_entries w
           WHERE w.product_id = p.id
             AND w.session_date = pl.session_date
             AND public.waitlist_entry_is_open(w.product_id, w.session_date)),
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
     AND public.sells_seats_by_session(p.product_type)
         -- A session under way can still be booked: booking a date closes when
         -- its session ends, or at the end of its day when it runs past
         -- midnight (dated_booking_closes_at).
     AND public.dated_booking_closes_at(p.id, pl.session_date) > now()
     AND pl.starts_at <= span.ends_at
   ORDER BY pl.starts_at;
$$;


--
-- Name: FUNCTION get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) IS 'The dates a product selling seats by session (sells_seats_by_session) can be booked for now: every planned session (planned_session_dates) from the product-local today whose booking has not closed (dated_booking_closes_at) — one under way included, since booking a date closes when its session ends, or at the end of its product-local day when the session runs past midnight — and starts no later than trial_booking_horizon() from now, the window create_booking admits; or, for the admin enrolling a gamer, who has no horizon, p_weeks_past_horizon weeks later than that (0, the default, is the family''s window). Each comes with its date, its instants, held_count — the seats held on the date (count_held_seats over its product-local day, dated_seat_period), which is what its seat cap is measured against — waitlist_count, the open entries waiting for the date (waitlist_entry_is_open), and cancelled, whether every group has it off (product_session_is_cancelled), which booking refuses. The date is the product''s own key: a viewer in another zone books it as listed. No rows for any other product. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included, and the span is the plan''s own, clamped where planned_session_dates clamps it. A live view subscribes to product_seat_changes and reads this again.';


--
-- Name: FUNCTION get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO anon;
GRANT ALL ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT ALL ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;


