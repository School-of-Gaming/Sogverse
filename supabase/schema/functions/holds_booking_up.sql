--
-- Name: holds_booking_up(uuid, date, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT public.is_held_seat(p_ended_at)
         -- A dated seat holds its day, but only a session still to end holds a
         -- booking up: a gamer marked absent at the end of today's session
         -- books again at once.
     AND (
           p_session_date IS NULL
        OR EXISTS (
             SELECT 1
               FROM public.planned_session_dates(p_product_id, p_session_date, p_session_date) pl
              WHERE pl.ends_at > clock_timestamp()
           )
         );
$$;


--
-- Name: FUNCTION holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) IS 'Internal: whether a seat on a product — dated p_session_date (NULL on a product that does not sell seats by session), ending at p_ended_at — holds a booking up: it holds its place (is_held_seat), and when dated, its date''s session has not ended by the clock. A dated seat holds its day to the end, but once its session is over it stops holding the gamer back from their next date or their next place in line. The one statement of the rule: upcoming_seat_id finds a participant''s seat by it, and validate_seat_has_no_waitlist_entry asks it of the seat being written. VOLATILE because it reads the clock. Granted to service_role alone, for the triggers that ask it as whoever writes; the SECURITY DEFINER writers call it as its owner.';


--
-- Name: FUNCTION holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.holds_booking_up(p_product_id uuid, p_session_date date, p_ended_at timestamp with time zone) TO service_role;


