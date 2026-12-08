--
-- Name: validate_seat_end_after_placements(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_seat_end_after_placements() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.ended_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- The lock validate_placement_periods takes, so a placement written beside
  -- this end waits for it and then sees the seat ended.
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_placements:' || NEW.id::text, 0));
  IF EXISTS (
    SELECT 1
      FROM public.seat_placements pl
     WHERE pl.seat_id = NEW.id
       AND (pl.ended_at IS NULL OR pl.ended_at > NEW.ended_at)
  ) THEN
    RAISE EXCEPTION 'seat % has a placement open or running past %: end the placement first',
      NEW.id, NEW.ended_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_seat_end_after_placements(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_seat_end_after_placements() IS 'Trigger on seats: a seat may not end while a placement of it is open or ends after the seat does (check_violation), so a writer ending a seat ends its placement first, at the same instant. Takes the per-seat advisory lock validate_placement_periods takes. Granted to nobody.';


--
-- Name: FUNCTION validate_seat_end_after_placements(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_seat_end_after_placements() FROM PUBLIC;


