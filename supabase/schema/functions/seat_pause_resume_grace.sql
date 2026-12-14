--
-- Name: seat_pause_resume_grace(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_pause_resume_grace() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT interval '2 hours';
$$;


--
-- Name: FUNCTION seat_pause_resume_grace(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_pause_resume_grace() IS 'How long after a pause''s planned resume an open pause is still read as resuming on time: two hours. A resume on time is known only once Stripe has charged the resumption invoice and the webhook has processed the update, which lags the planned instant, so without it every on-time resume would read for a moment as a failed payment — the family warned, the child off every register ahead, no first session back. Until the planned resume plus this has passed, seat_pause_effective_end still ends the pause at its planned resume and is_seat_pause_overdue is false; paused now (is_seat_paused) does not ask it, so the room stays closed until the pause actually ends. The one statement of the grace. Granted to service_role; the readers call it.';


--
-- Name: FUNCTION seat_pause_resume_grace(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_pause_resume_grace() FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pause_resume_grace() TO service_role;


