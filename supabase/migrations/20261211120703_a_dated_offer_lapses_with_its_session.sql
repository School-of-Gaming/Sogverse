-- A seat offer to a place in a date's line is an offer of that date: it lapses
-- when the date's session ends, if its five days have not run out first, and
-- accepting it — or an admin promoting the entry — starts a seat on that date
-- the ordinary way, through the gates of an admin's booking of it, which leave
-- out the seat cap. A gamer waits for a date or holds one, never both, so
-- neither path has a seat of theirs to give way.

CREATE OR REPLACE FUNCTION public.seat_offer_deadline(public.waitlist_entries) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  -- LEAST skips a NULL argument, so an open-ended product, whose booking
  -- never closes as a whole, keeps the plain five days. A date's entry is
  -- offered that date, so its offer lapses when booking the date closes — its
  -- session's end, or its day's when the session runs past midnight; a date
  -- the plan no longer holds has nothing to offer, and its offer lapses the
  -- moment it was sent.
  SELECT LEAST(
           ($1).seat_offer_sent_at + interval '5 days',
           CASE
             WHEN ($1).session_date IS NULL THEN
               (SELECT public.booking_closes_at(p)
                  FROM public.products p
                 WHERE p.id = ($1).product_id)
             ELSE
               COALESCE(
                 public.dated_booking_closes_at(($1).product_id, ($1).session_date),
                 ($1).seat_offer_sent_at
               )
           END
         )
   WHERE ($1).seat_offer_sent_at IS NOT NULL;
$_$;

COMMENT ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) IS 'The instant this entry''s seat offer lapses, and the only definition of it: an offer is live while seat_offer_deadline(entry) > now(), and every reader of an offer''s standing — the send, the answer, the expiry claim, the admin dashboard, the groups panel, the sessions board and the family''s own My SOG read — asks this function. NULL when no offer was sent. Otherwise five days after seat_offer_sent_at, cut short to the moment booking what it offers closes. On an entry with no date that is the product''s booking_closes_at: a product with an end date, whatever its type, can be booked until its last planned session ends, while it is running included, and an offer is never stricter than the shop nor outlasts it; an offer on a product whose last session is already over therefore lapses the moment it is sent, and an open-ended product never closes as a whole, so its offers keep the five days. On a date''s entry, on a product selling seats by session, it is when booking the date closes (dated_booking_closes_at): the end of that date''s session, or of its product-local day when the session runs past midnight — or the moment the offer was sent, when the plan no longer holds the date. Group cancellations are not consulted: the plan alone decides. A computed field on waitlist_entries, SECURITY INVOKER: it decides from the row the caller''s own RLS handed it and from catalogue facts (products, schedule_slots, holiday breaks) every caller, anon included, reads alike, so it says nothing about an entry the caller could not already see.';

