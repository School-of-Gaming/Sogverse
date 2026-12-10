-- A product that sells its seats by session keeps a waitlist per date: an
-- entry waits for one date's session (waitlist_entries.session_date), and its
-- place in line is among the entries waiting for that date. A participant
-- holds one entry on a product, and never beside a seat on it that holds a
-- booking up, as on every other product: a dated seat whose session has ended
-- frees the gamer to wait for another date, and their join ends it at once,
-- so they never hold a seat and a place in line together.
--
-- An entry whose date can no longer be booked waits for nothing: its session
-- has ended, the plan no longer holds it, or every group has cancelled it.
-- Nothing sweeps it
-- away: it is dead when read (waitlist_entry_is_open, and the computed field
-- is_open beside the row), every reader of the line asks, and it gives way to
-- the participant's next join, booking or enrolment, which deletes it under
-- the product lock (drop_dead_waitlist_entry).
--
-- A family joins a date's line only for a date it could book but for its
-- seats: on the plan, its session not ended, within the booking horizon, and
-- full.

-- ---------------------------------------------------------------------------
-- An entry waits for one date.
-- ---------------------------------------------------------------------------

ALTER TABLE public.waitlist_entries ADD COLUMN session_date date;

COMMENT ON COLUMN public.waitlist_entries.session_date IS 'The date this place in line waits for, on a product that sells seats by session (sells_seats_by_session): the product-local calendar date that keys a session everywhere else, as on the seat it would become. Set exactly on those products'' entries, on the plan when written, and never moved (validate_waitlist_entry_date). Each date is its own line, ordered by waitlisted_at then id. The entry is open while that date''s session has not ended (waitlist_entry_is_open), and dead after it. NULL on every other entry, which waits for any seat of the product.';

COMMENT ON TABLE public.waitlist_entries IS 'A place in a product''s waitlist: a participant waiting for a seat, holding none. On a product that sells seats by session a place waits for one date (session_date), and each date is its own line; on any other product the product is one line. A line is ordered by waitlisted_at, then id. An entry is deleted when it leaves the line — the family leaves or declines an offer, an admin promotes or removes it, the family accepts an offer, or the waitlist is turned off — and its history goes with it. A demoted seat ends and files an entry in its place. An entry whose date''s session has ended is dead: every reader of the line asks waitlist_entry_is_open, and the participant''s next join, booking or enrolment deletes it (drop_dead_waitlist_entry). One entry per (product, participant), and none while the participant holds a seat on the product that holds its place (validate_waitlist_entry_has_no_seat, with its twin on seats).';

DROP INDEX public.idx_waitlist_entries_line;
CREATE INDEX idx_waitlist_entries_line ON public.waitlist_entries USING btree (product_id, session_date, waitlisted_at);

CREATE OR REPLACE FUNCTION public.validate_waitlist_entry_has_no_seat() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF public.upcoming_seat_id(NEW.product_id, NEW.participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'participant % holds a seat on product % that has not ended, so cannot wait for one',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_waitlist_entry_has_no_seat() IS 'Trigger on waitlist_entries: no entry for a participant who holds a seat on the product that holds a booking up (upcoming_seat_id) — one started while this write waited, or ended at an instant still to come, included; on a product selling seats by session, a dated seat whose session has not ended. The rule create_booking and join_waitlist ask, so the gate and the table agree. Refused with unique_violation. Twin of validate_seat_has_no_waitlist_entry, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';

CREATE OR REPLACE FUNCTION public.validate_seat_has_no_waitlist_entry() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- A seat that holds no booking up — ended, or dated and its session over —
  -- takes nobody's place in the line.
  IF NOT public.holds_booking_up(NEW.product_id, NEW.session_date, NEW.ended_at) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF EXISTS (
    SELECT 1
      FROM public.waitlist_entries w
     WHERE w.product_id = NEW.product_id
       AND w.participant_id = NEW.participant_id
  ) THEN
    RAISE EXCEPTION 'participant % is on the waitlist of product %: the entry leaves the line before a seat starts',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_has_no_waitlist_entry() IS 'Trigger on seats: no seat that holds a booking up (holds_booking_up) starts while the participant has a waitlist entry on the product, so a promotion or an accepted offer deletes the entry first. Refused with unique_violation. Twin of validate_waitlist_entry_has_no_seat, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';

CREATE FUNCTION public.validate_waitlist_entry_date() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.session_date IS DISTINCT FROM OLD.session_date THEN
      RAISE EXCEPTION 'a waitlist entry''s date does not move (entry %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- A product that does not exist is the foreign key's to refuse.
  SELECT p.product_type INTO v_product_type
    FROM public.products p
   WHERE p.id = NEW.product_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;

  IF public.sells_seats_by_session(v_product_type) <> (NEW.session_date IS NOT NULL) THEN
    RAISE EXCEPTION 'a waitlist entry on product % waits for a date exactly when the product sells seats by session', NEW.product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.session_date IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.planned_session_dates(NEW.product_id, NEW.session_date, NEW.session_date)
  ) THEN
    RAISE EXCEPTION 'product % has no session planned on %', NEW.product_id, NEW.session_date
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_waitlist_entry_date() IS 'Trigger on waitlist_entries, before an insert or a write of session_date: an entry waits for a date exactly when its product sells seats by session (sells_seats_by_session), and the plan (planned_session_dates) holds a session on that date when the entry is written. An entry''s date never moves. Refused with check_violation. The seat twin is validate_dated_seat. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_waitlist_entry_date() FROM PUBLIC;

CREATE TRIGGER trg_waitlist_entries_validate_date
  BEFORE INSERT OR UPDATE OF session_date ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.validate_waitlist_entry_date();

-- ---------------------------------------------------------------------------
-- Whether an entry is still waiting for something.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- A date's entry waits while the date can still be booked
  -- (dated_booking_closes_at) and some group still runs its session; a date
  -- the plan no longer holds names no session, and its entry waits for
  -- nothing.
  SELECT p_session_date IS NULL
      OR (
           COALESCE(
             public.dated_booking_closes_at(p_product_id, p_session_date) > clock_timestamp(),
             false
           )
           AND NOT public.product_session_is_cancelled(p_product_id, p_session_date)
         );
$$;

