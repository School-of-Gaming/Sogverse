--
-- Name: validate_placement_periods(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_placement_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_started_at timestamptz;
  v_seat_ended_at   timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a placement''s start does not move (placement %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An end is set once, except that an end still to come may be brought
    -- forward to the writer's instant: a regroup ends a placement written to
    -- run to its seat's end, as a trial's is. An end already passed, an end
    -- moved later or taken away, and an end brought back before now are
    -- refused, so no session that has happened changes its register.
    IF OLD.ended_at IS NOT NULL
       AND NEW.ended_at IS DISTINCT FROM OLD.ended_at
       AND NOT (NEW.ended_at IS NOT NULL
                AND OLD.ended_at > clock_timestamp()
                AND NEW.ended_at < OLD.ended_at
                AND NEW.ended_at >= now()) THEN
      RAISE EXCEPTION 'a placement ends once (placement % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_placements:' || NEW.seat_id::text, 0));

  -- A seat that does not exist is the foreign key's to refuse.
  SELECT s.started_at, s.ended_at
    INTO v_seat_started_at, v_seat_ended_at
    FROM public.seats s
   WHERE s.id = NEW.seat_id;
  IF FOUND THEN
    IF NEW.started_at < v_seat_started_at THEN
      RAISE EXCEPTION 'placement of seat % starts at %, before the seat does (%)',
        NEW.seat_id, NEW.started_at, v_seat_started_at
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_seat_ended_at IS NOT NULL
       AND (NEW.ended_at IS NULL OR NEW.ended_at > v_seat_ended_at) THEN
      RAISE EXCEPTION 'placement of seat % runs past the seat''s end (%)',
        NEW.seat_id, v_seat_ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Two OPEN placements are left to the partial unique index.
  IF EXISTS (
    SELECT 1
      FROM public.seat_placements pl
     WHERE pl.seat_id = NEW.seat_id
       AND pl.id <> NEW.id
       AND NOT (pl.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(pl.started_at, pl.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'seat % already has a placement overlapping [%, %)',
      NEW.seat_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_placement_periods(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_placement_periods() IS 'Trigger on seat_placements: a placement lies within its seat''s period — it starts no earlier than the seat, and on an ended seat it has ended no later than the seat (check_violation); no two placements of one seat overlap, closed ones included (exclusion_violation; two open ones are left to uq_seat_placements_open_per_seat); its start never moves and its end is set once (check_violation), except that an end still to come by the clock may be brought forward to no earlier than the writer''s now(), which is how a regroup ends a placement written to run to its seat''s end. Takes a transaction-scoped advisory lock on the seat, shared with validate_seat_end_after_placements. Granted to nobody.';


--
-- Name: FUNCTION validate_placement_periods(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_placement_periods() FROM PUBLIC;


