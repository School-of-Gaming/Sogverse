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

COMMENT ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) IS 'Whether a seat with this period is live now: started at or before now() and not yet ended at now(). The question readers ask — rosters, access, who is in the club now — rather than restating it, and never ended_at IS NULL alone, since a period may start or end at an instant still in the future. now() is the transaction''s start, so a writer holding the product lock does not ask it: seats other writers started or ended while it queued are dated after its now(), so one started there is not yet live to it and one ended there still is. Capacity and the writers'' gates ask is_held_seat, whether a seat holds its place, which reads the clock for the end and does not ask about the start.';


--
-- Name: FUNCTION is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) TO service_role;
GRANT ALL ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) TO authenticated;


