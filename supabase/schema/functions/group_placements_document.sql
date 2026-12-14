--
-- Name: group_placements_document(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_placements_document(p_group_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'participant_id', s.participant_id,
               'first_name',     pr.first_name,
               'started_at',     pl.started_at,
               'ended_at',       pl.ended_at,
               'pauses',         COALESCE((
                                   SELECT jsonb_agg(
                                            jsonb_build_object(
                                              'started_at', p.started_at,
                                              -- JSON has no infinity: no end
                                              -- in sight travels as null.
                                              'until',      NULLIF(
                                                              public.seat_pause_effective_end(p.resumes_at, p.ended_at),
                                                              'infinity'::timestamptz
                                                            )
                                            )
                                            ORDER BY p.started_at
                                          )
                                     FROM public.seat_pauses p
                                    WHERE p.seat_id = pl.seat_id
                                 ), '[]'::jsonb)
             )
             ORDER BY pl.started_at, pl.id
           ),
           '[]'::jsonb
         )
    FROM public.seat_placements pl
    JOIN public.seats s     ON s.id  = pl.seat_id
    JOIN public.profiles pr ON pr.id = s.participant_id
   WHERE pl.group_id = p_group_id;
$$;


--
-- Name: FUNCTION group_placements_document(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_placements_document(p_group_id uuid) IS 'Internal: every placement period a group has had, ended ones included, as [{participant_id, first_name, started_at, ended_at, pauses}] ordered by started_at — the history a session document places each session''s register from, by the rule group_placements_during states. pauses is every pause of the placement''s seat, [{started_at, until}] ordered by started_at, ended ones and ones scheduled ahead included, for the rule''s pause half (seat_paused_throughout): until is the pause''s effective end by the database''s clock (seat_pause_effective_end), null when no end is in sight, so the client places a register without deciding a pause''s end on its own clock. One element per placement, so a member placed in the group twice appears twice, each with their seat''s pauses. The one shape get_gedu_group_feed and get_admin_product_sessions carry, since one session card renders both. Not granted to `authenticated`.';


--
-- Name: FUNCTION group_placements_document(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_placements_document(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_placements_document(p_group_id uuid) TO service_role;


