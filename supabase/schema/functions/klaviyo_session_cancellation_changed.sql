--
-- Name: klaviyo_session_cancellation_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_session_cancellation_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_group_id     uuid;
  v_session_date date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_group_id     := OLD.group_id;
    v_session_date := OLD.session_date;
  ELSE
    v_group_id     := NEW.group_id;
    v_session_date := NEW.session_date;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY(
    SELECT s.customer_id
      FROM public.group_placements_during(
             v_group_id,
             public.group_session_starts_at(v_group_id, v_session_date),
             public.group_session_ends_at(v_group_id, v_session_date)
           ) r
      JOIN public.seats s ON s.id = r.seat_id
    UNION
    SELECT w.customer_id
      FROM public.waitlist_entries w
      JOIN public.product_groups g ON g.product_id = w.product_id
     WHERE g.id = v_group_id
       AND w.session_date = v_session_date
  ));
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION klaviyo_session_cancellation_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_session_cancellation_changed() IS 'Trigger on session_cancellations, after an insert or a delete: files in the Klaviyo profile outbox the parent of every seat placed in the group during the cancelled session (group_placements_during over group_session_starts_at and group_session_ends_at), whatever became of the seat since, because a seat record''s first session skips a session cancelled for a group the seat was placed in during it; and the parent of every place waiting in the line for that date on the group''s product, because a cancelled date''s place is no longer open and the profile counts only open places. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_session_cancellation_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_session_cancellation_changed() FROM PUBLIC;


