--
-- Name: is_held(public.seats); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_held(public.seats) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  SELECT public.is_held_seat(($1).ended_at);
$_$;


--
-- Name: FUNCTION is_held(public.seats); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_held(public.seats) IS 'Whether this seat holds its place now (is_held_seat): not ended, started or still to start. A computed field, read beside the seat''s columns as is_live is, and for the same reason: a seat ended a moment ago by the database must not read as held on a reader''s clock running behind it. It runs as its caller and decides from the row it is handed, reading no table, so it says nothing about a seat the caller''s own read could not already see.';


--
-- Name: FUNCTION is_held(public.seats); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_held(public.seats) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_held(public.seats) TO authenticated;
GRANT ALL ON FUNCTION public.is_held(public.seats) TO service_role;


