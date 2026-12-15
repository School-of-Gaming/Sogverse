--
-- Name: validate_seat_end_after_pauses(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_seat_end_after_pauses() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.ended_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- The lock validate_pause_periods takes, so a pause written beside this end
  -- waits for it and then sees the seat ended.
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_pauses:' || NEW.id::text, 0));
  IF EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = NEW.id
       AND (p.ended_at IS NULL OR p.ended_at > NEW.ended_at)
  ) THEN
    RAISE EXCEPTION 'seat % has a pause not ended or ending past %: end or delete the pause first',
      NEW.id, NEW.ended_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_seat_end_after_pauses(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_seat_end_after_pauses() IS 'Trigger on seats: a seat may not end while a pause of it has not ended or ends after the seat does (check_violation), so a writer ending a seat ends its started pause first, at the same instant, and deletes one not yet started (end_seat). Takes the per-seat advisory lock validate_pause_periods takes. Granted to nobody.';


--
-- Name: FUNCTION validate_seat_end_after_pauses(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_seat_end_after_pauses() FROM PUBLIC;