COMMENT ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) IS 'Whether a waitlist entry on a product, waiting for p_session_date, is still waiting for something: always, for an entry with no date, which waits for any seat of its product; for a date''s entry, while booking the date has not closed by the clock (dated_booking_closes_at: the end of the session the plan holds on that date, or of its product-local day when the session runs past midnight), and not while every group has the date cancelled (product_session_is_cancelled), which booking and accepting or promoting it refuse — an entry on it reads dead, and a restore brings it back to the line —, and never once the plan holds none there. A dead entry holds no place in line: every reader of the line asks this, and the participant''s next join or booking deletes it (drop_dead_waitlist_entry). Asked of the clock, as is_held_seat is, because the writers asking it hold the product lock and their now() predates it; VOLATILE because it reads the clock. SECURITY INVOKER over dated_booking_closes_at, catalogue facts every caller reads alike, and product_session_is_cancelled, one boolean about the date, and the two values it is handed, so it says nothing about an entry. Reachable by authenticated because the is_open computed field runs as its caller and asks it.';

REVOKE ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) TO service_role;

CREATE FUNCTION public.is_open(public.waitlist_entries) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $_$
  SELECT public.waitlist_entry_is_open(($1).product_id, ($1).session_date);
$_$;

COMMENT ON FUNCTION public.is_open(public.waitlist_entries) IS 'Whether this waitlist entry is still waiting for something (waitlist_entry_is_open): an entry with no date always is, and a date''s entry is until that date''s session has ended. A computed field, read or filtered on beside the entry''s columns as a seat''s is_held is, so no reader decides it against its own clock. It runs as its caller and decides from the row it is handed and catalogue facts every caller reads alike, so it says nothing about an entry the caller''s own read could not already see.';

REVOKE ALL ON FUNCTION public.is_open(public.waitlist_entries) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_open(public.waitlist_entries) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_open(public.waitlist_entries) TO service_role;

CREATE FUNCTION public.drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid) RETURNS void
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  DELETE FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id
     AND w.participant_id = p_participant_id
     AND NOT public.waitlist_entry_is_open(w.product_id, w.session_date);
$$;

COMMENT ON FUNCTION public.drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid) IS 'Internal: deletes the participant''s entry on the product when it is dead — its date''s session has ended (waitlist_entry_is_open) — so it gives way to their next place in line or seat on the product, which the one-entry-per-participant key and the seat-or-line exclusion would otherwise refuse. join_waitlist, create_booking and admin_enroll_participant call it under the product lock, before anything reads the line. An open entry is left alone. Granted to nobody.';

REVOKE ALL ON FUNCTION public.drop_dead_waitlist_entry(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- A place in line is counted in its own line.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.waitlist_position(p_waitlist_entry_id uuid) RETURNS integer
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- The line is the product's entries waiting for the same date — all of them
  -- on a product with no dates — ordered by (waitlisted_at, id). Entries of
  -- one date are open or dead together, so a dead entry has no place, and no
  -- open one counts a dead one ahead of it. waitlisted_at is NOT NULL, so
  -- neither comparison can go three-valued and swallow a peer.
  SELECT (SELECT count(*)::integer
            FROM public.waitlist_entries peer
           WHERE peer.product_id = me.product_id
             AND peer.session_date IS NOT DISTINCT FROM me.session_date
             AND (peer.waitlisted_at < me.waitlisted_at
                  OR (peer.waitlisted_at = me.waitlisted_at AND peer.id <= me.id)))
    FROM public.waitlist_entries me
   WHERE me.id = p_waitlist_entry_id
     AND public.waitlist_entry_is_open(me.product_id, me.session_date);
$$;

COMMENT ON FUNCTION public.waitlist_position(p_waitlist_entry_id uuid) IS 'Internal: an open entry''s place in its line, counted live — the entries of its product waiting for the same date (any date, on a product with none) ordered at or before it by (waitlisted_at, id) — so it shrinks as people ahead leave. NULL for an entry that does not exist or is dead (waitlist_entry_is_open). The one count every reader of a position asks: join_waitlist, get_waitlist_position and get_my_waitlist_positions. Granted to nobody.';

REVOKE ALL ON FUNCTION public.waitlist_position(p_waitlist_entry_id uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Joining a line takes a date on a product selling seats by session.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.join_product_waitlist(uuid, uuid, text[], text, text, text, text, text, boolean);
DROP FUNCTION public.join_waitlist(uuid, uuid, uuid, text[], text, text, text, text, text, boolean);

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

COMMENT ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) IS 'Waitlist engine behind join_product_waitlist: gates the audience, refuses a product with the waitlist off or whose booking window has closed (booking_closes_at, the gate create_booking applies, checked before the idempotency return so a closed product answers a replay with the refusal too), and either inserts a waitlist entry stamped with clock_timestamp() or returns what is already there — the participant''s entry, or a seat of theirs that holds a booking up (upcoming_seat_id, the rule create_booking asks; an ended seat is history and does not count, and a dated seat whose session has ended, still holding the rest of its day, is ended here at once by end_passed_dated_seat, so a seat and a place in line are never held together). On a product selling seats by session the entry waits for p_session_date, and any other product refuses a date (check_violation). Before reading the line it deletes the participant''s dead entry, one whose date can no longer be booked (drop_dead_waitlist_entry). A participant waits in one line of a product at a time: an open entry for another date is refused with unique_violation, naming its date. A new place in a date''s line is held to the gates of a family''s booking of that date (bookable_dated_seat: the plan holds it, booking it has not closed, not every group cancelled it, it is within the booking horizon, the participant has not tried the trial and holds no other upcoming date of it, and their last session is marked), refused with their messages, and the date must be full — its seat cap reached over its day — or it is refused with check_violation, since a date with room is booked. Returns waitlist_entry_id (NULL when a seat is held), seat_id (set only when a seat is held), waitlist_position (its place in its own line, waitlist_position; 0 when a seat is held), status (waitlisted or active), and idempotent — false only on the call that inserted the entry, true on a call that recognised an existing one. Anything that must happen exactly once per place in line (the confirmation email) keys on idempotent=false; the flag is the only way to tell a replay apart, since both answers are otherwise identical. It takes p_consented_documents and calls record_required_consents just below the idempotency return, so joining a queue is held to the same enrolment conditions as taking a seat — a family that could queue unconsented would first meet the conditions at promotion, which is the moment they are least able to decline — and a replay records nothing, because it is the same enrolment agreed once. It names p_customer_id as the acceptance''s accepted_by as well as its customer, the parent having ticked the boxes themselves. The join''s UTM tag (p_utm_source … p_utm_term), School of Gaming mailing answer (p_school_of_gaming_marketing_opt_in, NULL when not asked) and date are written onto a settled booking it inserts, with no purchase shape and no currency because no money is involved, and the entry links to it through booking_id, where the Klaviyo waitlisted and enrolled events read them; a replay writes neither. No EXECUTE grant to anyone: the guarded wrapper is the only caller.';

REVOKE ALL ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) FROM PUBLIC;

