--
-- Name: validate_dated_seat(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_dated_seat() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
  v_day_starts   timestamptz;
  v_day_ends     timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.session_date IS DISTINCT FROM OLD.session_date THEN
      RAISE EXCEPTION 'a seat''s date does not move (seat %)', OLD.id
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
    RAISE EXCEPTION 'a seat on product % carries a date exactly when the product sells seats by session', NEW.product_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.session_date IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT d.starts_at, d.ends_at INTO v_day_starts, v_day_ends
    FROM public.dated_seat_period(NEW.product_id, NEW.session_date) d;
  IF NEW.started_at < v_day_starts
     OR NEW.started_at >= v_day_ends
     OR NEW.ended_at IS DISTINCT FROM v_day_ends THEN
    RAISE EXCEPTION 'a seat for % on product % runs inside that day and to its end, [%, %)',
      NEW.session_date, NEW.product_id, v_day_starts, v_day_ends
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.planned_session_dates(NEW.product_id, NEW.session_date, NEW.session_date)
  ) THEN
    RAISE EXCEPTION 'product % has no session planned on %', NEW.product_id, NEW.session_date
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_dated_seat(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_dated_seat() IS 'Trigger on seats, before an insert or a write of session_date: a seat carries a date exactly when its product sells seats by session (sells_seats_by_session), and a dated seat is written for one day — it starts inside the date''s product-local day (dated_seat_period), ends at that day''s end, and the plan (planned_session_dates) holds a session on the date. A seat''s date never moves. Refused with check_violation. Later the end may be brought forward like any seat''s (validate_seat_periods), and an edit of the plan that would take a booked date away is refused by refuse_trial_bookings_off_plan. Granted to nobody.';


--
-- Name: FUNCTION validate_dated_seat(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_dated_seat() FROM PUBLIC;


