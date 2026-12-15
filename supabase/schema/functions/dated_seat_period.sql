--
-- Name: dated_seat_period(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) RETURNS record
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT p_session_date::timestamp AT TIME ZONE p.timezone,
         (p_session_date + 1)::timestamp AT TIME ZONE p.timezone
    FROM public.products p
   WHERE p.id = p_product_id;
$$;


--
-- Name: FUNCTION dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the product-local day a date names, as instants: from its midnight in the product''s zone to the next. A dated seat ends at the day''s end and starts at its start, or at the moment it was written when that is on the day itself; capacity on a date is the held seats overlapping its day (count_held_seats). Granted to service_role alone: the SECURITY DEFINER seat writers and readers call it.';


--
-- Name: FUNCTION dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) TO service_role;