CREATE FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.assert_role('customer');

  -- Everything else — product lock, parent-of-gamer check, waitlist_enabled
  -- gate, the date's gates, idempotency, the consent gate, the
  -- clock_timestamp() ordering stamp, the entry's tag and answer — lives in
  -- the engine. This function's whole job
  -- is authorization plus pinning the actor to the session.
  RETURN public.join_waitlist(
    p_product_id, p_participant_id, (SELECT auth.uid()), p_consented_documents,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in, p_session_date
  );
END;
$$;

COMMENT ON FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) IS 'Guarded, authenticated-facing entry point for joining a product waitlist, returning join_waitlist''s answer. The customer is auth.uid(); the parent-of-gamer check, the date''s gates and the required-consent gate all live in join_waitlist. p_session_date is the date a place waits for on a product selling seats by session, as the product lists it, and NULL on any other. The UTM tag and School of Gaming mailing answer are written onto the booking a fresh join inserts. The waitlist route passes the tag only under the request''s marketing cookie consent; a parent calling this function directly can label only their own place in line, with values they typed themselves rather than ones read off a tracked visit, and the label grants nothing.';

REVOKE ALL ON FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- A place in line is a place in its own line.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) RETURNS integer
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

COMMENT ON FUNCTION public.get_waitlist_position(p_waitlist_entry_id uuid) IS 'The caller''s place in line on one waitlist entry: its place in its own line (waitlist_position — the entries waiting for the same date, ordered at or before it by (waitlisted_at, id)), and NULL for an entry that is dead (waitlist_entry_is_open). Owner-authorized — the purchasing parent or the one waiting — and NULL for an entry that does not exist or is not the caller''s, so it says nothing about ids that are not theirs. SECURITY DEFINER to count past the caller''s RLS; returns only the integer.';

CREATE OR REPLACE FUNCTION public.get_my_waitlist_positions() RETURNS TABLE(waitlist_entry_id uuid, waitlist_position integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  -- Each open place in its own line, recomputed live, so it shrinks as people
  -- ahead of them leave. A dead entry holds no place and is left out.
  SELECT mine.id, public.waitlist_position(mine.id)
    FROM public.waitlist_entries mine
   WHERE (mine.customer_id    = (SELECT auth.uid())
       OR mine.participant_id = (SELECT auth.uid()))
     AND public.waitlist_entry_is_open(mine.product_id, mine.session_date);
$$;

COMMENT ON FUNCTION public.get_my_waitlist_positions() IS 'Every open place in line the caller is party to (the purchasing parent or the one waiting), in one snapshot, as {waitlist_entry_id, waitlist_position}: its place in its own line (waitlist_position), a date''s on a product selling seats by session. An entry whose date''s session has ended (waitlist_entry_is_open) holds no place and is left out. SECURITY DEFINER to count past the caller''s RLS; returns only their own entry ids and an integer each.';

-- ---------------------------------------------------------------------------
-- A dead entry gives way to a seat.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product               public.products;
  v_closes_at             TIMESTAMPTZ;
  v_seats_taken           INTEGER;
  v_is_parent             BOOLEAN;
  v_booking_id            UUID;
  v_open_sessions         JSONB;
  v_confirmed             JSONB;
  v_starts_at             TIMESTAMPTZ;
  v_ends_at               TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- WHO IS IN THE SEAT, and whether this product admits them.
  --
  -- Plain `=`, deliberately not `IS NOT DISTINCT FROM`: two NULL ids are not a
  -- self seat, they are a caller with nothing to say, and the NULL comparison
  -- drops them into the ELSE branch where the parent-link check refuses them.
  -- Fail-closed falls out of the operator rather than out of a guard somewhere
  -- above.
  IF p_participant_id = p_customer_id THEN
    -- The adult's own seat. This function has no auth.uid() (service_role
    -- only), so "self" can only mean participant = the customer the route
    -- pinned to the session user — which is the same footing the parent-link
    -- check has always stood on.
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    -- Somebody else's seat. The parent-link requirement is what keeps "a
    -- parent can never enroll another adult" true: an unlinked adult fails here
    -- exactly as an unlinked child does.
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

  -- The booking window, booking_closes_at: open until the product's last
  -- session ends, and for ever on an open-ended club.
  v_closes_at := public.booking_closes_at(v_product);
  IF v_closes_at IS NOT NULL AND now() >= v_closes_at THEN
    RAISE EXCEPTION 'product is not accepting signups: booking has closed'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_product.registration_opens_at IS NOT NULL
     AND v_product.registration_opens_at > NOW() THEN
    RAISE EXCEPTION 'registration has not yet opened'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_currency NOT IN ('eur', 'gbp', 'usd') THEN
    RAISE EXCEPTION 'unsupported currency: %', p_currency
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_purchase_shape NOT IN (
    'subscription_monthly', 'single_payment', 'free', 'external'
  ) THEN
    RAISE EXCEPTION 'unsupported purchase shape: %', p_purchase_shape
      USING ERRCODE = 'check_violation';
  END IF;

  -- The already-enrolled gate. It has to refuse exactly what confirm_booking
  -- conflicts on — a seat that holds its place, or a place in line — or a
  -- signup can pass here, take the parent's money, and then be refused at
  -- confirmation with nothing to show for it. On a product selling seats by
  -- session that is a date whose session has not ended (upcoming_seat_id), so
  -- a gamer holds one upcoming booking at a time. A place in a date's line
  -- whose session has ended waits for nothing, so it gives way first
  -- (drop_dead_waitlist_entry), and every entry the gate then reads is open.
  PERFORM public.drop_dead_waitlist_entry(p_product_id, p_participant_id);

  IF public.upcoming_seat_id(p_product_id, p_participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'gamer % already holds a seat on this product', p_participant_id
      USING ERRCODE = 'unique_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.waitlist_entries w
     WHERE w.product_id = p_product_id
       AND w.participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'gamer % is already on this product''s waitlist', p_participant_id
      USING ERRCODE = 'unique_violation';
  END IF;

  -- THE PERIOD the seat would hold. A product selling seats by session is
  -- booked for one date, within the booking horizon (bookable_dated_seat), and
  -- the seat holds that date's day; any other product takes no date, and its
  -- seat starts now and stays open.
  IF public.sells_seats_by_session(v_product.product_type) THEN
    PERFORM public.bookable_dated_seat(p_product_id, p_participant_id, p_session_date, false);
    SELECT d.starts_at, d.ends_at INTO v_starts_at, v_ends_at
      FROM public.dated_seat_period(p_product_id, p_session_date) d;
  ELSIF p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so a booking names no date', p_product_id
      USING ERRCODE = 'check_violation';
  ELSE
    v_starts_at := now();
  END IF;

  -- Seat-count gate, for every shape, so an explicit cap on a no-charge product
  -- (the schema permits it, incl. municipality clubs) is honored. A parent's own
  -- seat counts here like anybody else's: the cap is on seats, not on children.
  -- Measured over the seat's period, so a dated product is full per date.
  IF v_product.seat_count IS NOT NULL THEN
    v_seats_taken := public.count_held_seats(p_product_id, v_starts_at, v_ends_at);
    IF v_seats_taken >= v_product.seat_count THEN
      RETURN jsonb_build_object('kind', 'full');
    END IF;
  END IF;

  -- THE ENROLMENT CONDITIONS. Every gate above has passed and a seat is
  -- available, so this signup is one the platform will accept — which is
  -- precisely when the product's required consents bind. Raises check_violation
  -- naming any document the caller did not agree to; otherwise writes one
  -- acceptance row per required document at that document's current version.
  -- Runs for EVERY purchase shape, the paid ones included: the parent agreed
  -- here, so the record belongs here. A no-op for the overwhelming majority of
  -- products, which require nothing.
  --
  -- The customer is BOTH the agreeing party and the actor on this path:
  -- a parent enrolling their own child ticked the boxes themselves, which is
  -- exactly what distinguishes these rows from the ones an admin writes through
  -- admin_enroll_participant.
  PERFORM public.record_required_consents(
    p_product_id, p_customer_id, p_participant_id, p_customer_id,
    p_consented_documents
  );

  IF p_purchase_shape = 'free' AND v_product.billing_mode <> 'free' THEN
    RAISE EXCEPTION 'product is not free'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Municipality clubs are invoiced off-platform: no Stripe, nothing to confirm
  -- later. Gated on billing_mode so a paid product can never be registered
  -- without payment.
  IF p_purchase_shape = 'external' AND v_product.billing_mode <> 'external_contract' THEN
    RAISE EXCEPTION 'product is not externally contracted'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Read before the new booking exists, so these are the OTHER bookings' Sessions.
  -- By (product, participant): a second guardian booking the same child counts.
  SELECT COALESCE(jsonb_agg(b.stripe_checkout_session_id), '[]'::jsonb)
    INTO v_open_sessions
    FROM public.bookings b
    WHERE b.product_id = p_product_id
      AND b.participant_id = p_participant_id
      AND b.status = 'pending'
      AND b.stripe_checkout_session_id IS NOT NULL
      AND b.checkout_closes_at > now();

  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, purchase_shape, currency,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    school_of_gaming_marketing_opt_in, session_date
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, p_purchase_shape, p_currency,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in, p_session_date
  )
  RETURNING id INTO v_booking_id;

  IF p_purchase_shape IN ('free', 'external') THEN
    v_confirmed := public.confirm_booking(v_booking_id);
    RETURN jsonb_build_object(
      'kind', CASE p_purchase_shape WHEN 'free' THEN 'free_active' ELSE 'external_active' END,
      'seat_id', v_confirmed->'seat_id',
      'enrollment_id', v_confirmed->'enrollment_id'
    );
  END IF;

  -- Paid shapes. The booking waits for the money and holds no seat. The caller
  -- expires the open Sessions listed here and creates the new one.
  RETURN jsonb_build_object(
    'kind', 'pending',
    'booking_id', v_booking_id,
    'open_checkout_sessions', v_open_sessions
  );
