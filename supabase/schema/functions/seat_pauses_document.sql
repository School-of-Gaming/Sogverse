--
-- Name: seat_pauses_document(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_pauses_document(p_seat_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'started_at', p.started_at,
               -- JSON has no infinity: no end in sight travels as null.
               'until',      NULLIF(
                               public.seat_pause_effective_end(p.resumes_at, p.ended_at),
                               'infinity'::timestamptz
                             )
             )
             ORDER BY p.started_at
           ),
           '[]'::jsonb
         )
    FROM public.seat_pauses p
   WHERE p.seat_id = p_seat_id;
$$;


--
-- Name: FUNCTION seat_pauses_document(p_seat_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_pauses_document(p_seat_id uuid) IS 'Every pause of the seat as a session document hands it to the client, [{started_at, until}] ordered by started_at, ended ones and ones scheduled ahead included, for the register rule''s pause half (seat_paused_throughout): until is the pause''s effective end by the database''s clock (seat_pause_effective_end), null when no end is in sight, so the client places a register without deciding a pause''s end on its own clock. [] for a seat with none. Merged into group_placements_document''s placements and the trainee roster. Granted to service_role; the SECURITY DEFINER readers call it.';


--
-- Name: FUNCTION seat_pauses_document(p_seat_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_pauses_document(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pauses_document(p_seat_id uuid) TO service_role;


