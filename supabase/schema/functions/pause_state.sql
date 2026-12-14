--
-- Name: pause_state(public.seats); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.pause_state(public.seats) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  -- An admin's question alone: anybody else is answered NULL, "not yours to
  -- ask", never an object that would read as not paused.
  SELECT CASE WHEN public.is_admin() THEN
           jsonb_build_object(
             'paused',                paused.now,
             'overdue',               public.is_seat_pause_overdue(($1).id),
             'first_session_back_at', CASE WHEN paused.now
                                           THEN public.seat_first_session_back_at(($1).id)
                                      END
           )
         END
    FROM (SELECT public.is_seat_paused(($1).id) AS now) AS paused;
$_$;


--
-- Name: FUNCTION pause_state(public.seats); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.pause_state(public.seats) IS 'This seat''s pause as an admin is shown it, as a computed field beside is_live and is_held: a reader selects pause_state beside the seat''s columns, so every part of the answer comes from the database''s clock rather than the reader''s. For an admin {paused, overdue, first_session_back_at}: paused is whether the seat is paused now (is_seat_paused); overdue whether it is still paused past its planned resume and grace, the resumption payment having failed (is_seat_pause_overdue); first_session_back_at, while paused, the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused or when there is none to name. SECURITY DEFINER because seat_pauses is an admin''s read alone, and keyed to is_admin(): every other caller is answered NULL — not theirs to ask — so a non-admin read can never mistake it for not paused. A family learns of a pause through its own functions.';


--
-- Name: FUNCTION pause_state(public.seats); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.pause_state(public.seats) FROM PUBLIC;
GRANT ALL ON FUNCTION public.pause_state(public.seats) TO authenticated;
GRANT ALL ON FUNCTION public.pause_state(public.seats) TO service_role;