END;
$$;

COMMENT ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) IS 'The family self-enrollment gate: validates one signup against the product (audience, the booking window booking_closes_at, registration opening, currency, purchase shape, a seat that holds its place or an open waitlist entry already there — the participant''s dead entry, one whose date''s session has ended, is deleted first (drop_dead_waitlist_entry) — the date asked for, seat cap), records the required consents and writes the booking with the parent''s UTM tag, School of Gaming answer and date. A product that sells seats by session (sells_seats_by_session) is booked for one date: p_session_date is required for one and refused for any other product, and bookable_dated_seat refuses a date the plan holds no session on, one whose session has ended, one starting beyond trial_booking_horizon(), one every group cancelled, a participant marked present at a session of the product before, and one with an earlier session not yet marked; a date whose session has not ended refuses a second booking (upcoming_seat_id), so a gamer holds one upcoming booking at a time, and the cap is per date, count_held_seats over the date''s day. Free and external bookings are settled in the same transaction and return kind=free_active or kind=external_active with the seat_id and enrollment_id confirm_booking started. Paid shapes return kind=pending with booking_id and open_checkout_sessions, the session ids of any other pending booking for this product and participant whose Session is still open, for the route to expire; the seat waits for the Stripe webhook to call confirm_booking, and a pending booking holds no seat. A full product (count_held_seats at the cap) returns kind=full before any of it, because nobody enrolled. Holds the product row FOR UPDATE from its first statement, which is what makes the seat-cap count race-free against a concurrent signup. record_required_consents runs for EVERY purchase shape, because the parent agreed here, and an acceptance behind an abandoned Checkout is a harmless true statement; it names p_customer_id as accepted_by as well as customer, which tells these rows apart from the ones admin_enroll_participant writes. service_role only: this function has no auth.uid() and trusts the calling route to have pinned p_customer_id to the session user, and to pass the UTM tag only under marketing cookie consent.';

CREATE OR REPLACE FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type     public.product_type;
  v_billing_mode     public.billing_mode;
  v_for_gamers       boolean;
  v_for_parents      boolean;
  v_participant_role public.user_role;
  v_customer_id      uuid;
  v_seat_id          uuid;
  v_enrollment_id    uuid;
  v_auto_group_id    uuid;
  v_required_slugs   text[];
  v_booking_id       uuid;
