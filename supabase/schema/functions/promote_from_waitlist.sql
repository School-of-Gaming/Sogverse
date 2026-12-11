--
-- Name: promote_from_waitlist(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    UUID;
  v_entry         public.waitlist_entries;
  v_seat_id       UUID;
  v_enrollment_id UUID;
  v_group_id      UUID;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Waitlist entry not found' USING ERRCODE = 'P0002';
  END IF;

  -- Serialize against concurrent joins/cancels/promotions on this product.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- Re-read under the lock: a leave, a decline or another promotion can land
  -- between the two, and the admin is looking at a snapshot, so the entry
  -- having gone is answered without an error and the panel refetches.
  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A DATE'S ENTRY IS PROMOTED INTO ITS DATE, through the gates an admin's
  -- booking of it passes (bookable_dated_seat): the date is on the plan, its
  -- session has not ended and not every group cancelled it.
  IF v_entry.session_date IS NOT NULL THEN
    PERFORM public.bookable_dated_seat(
      v_product_id, v_entry.participant_id, v_entry.session_date, true
    );
  END IF;

  -- The entry leaves the line, offer stamps and all: an admin dragging an
  -- entry that carries a live offer is answering it on the family's behalf —
  -- granting exactly the seat the offer asked about — so the offer is over, and
  -- the emailed link stops validating because its entry is gone. It goes
  -- before the seat starts, since no seat starts beside an entry.
  DELETE FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;

  -- Give them a seat, carrying the entry's booking, which is the payment
  -- marker the promote dialog read. No seat-count gate by design: promoting
  -- from a full waitlist is a deliberate admin capacity override. A
  -- p_group_id of NULL is the unassigned inbox; one naming a group of another
  -- product is refused by the placement's foreign key. A dated entry's seat
  -- holds the date the entry waited for, in its product's one group.
  SELECT st.seat_id, st.enrollment_id, st.group_id
    INTO v_seat_id, v_enrollment_id, v_group_id
    FROM public.start_seat(
      v_product_id, v_entry.participant_id, v_entry.customer_id,
      v_entry.booking_id, 'promoted_from_waitlist', (SELECT auth.uid()), p_group_id,
      v_entry.session_date
    ) st;

  RETURN jsonb_build_object(
    'kind', 'promoted',
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'product_id', v_product_id,
    'group_id', v_group_id
  );
END;
$$;


--
-- Name: FUNCTION promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) IS 'Admin-gated promotion of a waitlist entry into a seat, under the product gate lock. Deletes the entry, offer stamps and all — an admin dragging an invited entry is honouring that offer by hand, which ends it, and the emailed link stops validating because its entry is gone — then starts the seat through start_seat: cause promoted_from_waitlist, started_by the acting admin, carrying the entry''s booking, in the participant''s enrollment on the product (created if it is their first), placed from its first instant in p_group_id when one is given (a group of another product is refused by the placement''s foreign key), else in the unassigned inbox — except a date''s entry, whose seat start_seat places in its product''s one group, a product selling seats by session having exactly one. A date''s entry is promoted into its date, held first to the gates of an admin''s booking of it (bookable_dated_seat, raising their refusals): the date on the plan, its session not ended, not every group cancelling it. No seat-count gate by design — promoting from a full waitlist is a deliberate capacity override. Returns kind=promoted with seat_id, enrollment_id, product_id and group_id, the group the seat was placed in (NULL for the inbox). An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop.';


--
-- Name: FUNCTION promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) TO service_role;


