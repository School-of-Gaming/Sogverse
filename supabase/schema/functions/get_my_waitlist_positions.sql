--
-- Name: get_my_waitlist_positions(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_waitlist_positions() RETURNS TABLE(waitlist_entry_id uuid, waitlist_position integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  -- Each open place in its own line, recomputed live, so it shrinks as people
  -- ahead of them leave. A dead entry holds no place and is left out.
  SELECT mine.id, public.waitlist_position(mine.id)
    FROM public.waitlist_entries mine
   WHERE (mine.customer_id    = (SELECT auth.uid())
       OR mine.participant_id = (SELECT auth.uid()))
     AND public.waitlist_entry_is_open(mine.product_id, mine.session_date);
$$;


--
-- Name: FUNCTION get_my_waitlist_positions(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_my_waitlist_positions() IS 'Every open place in line the caller is party to (the purchasing parent or the one waiting), in one snapshot, as {waitlist_entry_id, waitlist_position}: its place in its own line (waitlist_position), a date''s on a product selling seats by session. An entry whose date''s session has ended (waitlist_entry_is_open) holds no place and is left out. SECURITY DEFINER to count past the caller''s RLS; returns only their own entry ids and an integer each.';


--
-- Name: FUNCTION get_my_waitlist_positions(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_waitlist_positions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_waitlist_positions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_waitlist_positions() TO service_role;


