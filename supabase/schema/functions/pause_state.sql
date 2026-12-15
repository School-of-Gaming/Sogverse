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
             'paused',                public.is_seat_paused(($1).id),
             'overdue',               public.is_seat_pause_overdue(($1).id),
             -- The seat's pause not ended, under way or scheduled ahead: a
             -- seat has at most one.
             'starts_at',             (SELECT p.started_at
                                         FROM public.seat_pauses p
                                        WHERE p.seat_id = ($1).id
                                          AND p.ended_at IS NULL),
             -- NULL when the seat has no pause not ended.
             'first_session_back_at', public.seat_first_session_back_at(($1).id)
           )
         END;
$_$;


--
-- Name: FUNCTION pause_state(public.seats); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.pause_state(public.seats) IS 'This seat''s pause as an admin is shown it, as a computed field beside is_live and is_held: a reader selects pause_state beside the seat''s columns, so every part of the answer comes from the database''s clock rather than the reader''s. For an admin {paused, overdue, starts_at, first_session_back_at}: paused is whether the seat is paused now (is_seat_paused); overdue whether it is still paused past its planned resume and grace, the resumption payment having failed (is_seat_pause_overdue); starts_at the start of the seat''s pause not ended, under way or scheduled ahead (then paused is false), NULL when the seat has none; first_session_back_at, for that pause, the start of the first session the participant can join again (seat_first_session_back_at), NULL when the seat has no pause not ended or when there is none to name (overdue, or no planned resume). SECURITY DEFINER because seat_pauses is an admin''s read alone, and keyed to is_admin(): every other caller is answered NULL — not theirs to ask — so a non-admin read can never mistake it for not paused. A family learns of a pause through its own functions.';


--
-- Name: FUNCTION pause_state(public.seats); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.pause_state(public.seats) FROM PUBLIC;
GRANT ALL ON FUNCTION public.pause_state(public.seats) TO authenticated;
GRANT ALL ON FUNCTION public.pause_state(public.seats) TO service_role;


