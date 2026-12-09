--
-- Name: is_held_seat(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT p_ended_at IS NULL OR p_ended_at > now();
$$;


--
-- Name: FUNCTION is_held_seat(p_ended_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) IS 'Whether a seat whose period ends at p_ended_at holds its place on the product: it has not ended — it is open, or ends at an instant still to come — whether it has started or is still to start. The question capacity and the seat writers'' gates ask: the seat cap (count_held_seats, product_seat_counts), whether a participant already holds a seat, and the exclusion between a seat and a waitlist entry. Not is_live_seat, because a writer asks under the product lock and now() is its transaction''s start, which predates the lock: a seat another writer started while this one queued began after now() and is not yet live to it, yet it holds its place. Readers asking who is in the club now — rosters, access — ask is_live_seat. The two agree on every seat while no writer dates a start in the future.';


--
-- Name: FUNCTION is_held_seat(p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) TO service_role;
GRANT ALL ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) TO authenticated;


