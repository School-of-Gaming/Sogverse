--
-- Name: is_held_seat(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT p_ended_at IS NULL OR p_ended_at > clock_timestamp();
$$;


--
-- Name: FUNCTION is_held_seat(p_ended_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) IS 'Whether a seat whose period ends at p_ended_at holds its place on the product: it has not ended by the clock at the moment of asking (clock_timestamp()) — it is open, or ends at an instant still to come — whether it has started or is still to start. The question capacity and the seat writers'' gates ask: the seat cap and the seat counts read for families (count_held_seats), whether a participant already holds a seat, and the exclusion between a seat and a waitlist entry. A writer asks under the product lock, and its now() is its transaction''s start, which predates the lock, so neither side of the question can be asked of now(). The start is not asked at all: a seat another writer started while this one queued began after this one''s now(), is not yet live to it (is_live_seat), and yet holds its place. The end is asked of the clock: writers stamp an end with their own now(), so a seat another writer ended while this one queued can carry an end later than this one''s now(), and read against now() it would still hold its place — a paid booking confirmed as a duplicate, a rejoin refused, a place counted twice. The clock when asked is past every end a committed writer stamped and every end this transaction stamped itself, so none of those seats holds its place. Readers ask it too when they mean holding a seat, started or still to start — a group''s roster, access to who staffs the product, a gedu''s head count, the parent''s Klaviyo profile — so a trial booked ahead counts from booking; a reader meaning a seat under way this instant asks is_live_seat. VOLATILE because it reads the clock.';


--
-- Name: FUNCTION is_held_seat(p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) TO service_role;
GRANT ALL ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) TO authenticated;


