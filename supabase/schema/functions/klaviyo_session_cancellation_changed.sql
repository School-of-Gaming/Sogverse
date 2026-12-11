--
-- Name: klaviyo_session_cancellation_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_session_cancellation_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_group_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_group_id := OLD.group_id;
  ELSE
    v_group_id := NEW.group_id;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY(
    SELECT m.customer_id FROM public.group_members_now(v_group_id) m
  ));
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION klaviyo_session_cancellation_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_session_cancellation_changed() IS 'Trigger on session_cancellations, after an insert or a delete: files in the Klaviyo profile outbox the parent of every seat placed in the group now (group_members_now), because a seat record''s first session skips a session cancelled for the group the seat is placed in now. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_session_cancellation_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_session_cancellation_changed() FROM PUBLIC;


