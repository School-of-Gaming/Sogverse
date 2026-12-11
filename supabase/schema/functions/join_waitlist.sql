--
-- Name: join_waitlist(uuid, uuid, uuid, text[], text, text, text, text, text, boolean, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product           public.products;
  v_entry_id          UUID;
  v_entry_ts          TIMESTAMPTZ;
  v_entry_date        DATE;
  v_seat_id           UUID;
  v_position          INTEGER;
  v_booking_id        UUID;
  v_is_parent         BOOLEAN;
  v_closes_at         TIMESTAMPTZ;
  v_starts_at         TIMESTAMPTZ;
  v_ends_at           TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Same audience gate as create_booking, and for the same reason: a
  -- queue is a promise of a seat, so it has to refuse exactly the seats the
  -- signup path would. See that function for why `=` rather than
  -- `IS NOT DISTINCT FROM`, and for why the parent-link arm is what keeps a
  -- parent from enrolling another adult.
  IF p_participant_id = p_customer_id THEN
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.parent_gamer
      WHERE parent_id = p_customer_id AND gamer_id = p_participant_id
    ) INTO v_is_parent;
    IF NOT v_is_parent THEN
      RAISE EXCEPTION 'customer % is not the parent of gamer %', p_customer_id, p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;

    IF NOT v_product.for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NOT v_product.waitlist_enabled THEN
    RAISE EXCEPTION 'waitlist is not enabled for this product'
      USING ERRCODE = 'check_violation';
  END IF;

  -- The booking window create_booking enforces: a place in line is a promise
  -- of a seat, so it closes when signing up does.
  v_closes_at := public.booking_closes_at(v_product);
  IF v_closes_at IS NOT NULL AND now() >= v_closes_at THEN
    RAISE EXCEPTION 'product is not accepting signups: booking has closed'
      USING ERRCODE = 'check_violation';
  END IF;

  -- THE DATE. A product selling seats by session keeps one line per date,
  -- and a place in it waits for that date's session; any other product's line
  -- names no date. An entry of the participant's whose session has ended waits
  -- for nothing, so it gives way here, before anything below reads the line.
  IF p_session_date IS NOT NULL
     AND NOT public.sells_seats_by_session(v_product.product_type) THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so a place in its line names no date', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  PERFORM public.drop_dead_waitlist_entry(p_product_id, p_participant_id);

  -- Idempotency: a place already in line, or a seat held now, is returned
  -- as-is, flagged so the caller can tell this apart from the INSERT below. An
  -- ended seat is history and does not count. A participant waits in one line
  -- of a product at a time, so a place held for another date is refused
  -- rather than returned as this one.
  SELECT id, session_date INTO v_entry_id, v_entry_date
    FROM public.waitlist_entries
   WHERE product_id = p_product_id
     AND participant_id = p_participant_id;

  IF FOUND THEN
    IF v_entry_date IS DISTINCT FROM p_session_date THEN
      RAISE EXCEPTION 'participant % is already waiting for the session of product % on %',
        p_participant_id, p_product_id, v_entry_date
        USING ERRCODE = 'unique_violation';
    END IF;

    RETURN jsonb_build_object(
      'waitlist_entry_id', v_entry_id,
      'seat_id', NULL,
      'waitlist_position', public.waitlist_position(v_entry_id),
      'status', 'waitlisted',
      'idempotent', TRUE
    );
  END IF;

  -- A seat that holds a booking up, as the gate in create_booking reads it
  -- (upcoming_seat_id): a seat started while this call queued on the lock
  -- counts. A dated seat whose session has ended, though its day runs on,
  -- does not, and ends here, so the gamer never holds it beside the place in
  -- line this call may file (end_passed_dated_seat).
  IF public.sells_seats_by_session(v_product.product_type) THEN
    PERFORM public.end_passed_dated_seat(p_product_id, p_participant_id);
  END IF;
  v_seat_id := public.upcoming_seat_id(p_product_id, p_participant_id);
  IF v_seat_id IS NOT NULL THEN
    -- Already holds a seat — not on the waitlist.
    RETURN jsonb_build_object(
      'waitlist_entry_id', NULL,
      'seat_id', v_seat_id,
      'waitlist_position', 0,
      'status', 'active',
      'idempotent', TRUE
    );
  END IF;

  -- A DATE'S LINE IS FOR A DATE THE FAMILY COULD BOOK BUT FOR ITS SEATS: the
  -- gates a family's booking of it passes (bookable_dated_seat — the plan
  -- holds it, booking it has not closed, not every group cancelled it, it is
  -- within the booking horizon, and the participant may book the trial at
  -- all), and it is full, its seat cap measured over its day as
  -- create_booking measures it. A date with room is booked, not waited for.
  IF public.sells_seats_by_session(v_product.product_type) THEN
    PERFORM public.bookable_dated_seat(p_product_id, p_participant_id, p_session_date, false);

    SELECT d.starts_at, d.ends_at INTO v_starts_at, v_ends_at
      FROM public.dated_seat_period(p_product_id, p_session_date) d;
    IF v_product.seat_count IS NULL
       OR public.count_held_seats(p_product_id, v_starts_at, v_ends_at) < v_product.seat_count THEN
      RAISE EXCEPTION 'the session of trial % on % has room, so it is booked rather than waited for',
        p_product_id, p_session_date
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- THE ENROLMENT CONDITIONS, below the idempotency return so a replay
  -- records nothing: the same enrolment agreed once. Raises check_violation
  -- naming any required document the caller did not agree to; otherwise writes
  -- one acceptance row per required document at its current version. Joining a
  -- queue IS the enrolment moment on this path — meeting the conditions for the
  -- first time at promotion would ask a family to agree at the moment they are
  -- least able to decline.
  --
  -- The customer is both the agreeing party and the actor, for the
  -- reason create_booking states.
  PERFORM public.record_required_consents(
    p_product_id, p_customer_id, p_participant_id, p_customer_id,
    p_consented_documents
  );

  -- Stamp the join time; order is derived from it, never stored as a rank.
  -- clock_timestamp(), NOT now(): now() is transaction_timestamp() (frozen at
  -- transaction start), so concurrent joins serialized on the gate lock can
  -- carry equal/inverted stamps and both compute rank 1. clock_timestamp()
  -- reads the wall clock at this statement — which runs under the lock, after
  -- the prior joiner committed — so stamps are monotonic with real join order.
  v_entry_ts := clock_timestamp();

  -- The request and its answers. Settled from the start, because there is no
  -- money to wait for, and with no purchase shape or currency for the same
  -- reason, which is what keeps it from reading as a payment marker.
  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, status, settled_at,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    school_of_gaming_marketing_opt_in, session_date
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, 'settled', v_entry_ts,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in, p_session_date
  )
  RETURNING id INTO v_booking_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, waitlisted_at, booking_id,
    session_date
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, v_entry_ts, v_booking_id,
    p_session_date
  )
  RETURNING id INTO v_entry_id;

  v_position := public.waitlist_position(v_entry_id);

  -- The one call that wrote a row. Everything that must happen exactly once per
  -- place in line keys on this.
  RETURN jsonb_build_object(
    'waitlist_entry_id', v_entry_id,
    'seat_id', NULL,
    'waitlist_position', v_position,
    'status', 'waitlisted',
    'idempotent', FALSE
  );
