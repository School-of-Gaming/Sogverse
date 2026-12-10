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
     AND public.holds_booking_up(s.product_id, s.session_date, s.ended_at)
   ORDER BY s.started_at
   LIMIT 1;
$$;


--
-- Name: FUNCTION upcoming_seat_id(p_product_id uuid, p_participant_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) IS 'Internal: the participant''s seat on the product that holds a booking up — one that holds its place (is_held_seat), and on a product selling seats by session one whose date''s session has not ended by the clock — or NULL. The question the already-enrolled gates ask (holds_booking_up): create_booking''s, confirm_booking''s duplicate check, bookable_dated_seat''s one upcoming booking, join_waitlist''s, and validate_waitlist_entry_has_no_seat''s, so a seat and a place in line follow one rule. A dated seat holds its place until its day ends, but its session ending frees the gamer to book again or to wait for another date. Asked of the clock, as is_held_seat is, because the writers asking it hold the product lock and their now() predates it. Granted to service_role alone, for the trigger that asks it as whoever writes an entry; the SECURITY DEFINER seat writers call it as its owner.';


--
-- Name: FUNCTION upcoming_seat_id(p_product_id uuid, p_participant_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.upcoming_seat_id(p_product_id uuid, p_participant_id uuid) TO service_role;