BEGIN
  PERFORM public.assert_admin();
  -- FOR UPDATE: the automatic placement below counts this product's groups, and
  -- the lock is what stops that count from being taken against a group list
  -- another admin is in the middle of changing. Same lock, same order (product,
  -- then seats) as every other seat writer.
  SELECT product_type, billing_mode, for_gamers, for_parents
    INTO v_product_type, v_billing_mode, v_for_gamers, v_for_parents
    FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;
  -- The one shape whose seat cannot exist without a Stripe subscription, which
  -- comp-enrollment has no way to create. Every other combination — free clubs
  -- included — is the free camp and free event this function writes.
  IF v_product_type = 'consumer_club' AND v_billing_mode = 'paid' THEN
    RAISE EXCEPTION 'admin enrollment is not supported for subscription-billed consumer clubs'
      USING ERRCODE = 'check_violation';
  END IF;
  -- This function derives the customer rather than being told one, so "is this
  -- a self seat" is decided from the participant's ROLE. A `customer` profile
  -- is an adult taking a seat on their own account; every other role (and a
  -- participant who does not exist at all, whose role reads NULL and so fails
  -- this comparison) goes down the child path and is resolved through the
  -- parent link.
  SELECT role INTO v_participant_role
    FROM public.profiles WHERE id = p_participant_id;
  IF v_participant_role = 'customer' THEN
    IF NOT v_for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An adult pays for their own seat: they are the customer AND the
    -- participant.
    v_customer_id := p_participant_id;
  ELSE
    -- One parent per gamer is the current model; where a gamer somehow has
    -- several links, the oldest wins so the choice is deterministic rather than
    -- whatever the planner returned. Multi-parent reckoning is future work.
    SELECT parent_id INTO v_customer_id
      FROM public.parent_gamer
      WHERE gamer_id = p_participant_id
      ORDER BY created_at ASC
      LIMIT 1;
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'gamer % has no linked parent', p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT v_for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- THE DATE: a product selling seats by session is enrolled for one date the
  -- admin chose, refused as the family path refuses it but for the booking
  -- horizon, the seat limit and the once-per-trial rule; any other product
  -- takes no date, and its seat starts now and stays open.
  IF public.sells_seats_by_session(v_product_type) THEN
    PERFORM public.bookable_dated_seat(p_product_id, p_participant_id, p_session_date, true);
  ELSIF p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so an enrolment names no date', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- A DATED SEAT IS BOOKED, whoever books it, so cancelling one before its
  -- session is recorded on its booking either way. The admin's booking is
  -- settled at once and carries no purchase, no UTM tag and no marketing
  -- answer: it is the admin's request, not a family's visit or a family's
  -- answer. Every other product's comp-enrollment writes no booking.
  IF public.sells_seats_by_session(v_product_type) THEN
    INSERT INTO public.bookings (
      product_id, participant_id, customer_id, status, settled_at, session_date
    ) VALUES (
      p_product_id, p_participant_id, v_customer_id, 'settled', now(), p_session_date
    )
    RETURNING id INTO v_booking_id;
  END IF;
  -- AUTOMATIC PLACEMENT. A no-charge product with exactly one group has no
  -- placement decision left in it. A paid camp or event still lands in the
  -- unassigned inbox — money on the seat is what separates the two, and this
  -- function serves both.
  IF public.is_no_charge(v_billing_mode) THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
      INTO v_auto_group_id
      FROM (
        SELECT id FROM public.product_groups
         WHERE product_id = p_product_id
         LIMIT 2
      ) g;
  END IF;
  -- "Already enrolled" is the tables' to refuse, with unique_violation, which
  -- the route maps to 409: a second open seat in the enrollment, or a seat
  -- beside the participant's waitlist entry. A dated seat is never open, so
  -- its one upcoming booking at a time is refused above. A place in a date's
  -- line whose session has ended waits for nothing, so it gives way first.
  PERFORM public.drop_dead_waitlist_entry(p_product_id, p_participant_id);

  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      p_product_id, p_participant_id, v_customer_id, v_booking_id,
      'admin_enrolled', (SELECT auth.uid()), v_auto_group_id,
      p_session_date
    ) st;
  -- THE ENROLMENT CONDITIONS. The seat exists, so the product's
  -- required consents bind to it exactly as they would on a family signup —
  -- but the admin is not prompted and is never refused. Every required slug is
  -- supplied automatically from the product's own requirement set, so the gate
  -- passes by construction and its job here is the WRITE rather than the check;
  -- the family stays the customer, and the acting admin is stamped as the one
  -- who performed the act. A product requiring nothing leaves v_required_slugs
  -- NULL and the call is a no-op, which is every product but one.
  SELECT array_agg(prc.document_slug ORDER BY prc.document_slug)
    INTO v_required_slugs
    FROM public.product_required_consents prc
   WHERE prc.product_id = p_product_id;
  PERFORM public.record_required_consents(
    p_product_id, v_customer_id, p_participant_id, (SELECT auth.uid()),
    v_required_slugs
  );
  RETURN jsonb_build_object(
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'customer_id', v_customer_id
  );
END;
$$;

COMMENT ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated comp-enrollment: starts a seat for a participant on a product (start_seat, cause admin_enrolled, started_by the acting admin), in their enrollment there, created if it is their first, bypassing payment, seat caps and registration windows by design. Returns seat_id, enrollment_id and customer_id. Refuses only a paid consumer club — the one shape whose seat requires a Stripe subscription this function cannot create; free clubs enroll like any free camp or event. A product that sells seats by session (sells_seats_by_session) is enrolled for one date: p_session_date is required for one and refused for any other product, and bookable_dated_seat refuses what the family path refuses except the booking horizon, the seat limit and the once-per-trial rule, which an admin overrides — a date with no planned session, one whose session has ended or that every group cancelled, a gamer already holding a date whose session has not ended, and one with an earlier session behind them, placed in a group that did not cancel it and not yet marked at it, who is enrolled again once it is marked. Such an enrolment is booked: it writes the seat''s booking first, settled at once, with the session_date and no purchase shape, currency, UTM tag or marketing answer, since it is the admin''s request rather than a family''s visit, so a dated seat an admin enrolled is cancelled before its session on its booking exactly as a family''s is. Every other product''s comp-enrollment writes no booking. It enforces the audience: a customer profile takes a seat as their own customer and needs for_parents, anyone else is resolved through the parent link and needs for_gamers. It places the seat automatically, for the seat''s period, when the product charges nothing (billing_mode free or external_contract) AND has exactly one group, matching the family self-enrollment path; a PAID camp or event lands in the unassigned inbox, as does any product with zero or several groups, and whether the single group has a gedu assigned is not consulted. That placement is why the product read takes FOR UPDATE — the group count has to be taken under the same lock the group editor holds. A participant who already holds a seat on the product, or waits on its waitlist, is refused by the tables with unique_violation; an entry of theirs whose date''s session has ended waits for nothing and is deleted first (drop_dead_waitlist_entry). It is the THIRD door into record_required_consents, and the only one that neither prompts nor refuses: admins are trusted, a comp-enrollment is arranged with the family off-platform, so every slug in the product''s requirement set is supplied automatically and the acceptance rows are written on the family''s behalf — customer_id the family''s, accepted_by the acting admin''s auth.uid(). It runs AFTER the seat starts, so an acceptance exists only where a seat does. There is no consent argument on this function or on the route above it: nothing about the Add button''s behaviour differs on a consent-requiring product.';

