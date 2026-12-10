--
-- Name: trial_booking_horizon(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trial_booking_horizon() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT interval '4 weeks';
$$;


--
-- Name: FUNCTION trial_booking_horizon(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.trial_booking_horizon() IS 'How far ahead of now a family may book a date of a product selling seats by session: create_booking refuses a session starting later (bookable_dated_seat), and get_session_seat_counts lists the dates up to it unless the admin asks for later weeks. The one statement of the horizon — the family booking UI reads it from here too, which is why anon and authenticated may call it. An admin enrolling a gamer on a trial has no horizon.';


--
-- Name: FUNCTION trial_booking_horizon(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.trial_booking_horizon() FROM PUBLIC;
GRANT ALL ON FUNCTION public.trial_booking_horizon() TO anon;
GRANT ALL ON FUNCTION public.trial_booking_horizon() TO authenticated;
GRANT ALL ON FUNCTION public.trial_booking_horizon() TO service_role;


