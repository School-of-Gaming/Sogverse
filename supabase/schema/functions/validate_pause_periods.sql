--
-- Name: validate_pause_periods(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_pause_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_started_at timestamptz;
  v_seat_ended_at   timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.seat_id IS DISTINCT FROM OLD.seat_id THEN
      RAISE EXCEPTION 'a pause stays on its seat (pause %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- A start still to come may be re-dated: a pause re-scheduled, or one
    -- Stripe reports started. One that has started stays where it started.
    IF NEW.started_at IS DISTINCT FROM OLD.started_at AND OLD.started_at <= now() THEN
      RAISE EXCEPTION 'a pause''s start does not move once it has started (pause %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
      RAISE EXCEPTION 'a pause ends once (pause % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- An end records what happened, so it is never ahead of the clock: "not
  -- ended" is then exactly ended_at IS NULL.
  IF NEW.ended_at > clock_timestamp() THEN
    RAISE EXCEPTION 'a pause''s end % is still to come (seat %)', NEW.ended_at, NEW.seat_id
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_pauses:' || NEW.seat_id::text, 0));

  -- A seat that does not exist is the foreign key's to refuse.
  SELECT s.started_at, s.ended_at
    INTO v_seat_started_at, v_seat_ended_at
    FROM public.seats s
   WHERE s.id = NEW.seat_id;
  IF FOUND THEN
    IF NEW.started_at < v_seat_started_at THEN
      RAISE EXCEPTION 'pause of seat % starts at %, before the seat does (%)',
        NEW.seat_id, NEW.started_at, v_seat_started_at
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_seat_ended_at IS NOT NULL
       AND (NEW.ended_at IS NULL OR NEW.ended_at > v_seat_ended_at) THEN
      RAISE EXCEPTION 'pause of seat % runs past the seat''s end (%)',
        NEW.seat_id, v_seat_ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Two pauses not ended are left to the partial unique index.
  IF EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = NEW.seat_id
       AND p.id <> NEW.id
       AND NOT (p.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(p.started_at, p.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'seat % already has a pause overlapping [%, %)',
      NEW.seat_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_pause_periods(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_pause_periods() IS 'Trigger on seat_pauses: a pause stays on its seat and lies within its seat''s period — it starts no earlier than the seat, and on an ended seat it has ended no later than the seat (check_violation); no two pauses of one seat overlap, ended ones included (exclusion_violation; two not ended are left to uq_seat_pauses_open_per_seat); its start may be re-dated only while still to come by the writer''s now(), and its end is set once and never to an instant ahead of the clock (check_violation). Takes a transaction-scoped advisory lock on the seat, shared with validate_seat_end_after_pauses. Granted to nobody.';


--
-- Name: FUNCTION validate_pause_periods(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_pause_periods() FROM PUBLIC;