-- ---------------------------------------------------------------------------
-- The readers of the line read the open entries.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) RETURNS TABLE(product_id uuid, held_count integer, waitlist_count integer)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         public.count_held_seats(p.id, now(), NULL),
         (SELECT COUNT(*)::integer
            FROM public.waitlist_entries w
           WHERE w.product_id = p.id
             AND public.waitlist_entry_is_open(w.product_id, w.session_date))
    FROM public.products p
   WHERE p.id = ANY (p_product_ids)
   ORDER BY p.id;
$$;

COMMENT ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) IS 'Per product asked for that exists: held_count, the seats holding their place now (count_held_seats from now, open-ended — every seat that holds its place), the number a club''s seat cap is measured against and the parent-facing counter shows; and waitlist_count, its open waitlist entries (waitlist_entry_is_open). On a product that sells seats by session held_count is every date still held and waitlist_count every date''s line together, which no cap is measured against; its per-date counts are get_session_seat_counts. SECURITY DEFINER because it is an aggregate over other families'' seats and entries, which no caller may read: it hands back the two numbers alone, identical for every caller, anon included, as the public rollup it replaces did. A live view subscribes to product_seat_changes and reads this again.';

CREATE OR REPLACE FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) RETURNS TABLE(customer_id uuid, snapshot jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         jsonb_build_object(
           'profile', jsonb_build_object(
             'id',                p.id,
             'email',             p.email,
             'first_name',        p.first_name,
             'last_name',         p.last_name,
             'phone',             p.phone,
             'locale',            p.locale,
             'spoken_languages',  to_jsonb(p.spoken_languages),
             'currency',          p.currency,
             'created_at',        p.created_at,
             'email_verified_at', p.email_verified_at,
             'home_location', (
               SELECT jsonb_build_object(
                        'id',           l.id,
                        'name',         l.name,
                        'country_code', l.country_code
                      )
                 FROM public.locations l
                WHERE l.id = p.home_location_id
             )
           ),
           'attribution', jsonb_build_object(
             'utm_source',                     p.utm_source,
             'utm_medium',                     p.utm_medium,
             'utm_campaign',                   p.utm_campaign,
             'utm_content',                    p.utm_content,
             'utm_term',                       p.utm_term,
             'signup_intent_kind',             p.signup_intent_kind,
             'signup_intent_id',               p.signup_intent_id,
             'registration_marketing_consent', p.registration_marketing_consent
           ),
           'gamers', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'birth_year',  gp.birth_year,
                        'gender',      gp.gender,
                        'minecraft',   EXISTS (
                                         SELECT 1
                                           FROM public.minecraft_accounts m
                                          WHERE m.user_id = gp.user_id
                                            AND m.minecraft_username IS NOT NULL
                                       ),
                        'roblox',      EXISTS (
                                         SELECT 1
                                           FROM public.roblox_accounts r
                                          WHERE r.user_id = gp.user_id
                                            AND r.roblox_username IS NOT NULL
                                       )
                      )
                      ORDER BY gp.birth_year, gp.user_id
                    )
               FROM public.parent_gamer pg
               JOIN public.gamer_profiles gp ON gp.user_id = pg.gamer_id
              WHERE pg.parent_id = p.id
           ), '[]'::jsonb),
           -- The seats the parent pays for that hold their place now, started
           -- or still to start, so a trial booked weeks ahead is on the profile
           -- from booking. An ended seat is history, which the lists and the
           -- events keep.
           'seats', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',            s.id,
                        'enrollment_id', s.enrollment_id,
                        'product',       public.klaviyo_product_document(s.product_id)
                      )
                      ORDER BY s.started_at, s.id
                    )
               FROM public.seats s
              WHERE s.customer_id = p.id
                AND public.is_held_seat(s.ended_at)
           ), '[]'::jsonb),
           'waitlist_entries', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',      w.id,
                        'product', public.klaviyo_product_document(w.product_id)
                      )
                      ORDER BY w.waitlisted_at, w.id
                    )
               FROM public.waitlist_entries w
              WHERE w.customer_id = p.id
                AND public.waitlist_entry_is_open(w.product_id, w.session_date)
           ), '[]'::jsonb),
           'subscriptions', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'seat_id',            fs.seat_id,
                        'current_period_end', fs.current_period_end
                      )
                      ORDER BY fs.created_at, fs.id
                    )
               FROM public.family_subscriptions fs
              WHERE fs.customer_id = p.id
                AND fs.ended_at IS NULL
           ), '[]'::jsonb),
           'payments', (
             SELECT jsonb_build_object(
                      'first_at',      min(pay.created_at),
                      'last_at',       max(pay.created_at),
                      'lifetime_cents', COALESCE((
                        SELECT jsonb_object_agg(per.currency, per.total)
                          FROM (
                            SELECT pay2.currency, sum(pay2.amount_cents) AS total
                              FROM public.payments pay2
                             WHERE pay2.customer_id = p.id
                               AND pay2.purpose <> 'reservation_duplicate'::public.payment_purpose
                             GROUP BY pay2.currency
                          ) AS per
                      ), '{}'::jsonb)
                    )
               FROM public.payments pay
              WHERE pay.customer_id = p.id
                AND pay.purpose <> 'reservation_duplicate'::public.payment_purpose
           )
         )
    FROM public.profiles p
   WHERE p.id = ANY (p_customer_ids)
     AND p.role = 'customer'::public.user_role;
