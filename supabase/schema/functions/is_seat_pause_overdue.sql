--
-- Name: is_seat_pause_overdue(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT public.is_seat_paused(p_seat_id)
     AND EXISTS (
           SELECT 1
             FROM public.seat_pauses p
            WHERE p.seat_id = p_seat_id
              AND p.ended_at IS NULL
              AND p.resumes_at + public.seat_pause_resume_grace() <= now()
         );
$$;


--
-- Name: FUNCTION is_seat_pause_overdue(p_seat_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) IS 'Whether the seat is paused now (is_seat_paused) past its planned resume: the pause has started and not ended, and its resumes_at has passed by more than the grace (seat_pause_resume_grace) the webhook''s report of an on-time resume lags by. Stripe keeps a subscription paused until the resumption payment succeeds, so this is a payment problem, derived when read and stored nowhere. Shown to the family and to an admin (pause_state), never to an educator. Granted to service_role; the SECURITY DEFINER readers call it.';


--
-- Name: FUNCTION is_seat_pause_overdue(p_seat_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_seat_pause_overdue(p_seat_id uuid) TO service_role;


