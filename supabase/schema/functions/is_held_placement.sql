--
-- Name: is_held_placement(timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT p_ended_at IS NULL OR p_ended_at > clock_timestamp();
$$;


--
-- Name: FUNCTION is_held_placement(p_ended_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) IS 'Whether a placement whose period ends at p_ended_at holds its seat''s place in its group: it has not ended by the clock at the moment of asking — it is open, or ends at an instant still to come — whether it has started or is still to start. The question every reader meaning "in the group now" asks (group_members_now, unplaced_seats_now, get_my_planned_sessions) and the one the regroup writer finds the seat''s current placement by: a dated seat''s placement is written with its seat for the booked date''s product-local day — from the day''s start, or from the moment of writing when that is on the day itself, to the day''s end — and holds its place from the booking until it ends. A placement lies within its seat, so the seat of a held placement holds its place too (is_held_seat). Asked of the clock for the reason is_held_seat is: a writer under the product lock stamps ends with its own now(), which predates the lock. VOLATILE because it reads the clock.';


--
-- Name: FUNCTION is_held_placement(p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) TO service_role;


