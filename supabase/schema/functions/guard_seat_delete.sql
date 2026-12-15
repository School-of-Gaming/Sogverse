--
-- Name: guard_seat_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_seat_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- An erasure deletes any seat, the cascade from its enrollment included.
  IF current_setting('sogverse.erasure', true) = 'on' THEN
    RETURN OLD;
  END IF;
  -- A dated seat whose session has not started by the writer's now() held no
  -- place anybody was taught in, so it has no history to keep: a booking
  -- cancelled before its session. Any other seat starts when it is written.
  IF OLD.session_date IS NOT NULL
     AND (SELECT sp.starts_at
            FROM public.planned_session_period(OLD.product_id, OLD.session_date) sp) > now() THEN
    RETURN OLD;
  END IF;
  -- Every other seat is history: a product or a profile that still holds one
  -- is refused rather than taking it with them.
  RAISE EXCEPTION 'seat % is history and is ended, not deleted; only an erasure deletes it',
    OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;


--
-- Name: FUNCTION guard_seat_delete(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.guard_seat_delete() IS 'BEFORE DELETE trigger on seats: a seat is history, so deleting it is refused (restrict_violation) unless the transaction set sogverse.erasure to on, or the seat is a dated seat (seats.session_date) whose session has not started by the deleting transaction''s now() (planned_session_period) — a booking cancelled before its session, which held no place anybody was taught in. The cascade from its enrollment counts, so a product or a profile holding a started seat cannot be deleted outside an erasure. Granted to nobody.';


--
-- Name: FUNCTION guard_seat_delete(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.guard_seat_delete() FROM PUBLIC;


