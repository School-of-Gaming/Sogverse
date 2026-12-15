--
-- Name: seat_pause_effective_end(timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  -- Its end once it has one; while it has not, its planned resume until the
  -- grace past it has run out; and with no planned resume, or one whose
  -- grace ran out without the pause ending (the resumption payment failed),
  -- no end in sight.
  SELECT COALESCE(
           p_ended_at,
           CASE WHEN p_resumes_at + public.seat_pause_resume_grace() > now() THEN p_resumes_at END,
           'infinity'::timestamptz
         );
$$;


--
-- Name: FUNCTION seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) IS 'Where a pause, given its resumes_at and ended_at, effectively ends by the database''s clock: ended_at once the pause has ended; while it has not, resumes_at until now() is past it by the grace (seat_pause_resume_grace), which the webhook''s report of an on-time resume lags by; otherwise ''infinity'' — no end in sight, since a pause with no planned resume, or whose planned resume and grace passed without Stripe reporting it resumed, lasts until it ends. The one statement of the rule: seat_paused_throughout and seat_first_session_back_at ask it, and group_placements_document hands it to the client as each pause''s until, so TypeScript never decides it on its own clock. Reads no table. Granted to service_role; the SECURITY DEFINER readers call it.';


--
-- Name: FUNCTION seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) TO service_role;


