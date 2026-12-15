--
-- Name: validate_waitlist_entry_has_no_seat(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_waitlist_entry_has_no_seat() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF public.upcoming_seat_id(NEW.product_id, NEW.participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'participant % holds a seat on product % that has not ended, so cannot wait for one',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_waitlist_entry_has_no_seat(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_waitlist_entry_has_no_seat() IS 'Trigger on waitlist_entries: no entry for a participant who holds a seat on the product that holds a booking up (upcoming_seat_id) — one started while this write waited, or ended at an instant still to come, included; on a product selling seats by session, a dated seat whose session has not ended. The rule create_booking and join_waitlist ask, so the gate and the table agree. Refused with unique_violation. Twin of validate_seat_has_no_waitlist_entry, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';


--
-- Name: FUNCTION validate_waitlist_entry_has_no_seat(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_waitlist_entry_has_no_seat() FROM PUBLIC;


