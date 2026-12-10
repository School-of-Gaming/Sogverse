--
-- Name: send_seat_offer(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product        public.products;
  v_product_id     uuid;
  v_entry          public.waitlist_entries;
  v_deadline       timestamptz;
  v_group_count    integer;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Waitlist entry not found' USING ERRCODE = 'P0002';
  END IF;

  -- The product gate lock, the same one every other waitlist transition takes.
  -- It serializes two admins pressing Invite on the same entry at once, which
  -- is what makes the live-offer test below decide the replay rather than
  -- racing.
  SELECT * INTO v_product FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- Re-read under the lock: a promotion or a leave can land between the two.
  -- The entry having gone is not an error: the admin is looking at a snapshot,
  -- and the panel refetches rather than arguing.
  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A seat offer says "come and join us", with no invoice attached and nothing
  -- for the family to agree to beyond turning up. On a paid product that
  -- sentence would be false — accepting would seat them with no subscription
  -- behind the seat — so the offer exists only where a seat costs the family
  -- nothing: free products, and the municipality clubs we invoice the
  -- municipality for.
  --
  -- Asked through `public.is_no_charge` rather than spelled out as an IN-list,
  -- so the two-versus-paid question has ONE spelling in this database:
  -- widening the no-charge set must not leave this gate behind. None of the
  -- other seat-offer functions needs the helper (`respond_seat_offer`
  -- deliberately never reads billing mode at all, and the dashboard's
  -- live-offer read asks about offers, not about price).
  IF NOT public.is_no_charge(v_product.billing_mode) THEN
    RAISE EXCEPTION 'seat offers are only made on no-charge products'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Accepting has to place the child somewhere, and the family is never asked
  -- to choose. One group is the only arrangement where the answer is
  -- unambiguous, so it is the only arrangement that may be offered — an admin
  -- with two groups makes the placement decision themselves, by dragging.
  SELECT count(*) INTO v_group_count
    FROM public.product_groups
   WHERE product_id = v_product_id;
  IF v_group_count <> 1 THEN
    RAISE EXCEPTION 'product % has % groups; a seat offer needs exactly one',
                    v_product_id, v_group_count
      USING ERRCODE = 'check_violation';
  END IF;

  -- A live offer already stands. Answer with the stamp that is actually on the
  -- entry and flag the replay: `idempotent` is the only thing telling a
  -- double-click apart from a first send, and the mail keys on it — exactly the
  -- signal `join_waitlist` returns for the same reason. Note what it does NOT
  -- do: it does not refresh the deadline. A family looking at a mail with a
  -- date on it must not have that date moved under them by an admin pressing a
  -- button twice. Live means seat_offer_deadline, the one definition.
  v_deadline := public.seat_offer_deadline(v_entry);
  IF v_deadline > now() THEN
    RETURN jsonb_build_object(
      'kind',              'offered',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id,
      'customer_id',       v_entry.customer_id,
      'participant_id',    v_entry.participant_id,
      'sent_at',           v_entry.seat_offer_sent_at,
      'deadline',          v_deadline,
      'idempotent',        TRUE
    );
  END IF;

  -- No offer, or an expired one. An expired offer is re-offerable outright: the
  -- family did not answer, the seat is still open, and asking again is the
  -- whole point. The old notification stamp goes with it, so a second silence
  -- notifies staff a second time.
  --
  -- date_trunc('milliseconds', …): the token is signed over this instant and
  -- compared back through a JavaScript Date, which cannot hold microseconds.
  UPDATE public.waitlist_entries
     SET seat_offer_sent_at             = date_trunc('milliseconds', now()),
         seat_offer_expiry_notified_at  = NULL
   WHERE id = p_waitlist_entry_id
  RETURNING * INTO v_entry;

  -- An offer is never born lapsed. A camp or an event whose last planned
  -- session has ended has nothing to invite a family to, and its deadline is
  -- already past; the raise rolls the stamp back with it, so the entry is left
  -- exactly as it was.
  v_deadline := public.seat_offer_deadline(v_entry);
  IF v_deadline <= now() THEN
    RAISE EXCEPTION 'product % has no session left to offer a seat on', v_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN jsonb_build_object(
    'kind',              'offered',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id',        v_product_id,
    'customer_id',       v_entry.customer_id,
    'participant_id',    v_entry.participant_id,
    'sent_at',           v_entry.seat_offer_sent_at,
    'deadline',          v_deadline,
    'idempotent',        FALSE
  );
END;
$$;


--
-- Name: FUNCTION send_seat_offer(p_waitlist_entry_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) IS 'Offer an open seat to one waitlist entry, under the product gate lock. Refuses anything but a no-charge product (free or external_contract) and anything but exactly one group — accepting has to place the child, and the family is never asked to choose. Stamps the entry''s seat_offer_sent_at with now() truncated to MILLISECONDS, which is load-bearing: the emailed token is signed over the entry id and that exact instant and compared back through a JavaScript Date, which cannot hold microseconds. Returns kind=offered with waitlist_entry_id, product_id, customer_id, participant_id, the stored stamp as sent_at (never the caller''s idea of it) deadline — the instant the offer lapses, from seat_offer_deadline: five days after sent_at, or sooner on a camp or an event whose booking closes first — and idempotent — false only on the call that wrote a stamp, true when a LIVE offer (seat_offer_deadline > now()) was already standing. The mail keys on idempotent = false, the same signal join_waitlist returns for the same reason; a replay deliberately does not refresh the deadline, because a family reading a date in their inbox must not have it moved. An EXPIRED offer is re-offerable and clears the old expiry-notification stamp with it. An offer is never born lapsed: on a camp or an event whose last planned session has ended, it raises check_violation, which rolls the stamp back and leaves the entry as it was. An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop. No EXECUTE grant to authenticated: the admin route calls it through the service-role client, having established the admin''s identity itself.';


--
-- Name: FUNCTION send_seat_offer(p_waitlist_entry_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) TO service_role;


