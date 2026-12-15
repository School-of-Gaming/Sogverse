--
-- Name: session_room_placements(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.seat_id, m.participant_id
    FROM public.group_placements_during(p_group_id, p_opens_at, p_closes_at) m
   WHERE EXISTS (
           SELECT 1
             FROM public.seat_placements sp
             JOIN public.seats s ON s.id = sp.seat_id
            WHERE sp.seat_id = m.seat_id
              AND sp.group_id = p_group_id
              AND sp.started_at < p_closes_at
              AND (
                    -- Still placed now, or placed for a moment still to come.
                    sp.ended_at IS NULL
                 OR GREATEST(p_opens_at, now()) < sp.ended_at
                    -- A dated seat whose day ran its course: the placement
                    -- ended with it at the day's end, which a session late
                    -- in the evening, or one running past midnight, reaches
                    -- before its window closes. It keeps the window's tail.
                 OR (sp.end_cause = 'seat_ended'
                     AND s.end_cause = 'session_over'
                     AND p_opens_at < sp.ended_at)
                  )
         )
     -- Paused now: out from the instant the pause starts until it ends.
     AND NOT public.is_seat_paused(m.seat_id);
$$;


--
-- Name: FUNCTION session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) IS 'Internal: the seats a session''s room admits now, each with its participant — the one rule for a seat-holder in a session''s voice room, its zones and its chat. A seat on the register of the window [p_opens_at, p_closes_at), five minutes either side of the session (group_placements_during), with a placement in the group that started before the window closes and has not ended by now() — or, on a dated seat whose day ran its course (seat end cause session_over, placement ended with its seat at the day''s end), that ended inside the window, as a session late in the evening or past midnight reaches — and that is not paused now (is_seat_paused). So a gamer booked for a date is in from the lead-in to the window''s close, while a placement someone ended — an admin removal, a regroup, any end an actor made — admits nobody from its end on, mid-session or after; a paused participant is out from the instant the pause starts, and in again from the instant it ends, the window''s register still holding a pause that ends before the window closes. Asked by is_placed_in_session_window for the caller, by chat_channel_roster_ids for a channel''s roster, and by the voice token route on the joiner''s behalf. Not granted to `authenticated`.';


--
-- Name: FUNCTION session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) TO service_role;


