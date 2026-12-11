--
-- Name: waitlist_position(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.waitlist_position(p_waitlist_entry_id uuid) RETURNS integer
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- The line is the product's entries waiting for the same date — all of them
  -- on a product with no dates — ordered by (waitlisted_at, id). Entries of
  -- one date are open or dead together, so a dead entry has no place, and no
  -- open one counts a dead one ahead of it. waitlisted_at is NOT NULL, so
  -- neither comparison can go three-valued and swallow a peer.
  SELECT (SELECT count(*)::integer
            FROM public.waitlist_entries peer
           WHERE peer.product_id = me.product_id
             AND peer.session_date IS NOT DISTINCT FROM me.session_date
             AND (peer.waitlisted_at < me.waitlisted_at
                  OR (peer.waitlisted_at = me.waitlisted_at AND peer.id <= me.id)))
    FROM public.waitlist_entries me
   WHERE me.id = p_waitlist_entry_id
     AND public.waitlist_entry_is_open(me.product_id, me.session_date);
$$;


--
-- Name: FUNCTION waitlist_position(p_waitlist_entry_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.waitlist_position(p_waitlist_entry_id uuid) IS 'Internal: an open entry''s place in its line, counted live — the entries of its product waiting for the same date (any date, on a product with none) ordered at or before it by (waitlisted_at, id) — so it shrinks as people ahead leave. NULL for an entry that does not exist or is dead (waitlist_entry_is_open). The one count every reader of a position asks: join_waitlist, get_waitlist_position and get_my_waitlist_positions. Granted to nobody.';


--
-- Name: FUNCTION waitlist_position(p_waitlist_entry_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.waitlist_position(p_waitlist_entry_id uuid) FROM PUBLIC;


