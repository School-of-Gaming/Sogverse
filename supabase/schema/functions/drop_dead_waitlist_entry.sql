--
-- Name: drop_dead_waitlist_entry(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid) RETURNS void
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  DELETE FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id
     AND w.participant_id = p_participant_id
     AND NOT public.waitlist_entry_is_open(w.product_id, w.session_date);
$$;


--
-- Name: FUNCTION drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid) IS 'Internal: deletes the participant''s entry on the product when it is dead — its date''s session has ended (waitlist_entry_is_open) — so it gives way to their next place in line or seat on the product, which the one-entry-per-participant key and the seat-or-line exclusion would otherwise refuse. join_waitlist, create_booking and admin_enroll_participant call it under the product lock, before anything reads the line. An open entry is left alone. Granted to nobody.';


--
-- Name: FUNCTION drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;


