--
-- Name: is_live(public.seats); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_live(public.seats) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  SELECT public.is_live_seat(($1).started_at, ($1).ended_at);
$_$;


--
-- Name: FUNCTION is_live(public.seats); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_live(public.seats) IS 'Whether this seat is live now (is_live_seat), as a computed field: a reader selects or filters on is_live beside the seat''s columns, so the answer comes from the database''s clock, which stamped the seat, and never from the reader''s, which runs apart from it. It runs as its caller and decides from the row it is handed, reading no table, so it says nothing about a seat the caller''s own read could not already see.';


--
-- Name: FUNCTION is_live(public.seats); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_live(public.seats) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_live(public.seats) TO authenticated;
GRANT ALL ON FUNCTION public.is_live(public.seats) TO service_role;