CREATE OR REPLACE FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamp with time zone, p_accept boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id        uuid;
  v_locked_product_id uuid;
  v_entry             public.waitlist_entries;
  v_group_id          uuid;
  v_group_count       integer;
  v_within_window     boolean;
  v_seat_id           uuid;
  v_enrollment_id     uuid;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The same gate lock, so an admin drag-promoting this very entry and a
  -- parent pressing Accept cannot both write it. The id is selected rather than
  -- any column of interest because the lock is the whole point of the
  -- statement: there is no stored status to carry back, the product's
  -- lifecycle being derived from dates nobody is racing us to write.
  SELECT id INTO v_locked_product_id
    FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- THE ONE FACT AN HONOURED INVITE ALWAYS REQUIRES: the product still exists.
  -- Everything else about the offer is grandfathered — the terms it went out
  -- on survive an admin's edit, because we asked and they said yes. The
  -- product's own existence is not one of those terms: an invitation to
  -- something that is gone is an invitation to nothing.
  --
  -- NOT FOUND is reachable even though the entry was found a statement ago:
  -- waitlist_entries.product_id cascades on delete, so a product dropped
  -- between the two takes the entry with it and this lock finds nothing.
  --
  -- It answers `stale`, which is the outcome every other "this is no longer
  -- open" case already produces — deliberately not a new kind. THIS IS ALSO THE
  -- ONE REFUSAL THAT STAYS GENERIC ALL THE WAY OUT. A `stale` answer is re-read
  -- against the entry by the caller, and every shape that means the offer was
  -- consumed — accepted, promoted, declined, withdrawn, superseded — resolves
  -- to `used`. An entry still holding this exact offer inside its window cannot
  -- be any of those, so it is this guard that refused, and it resolves to the
  -- generic `invalid` instead.
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'stale');
  END IF;

  -- The whole entry, the notified stamp included, is read HERE: the DELETE
  -- below takes it with it, and after that nothing can tell whether staff were
  -- ever told this offer went unanswered. The read is deliberately unlocked
  -- against a concurrent sweep; the worst case is one duplicate staff mail.
  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The compare-and-swap, and the whole of this feature's replay protection.
  -- Every way an offer ends moves this value: accepting and declining delete
  -- the entry, re-offering replaces the stamp. So a link, a stale tab and a
  -- second click all fail here rather than in a revocation table that does not
  -- exist. `IS DISTINCT FROM` because a NULL stamp must compare unequal to
  -- everything rather than swallow the test three-valued.
  IF v_entry.seat_offer_sent_at IS NULL
     OR v_entry.seat_offer_sent_at IS DISTINCT FROM p_offer_sent_at THEN
    RETURN jsonb_build_object('kind', 'stale');
  END IF;

  -- The window is enforced HERE and not only in the token, because the in-app
  -- path carries no token at all: a parent pressing Accept on their My SOG card
  -- names an entry and nothing else.
  --
  -- THE WINDOW BINDS ACCEPT AND NOTHING ELSE, AND THAT ASYMMETRY IS THE POINT
  --
  -- The deadline exists to stop a seat being claimed after we have given up
  -- waiting and offered it to somebody else. Nothing about that reasoning
  -- reaches a DECLINE: a family saying "we cannot come" is giving something
  -- back, and there is no hour of the day when we would rather not know. A
  -- refusal there would be the database insisting a family keep a place they
  -- have just told us they do not want, purely because they answered late.
  --
  -- So the window is read once into a flag and tested only on the accept side.
  -- The flag rides back on the DECLINE result because the ROUTE has to tell an
  -- answer that beat the deadline from one that did not, even though the family
  -- does not. It is computed here rather than by the caller because this
  -- transaction is the only place the stamp and the clock are read together
  -- under the lock. The deadline is seat_offer_deadline, the one definition:
  -- five days, or sooner when the product's booking closes first.
  v_within_window := public.seat_offer_deadline(v_entry) > now();

  IF p_accept AND NOT v_within_window THEN
    RETURN jsonb_build_object(
      'kind',              'expired',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id
    );
  END IF;

  -- A DATE'S ENTRY IS ACCEPTED INTO ITS DATE, through the gates an admin's
  -- booking of it passes (bookable_dated_seat), and not the seat cap, for the
  -- reason below. A date that can no longer be had — every group cancelled
  -- its session, or the participant's last session still waits for its mark —
  -- is not a seat this offer can give, so the answer is stale and nothing is
  -- written. Its session having ended is already the expiry above: the offer
  -- lapses with it (seat_offer_deadline).
  IF p_accept AND v_entry.session_date IS NOT NULL THEN
    BEGIN
      PERFORM public.bookable_dated_seat(
        v_product_id, v_entry.participant_id, v_entry.session_date, true
      );
    EXCEPTION WHEN check_violation OR unique_violation THEN
      RETURN jsonb_build_object('kind', 'stale');
    END;
  END IF;

  -- Either answer takes the entry out of the line, which is a place given up
  -- on decline and a seat taken on accept — and the entry goes before a seat
  -- can start, since no seat starts beside an entry.
  DELETE FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;

  IF p_accept THEN
    -- The single group, resolved again at answer time rather than trusted from
    -- send time: an admin may have added or removed one while the family was
    -- deciding. If the answer is no longer unambiguous the seat is STILL
    -- granted and simply lands unassigned — we asked, they said yes, and a
    -- placement question is ours to sort out, not a reason to refuse them.
    SELECT count(*) INTO v_group_count
      FROM public.product_groups
     WHERE product_id = v_product_id;

    IF v_group_count = 1 THEN
      SELECT id INTO v_group_id
        FROM public.product_groups
       WHERE product_id = v_product_id;
    END IF;

    -- No seat-count gate, deliberately — the same capacity override
    -- promote_from_waitlist makes, with a stronger claim behind it: this seat
    -- was offered by name and accepted. A product that refilled in the meantime
    -- goes one over rather than taking back an invitation. The entry's customer
    -- accepted, so they started the seat, which carries the entry's booking,
    -- and on a dated entry holds the date the entry waited for.
    SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
      FROM public.start_seat(
        v_product_id, v_entry.participant_id, v_entry.customer_id,
        v_entry.booking_id, 'seat_offer_accepted', v_entry.customer_id, v_group_id,
        v_entry.session_date
      ) st;

    RETURN jsonb_build_object(
      'kind',              'accepted',
      'waitlist_entry_id', p_waitlist_entry_id,
      'seat_id',           v_seat_id,
      'enrollment_id',     v_enrollment_id,
      'product_id',        v_product_id,
      'group_id',          v_group_id,
      'customer_id',       v_entry.customer_id,
      'participant_id',    v_entry.participant_id
    );
  END IF;

  -- Declining gives up the place in line, exactly as leave_my_waitlist_spot
  -- does — a family who cannot come has no queue position to keep warm, and the
  -- staff mail this triggers is what turns their answer into the next family's
  -- invitation. Reachable after the window has closed as well as inside it,
  -- which is the whole of the asymmetry above. The two flags tell the caller
  -- which of the two it just did AND whether anybody has already been told this
  -- offer lapsed — and after the DELETE neither question has an answer left
  -- anywhere, because the entry that held both is gone.
  RETURN jsonb_build_object(
    'kind',              'declined',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id',        v_product_id,
    'customer_id',       v_entry.customer_id,
    'participant_id',    v_entry.participant_id,
    'within_window',     v_within_window,
    'already_notified',  v_entry.seat_offer_expiry_notified_at IS NOT NULL
  );
