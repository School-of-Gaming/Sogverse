--
-- Name: validate_waitlist_entry_date(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_waitlist_entry_date() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.session_date IS DISTINCT FROM OLD.session_date THEN
      RAISE EXCEPTION 'a waitlist entry''s date does not move (entry %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- A product that does not exist is the foreign key's to refuse.
  SELECT p.product_type INTO v_product_type
    FROM public.products p
   WHERE p.id = NEW.product_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF public.sells_seats_by_session(v_product_type) <> (NEW.session_date IS NOT NULL) THEN
    RAISE EXCEPTION 'a waitlist entry on product % waits for a date exactly when the product sells seats by session', NEW.product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.session_date IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.planned_session_dates(NEW.product_id, NEW.session_date, NEW.session_date)
  ) THEN
    RAISE EXCEPTION 'product % has no session planned on %', NEW.product_id, NEW.session_date
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_waitlist_entry_date(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_waitlist_entry_date() IS 'Trigger on waitlist_entries, before an insert or a write of session_date: an entry waits for a date exactly when its product sells seats by session (sells_seats_by_session), and the plan (planned_session_dates) holds a session on that date when the entry is written. An entry''s date never moves. Refused with check_violation. The seat twin is validate_dated_seat. Granted to nobody.';


--
-- Name: FUNCTION validate_waitlist_entry_date(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_waitlist_entry_date() FROM PUBLIC;


