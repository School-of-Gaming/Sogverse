--
-- Name: klaviyo_holiday_break_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_holiday_break_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_calendar_ids uuid[] := '{}';
  v_product_id   uuid;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_calendar_ids := v_calendar_ids || OLD.calendar_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_calendar_ids := v_calendar_ids || NEW.calendar_id;
  END IF;

  FOR v_product_id IN
    SELECT DISTINCT phc.product_id
      FROM public.product_holiday_calendars phc
     WHERE phc.calendar_id = ANY (v_calendar_ids)
  LOOP
    PERFORM public.enqueue_klaviyo_parents_of_product(v_product_id);
  END LOOP;
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION klaviyo_holiday_break_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_holiday_break_changed() IS 'Trigger on holiday_breaks, after an insert, a delete, or a change of its calendar or dates: files in the Klaviyo profile outbox every parent paying for a seat, live or ended, or holding a waitlist entry, on a club following the break''s calendar — both calendars, for a break moved from one to another — because a break changes the club''s plan, which a seat record''s first session is read from. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_holiday_break_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_holiday_break_changed() FROM PUBLIC;