END;
$$;


--
-- Name: FUNCTION join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) IS 'Waitlist engine behind join_product_waitlist: gates the audience, refuses a product with the waitlist off or whose booking window has closed (booking_closes_at, the gate create_booking applies, checked before the idempotency return so a closed product answers a replay with the refusal too), and either inserts a waitlist entry stamped with clock_timestamp() or returns what is already there — the participant''s entry, or a seat of theirs that holds a booking up (upcoming_seat_id, the rule create_booking asks; an ended seat is history and does not count, and a dated seat whose session has ended, still holding the rest of its day, is ended here at once by end_passed_dated_seat, so a seat and a place in line are never held together). On a product selling seats by session the entry waits for p_session_date, and any other product refuses a date (check_violation). Before reading the line it deletes the participant''s dead entry, one whose date can no longer be booked (drop_dead_waitlist_entry). A participant waits in one line of a product at a time: an open entry for another date is refused with unique_violation, naming its date. A new place in a date''s line is held to the gates of a family''s booking of that date (bookable_dated_seat: the plan holds it, booking it has not closed, not every group cancelled it, it is within the booking horizon, the participant has not tried the trial and holds no other upcoming date of it, and their last session is marked), refused with their messages, and the date must be full — its seat cap reached over its day — or it is refused with check_violation, since a date with room is booked. Returns waitlist_entry_id (NULL when a seat is held), seat_id (set only when a seat is held), waitlist_position (its place in its own line, waitlist_position; 0 when a seat is held), status (waitlisted or active), and idempotent — false only on the call that inserted the entry, true on a call that recognised an existing one. Anything that must happen exactly once per place in line (the confirmation email) keys on idempotent=false; the flag is the only way to tell a replay apart, since both answers are otherwise identical. It takes p_consented_documents and calls record_required_consents just below the idempotency return, so joining a queue is held to the same enrolment conditions as taking a seat — a family that could queue unconsented would first meet the conditions at promotion, which is the moment they are least able to decline — and a replay records nothing, because it is the same enrolment agreed once. It names p_customer_id as the acceptance''s accepted_by as well as its customer, the parent having ticked the boxes themselves. The join''s UTM tag (p_utm_source … p_utm_term), School of Gaming mailing answer (p_school_of_gaming_marketing_opt_in, NULL when not asked) and date are written onto a settled booking it inserts, with no purchase shape and no currency because no money is involved, and the entry links to it through booking_id, where the Klaviyo waitlisted and enrolled events read them; a replay writes neither. No EXECUTE grant to anyone: the guarded wrapper is the only caller.';


--
-- Name: FUNCTION join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) FROM PUBLIC;


