--
-- Name: is_live_seat(timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT p_started_at <= now() AND (p_ended_at IS NULL OR now() < p_ended_at);
$$;


--
-- Name: FUNCTION is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) IS 'Whether a seat with this period is held now: started at or before now() and not yet ended. The one definition of "held now" — a reader meaning who is in the club asks this rather than restating it, and never reads ended_at IS NULL alone, since a period may start or end at an instant still in the future. now() is the transaction''s start, so a seat started at clock_timestamp() inside the same transaction is not yet live to it.';


--
-- Name: FUNCTION is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) TO service_role;


