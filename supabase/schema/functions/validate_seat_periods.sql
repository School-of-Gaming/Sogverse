--
-- Name: validate_seat_periods(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_seat_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a seat''s start does not move (seat %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An end is set once, except that an end still to come may be brought
    -- forward to the writer's instant: an admin removing a gamer from a trial
    -- session under way. An end already passed, an end moved later or taken
    -- away, and an end brought back before now are refused, so no session
    -- that has happened changes who held a seat at it.
    IF OLD.ended_at IS NOT NULL
       AND NEW.ended_at IS DISTINCT FROM OLD.ended_at
       AND NOT (NEW.ended_at IS NOT NULL
                AND OLD.ended_at > clock_timestamp()
                AND NEW.ended_at < OLD.ended_at
                AND NEW.ended_at >= now()) THEN
      RAISE EXCEPTION 'a seat ends once (seat % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- A missing start and an end at or before the start are the NOT NULL's and
  -- the CHECK's to refuse, under their own names; a range cannot be built from
  -- either.
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  -- Every write about one enrollment's seats queues behind the others, so two
  -- racing writers cannot each find the other absent.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('enrollment_seats:' || NEW.enrollment_id::text, 0)
  );
  -- Two OPEN seats overlap as well, and are left to the partial unique index,
  -- which refuses them with a unique_violation.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.enrollment_id = NEW.enrollment_id
       AND s.id <> NEW.id
       AND NOT (s.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(s.started_at, s.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'enrollment % already holds a seat overlapping [%, %)',
      NEW.enrollment_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: FUNCTION validate_seat_periods(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.validate_seat_periods() IS 'Trigger on seats: no two seats of one enrollment overlap, closed ones included, refused with exclusion_violation — the constraint btree_gist would otherwise express. Two open seats are left to uq_seats_open_per_enrollment and its unique_violation. Also refuses moving a seat''s start and moving an end once set (check_violation): a seat ends once, except that an end still to come by the clock may be brought forward to no earlier than the writer''s now(), which is how an admin removes a gamer from a trial session under way. Takes a transaction-scoped advisory lock on the enrollment, so racing writers queue rather than each finding the other absent. Granted to nobody.';


--
-- Name: FUNCTION validate_seat_periods(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.validate_seat_periods() FROM PUBLIC;


