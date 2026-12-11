--
-- Name: get_waitlist_position(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid uuid := (SELECT auth.uid());
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  -- An unknown entry, or one the caller is not party to (the purchasing parent
  -- or the one waiting): no position. NULL rather than a refusal, so the
  -- answer does not say whether the id exists.
  IF NOT EXISTS (
    SELECT 1
      FROM public.waitlist_entries w
     WHERE w.id = p_waitlist_entry_id
       AND (w.customer_id = v_uid OR w.participant_id = v_uid)
  ) THEN
    RETURN NULL;
  END IF;

  RETURN public.waitlist_position(p_waitlist_entry_id);
END;
$$;


--
-- Name: FUNCTION get_waitlist_position(p_waitlist_entry_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) IS 'The caller''s place in line on one waitlist entry: its place in its own line (waitlist_position — the entries waiting for the same date, ordered at or before it by (waitlisted_at, id)), and NULL for an entry that is dead (waitlist_entry_is_open). Owner-authorized — the purchasing parent or the one waiting — and NULL for an entry that does not exist or is not the caller''s, so it says nothing about ids that are not theirs. SECURITY DEFINER to count past the caller''s RLS; returns only the integer.';


--
-- Name: FUNCTION get_waitlist_position(p_waitlist_entry_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) TO service_role;