$$;

COMMENT ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) IS 'The single definition of what Klaviyo is told about a parent: one row per named id that is a parent (role customer), and none for any other — a parent deleted, an account promoted to gedu, or one that was never a parent — which tells the sync to delete that Klaviyo profile, or never create it. `profile`: id, email, names, phone, locale, spoken_languages, currency, created_at, email_verified_at and home_location ({id, name, country_code}, null when unset; the canonical name only). `attribution`: the five utm_* values, signup_intent_kind and signup_intent_id, and registration_marketing_consent — all write-once. `gamers`: every linked gamer as {birth_year, gender, minecraft, roblox}, the last two whether a username is linked — no name and no birth month. `seats`: every seat the parent pays for that holds its place now (is_held_seat), started or still to start, so a trial booked ahead is on the profile from booking, as {id, enrollment_id, product}, product being klaviyo_product_document; an ended seat is left out. `waitlist_entries`: every open place in line the parent holds (waitlist_entry_is_open: an entry whose date''s session has ended is left out) as {id, product}, in line order. `subscriptions`: every subscription that has not ended with its seat as {seat_id, current_period_end}. `payments`: {first_at, last_at, lifetime_cents}, lifetime_cents an object of summed amount_cents per currency, refunded duplicates (reservation_duplicate) left out of all three. Gamer facts and the parent''s phone are in it, so it is for the service role alone.';

CREATE OR REPLACE FUNCTION public.get_product_groups_with_details(p_product_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_groups     jsonb;
  v_unassigned jsonb;
  v_waitlist   jsonb;
BEGIN
  PERFORM public.assert_admin();

  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id) THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(jsonb_agg(g ORDER BY g->>'created_at', g->>'id'), '[]'::jsonb)
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',            pg.id,
        'name',          pg.name,
        'created_at',    pg.created_at,
        -- One pill per CURRENT period: the panel edits who is on the group now,
        -- and an ended period is history it has no control over. The
        -- assignment ROLE rides each pill, which is what the groups panel's
        -- role select reads and writes back through apply_group_changes. This
        -- panel is the permanent-assignment editor; the session-card staffing
        -- editor is a different tool and deliberately does not link to it.
        'gedus', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         gp.id,
                     'first_name', gp.first_name,
                     'email',      gp.email,
                     'role',       ga.role
                   )
                   ORDER BY ga.created_at, gp.id
                 )
            FROM public.gedu_group_assignments ga
            JOIN public.profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        -- The group's trainee seats, which the panel places and removes
        -- through apply_group_changes. No role: a trainee is not paid.
        'trainees', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         tp.id,
                     'first_name', tp.first_name,
                     'email',      tp.email
                   )
                   ORDER BY t.created_at, tp.id
                 )
            FROM public.gedu_group_trainees t
            JOIN public.profiles tp ON tp.id = t.gedu_id
           WHERE t.group_id = pg.id
        ), '[]'::jsonb),
        -- The seats placed in the group now, in the order they were placed.
        'members', COALESCE((
          SELECT jsonb_agg(
                   public.group_panel_person_document(m.participant_id, m.customer_id)
                   || jsonb_build_object(
                        'seat_id',         m.seat_id,
                        'enrollment_id',   s.enrollment_id,
                        'seat_started_at', m.seat_started_at,
                        'placed_at',       m.placed_at,
                        -- The demote/remove dialogs' condition, resolved
                        -- server-side so the panel needs no round trip per
                        -- chip. The join leaves a cancelled subscription out,
                        -- so this is "live", not "ever existed".
                        'has_live_subscription', (fs.id IS NOT NULL),
                        -- The promote dialog's condition: money once arrived
                        -- for this seat.
                        'has_payment_marker', EXISTS (
                          SELECT 1 FROM public.bookings paid
                           WHERE paid.id = s.booking_id
                             AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                        ),
                        -- The staff-only note on the member in this group.
                        'note',                       gn.note,
                        'note_updated_by_first_name', ned.first_name
                      )
                   ORDER BY m.placed_at, m.seat_id
                 )
            FROM public.group_members_now(pg.id) m
            JOIN public.seats s ON s.id = m.seat_id
            -- seat_id is UNIQUE there, so this cannot fan the row out.
            LEFT JOIN public.family_subscriptions fs
                   ON fs.seat_id = m.seat_id
                  AND fs.status <> 'cancelled'
            -- Keyed on exactly (group_id, participant_id), so this cannot fan
            -- the row out; profiles.id behind it is a primary key.
            LEFT JOIN public.gamer_group_notes gn
                   ON gn.group_id       = pg.id
                  AND gn.participant_id = m.participant_id
            LEFT JOIN public.profiles ned ON ned.id = gn.updated_by
        ), '[]'::jsonb)
      ) AS g
        FROM public.product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  -- The unassigned inbox: live seats with no open placement, oldest first.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(u.participant_id, u.customer_id)
           || jsonb_build_object(
                'seat_id',               u.seat_id,
                'enrollment_id',         s.enrollment_id,
                'seat_started_at',       u.seat_started_at,
                'has_live_subscription', (fs.id IS NOT NULL),
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = s.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                )
              )
           ORDER BY u.seat_started_at, u.seat_id
         ), '[]'::jsonb)
    INTO v_unassigned
    FROM public.unplaced_seats_now(p_product_id) u
    JOIN public.seats s ON s.id = u.seat_id
    LEFT JOIN public.family_subscriptions fs
           ON fs.seat_id = u.seat_id
          AND fs.status <> 'cancelled';

  -- The open waitlist, line by line: a product selling seats by session keeps
  -- one line per date, so the entries are ordered by their date and then in
  -- each line's order (waitlisted_at, id), and a position is the index within
  -- the date's run + 1, computed client-side — never stored. An entry whose
  -- date's session has ended waits for nothing and is left out
  -- (waitlist_entry_is_open). An entry holds no
  -- seat, so it carries no subscription. has_payment_marker decides something
  -- here: a demote files the ended seat's booking on the entry, so a family
  -- that paid and was later demoted has a paid shape, where one that only ever
  -- queued has none. The two seat-offer stamps are read by the waitlist card,
  -- and beside them seat_offer_deadline, the instant the offer lapses, from
  -- seat_offer_deadline(): the card compares it with the clock and never
  -- derives a deadline of its own.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(w.participant_id, w.customer_id)
           || jsonb_build_object(
                'waitlist_entry_id', w.id,
                'session_date',      w.session_date,
                'waitlisted_at',     w.waitlisted_at,
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = w.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                ),
                'seat_offer_sent_at',            w.seat_offer_sent_at,
                'seat_offer_expiry_notified_at', w.seat_offer_expiry_notified_at,
                'seat_offer_deadline',           public.seat_offer_deadline(w)
              )
           ORDER BY w.session_date NULLS FIRST, w.waitlisted_at, w.id
         ), '[]'::jsonb)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id
     AND public.waitlist_entry_is_open(w.product_id, w.session_date);

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'groups',     v_groups,
    'unassigned', v_unassigned,
    'waitlist',   v_waitlist
  );
