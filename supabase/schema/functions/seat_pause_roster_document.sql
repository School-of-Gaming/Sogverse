--
-- Name: seat_pause_roster_document(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_pause_roster_document(p_seat_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object(
           'paused',                paused.now,
           'first_session_back_at', CASE WHEN paused.now
                                         THEN public.seat_first_session_back_at(p_seat_id)
                                    END
         )
    FROM (SELECT public.is_seat_paused(p_seat_id) AS now) AS paused;
$$;


--
-- Name: FUNCTION seat_pause_roster_document(p_seat_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) IS 'A seat''s pause as a roster shows it, merged into each member of the staff documents: {paused, first_session_back_at} — paused is whether the seat is paused now (is_seat_paused), and first_session_back_at the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused now or when there is none to name. Nothing about billing: an overdue pause is the admin documents'' own key. Granted to service_role; the SECURITY DEFINER readers call it.';


--
-- Name: FUNCTION seat_pause_roster_document(p_seat_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pause_roster_document(p_seat_id uuid) TO service_role;


