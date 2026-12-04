--
-- Name: file_unbound_klaviyo_parents_with_due_events(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.file_unbound_klaviyo_parents_with_due_events() RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT public.file_unbound_klaviyo_parents(ARRAY(
    SELECT DISTINCT e.customer_id
      FROM public.klaviyo_event_outbox e
     WHERE e.next_attempt_at <= now()
       AND (e.leased_until IS NULL OR e.leased_until <= now())));
$$;


--
-- Name: FUNCTION file_unbound_klaviyo_parents_with_due_events(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.file_unbound_klaviyo_parents_with_due_events() IS 'Passes file_unbound_klaviyo_parents every parent with a due, unleased event, and answers how many it filed. claim_klaviyo_event_jobs never claims an unbound parent''s events, so the sync calls it before every claim of events: such a parent binds themselves on the next profile sync and their events follow. Service role only.';


--
-- Name: FUNCTION file_unbound_klaviyo_parents_with_due_events(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.file_unbound_klaviyo_parents_with_due_events() FROM PUBLIC;
GRANT ALL ON FUNCTION public.file_unbound_klaviyo_parents_with_due_events() TO service_role;


