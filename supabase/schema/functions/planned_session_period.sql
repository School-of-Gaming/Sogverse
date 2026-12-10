--
-- Name: planned_session_period(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) RETURNS record
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
BEGIN
  SELECT pl.starts_at, pl.ends_at
    INTO starts_at, ends_at
    FROM public.planned_session_dates(p_product_id, p_session_date, p_session_date) pl
   ORDER BY pl.starts_at
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % has no session planned on %', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;


--
-- Name: FUNCTION planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the start and end instants of the session a product plans on a date (planned_session_dates: the schedule inside the term, less the holiday breaks). A date the plan holds no session on is refused with check_violation. The session a dated seat on that date was booked for: when it starts and ends decides whether it can still be booked, cancelled or removed. Granted to service_role alone: the SECURITY DEFINER seat writers call it, and the delete guard asks it as whoever deletes a seat.';


--
-- Name: FUNCTION planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) TO service_role;