END;
$$;

COMMENT ON FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamp with time zone, p_accept boolean) IS 'A family''s answer to a seat offer on a waitlist entry, under the product gate lock. Compare-and-swap on p_offer_sent_at against the entry''s stored stamp: every way an offer ends moves that value or takes the entry away, so a used link, a stale tab and a superseded offer all come back ''stale'' (or ''not_found'' once the entry is gone) with no revocation table anywhere. The window — live while seat_offer_deadline(entry) > now(): five days, or sooner when the product''s booking closes first, or on a date''s entry its session ends — is re-checked here rather than trusted from the token, because the in-app path (a parent pressing Accept in My SOG) carries no token. THE WINDOW BINDS ACCEPT ALONE; an accept after it answers kind=expired with waitlist_entry_id and product_id and writes nothing. A DECLINE succeeds for as long as the entry exists, late or not: the deadline is there to stop a seat being claimed after we have offered it elsewhere, and none of that reasoning reaches a family giving a place back. THE DECLINED RESULT CARRIES TWO FLAGS AND THEY ANSWER DIFFERENT QUESTIONS. within_window says the answer beat the deadline. already_notified says seat_offer_expiry_notified_at was set when we read it — read before the DELETE, because the DELETE takes the column with it. The caller mails on within_window OR NOT already_notified, which skips the mail only where the no-response mail demonstrably went: expiry here is OBSERVED rather than scheduled, so an offer nobody looked at between its deadline and a late answer was never reported. The already_notified read is deliberately not locked against a concurrent sweep, so the worst case is one duplicate staff mail, which is the recoverable direction. THE PRODUCT IS RE-CHECKED BY ID ON THE LOCK: a MISSING product answers ''stale'' and grants nothing. That is the boundary of this function''s grandfathering — the TERMS the offer went out on survive an admin''s edit (the billing mode is deliberately not re-read), but the product''s own existence is not a term. That guard is also the one refusal that stays generic all the way out to the reader: every other ''stale'' resolves to ''used'' when the caller re-reads the entry, and only an entry still holding this exact live offer resolves to ''invalid''. ACCEPT deletes the entry and starts the seat through start_seat — cause seat_offer_accepted, started_by the entry''s customer, carrying the entry''s booking, in the participant''s enrollment (created if it is their first) — placed in the product''s single group, resolved again at answer time; if the product no longer has exactly one group the seat is still granted and lands unassigned — never on a product selling seats by session, which has exactly one group throughout. On a date''s entry the seat holds that date, and the accept is first held to the gates of an admin''s booking of it (bookable_dated_seat); a date that can no longer be had — every group cancelled it, or the participant''s last session waits for its mark — answers ''stale'' and writes nothing. It answers kind=accepted with waitlist_entry_id, seat_id, enrollment_id, product_id, group_id, customer_id and participant_id. There is no seat-count gate, deliberately: the same capacity override promote_from_waitlist makes, with a stronger claim behind it. DECLINE deletes the entry, matching leave_my_waitlist_spot, and answers kind=declined with waitlist_entry_id, product_id, customer_id, participant_id and the two flags, because none of it can be read afterwards. No EXECUTE grant to authenticated: the public landing route has no session to guard on — the signed token is the authorization — and the in-app route establishes the parent''s ownership before calling.';

CREATE OR REPLACE FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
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

COMMENT ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) IS 'Admin-gated promotion of a waitlist entry into a seat, under the product gate lock. Deletes the entry, offer stamps and all — an admin dragging an invited entry is honouring that offer by hand, which ends it, and the emailed link stops validating because its entry is gone — then starts the seat through start_seat: cause promoted_from_waitlist, started_by the acting admin, carrying the entry''s booking, in the participant''s enrollment on the product (created if it is their first), placed from its first instant in p_group_id when one is given (a group of another product is refused by the placement''s foreign key), else in the unassigned inbox — except a date''s entry, whose seat start_seat places in its product''s one group, a product selling seats by session having exactly one. A date''s entry is promoted into its date, held first to the gates of an admin''s booking of it (bookable_dated_seat, raising their refusals): the date on the plan, its session not ended, not every group cancelling it. No seat-count gate by design — promoting from a full waitlist is a deliberate capacity override. Returns kind=promoted with seat_id, enrollment_id, product_id and group_id, the group the seat was placed in (NULL for the inbox). An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop.';
