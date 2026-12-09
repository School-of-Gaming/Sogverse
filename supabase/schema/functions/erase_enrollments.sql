--
-- Name: erase_enrollments(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM set_config('sogverse.erasure', 'on', true);
  DELETE FROM public.enrollments WHERE id = ANY (p_enrollment_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('sogverse.erasure', 'off', true);
  RETURN v_count;
END;
$$;


--
-- Name: FUNCTION erase_enrollments(p_enrollment_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) IS 'Deletes the named enrollments and returns how many went; their seats cascade with them past guard_seat_delete, and with the seats their placements, family_subscriptions and leaving_feedback rows (a payment keeps its row, its seat_id set NULL). This is erasure, not an ending: a seat leaving a club goes through end_seat and is kept. A waitlist entry holds no seat and is deleted directly. For the GDPR erasure procedure and for test teardown. The erasure setting is switched on only around its own DELETE. service_role only.';


--
-- Name: FUNCTION erase_enrollments(p_enrollment_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) TO service_role;


