--
-- Name: is_open(public.waitlist_entries); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_open(public.waitlist_entries) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $_$
  SELECT public.waitlist_entry_is_open(($1).product_id, ($1).session_date);
$_$;


--
-- Name: FUNCTION is_open(public.waitlist_entries); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_open(public.waitlist_entries) IS 'Whether this waitlist entry is still waiting for something (waitlist_entry_is_open): an entry with no date always is, and a date''s entry is until that date''s session has ended. A computed field, read or filtered on beside the entry''s columns as a seat''s is_held is, so no reader decides it against its own clock. It runs as its caller and decides from the row it is handed and catalogue facts every caller reads alike, so it says nothing about an entry the caller''s own read could not already see.';


--
-- Name: FUNCTION is_open(public.waitlist_entries); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_open(public.waitlist_entries) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_open(public.waitlist_entries) TO authenticated;
GRANT ALL ON FUNCTION public.is_open(public.waitlist_entries) TO service_role;


