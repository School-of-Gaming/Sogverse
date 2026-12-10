--
-- Name: upcoming_seat_id(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) RETURNS uuid
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT s.id
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.participant_id = p_participant_id
     AND public.is_held_seat(s.ended_at)
         -- A dated seat holds its day, but only a session still to end holds a
         -- booking up: a gamer marked absent at the end of today's session
         -- books again at once.
     AND (
           s.session_date IS NULL
        OR EXISTS (
             SELECT 1
               FROM public.planned_session_dates(s.product_id, s.session_date, s.session_date) pl
              WHERE pl.ends_at > clock_timestamp()
           )
         )
   ORDER BY s.started_at
   LIMIT 1;
$$;


--
-- Name: FUNCTION upcoming_seat_id(p_product_id uuid, p_participant_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) IS 'Internal: the participant''s seat on the product that holds a booking up — one that holds its place (is_held_seat), and on a product selling seats by session one whose date''s session has not ended by the clock — or NULL. The question the already-enrolled gates ask: create_booking''s, confirm_booking''s duplicate check and bookable_dated_seat''s one upcoming booking. A dated seat holds its place until its day ends, but its session ending frees the gamer to book again. Asked of the clock, as is_held_seat is, because the writers asking it hold the product lock and their now() predates it. Granted to nobody: the SECURITY DEFINER seat writers call it.';


--
-- Name: FUNCTION upcoming_seat_id(p_product_id uuid, p_participant_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;


