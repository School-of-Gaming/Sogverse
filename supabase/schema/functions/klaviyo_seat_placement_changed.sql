--
-- Name: klaviyo_seat_placement_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_seat_placement_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_seat_id := OLD.seat_id;
  ELSE
    v_seat_id := NEW.seat_id;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY(
    SELECT s.customer_id FROM public.seats s WHERE s.id = v_seat_id
  ));
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION klaviyo_seat_placement_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_seat_placement_changed() IS 'Trigger on seat_placements, after an insert, a delete, or a change of its group or bounds: files the parent paying for the placement''s seat in the Klaviyo profile outbox, because a seat record says whether the seat is placed now and its first session skips a session cancelled for the group the placement held during it. A placement deleted with its seat files nobody here; the seat''s delete files the parent. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_seat_placement_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_seat_placement_changed() FROM PUBLIC;


