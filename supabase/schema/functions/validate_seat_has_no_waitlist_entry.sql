--
-- Name: validate_seat_has_no_waitlist_entry(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_seat_has_no_waitlist_entry() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- A seat that holds no booking up — ended, or dated and its session over —
  -- takes nobody's place in the line.
  IF NOT public.holds_booking_up(NEW.product_id, NEW.session_date, NEW.ended_at) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF EXISTS (
    SELECT 1
      FROM public.waitlist_entries w
     WHERE w.product_id = NEW.product_id
       AND w.participant_id = NEW.participant_id
  ) THEN
    RAISE EXCEPTION 'participant % is on the waitlist of product %: the entry leaves the line before a seat starts',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_seat_has_no_waitlist_entry(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_seat_has_no_waitlist_entry() IS 'Trigger on seats: no seat that holds a booking up (holds_booking_up) starts while the participant has a waitlist entry on the product, so a promotion or an accepted offer deletes the entry first. Refused with unique_violation. Twin of validate_waitlist_entry_has_no_seat, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';


--
-- Name: FUNCTION validate_seat_has_no_waitlist_entry(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_seat_has_no_waitlist_entry() FROM PUBLIC;


