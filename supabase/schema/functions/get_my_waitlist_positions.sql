--
-- Name: get_my_waitlist_positions(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_waitlist_positions() RETURNS TABLE(waitlist_entry_id uuid, waitlist_position integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT mine.id,
         -- Count the entries ordered at-or-before this one by (waitlisted_at,
         -- id): the line's one order, recomputed live, so it shrinks as people
         -- ahead of them leave. waitlisted_at is NOT NULL, so neither
         -- comparison can go three-valued and swallow a peer.
         (SELECT COUNT(*)::integer
            FROM public.waitlist_entries peer
           WHERE peer.product_id = mine.product_id
             AND (peer.waitlisted_at < mine.waitlisted_at
                  OR (peer.waitlisted_at = mine.waitlisted_at
                      AND peer.id <= mine.id)))
    FROM public.waitlist_entries mine
   WHERE mine.customer_id    = (SELECT auth.uid())
      OR mine.participant_id = (SELECT auth.uid());
$$;


--
-- Name: FUNCTION get_my_waitlist_positions(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_my_waitlist_positions() IS 'Every place in line the caller is party to (the purchasing parent or the one waiting), in one snapshot, as {waitlist_entry_id, waitlist_position}. SECURITY DEFINER to count past the caller''s RLS; returns only their own entry ids and an integer each.';


--
-- Name: FUNCTION get_my_waitlist_positions(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_waitlist_positions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_waitlist_positions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_waitlist_positions() TO service_role;


