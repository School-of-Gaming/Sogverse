--
-- Name: is_paused(public.seats); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_paused(public.seats) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  -- An admin's question alone: anybody else is answered NULL, "not yours to
  -- ask", never a false that would read as not paused.
  SELECT CASE WHEN public.is_admin() THEN public.is_seat_paused(($1).id) END;
$_$;


--
-- Name: FUNCTION is_paused(public.seats); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_paused(public.seats) IS 'Whether this seat is paused now (is_seat_paused), as a computed field beside is_live and is_held, for an admin: a reader selects is_paused beside the seat''s columns, so the answer comes from the database''s clock rather than the reader''s. SECURITY DEFINER because seat_pauses is an admin''s read alone, and keyed to is_admin(): an admin is answered true or false for the seat id of the row it is handed, and every other caller NULL — not theirs to ask — so a non-admin read can never mistake it for not paused. A family learns of a pause through its own functions.';


--
-- Name: FUNCTION is_paused(public.seats); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_paused(public.seats) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_paused(public.seats) TO authenticated;
GRANT ALL ON FUNCTION public.is_paused(public.seats) TO service_role;


