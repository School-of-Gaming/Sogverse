--
-- Name: guard_seat_delete(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.guard_seat_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- Only an erasure deletes a seat, the cascade from its enrollment included:
  -- a product or a profile that still holds seats is refused rather than
  -- taking the history with it.
  IF current_setting('sogverse.erasure', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'seat % is history and is ended, not deleted; only an erasure deletes it',
      OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;


--
-- Name: FUNCTION guard_seat_delete(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.guard_seat_delete() IS 'BEFORE DELETE trigger on seats: a seat is history, so deleting it is refused (restrict_violation) unless the transaction set sogverse.erasure to on — the cascade from its enrollment included, so a product or a profile still holding seats cannot be deleted outside an erasure. Granted to nobody.';


--
-- Name: FUNCTION guard_seat_delete(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.guard_seat_delete() FROM PUBLIC;


