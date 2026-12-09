--
-- Name: admin_remove_waitlist_entry(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_entry_product_id uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_entry_product_id
    FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;
  IF NOT FOUND OR v_entry_product_id IS DISTINCT FROM p_product_id THEN
    RAISE EXCEPTION 'waitlist entry % is not on product %',
      p_waitlist_entry_id, p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The product gate lock every waitlist transition takes.
  PERFORM 1 FROM public.products WHERE id = p_product_id FOR UPDATE;

  -- A place in line is not a seat: it is deleted, with no history to keep. An
  -- entry that left the line between the read and the lock (promoted, or the
  -- family left) deletes nothing and answers noop.
  DELETE FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  RETURN jsonb_build_object(
    'kind', 'removed',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id', p_product_id
  );
END;
$$;


--
-- Name: FUNCTION admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) IS 'Admin-gated removal of a waitlist entry: under the product gate lock, deletes it — a place in line is not a seat, so there is no history to keep — and answers kind=removed with waitlist_entry_id and product_id. Refuses an entry that is not on the named product (no_data_found); one that left the line between the read and the lock answers kind=noop. A seat is ended by admin_remove_seat instead.';


--
-- Name: FUNCTION admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) TO service_role;


