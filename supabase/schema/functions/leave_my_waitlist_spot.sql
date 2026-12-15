--
-- Name: leave_my_waitlist_spot(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid        UUID;
  v_product_id UUID;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Keyed to the purchasing parent rather than to the entry's existence: an
  -- entry belonging to someone else is answered identically to one that never
  -- existed, so a probe learns nothing from which id it aims at.
  SELECT product_id
    INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id
     AND customer_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Serialize against concurrent joins, promotions and cancels on this product,
  -- the same gate every other waitlist transition takes.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- The ownership predicate is repeated on the DELETE so the statement that
  -- actually mutates carries the authorization itself, rather than inheriting
  -- it from a SELECT several statements up. An admin promotion landing between
  -- the read above and the lock deletes the entry first, so nothing is deleted
  -- here and the seat the family now holds is untouched.
  DELETE FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id
     AND customer_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  RETURN jsonb_build_object(
    'kind', 'left',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id', v_product_id
  );
END;
$$;


--
-- Name: FUNCTION leave_my_waitlist_spot(p_waitlist_entry_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) IS 'Give up a place in a waitlist. Authorized to the purchasing parent (customer_id = auth.uid()): an entry that is someone else''s, or not there, answers kind=not_found alike. Under the product gate lock it deletes the entry — a place in line is not a seat, so there is no history to keep, including an entry an admin''s demotion filed — and answers kind=left with waitlist_entry_id and product_id. An entry that left the line between the ownership read and the lock (an admin''s promotion, a decline in another tab) answers kind=noop and deletes nothing.';


--
-- Name: FUNCTION leave_my_waitlist_spot(p_waitlist_entry_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) TO service_role;


