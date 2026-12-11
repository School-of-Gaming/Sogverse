--
-- Name: admin_move_waitlist_entry(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
  v_entry      public.waitlist_entries;
  v_entry_id   uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'waitlist entry % does not exist', p_waitlist_entry_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The product gate lock, as every writer of the line takes it. The entry is
  -- read again under it, so one promoted or removed meanwhile is seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'waitlist entry % does not exist', p_waitlist_entry_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A place on any other product waits for any seat of it, so it has no date
  -- to move to.
  IF v_entry.session_date IS NULL THEN
    RAISE EXCEPTION 'waitlist entry % waits for no date, so it has no date to move to', p_waitlist_entry_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a move of waitlist entry % names the date whose line it joins', p_waitlist_entry_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- A drop let go twice: the place already waits for the date.
  IF v_entry.session_date = p_session_date THEN
    RETURN jsonb_build_object(
      'kind',              'noop',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id
    );
  END IF;

  PERFORM public.refuse_closed_line(v_product_id, p_session_date);

  -- An entry's date never moves (validate_waitlist_entry_date), so the place
  -- leaves its line, an offer on it with it, and a new one is filed at the
  -- back of the other date's: clock_timestamp() under the gate lock, the rule
  -- for every cross-transaction ordering key. It carries the same booking,
  -- the payment marker a later promotion reads.
  DELETE FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, booking_id, waitlisted_at,
    session_date
  ) VALUES (
    v_product_id, v_entry.participant_id, v_entry.customer_id, v_entry.booking_id,
    clock_timestamp(), p_session_date
  )
  RETURNING id INTO v_entry_id;

  RETURN jsonb_build_object(
    'kind',                   'moved',
    'product_id',             v_product_id,
    'from_waitlist_entry_id', p_waitlist_entry_id,
    'from_session_date',      v_entry.session_date,
    'waitlist_entry_id',      v_entry_id,
    'session_date',           p_session_date
  );
END;
$$;


--
-- Name: FUNCTION admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) IS 'Admin-gated move of a place in one date''s line to the back of another date''s, on a product selling seats by session, in one transaction under the product lock and with no mail. An entry''s date never moves, so the entry is deleted — a seat offer on it goes with it — and a new one is filed for p_session_date, stamped with clock_timestamp() and carrying the same participant, customer and booking; Klaviyo hears the new place''s waitlisted event, carrying the new date''s session start and no marketing answer. The date must be one a family could wait for (refuse_closed_line: on the plan, booking it not closed, not cancelled by every group), refused with check_violation, as are an entry waiting for no date and a move naming none; a missing entry raises no_data_found, and a move to the date it already waits for answers kind=noop with waitlist_entry_id and product_id. Answers kind=moved with product_id, from_waitlist_entry_id, from_session_date, waitlist_entry_id (the new place) and session_date.';


--
-- Name: FUNCTION admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) TO service_role;


