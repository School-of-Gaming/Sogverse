--
-- Name: get_waitlist_position(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_product_id     uuid;
  v_participant_id uuid;
  v_customer_id    uuid;
  v_waitlisted_at  timestamptz;
  v_position       integer;
BEGIN
  IF v_uid IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT w.product_id, w.participant_id, w.customer_id, w.waitlisted_at
    INTO v_product_id, v_participant_id, v_customer_id, v_waitlisted_at
    FROM public.waitlist_entries w
   WHERE w.id = p_waitlist_entry_id;

  -- An unknown entry, or one the caller is not party to (the purchasing parent
  -- or the one waiting): no position. NULL rather than a refusal, so the
  -- answer does not say whether the id exists.
  IF NOT FOUND
     OR (v_uid <> v_customer_id AND v_uid <> v_participant_id) THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*)::integer INTO v_position
    FROM public.waitlist_entries w
   WHERE w.product_id = v_product_id
     AND (w.waitlisted_at < v_waitlisted_at
          OR (w.waitlisted_at = v_waitlisted_at AND w.id <= p_waitlist_entry_id));

  RETURN v_position;
END;
$$;


--
-- Name: FUNCTION get_waitlist_position(p_waitlist_entry_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) IS 'The caller''s place in line on one waitlist entry: the count of the product''s entries ordered at-or-before it by (waitlisted_at, id). Owner-authorized — the purchasing parent or the one waiting — and NULL for an entry that does not exist or is not the caller''s, so it says nothing about ids that are not theirs. SECURITY DEFINER to count past the caller''s RLS; returns only the integer.';


--
-- Name: FUNCTION get_waitlist_position(p_waitlist_entry_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) TO service_role;