END;
$$;

COMMENT ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) IS 'Admin-gated snapshot behind the product Groups panel: each group with its current gedus (one per current assignment period, each with its role, which the panel''s per-pill role select reads and writes back through apply_group_changes), its trainees ({id, first_name, email}, in placement order) and its `members`, the seats placed in it now (group_members_now) in placement order; `unassigned`, the live seats with no open placement (unplaced_seats_now), oldest first; and `waitlist`, the product''s open waitlist entries (waitlist_entry_is_open), ordered by the date each waits for and then in the line''s (waitlisted_at, id) order, so each date''s line is one run. Every item carries the person it is about (group_panel_person_document): participant_* (whoever holds the place, Minecraft and Roblox identities included, so the panel can show whichever the product''s topic is about — the topic itself is not emitted, since the page holds the product row), the first-linked parent''s parent_first_name/parent_last_name/parent_email on a child, and participant_email on an adult. A member and an inbox item are a SEAT: seat_id, enrollment_id, seat_started_at, has_live_subscription (its subscription, a cancelled one left out, so live rather than ever-existed) and has_payment_marker (its booking is a paid shape — money once arrived for it); a member adds placed_at (when it entered this group) and the staff-only note with note_updated_by_first_name. A waitlist item is an ENTRY: waitlist_entry_id, session_date (the date it waits for, on a product selling seats by session, else NULL), waitlisted_at, has_payment_marker (the booking it joined with, or the one of the seat a demote ended) and the two seat-offer stamps, seat_offer_sent_at and seat_offer_expiry_notified_at; an entry holds no seat, so it carries no subscription. Beside them the item carries seat_offer_deadline, the instant the offer lapses, from seat_offer_deadline(); NULL on an entry never offered a seat. This panel is the PERMANENT assignment editor; the session card''s staffing editor is a different tool, and nothing links the two, deliberately.';

-- ---------------------------------------------------------------------------
-- Klaviyo hears the session a date's place in line waits for.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.klaviyo_waitlist_entry_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_booking public.bookings;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_klaviyo_profiles(ARRAY[OLD.customer_id]);
    RETURN NULL;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY[NEW.customer_id]);

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    -- A waitlist join is the booking on this path, so its entry carries the
    -- answer exactly as a seat taken at once does. An entry a demotion filed
    -- carries the booking of the seat that ended, which that seat names, and
    -- records null. The UTM tag is the visit that made the booking, read on
    -- every filing, as enrolled reads it. A date's entry waits for one
    -- session, whose start it carries as a dated seat's enrolled does; every
    -- other entry has none. The plan holds the date when the entry is filed
    -- (validate_waitlist_entry_date).
    PERFORM public.enqueue_klaviyo_event(
      'waitlisted'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.waitlisted_at,
      jsonb_build_object(
        'utm_source',       v_booking.utm_source,
        'utm_medium',       v_booking.utm_medium,
        'utm_campaign',     v_booking.utm_campaign,
        'utm_content',      v_booking.utm_content,
        'utm_term',         v_booking.utm_term,
        'marketing_opt_in', CASE
                              WHEN NOT EXISTS (
                                     SELECT 1 FROM public.seats s
                                      WHERE s.booking_id = NEW.booking_id
                                   )
                              THEN v_booking.school_of_gaming_marketing_opt_in
                            END,
        'session_starts_at', CASE WHEN NEW.session_date IS NOT NULL
                                  THEN (SELECT sp.starts_at
                                          FROM public.planned_session_period(
                                                 NEW.product_id, NEW.session_date
                                               ) sp)
                             END
      )
    );
  END IF;

  IF NEW.seat_offer_sent_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.seat_offer_sent_at IS NULL) THEN
    PERFORM public.enqueue_klaviyo_event(
      'seat_offered'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.seat_offer_sent_at
    );
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_waitlist_entry_changed() IS 'Trigger on waitlist_entries, after an insert, a delete, or an update of seat_offer_sent_at that changes it: files the entry''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<entry id>`. waitlisted when an entry is inserted, at its waitlisted_at, with the booking''s UTM tag, its School of Gaming marketing answer when the booking is the waitlist join itself rather than the booking of a seat a demotion ended, and on an entry waiting for a date (session_date) that date''s session''s start (planned_session_period), as a dated seat''s enrolled carries it; null on every other entry. seat_offered when a seat offer is first stamped on the entry. Granted to nobody.';

COMMENT ON COLUMN public.klaviyo_event_outbox.facts IS 'The facts of the moment, as they stood when the event was filed. enrolled: seat_holder (parent or gamer), gamer_birth_year and gamer_gender (null on a parent''s own seat), the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the seat''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the booking itself, null on every later activation and on a move), and session_starts_at (the seat''s start on a trial, its booked session''s start; null on every other product). session: attended, session_date, session_starts_at, and the same seat_holder, gamer_birth_year and gamer_gender. cancelled: the same seat_holder, gamer_birth_year and gamer_gender, and reason (the seat''s end_reason, or moved when a held seat moved to another product and the event names the product it left). waitlisted: the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the row''s booking, marketing_opt_in (its school_of_gaming_marketing_opt_in on the waitlist join itself, null when a seat is demoted onto the waitlist), and session_starts_at (on an entry waiting for a date, that date''s session''s start; null on every other entry). Empty for account_created and seat_offered.';

-- A waitlist join filed before this migration and not yet sent goes out with the
-- property too, null: no entry waited for a date before it.
UPDATE public.klaviyo_event_outbox e
   SET facts = e.facts || jsonb_build_object('session_starts_at', NULL)
 WHERE e.kind = 'waitlisted'::public.klaviyo_event_kind
   AND NOT e.facts ? 'session_starts_at';
