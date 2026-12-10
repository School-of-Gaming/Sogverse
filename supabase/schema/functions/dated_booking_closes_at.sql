--
-- Name: dated_booking_closes_at(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  -- The session a date names is the plan's first on it, as
  -- planned_session_period reads it. A seat holds the date's product-local
  -- day and no more, so a session running past midnight stops taking
  -- bookings when the day ends: a seat written later would start after the
  -- day it is for.
  SELECT LEAST(
           pl.ends_at,
           (p_session_date + 1)::timestamp AT TIME ZONE p.timezone
         )
    FROM public.products p
   CROSS JOIN LATERAL public.planned_session_dates(p.id, p_session_date, p_session_date) pl
   WHERE p.id = p_product_id
   ORDER BY pl.starts_at
   LIMIT 1;
$$;


--
-- Name: FUNCTION dated_booking_closes_at(p_product_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) IS 'The instant booking a date of a product selling seats by session closes: the earlier of the end of the session the plan holds on the date (its first, as planned_session_period reads it) and the end of the date''s product-local day, which is all a dated seat holds (dated_seat_period) — so a session under way can be booked, and one running past midnight stops being bookable at midnight. NULL when the plan holds no session on the date. The one statement of the rule: bookable_dated_seat refuses a date once it has passed by the clock, with the same "has already ended" refusal as a session over, and get_session_seat_counts, waitlist_entry_is_open, seat_offer_deadline and booking_closes_at all read it. SECURITY INVOKER over products and planned_session_dates, catalogue facts every caller, anon included, reads alike, so it answers every caller identically.';


--
-- Name: FUNCTION dated_booking_closes_at(p_product_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) TO anon;
GRANT ALL ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.dated_booking_closes_at(p_product_id uuid, p_session_date date) TO service_role;


