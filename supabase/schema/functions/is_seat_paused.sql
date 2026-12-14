--
-- Name: is_seat_paused(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_seat_paused(p_seat_id uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = p_seat_id
       AND p.started_at <= now()
       AND p.ended_at IS NULL
  );
$$;


--
-- Name: FUNCTION is_seat_paused(p_seat_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_seat_paused(p_seat_id uuid) IS 'Whether the seat''s participant is paused now: a pause of the seat has started by now() and has not ended. A planned resume that has passed does not end it — only Stripe reporting the subscription resumed does — and a pause scheduled ahead does not count until it starts. The one question of "paused now", asked by session_room_placements, so a paused participant is out of a session''s room, its zones and its chat from the instant the pause starts until the instant it ends. An end is never ahead of the clock, so not ended is ended_at IS NULL. Granted to service_role; the SECURITY DEFINER readers call it, the seat''s computed field pause_state among them.';


--
-- Name: FUNCTION is_seat_paused(p_seat_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_seat_paused(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_seat_paused(p_seat_id uuid) TO service_role;


