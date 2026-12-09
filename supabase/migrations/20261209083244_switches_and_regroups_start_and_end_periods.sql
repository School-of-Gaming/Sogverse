-- A club switch, a move and a regroup start and end periods, and the seat
-- gates ask one named question.
--
-- WHAT THIS CHANGES
--
--  1. is_held_seat(ended_at): whether a seat holds its place — started or
--     still to come, and not ended by the clock when asked. Capacity and every gate a seat writer
--     checks under the product lock ask it; is_live_seat stays the question
--     readers ask about now. count_live_seats becomes count_held_seats, the
--     stored counter is refreshed by the same rule, and the gates that spelled
--     the rule out inline call it.
--  2. admin_switch_club replaces admin_move_participation and admin_move_seat
--     replaces admin_move_unsubscribed_participation: each ends the seat and
--     starts one on the target product's enrollment, and the switch moves the
--     subscription row to the new seat.
--  3. apply_group_changes: a seat moved between groups ends one placement and
--     starts the next; a gedu assignment period records its causes and the
--     admin who acted. Its moves argument is renamed for the seats it names.

-- ---------------------------------------------------------------------------
-- 1. Holding a place
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.is_held_seat(p_ended_at timestamptz) RETURNS boolean
    LANGUAGE sql VOLATILE
    SET search_path TO ''
    AS $$
  SELECT p_ended_at IS NULL OR p_ended_at > clock_timestamp();
$$;

COMMENT ON FUNCTION public.is_held_seat(p_ended_at timestamptz) IS 'Whether a seat whose period ends at p_ended_at holds its place on the product: it has not ended by the clock at the moment of asking (clock_timestamp()) — it is open, or ends at an instant still to come — whether it has started or is still to start. The question capacity and the seat writers'' gates ask: the seat cap (count_held_seats, product_seat_counts), whether a participant already holds a seat, and the exclusion between a seat and a waitlist entry. A writer asks under the product lock, and its now() is its transaction''s start, which predates the lock, so neither side of the question can be asked of now(). The start is not asked at all: a seat another writer started while this one queued began after this one''s now(), is not yet live to it (is_live_seat), and yet holds its place. The end is asked of the clock: writers stamp an end with their own now(), so a seat another writer ended while this one queued can carry an end later than this one''s now(), and read against now() it would still hold its place — a paid booking confirmed as a duplicate, a rejoin refused, a place counted twice. The clock when asked is past every end a committed writer stamped and every end this transaction stamped itself, so none of those seats holds its place. Readers asking who is in the club now — rosters, access — ask is_live_seat. VOLATILE because it reads the clock.';

REVOKE ALL ON FUNCTION public.is_held_seat(p_ended_at timestamptz) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_held_seat(p_ended_at timestamptz) TO service_role;

COMMENT ON FUNCTION public.is_live_seat(p_started_at timestamptz, p_ended_at timestamptz) IS 'Whether a seat with this period is live now: started at or before now() and not yet ended at now(). The question readers ask — rosters, access, who is in the club now — rather than restating it, and never ended_at IS NULL alone, since a period may start or end at an instant still in the future. now() is the transaction''s start, so a writer holding the product lock does not ask it: seats other writers started or ended while it queued are dated after its now(), so one started there is not yet live to it and one ended there still is. Capacity and the writers'' gates ask is_held_seat, whether a seat holds its place, which reads the clock for the end and does not ask about the start.';

CREATE FUNCTION public.count_held_seats(p_product_id uuid) RETURNS integer
    LANGUAGE sql VOLATILE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at);
$$;

COMMENT ON FUNCTION public.count_held_seats(p_product_id uuid) IS 'The seats on a product that hold their place (is_held_seat) — the number its seat cap is measured against, asked by a writer holding the product lock. A waitlist entry and a pending booking hold no seat and are not counted. service_role only.';

REVOKE ALL ON FUNCTION public.count_held_seats(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.count_held_seats(p_product_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.refresh_product_seat_counts(p_product_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_active     INTEGER;
  v_waitlist   INTEGER;
BEGIN
  -- is_held_seat, as the cap is measured: a trigger runs inside the writer's
  -- transaction, whose now() predates the product lock, so "live now" would
  -- leave out a seat another writer started while this one queued and the
  -- stored count would come out one short, and count one another writer
  -- ended while it queued.
  SELECT COUNT(*)
    INTO v_active
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at);

  SELECT COUNT(*)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id;

  INSERT INTO public.product_seat_counts (
    product_id, active_count, waitlist_count, updated_at
  )
  VALUES (p_product_id, v_active, v_waitlist, NOW())
  ON CONFLICT (product_id) DO UPDATE SET
    active_count    = EXCLUDED.active_count,
    waitlist_count  = EXCLUDED.waitlist_count,
    updated_at      = EXCLUDED.updated_at;
END;
$$;

COMMENT ON FUNCTION public.refresh_product_seat_counts(p_product_id uuid) IS 'Rewrites a product''s product_seat_counts row: active_count the seats that hold their place (is_held_seat, the rule the seat cap is measured by), waitlist_count its waitlist entries. Called by the triggers on seats and waitlist_entries. service_role only.';

COMMENT ON TABLE public.product_seat_counts IS 'Per product, the seats that hold their place and the entries waiting, kept by triggers on seats (insert, an end, a delete) and waitlist_entries (insert, delete) through refresh_product_seat_counts, so the parent-facing counter can subscribe to it live. A seat counts when is_held_seat holds at the moment of the write that refreshed the row — the rule the seat cap is measured by. A seat dated to start in the future holds its place from when it is written, so only an END at an instant still in the future when written leaves this row stale, counting the seat after it has ended until the next write on the product: the first writer of a future end must replace this table with a count derived when read.';

COMMENT ON TABLE public.seats IS 'A seat held on a product, as a PERIOD within its enrollment: [started_at, ended_at), ended_at NULL while it is open. Live now is is_live_seat(started_at, ended_at), never ended_at IS NULL alone, because a period may start or end at an instant still in the future; the seat cap and the writers'' gates ask instead whether a seat holds its place, is_held_seat(ended_at). A seat that ends is kept, never deleted, so the history of who held a seat in which club survives; leaving and rejoining adds a new seat to the same enrollment. No two seats of one enrollment overlap, closed ones included, and at most one is open (validate_seat_periods and uq_seats_open_per_enrollment); its start never moves and its end is set once. A club switch or a move ends the seat and starts one on the other product''s enrollment, so a seat never changes product. product_id and participant_id are its enrollment''s, carried because capacity, rosters and policies filter on them, and held equal to it by the composite foreign key. A seat may not end while a placement of it is open or runs past its end (validate_seat_end_after_placements), and no seat that holds its place exists beside a waitlist entry of the same participant on the product (validate_seat_has_no_waitlist_entry). Deleted only by an erasure (guard_seat_delete), so a product or a profile still holding seats is not deleted outside one.';

COMMENT ON TABLE public.waitlist_entries IS 'A place in a product''s waitlist: a participant waiting for a seat, holding none. The line is ordered by waitlisted_at, then id. An entry is deleted when it leaves the line — the family leaves or declines an offer, an admin promotes or removes it, the family accepts an offer, or the waitlist is turned off — and its history goes with it. A demoted seat ends and files an entry in its place. One entry per (product, participant), and none while the participant holds a seat on the product that holds its place (validate_waitlist_entry_has_no_seat, with its twin on seats).';

-- The gates a seat writer checks under the product lock.

CREATE OR REPLACE FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id        UUID;
  v_billing_mode      public.billing_mode;
  v_booking           public.bookings;
  v_facts             JSONB;
  v_duplicate         JSONB;
  v_existing_seat_id  UUID;
  v_existing_entry_id UUID;
  v_group_id          UUID;
  v_seat_id           UUID;
  v_enrollment_id     UUID;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.bookings WHERE id = p_booking_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking % does not exist', p_booking_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The product before the booking: the lock order every seat writer follows.
  SELECT billing_mode INTO v_billing_mode
    FROM public.products WHERE id = v_product_id FOR UPDATE;
  SELECT * INTO v_booking
    FROM public.bookings WHERE id = p_booking_id FOR UPDATE;

  -- What the webhook needs for every later write, so it reads none of it from
  -- Stripe's metadata.
  v_facts := jsonb_build_object(
    'booking_id',     v_booking.id,
    'customer_id',    v_booking.customer_id,
    'participant_id', v_booking.participant_id,
    'product_id',     v_booking.product_id,
    'purchase_shape', v_booking.purchase_shape,
    'currency',       v_booking.currency
  );

  -- A settled booking answers as it did and writes nothing: a redelivered
  -- event after the seat ended must not put the seat back. seat_id is NULL
  -- then: an ended seat is kept as history, but it is not one to confirm.
  IF v_booking.status = 'settled' THEN
    SELECT s.id, s.enrollment_id INTO v_seat_id, v_enrollment_id
      FROM public.seats s
     WHERE s.booking_id = p_booking_id
       AND s.start_cause = 'booked'
       AND public.is_held_seat(s.ended_at);
    RETURN v_facts || jsonb_build_object(
      'kind', 'settled',
      'seat_id', v_seat_id,
      'enrollment_id', v_enrollment_id,
      'idempotent', TRUE
    );
  END IF;

  -- Already in: a seat that holds its place, or a place in line. Not
  -- is_live_seat: this transaction's now() predates the product lock, so a
  -- seat a concurrent confirmation started while this one queued would not
  -- yet be live to it. The tables refuse a second open seat and a seat beside
  -- an entry as the backstop.
  SELECT s.id INTO v_existing_seat_id
    FROM public.seats s
   WHERE s.product_id = v_booking.product_id
     AND s.participant_id = v_booking.participant_id
     AND public.is_held_seat(s.ended_at);

  SELECT w.id INTO v_existing_entry_id
    FROM public.waitlist_entries w
   WHERE w.product_id = v_booking.product_id
     AND w.participant_id = v_booking.participant_id;

  v_duplicate := v_facts || jsonb_build_object(
    'kind', 'duplicate_payment',
    'existing_seat_id', v_existing_seat_id,
    'existing_waitlist_entry_id', v_existing_entry_id
  );

  IF v_booking.status = 'duplicate' THEN
    RETURN v_duplicate;
  END IF;

  -- Only the Session the booking holds confirms it. The checkout route stores
  -- the id before the parent receives the Checkout URL, so a booking holding
  -- none was never paid through Stripe, and a free or external one passes none.
  IF v_booking.stripe_checkout_session_id IS DISTINCT FROM p_checkout_session_id THEN
    RAISE EXCEPTION 'checkout session % is not the one booking % holds', p_checkout_session_id, p_booking_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_existing_seat_id IS NOT NULL OR v_existing_entry_id IS NOT NULL THEN
    UPDATE public.bookings
       SET status = 'duplicate',
           settled_at = now()
     WHERE id = p_booking_id;
    RETURN v_duplicate;
  END IF;

  -- AUTOMATIC PLACEMENT. A no-charge product with exactly one group has no
  -- placement decision left in it, so the seat goes straight into that group
  -- instead of into the unassigned inbox; zero groups has nowhere to put
  -- anyone, and two or more is a real decision that stays a human's. NULL out
  -- of this read is the unassigned inbox. Safe against a concurrent group edit
  -- because the product row is held FOR UPDATE, the lock the group editor takes.
  -- LIMIT 2 because the question is "exactly one?", not "how many?".
  IF public.is_no_charge(v_billing_mode) THEN
    SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
      INTO v_group_id
      FROM (
        SELECT id FROM public.product_groups
         WHERE product_id = v_booking.product_id
         LIMIT 2
      ) g;
  END IF;

  -- The booking's customer made the booking, so they started the seat, the
  -- paid one the webhook confirms included.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      v_booking.product_id, v_booking.participant_id, v_booking.customer_id,
      p_booking_id, 'booked', v_booking.customer_id, v_group_id
    ) st;

  UPDATE public.bookings
     SET status = 'settled',
         settled_at = now()
   WHERE id = p_booking_id;

  RETURN v_facts || jsonb_build_object(
    'kind', 'settled',
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'idempotent', FALSE
  );
END;
$$;


COMMENT ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) IS 'Turns a booking into a seat: the one path, called in the same transaction for a free or external booking and from the Stripe webhook for a paid one. Locks the product, then the booking. A booking already settled returns kind=settled with idempotent=true and the seat_id and enrollment_id of the seat it confirmed, both NULL if that seat has ended, and writes nothing, so a redelivered event never puts a seat back. A booking already duplicate returns kind=duplicate_payment again. A session id other than the one the booking stores raises check_violation, and that includes passing one to a booking that stores none. If the participant holds a seat on the product that holds its place (is_held_seat, not is_live_seat, because the transaction''s now() predates the lock), or has a waitlist entry there, the booking becomes duplicate and returns kind=duplicate_payment with existing_seat_id and existing_waitlist_entry_id, one of them set (both NULL on a repeat if what was there has since gone). Otherwise it starts the seat through start_seat — cause booked, started_by the booking''s customer, in the participant''s enrollment on the product, created if it is their first — placed automatically when the product charges nothing and has exactly one group, and returns kind=settled with seat_id, enrollment_id and idempotent=false. Every return carries the booking''s booking_id, customer_id, participant_id, product_id, purchase_shape and currency, so the webhook reads nothing from Stripe metadata. Deliberately audience-ungated: validation happened before the money, and an after-money recorder refusing would strand a charge with no seat. service_role only: it has no auth.uid() and trusts the calling route.';


REVOKE ALL ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) TO service_role;

CREATE OR REPLACE FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product               public.products;
  v_eff_status            public.effective_product_status;
  v_seats_taken           INTEGER;
  v_is_parent             BOOLEAN;
  v_booking_id            UUID;
  v_open_sessions         JSONB;
  v_confirmed             JSONB;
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

  v_eff_status := public.effective_status(p_product_id);
  IF v_eff_status NOT IN ('pending', 'running') THEN
    RAISE EXCEPTION 'product is not accepting signups (effective status: %)', v_eff_status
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
  -- confirmation with nothing to show for it.
  IF EXISTS (
    SELECT 1 FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND public.is_held_seat(s.ended_at)
  ) THEN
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

  -- Seat-count gate, for every shape, so an explicit cap on a no-charge product
  -- (the schema permits it, incl. municipality clubs) is honored. A parent's own
  -- seat counts here like anybody else's: the cap is on seats, not on children.
  IF v_product.seat_count IS NOT NULL THEN
    v_seats_taken := public.count_held_seats(p_product_id);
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
    school_of_gaming_marketing_opt_in
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, p_purchase_shape, p_currency,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in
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


COMMENT ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) IS 'The family self-enrollment gate: validates one signup against the product (audience, effective status, registration window, currency, purchase shape, a seat that holds its place or a waitlist entry already there, seat cap), records the required consents and writes the booking with the parent''s UTM tag and School of Gaming answer. Free and external bookings are settled in the same transaction and return kind=free_active or kind=external_active with the seat_id and enrollment_id confirm_booking started. Paid shapes return kind=pending with booking_id and open_checkout_sessions, the session ids of any other pending booking for this product and participant whose Session is still open, for the route to expire; the seat waits for the Stripe webhook to call confirm_booking, and a pending booking holds no seat. A full product (count_held_seats at the cap) returns kind=full before any of it, because nobody enrolled. Holds the product row FOR UPDATE from its first statement, which is what makes the seat-cap count race-free against a concurrent signup. record_required_consents runs for EVERY purchase shape, because the parent agreed here, and an acceptance behind an abandoned Checkout is a harmless true statement; it names p_customer_id as accepted_by as well as customer, which tells these rows apart from the ones admin_enroll_participant writes. service_role only: this function has no auth.uid() and trusts the calling route to have pinned p_customer_id to the session user, and to pass the UTM tag only under marketing cookie consent.';


REVOKE ALL ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product           public.products;
  v_entry_id          UUID;
  v_entry_ts          TIMESTAMPTZ;
  v_seat_id           UUID;
  v_position          INTEGER;
  v_booking_id        UUID;
  v_is_parent         BOOLEAN;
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

  -- Idempotency: a place already in line, or a seat held now, is returned
  -- as-is, flagged so the caller can tell this apart from the INSERT below. An
  -- ended seat is history and does not count.
  SELECT id, waitlisted_at INTO v_entry_id, v_entry_ts
    FROM public.waitlist_entries
   WHERE product_id = p_product_id
     AND participant_id = p_participant_id;
  IF FOUND THEN
    SELECT COUNT(*) INTO v_position
      FROM public.waitlist_entries
     WHERE product_id = p_product_id
       AND (waitlisted_at < v_entry_ts
            OR (waitlisted_at = v_entry_ts AND id <= v_entry_id));
    RETURN jsonb_build_object(
      'waitlist_entry_id', v_entry_id,
      'seat_id', NULL,
      'waitlist_position', v_position,
      'status', 'waitlisted',
      'idempotent', TRUE
    );
  END IF;

  -- A seat that holds its place, as the gate in create_booking reads it: a seat
  -- started while this call queued on the lock counts.
  SELECT s.id INTO v_seat_id
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.participant_id = p_participant_id
     AND public.is_held_seat(s.ended_at);
  IF FOUND THEN
    -- Already holds a seat — not on the waitlist.
    RETURN jsonb_build_object(
      'waitlist_entry_id', NULL,
      'seat_id', v_seat_id,
      'waitlist_position', 0,
      'status', 'active',
      'idempotent', TRUE
    );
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
    school_of_gaming_marketing_opt_in
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, 'settled', v_entry_ts,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in
  )
  RETURNING id INTO v_booking_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, waitlisted_at, booking_id
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, v_entry_ts, v_booking_id
  )
  RETURNING id INTO v_entry_id;

  SELECT COUNT(*) INTO v_position
    FROM public.waitlist_entries
   WHERE product_id = p_product_id
     AND (waitlisted_at < v_entry_ts
          OR (waitlisted_at = v_entry_ts AND id <= v_entry_id));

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


COMMENT ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) IS 'Waitlist engine behind join_product_waitlist: gates the audience, refuses a product with the waitlist off, and either inserts a waitlist entry stamped with clock_timestamp() or returns what is already there — the participant''s entry, or a seat of theirs that has not ended (an ended seat is history and does not count). Returns waitlist_entry_id (NULL when a seat is held), seat_id (set only when a seat is held), waitlist_position (0 when a seat is held), status (waitlisted or active), and idempotent — false only on the call that inserted the entry, true on a call that recognised an existing one. Anything that must happen exactly once per place in line (the confirmation email) keys on idempotent=false; the flag is the only way to tell a replay apart, since both answers are otherwise identical. It takes p_consented_documents and calls record_required_consents just below the idempotency return, so joining a queue is held to the same enrolment conditions as taking a seat — a family that could queue unconsented would first meet the conditions at promotion, which is the moment they are least able to decline — and a replay records nothing, because it is the same enrolment agreed once. It names p_customer_id as the acceptance''s accepted_by as well as its customer, the parent having ticked the boxes themselves. The join''s UTM tag (p_utm_source … p_utm_term) and School of Gaming mailing answer (p_school_of_gaming_marketing_opt_in, NULL when not asked) are written onto a settled booking it inserts, with no purchase shape and no currency because no money is involved, and the entry links to it through booking_id, where the Klaviyo waitlisted and enrolled events read them; a replay writes neither. No EXECUTE grant to anyone: the guarded wrapper is the only caller.';


REVOKE ALL ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.demote_to_waitlist(p_seat_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id UUID;
  v_seat       public.seats;
  v_live_sub   TEXT;
  v_entry_id   UUID;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seat not found' USING ERRCODE = 'P0002';
  END IF;

  -- The product gate lock, as every seat writer takes it.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- A LIVE subscription, not merely a row. seat_id is UNIQUE here and
  -- stripe_subscription_id is NOT NULL, so at most one row can match — but the
  -- webhook updates status in place instead of deleting, and a subscription
  -- Stripe gave up dunning (`unpaid`, stored as `cancelled`) never fires
  -- subscription.deleted. Treating that dead row as live made this refusal
  -- permanent: the seat could never be waitlisted, and the family had nothing
  -- left to cancel. `cancelled` is the only terminal value; past_due,
  -- incomplete and canceling can all still bill and still refuse.
  --
  -- What is being protected: a demote ends the seat and its subscription row
  -- with it, while Stripe would go on billing a family who is only waiting.
  --
  -- Refused for the operation, not for the seat's current state — so this
  -- precedes the idempotent noop below.
  SELECT stripe_subscription_id INTO v_live_sub
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id
     AND status <> 'cancelled';
  IF v_live_sub IS NOT NULL THEN
    RAISE EXCEPTION
      'seat % still has live Stripe subscription %',
      p_seat_id, v_live_sub
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;

  -- Idempotent: this seat already went to the waitlist (a double-click, or a
  -- panel that has not refetched).
  IF v_seat.end_cause = 'demoted_to_waitlist' THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  IF NOT public.is_held_seat(v_seat.ended_at) THEN
    RAISE EXCEPTION 'only a seat held now can be moved to the waitlist (seat % ended: %)',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  -- The seat ends, its placement with it, then the entry is filed: no entry
  -- exists beside a seat that has not ended.
  PERFORM public.end_seat(p_seat_id, 'demoted_to_waitlist', (SELECT auth.uid()));

  -- Back of the line: clock_timestamp() under the gate lock is monotonic with
  -- real ordering, the rule for every cross-transaction ordering key. The
  -- entry carries the seat's booking, the payment marker a later promotion
  -- reads, and the booking the seat a promotion starts carries in turn.
  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, booking_id, waitlisted_at
  ) VALUES (
    v_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
    clock_timestamp()
  )
  RETURNING id INTO v_entry_id;

  RETURN jsonb_build_object(
    'kind', 'demoted',
    'seat_id', p_seat_id,
    'waitlist_entry_id', v_entry_id,
    'product_id', v_product_id
  );
END;
$$;


COMMENT ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) IS 'Admin-gated demotion of a seat held now to the back of the product waitlist, under the product gate lock: ends the seat through end_seat (cause demoted_to_waitlist, ended_by the acting admin), which ends its placement at the same instant, then files a waitlist entry stamped with clock_timestamp() carrying the seat''s booking. Returns kind=demoted with seat_id, waitlist_entry_id and product_id. Refuses any seat carrying a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — on any product type, because ending the seat ends its subscription row while Stripe would go on billing; raised with object_not_in_prerequisite_state, the errcode admin_remove_seat uses for the same condition. A ''cancelled'' row is explicitly not live: dunning-exhausted subscriptions are stored that way and never fire subscription.deleted, so counting them would hold the seat hostage forever. A seat already demoted answers kind=noop; one ended any other way raises check_violation; one that does not exist raises P0002.';


REVOKE ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.validate_waitlist_entry_has_no_seat() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = NEW.product_id
       AND s.participant_id = NEW.participant_id
       AND public.is_held_seat(s.ended_at)
  ) THEN
    RAISE EXCEPTION 'participant % holds a seat on product % that has not ended, so cannot wait for one',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;


COMMENT ON FUNCTION public.validate_waitlist_entry_has_no_seat() IS 'Trigger on waitlist_entries: no entry for a participant who holds a seat on the product that holds its place (is_held_seat) — one started while this write waited, or ended at an instant still to come, included. Refused with unique_violation. Twin of validate_seat_has_no_waitlist_entry, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';


REVOKE ALL ON FUNCTION public.validate_waitlist_entry_has_no_seat() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.validate_seat_has_no_waitlist_entry() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- A seat that has already ended takes nobody's place in the line.
  IF NOT public.is_held_seat(NEW.ended_at) THEN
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


COMMENT ON FUNCTION public.validate_seat_has_no_waitlist_entry() IS 'Trigger on seats: no seat that holds its place (is_held_seat) starts while the participant has a waitlist entry on the product, so a promotion or an accepted offer deletes the entry first. Refused with unique_violation. Twin of validate_waitlist_entry_has_no_seat, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';


REVOKE ALL ON FUNCTION public.validate_seat_has_no_waitlist_entry() FROM PUBLIC;

DROP FUNCTION public.count_live_seats(uuid);

-- ---------------------------------------------------------------------------
-- 2. The club switch and the move
-- ---------------------------------------------------------------------------

DROP FUNCTION public.admin_move_participation(uuid, uuid, text, uuid, text, uuid);
DROP FUNCTION public.admin_move_unsubscribed_participation(uuid, uuid, uuid, uuid);

CREATE FUNCTION public.admin_switch_club(
  p_seat_id uuid,
  p_target_product_id uuid,
  p_stripe_price_id text,
  p_expected_source_product_id uuid,
  p_expected_stripe_price_id text,
  p_group_id uuid DEFAULT NULL::uuid
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_source_product_id   uuid;
  v_seat                public.seats;
  v_locked              integer;
  v_target_type         public.product_type;
  v_target_mode         public.billing_mode;
  v_live_sub            text;
  v_live_price          text;
  v_group_id            uuid;
  v_target_seat_id      uuid;
  v_target_enrollment_id uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id
    INTO v_source_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Refused BEFORE the lock below, not after: the lock reads both products in
  -- one `IN` list, and a target equal to the source collapses that list to a
  -- single row — which would surface as "the target does not exist" and send an
  -- admin looking for a missing product instead of telling them the seat is
  -- already there.
  IF p_target_product_id = v_source_product_id THEN
    RAISE EXCEPTION 'seat % is already on product % — a switch needs a different target (same product)',
      p_seat_id, p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- BOTH product rows, locked in ONE statement ORDERED BY id. Two admins
  -- switching in opposite directions (a seat from A to B while another goes from
  -- B to A) take the same two locks; taking them in the order the ids sort in
  -- means both transactions queue on the same row first, so one waits rather
  -- than the pair deadlocking. The order is the whole point of the ORDER BY —
  -- it is not a presentation choice and must not be dropped.
  --
  -- The source is locked as well as the target because a seat ends there: its
  -- seat counts and its group list are read by every other seat writer under
  -- this same lock.
  SELECT count(*)
    INTO v_locked
    FROM (
      SELECT id
        FROM public.products
       WHERE id IN (v_source_product_id, p_target_product_id)
       ORDER BY id
         FOR UPDATE
    ) locked;
  -- The source exists by foreign key, so a missing row can only be the target.
  IF v_locked < 2 THEN
    RAISE EXCEPTION 'target product % does not exist', p_target_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- THE SEAT, READ UNDER THE LOCKS, against what the route's check saw. A seat
  -- never changes product, so a source other than the expected one is a check
  -- made against another seat's product.
  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;

  IF v_seat.product_id IS DISTINCT FROM p_expected_source_product_id THEN
    RAISE EXCEPTION 'seat % is on product %, not the % the switch was checked against — the seat has moved',
      p_seat_id, v_seat.product_id, p_expected_source_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- The switch ends the seat, and a seat ends once. One that has already been
  -- switched or moved is the stale dialog pressed again — a second admin, or a
  -- sheet that has not refetched — and by then the caller has moved the money,
  -- so it is refused as the seat having moved, the refusal the route answers
  -- with a conflict.
  IF v_seat.ended_at IS NOT NULL THEN
    IF v_seat.end_cause IN ('club_switched', 'moved') THEN
      RAISE EXCEPTION 'seat % ended when it went to another product (%) — the seat has moved',
        p_seat_id, v_seat.end_cause
        USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'seat % has ended (%) and is not active — only an active seat can be moved',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  -- A LIVE subscription, in exactly the sense admin_remove_seat and
  -- demote_to_waitlist mean it: a family_subscriptions row whose status is
  -- anything but `cancelled`. The predicate is deliberately the same one, read
  -- from the opposite side — those two refuse BECAUSE a subscription is live,
  -- and this one refuses because none is. A seat with nothing to bill is
  -- admin_move_seat's, and there is no price to swap.
  SELECT stripe_subscription_id, stripe_price_id
    INTO v_live_sub, v_live_price
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id
     AND status <> 'cancelled';
  IF v_live_sub IS NULL THEN
    RAISE EXCEPTION 'seat % has no live subscription to move',
      p_seat_id
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  -- THE PRICE, against what the check read. `IS DISTINCT FROM` because the
  -- stored id is nullable and a null on either side is still a disagreement.
  -- What this catches is the case a Stripe idempotency key cannot: a replayed
  -- update answers the caller with the stored response of the FIRST request
  -- without touching the subscription, so a stale dialog can believe it moved
  -- a price that is no longer where it thought it was.
  IF v_live_price IS DISTINCT FROM p_expected_stripe_price_id THEN
    RAISE EXCEPTION 'subscription % is on price %, not the % the switch was checked against — the price has changed',
      v_live_sub, v_live_price, p_expected_stripe_price_id
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT product_type, billing_mode
    INTO v_target_type, v_target_mode
    FROM public.products
   WHERE id = p_target_product_id;

  -- Asked through the shared predicate rather than spelled out as a
  -- `product_type` comparison, so the panel's picker and this refusal cannot
  -- drift apart. The billing_mode half is stated as well as implied: the money
  -- condition is what this refusal is about, and a reader should not have to
  -- open the predicate to see it.
  IF v_target_mode <> 'paid'
     OR NOT public.is_subscription_shaped(v_target_type, v_target_mode) THEN
    RAISE EXCEPTION 'product % is not a paid subscription club — there is no subscription price to move to',
      p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_group_id IS NOT NULL THEN
    -- THE ADMIN'S OWN PLACEMENT, and the one thing that has to be true about
    -- it. Read under the target's lock taken above, so the group list cannot
    -- change between this check and the write. A group of the SOURCE is the
    -- mistake this refuses in practice — the dialog is opened from the source
    -- club's panel. The placement's foreign key would refuse it as well; this
    -- check comes first so a foreign group and an unknown one are refused with
    -- the one message the switch route recognises, which matters because by
    -- then the route has already moved the Stripe subscription.
    PERFORM 1
       FROM public.product_groups
      WHERE id = p_group_id
        AND product_id = p_target_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'group % is not a group of the target product % — a switched seat can only land in a group of the club it moves to',
        p_group_id, p_target_product_id
        USING ERRCODE = 'check_violation';
    END IF;

    v_group_id := p_group_id;
  ELSE
    -- THE SHARED PLACEMENT RULE, applied to the TARGET, and still the
    -- answer whenever the admin names no group. A no-charge product with
    -- exactly one group has no placement decision left in it; anything else
    -- lands in the unassigned inbox. A paid target — which the refusal above
    -- has just guaranteed — therefore always resolves to NULL, and the rule is
    -- written out anyway rather than short-circuited to NULL, so placement
    -- stays ONE rule with one home instead of two that agree today. LIMIT 2
    -- because the question is "exactly one?", not "how many?".
    IF public.is_no_charge(v_target_mode) THEN
      SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
        INTO v_group_id
        FROM (
          SELECT id FROM public.product_groups
           WHERE product_id = p_target_product_id
           LIMIT 2
        ) g;
    END IF;
  END IF;

  -- THE SEAT ON THE TARGET, in the participant's enrollment there (created if
  -- this is their first seat on it), paid for by the same customer and placed
  -- in the chosen group from its first instant. It carries the source seat's
  -- booking, the purchase the participant's place descends from (its UTM tag
  -- and payment marker go on reading through it). A
  -- participant already holding an open seat on the target, or waiting in its
  -- line, is refused by the tables with 23505 — deliberately not pre-checked
  -- here: the commit route pre-flights it with a plain read before it touches
  -- Stripe. Nothing group-scoped travels: attendance marks, creations and feed
  -- history belong to the old group and stay there.
  SELECT st.seat_id, st.enrollment_id
    INTO v_target_seat_id, v_target_enrollment_id
    FROM public.start_seat(
      p_target_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
      'club_switched', (SELECT auth.uid()), v_group_id
    ) st;

  -- The subscription follows the seat it now pays for, with the price the
  -- route has moved it onto, and NOTHING else on the row changes — its
  -- currency and its Stripe customer are properties of the subscription, which
  -- has not moved. Moved before the old seat ends, because ending a seat
  -- cancels the subscription row still on it. Payments stay on the old seat:
  -- they paid for it.
  UPDATE public.family_subscriptions
     SET seat_id         = v_target_seat_id,
         stripe_price_id = p_stripe_price_id
   WHERE seat_id = p_seat_id;

  -- The old seat ends at the same instant the new one starts, with its
  -- placement, and keeps its history.
  PERFORM public.end_seat(p_seat_id, 'club_switched', (SELECT auth.uid()));

  RETURN jsonb_build_object(
    'source_seat_id',         p_seat_id,
    'target_seat_id',         v_target_seat_id,
    'target_enrollment_id',   v_target_enrollment_id,
    'source_product_id',      v_seat.product_id,
    'target_product_id',      p_target_product_id,
    'group_id',               v_group_id,
    'stripe_subscription_id', v_live_sub
  );
END;
$$;

COMMENT ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) IS 'Admin-gated club switch, database half: ends one open, SUBSCRIBED seat and starts one on another paid consumer club, and moves its family_subscriptions row to the new seat with the price id the route has already moved the Stripe subscription onto. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins switching in opposite directions from deadlocking. The new seat starts through start_seat, cause club_switched, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause club_switched, ended_by the acting admin, at the same instant, with its placement. The subscription row moves before the old seat ends, so it is never cancelled; payments and leaving feedback stay on the old seat. Refusals, each with its own errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is not a paid subscription-shaped club, p_group_id names a group that is not the target''s, or the live subscription no longer carries p_expected_stripe_price_id (the price has changed) (check_violation); the seat carries no live subscription — a family_subscriptions row whose status is anything but cancelled, the same predicate admin_remove_seat refuses ON (object_not_in_prerequisite_state). The two expected-state arguments bind the write to what the commit route actually read: Stripe replays a reused idempotency key without touching the subscription, so a stale dialog can believe it moved a price it did not. p_group_id is the admin''s placement on the target, chosen in the same dialog as the switch; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target, which for a paid target is always the unassigned inbox. Seat cap, age range, region lock, product status and required consents are deliberately NOT enforced: admins are trusted and the panel raises each as a picker warning. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505 and the commit route pre-flights it with a plain read before touching Stripe. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id and stripe_subscription_id.';

REVOKE ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) TO service_role;

CREATE FUNCTION public.admin_move_seat(
  p_seat_id uuid,
  p_target_product_id uuid,
  p_expected_source_product_id uuid,
  p_group_id uuid DEFAULT NULL::uuid
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_source_product_id    uuid;
  v_seat                 public.seats;
  v_locked               integer;
  v_target_type          public.product_type;
  v_target_mode          public.billing_mode;
  v_for_gamers           boolean;
  v_for_parents          boolean;
  v_participant_role     public.user_role;
  v_live_sub             text;
  v_group_id             uuid;
  v_required_slugs       text[];
  v_target_seat_id       uuid;
  v_target_enrollment_id uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id
    INTO v_source_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Refused BEFORE the lock below, not after: the lock reads both products in
  -- one `IN` list, and a target equal to the source collapses that list to a
  -- single row — which would surface as "the target does not exist" and send an
  -- admin looking for a missing product instead of telling them the seat is
  -- already there.
  IF p_target_product_id = v_source_product_id THEN
    RAISE EXCEPTION 'seat % is already on product % — a move needs a different target (same product)',
      p_seat_id, p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- BOTH product rows, locked in ONE statement ORDERED BY id. Two admins
  -- moving seats in opposite directions (one from A to B while another goes
  -- from B to A) take the same two locks; taking them in the order the ids sort
  -- in means both transactions queue on the same row first, so one waits rather
  -- than the pair deadlocking. The order is the whole point of the ORDER BY —
  -- it is not a presentation choice and must not be dropped.
  --
  -- The source is locked as well as the target because a seat ends there: its
  -- seat counts and its group list are read by every other seat writer under
  -- this same lock.
  SELECT count(*)
    INTO v_locked
    FROM (
      SELECT id
        FROM public.products
       WHERE id IN (v_source_product_id, p_target_product_id)
       ORDER BY id
         FOR UPDATE
    ) locked;
  -- The source exists by foreign key, so a missing row can only be the target.
  IF v_locked < 2 THEN
    RAISE EXCEPTION 'target product % does not exist', p_target_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- THE SEAT, READ UNDER THE LOCKS, against what the panel saw when the sheet
  -- was opened. A seat never changes product, so a source other than the
  -- expected one is a check made against another seat's product.
  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;

  IF v_seat.product_id IS DISTINCT FROM p_expected_source_product_id THEN
    RAISE EXCEPTION 'seat % is on product %, not the % the move was checked against — the seat has moved',
      p_seat_id, v_seat.product_id, p_expected_source_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- The move ends the seat, and a seat ends once. One already switched or
  -- moved is a stale sheet pressed again, and moving the seat it became from
  -- wherever it now is would be a move nobody asked for.
  IF v_seat.ended_at IS NOT NULL THEN
    IF v_seat.end_cause IN ('club_switched', 'moved') THEN
      RAISE EXCEPTION 'seat % ended when it went to another product (%) — the seat has moved',
        p_seat_id, v_seat.end_cause
        USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'seat % has ended (%) and is not active — only an active seat can be moved',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  -- A LIVE subscription, in exactly the sense admin_switch_club and
  -- admin_remove_seat mean it: a family_subscriptions row whose status is
  -- anything but `cancelled`. This is the opposite side of the club switch's
  -- refusal — a seat with a monthly charge on it moves only with that charge,
  -- through the switch, which moves the Stripe subscription first. Ending the
  -- seat here would cancel its row while Stripe goes on billing.
  SELECT stripe_subscription_id
    INTO v_live_sub
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id
     AND status <> 'cancelled';
  IF v_live_sub IS NOT NULL THEN
    RAISE EXCEPTION 'seat % has the live subscription % — it moves through the club switch',
      p_seat_id, v_live_sub
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;

  SELECT product_type, billing_mode, for_gamers, for_parents
    INTO v_target_type, v_target_mode, v_for_gamers, v_for_parents
    FROM public.products
   WHERE id = p_target_product_id;

  -- Asked through the shared predicate, so the panel's picker and this refusal
  -- cannot drift apart. A seat on a subscription-shaped product cannot exist
  -- without a monthly Stripe subscription, which a move with no money in it
  -- has no way to create.
  IF public.is_subscription_shaped(v_target_type, v_target_mode) THEN
    RAISE EXCEPTION 'product % is a subscription club — a seat there needs a subscription this move cannot create',
      p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- THE AUDIENCE, decided exactly as admin_enroll_participant decides it: from
  -- the participant's ROLE. A `customer` profile is an adult on their own
  -- account and needs a product open to parents; every other role is a child
  -- and needs one open to gamers. The customer is not re-derived here — the
  -- new seat names the old one's.
  SELECT role INTO v_participant_role
    FROM public.profiles WHERE id = v_seat.participant_id;

  IF v_participant_role = 'customer' THEN
    IF NOT v_for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_target_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NOT v_for_gamers THEN
    RAISE EXCEPTION 'product % is not open to gamers', p_target_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_group_id IS NOT NULL THEN
    -- THE ADMIN'S OWN PLACEMENT, and the one thing that has to be true about
    -- it. Read under the target's lock taken above, so the group list cannot
    -- change between this check and the write. A group of the SOURCE is the
    -- mistake this refuses in practice — the sheet is opened from the source
    -- product's panel. The placement's foreign key would refuse it as well;
    -- this check names it in the message the route recognises.
    PERFORM 1
       FROM public.product_groups
      WHERE id = p_group_id
        AND product_id = p_target_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'group % is not a group of the target product % — a moved seat can only land in a group of the product it moves to',
        p_group_id, p_target_product_id
        USING ERRCODE = 'check_violation';
    END IF;

    v_group_id := p_group_id;
  ELSE
    -- THE SHARED PLACEMENT RULE, applied to the TARGET, and the answer whenever
    -- the admin names no group. A no-charge product with exactly one group has
    -- no placement decision left in it; anything else — a paid camp or event
    -- included — lands in the unassigned inbox. LIMIT 2 because the question
    -- is "exactly one?", not "how many?".
    IF public.is_no_charge(v_target_mode) THEN
      SELECT CASE WHEN count(*) = 1 THEN (array_agg(g.id))[1] END
        INTO v_group_id
        FROM (
          SELECT id FROM public.product_groups
           WHERE product_id = p_target_product_id
           LIMIT 2
        ) g;
    END IF;
  END IF;

  -- THE SEAT ON THE TARGET, in the participant's enrollment there (created if
  -- this is their first seat on it), for the same customer, placed in the
  -- chosen group from its first instant. It carries the source seat's booking,
  -- the purchase the participant's place descends from. A participant
  -- already holding an open seat on the target, or waiting in its line, is
  -- refused by the tables with 23505 — deliberately not pre-checked. Nothing
  -- group-scoped travels: attendance marks, creations and feed history belong
  -- to the old group and stay there.
  SELECT st.seat_id, st.enrollment_id
    INTO v_target_seat_id, v_target_enrollment_id
    FROM public.start_seat(
      p_target_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
      'moved', (SELECT auth.uid()), v_group_id
    ) st;

  -- The old seat ends at the same instant, with its placement, and keeps its
  -- history. A cancelled subscription row stays on it.
  PERFORM public.end_seat(p_seat_id, 'moved', (SELECT auth.uid()));

  -- THE TARGET'S ENROLMENT CONDITIONS, recorded exactly as a comp-enrolment
  -- records them: every slug in the target's requirement set is supplied
  -- automatically, on the family's behalf — customer_id the family's,
  -- accepted_by the acting admin. A move is arranged with the family
  -- off-platform just as a comp-enrolment is. A target requiring nothing
  -- leaves v_required_slugs NULL and the call is a no-op. It runs after the
  -- seat starts so an acceptance exists only where the seat now does.
  SELECT array_agg(prc.document_slug ORDER BY prc.document_slug)
    INTO v_required_slugs
    FROM public.product_required_consents prc
   WHERE prc.product_id = p_target_product_id;

  PERFORM public.record_required_consents(
    p_target_product_id, v_seat.customer_id, v_seat.participant_id, (SELECT auth.uid()),
    v_required_slugs
  );

  RETURN jsonb_build_object(
    'source_seat_id',       p_seat_id,
    'target_seat_id',       v_target_seat_id,
    'target_enrollment_id', v_target_enrollment_id,
    'source_product_id',    v_seat.product_id,
    'target_product_id',    p_target_product_id,
    'group_id',             v_group_id,
    'customer_id',          v_seat.customer_id,
    'participant_id',       v_seat.participant_id
  );
END;
$$;

COMMENT ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) IS 'Admin-gated move of a seat with nothing to bill: ends one open seat that carries no live subscription — a free or municipality seat, or a paid one-time camp or event — and starts one on any product that is not subscription-shaped (is_subscription_shaped false: free and municipality clubs, and every camp and event, paid or free). No money moves. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins moving seats in opposite directions from deadlocking. The new seat starts through start_seat, cause moved, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause moved, ended_by the acting admin, at the same instant, with its placement. Refusals, each with its errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is a subscription club, the target is not open to the participant''s audience (a customer profile needs for_parents, any other role for_gamers — the rule admin_enroll_participant applies), or p_group_id names a group that is not the target''s (check_violation); the seat carries a live subscription — a family_subscriptions row whose status is anything but cancelled — and so moves through admin_switch_club instead (object_not_in_prerequisite_state). p_group_id is the admin''s placement on the target; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target: a no-charge product with exactly one group places the seat there, anything else lands it in the unassigned inbox. Seat cap, age range, region lock, product status and end date are deliberately NOT enforced: admins are trusted, in the posture the club switch and comp-enrolment already take. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505. After the seat starts, the target''s required consents are recorded through record_required_consents exactly as admin_enroll_participant records them: every required slug supplied automatically, customer_id the family''s, accepted_by the acting admin. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id, customer_id and participant_id.';

REVOKE ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The groups panel's batch
-- ---------------------------------------------------------------------------

DROP FUNCTION public.apply_group_changes(uuid, jsonb, jsonb, uuid[], jsonb, jsonb, jsonb, jsonb, jsonb);

CREATE FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb DEFAULT '[]'::jsonb, p_renamed_groups jsonb DEFAULT '[]'::jsonb, p_deleted_group_ids uuid[] DEFAULT '{}'::uuid[], p_gedu_assignments_added jsonb DEFAULT '[]'::jsonb, p_gedu_assignments_removed jsonb DEFAULT '[]'::jsonb, p_seat_moves jsonb DEFAULT '[]'::jsonb, p_trainees_added jsonb DEFAULT '[]'::jsonb, p_trainees_removed jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_now             TIMESTAMPTZ;
  v_actor           UUID;
  v_group           JSONB;
  v_assignment      JSONB;
  v_move            JSONB;
  v_new_id          UUID;
  v_real_to_id      UUID;
  v_resolved_group  UUID;
  v_gedu_id         UUID;
  v_seat_id         UUID;
  v_temp_map        JSONB := '{}'::jsonb;
  v_inline_gedu     JSONB;
  v_adds            JSONB := '[]'::jsonb;
  v_role            public.gedu_assignment_role;
  v_current         RECORD;
  v_placement       RECORD;
  v_removed_group   UUID;
  v_removed_gedu    UUID;
  v_sweep_groups    UUID[] := '{}';
  v_sweep_dates     DATE[] := '{}';
  v_sweep           RECORD;
  v_trainee         JSONB;
BEGIN
  PERFORM public.assert_admin();

  PERFORM 1 FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- The admin every period this batch starts or ends is recorded against.
  v_actor := (SELECT auth.uid());

  -- The one instant every assignment period this batch ends or starts is
  -- stamped with, read under the product's lock: two admins' transactions can
  -- start in one order and take the lock in the other, and now() would stamp
  -- them in the first. One instant also means a gedu moved between groups
  -- leaves one period exactly where the next begins.
  v_now := clock_timestamp();

  -- Removes first, so an admin can move a Gedu from group A to B in one batch:
  -- the period on A ends before the one on B starts.
  FOR v_assignment IN SELECT * FROM jsonb_array_elements(p_gedu_assignments_removed) LOOP
    v_removed_group := (v_assignment->>'groupId')::UUID;
    v_removed_gedu  := (v_assignment->>'geduId')::UUID;

    UPDATE gedu_group_assignments
       SET ended_at  = v_now,
           end_cause = 'unassigned',
           ended_by  = v_actor
     WHERE group_id   = v_removed_group
       AND gedu_id    = v_removed_gedu
       AND product_id = p_product_id
       AND ended_at IS NULL;

    -- ENDING AN ASSIGNMENT IS AN UNSEATING for every session starting at or
    -- after this instant, and every other write that can unseat somebody
    -- sweeps the substitution requests it orphans. A gedu removed while they
    -- have a live request for next Tuesday leaves that request open, and an
    -- admin answering it would seat a sub to substitute for nobody.
    --
    -- Only the removed gedu's LIVE REQUESTS on sessions starting at or after
    -- the removal are collected: a session that started before it still
    -- belongs to the ended period, so its request, and any substitution on it,
    -- stands. A date they merely SUBSTITUTE on is not collected: a
    -- substitution is a seat of its own. The sweeps run at the END of the
    -- batch, after the adds, so a gedu removed and added again in one batch
    -- keeps the requests their new period still covers.
    SELECT v_sweep_groups || array_agg(r.group_id),
           v_sweep_dates  || array_agg(r.session_date)
      INTO v_sweep_groups, v_sweep_dates
      FROM (
        SELECT DISTINCT r.group_id, r.session_date
          FROM session_substitution_requests r
         WHERE r.group_id     = v_removed_group
           AND r.requested_by = v_removed_gedu
           AND r.status <> 'withdrawn'::public.substitution_request_status
           AND public.group_session_starts_at(r.group_id, r.session_date) >= v_now
      ) r;
  END LOOP;

  -- Trainee seats removed, with the assignments and for the same reason: the
  -- one-seat-per-product trigger refuses an add while a seat of the other
  -- kind is still there, so every remove runs before any add. A trainee holds
  -- no substitution request, so nothing is swept.
  FOR v_trainee IN SELECT * FROM jsonb_array_elements(p_trainees_removed) LOOP
    DELETE FROM gedu_group_trainees
     WHERE group_id = (v_trainee->>'groupId')::UUID
       AND gedu_id  = (v_trainee->>'geduId')::UUID;
  END LOOP;

  -- A deleted group takes its assignments, sessions and seat placements with
  -- it, by their foreign keys, so the seats placed in it are back in the
  -- unassigned inbox.
  IF array_length(p_deleted_group_ids, 1) > 0 THEN
    DELETE FROM product_groups
     WHERE id = ANY(p_deleted_group_ids)
       AND product_id = p_product_id;
  END IF;

  FOR v_group IN SELECT * FROM jsonb_array_elements(p_renamed_groups) LOOP
    UPDATE product_groups
       SET name = v_group->>'name'
     WHERE id = (v_group->>'groupId')::UUID
       AND product_id = p_product_id;
  END LOOP;

  -- An added group's educators arrive inline as `gedus: [{ geduId, role }]`.
  -- They join the batch's adds ahead of the explicit ones, addressed by the
  -- group's real id, so both go through the one add below.
  FOR v_group IN SELECT * FROM jsonb_array_elements(p_added_groups) LOOP
    INSERT INTO product_groups (product_id, name)
    VALUES (p_product_id, v_group->>'name')
    RETURNING id INTO v_new_id;

    v_temp_map := v_temp_map || jsonb_build_object(v_group->>'tempId', v_new_id::TEXT);

    IF jsonb_typeof(v_group->'gedus') = 'array' THEN
      FOR v_inline_gedu IN SELECT * FROM jsonb_array_elements(v_group->'gedus') LOOP
        v_adds := v_adds || jsonb_build_array(
          v_inline_gedu || jsonb_build_object('groupId', v_new_id::TEXT)
        );
      END LOOP;
    END IF;
  END LOOP;

  v_adds := v_adds || p_gedu_assignments_added;

  -- An add { groupId, geduId, role } (an omitted role is a primary):
  --   - a current period on that group in that role: nothing to do;
  --   - a current period there in another role: a role change, which ends that
  --     period and starts one in the new role, both with cause role_changed, so
  --     past sessions keep the role they were taught in — unless the period
  --     began in this very batch, when its role is corrected in place, since
  --     ending it at the instant it began would leave a period of no length;
  --   - otherwise a new period from this instant, cause assigned. A gedu still
  --     current on another group of the product meets the one-live-period
  --     index, which is the error an admin assigning one gedu to two groups has
  --     always met.
  FOR v_assignment IN SELECT * FROM jsonb_array_elements(v_adds) LOOP
    IF v_temp_map ? (v_assignment->>'groupId') THEN
      v_resolved_group := (v_temp_map->>(v_assignment->>'groupId'))::UUID;
    ELSE
      v_resolved_group := (v_assignment->>'groupId')::UUID;
    END IF;

    v_gedu_id := (v_assignment->>'geduId')::UUID;
    v_role    := COALESCE(
                   (v_assignment->>'role')::public.gedu_assignment_role,
                   'primary'
                 );

    SELECT a.id, a.role, a.started_at INTO v_current
      FROM gedu_group_assignments a
     WHERE a.group_id = v_resolved_group
       AND a.gedu_id  = v_gedu_id
       AND a.ended_at IS NULL
       FOR UPDATE;

    IF FOUND THEN
      CONTINUE WHEN v_current.role = v_role;

      IF v_current.started_at = v_now THEN
        UPDATE gedu_group_assignments
           SET role = v_role
         WHERE id = v_current.id;
        CONTINUE;
      END IF;

      UPDATE gedu_group_assignments
         SET ended_at  = v_now,
             end_cause = 'role_changed',
             ended_by  = v_actor
       WHERE id = v_current.id;

      INSERT INTO gedu_group_assignments (
        group_id, gedu_id, product_id, role, started_at, start_cause, started_by
      ) VALUES (
        v_resolved_group, v_gedu_id, p_product_id, v_role, v_now, 'role_changed', v_actor
      );
    ELSE
      INSERT INTO gedu_group_assignments (
        group_id, gedu_id, product_id, role, started_at, start_cause, started_by
      ) VALUES (
        v_resolved_group, v_gedu_id, p_product_id, v_role, v_now, 'assigned', v_actor
      );
    END IF;
  END LOOP;

  -- Trainee seats added, after every remove. A group added in this batch is
  -- addressed by its tempId. No ON CONFLICT: re-adding a seat that is
  -- there, or placing a gedu already seated on the product, is refused.
  FOR v_trainee IN SELECT * FROM jsonb_array_elements(p_trainees_added) LOOP
    IF v_temp_map ? (v_trainee->>'groupId') THEN
      v_resolved_group := (v_temp_map->>(v_trainee->>'groupId'))::UUID;
    ELSE
      v_resolved_group := (v_trainee->>'groupId')::UUID;
    END IF;

    INSERT INTO gedu_group_trainees (group_id, gedu_id, product_id)
    VALUES (v_resolved_group, (v_trainee->>'geduId')::UUID, p_product_id);
  END LOOP;

  -- A seat moved between groups, a move { seatId, toGroupId } with a NULL
  -- toGroupId meaning the unassigned inbox: its live placement ends and the
  -- next starts at one instant, both with cause regrouped. Placements are
  -- stamped with now(), as every seat and placement writer stamps them, so a
  -- placement's instants compare with its seat's.
  FOR v_move IN SELECT * FROM jsonb_array_elements(p_seat_moves) LOOP
    IF (v_move->'toGroupId') IS NULL OR jsonb_typeof(v_move->'toGroupId') = 'null' THEN
      v_real_to_id := NULL;
    ELSIF v_temp_map ? (v_move->>'toGroupId') THEN
      v_real_to_id := (v_temp_map->>(v_move->>'toGroupId'))::UUID;
    ELSE
      v_real_to_id := (v_move->>'toGroupId')::UUID;
    END IF;
    v_seat_id := (v_move->>'seatId')::UUID;

    -- Only a seat that holds its place moves: an ended seat keeps the group it
    -- ended in. A move naming one, from a panel that loaded before the seat
    -- ended, is skipped; the panel refetches after the batch and no longer
    -- shows it.
    PERFORM 1
       FROM seats s
      WHERE s.id = v_seat_id
        AND s.product_id = p_product_id
        AND public.is_held_seat(s.ended_at);
    CONTINUE WHEN NOT FOUND;

    SELECT pl.id, pl.group_id INTO v_placement
      FROM seat_placements pl
     WHERE pl.seat_id = v_seat_id
       AND pl.ended_at IS NULL
       FOR UPDATE;

    IF FOUND THEN
      -- Already there: nothing starts or ends.
      CONTINUE WHEN v_placement.group_id = v_real_to_id;

      UPDATE seat_placements
         SET ended_at  = now(),
             end_cause = 'regrouped',
             ended_by  = v_actor
       WHERE id = v_placement.id;
    END IF;

    IF v_real_to_id IS NOT NULL THEN
      INSERT INTO seat_placements (
        seat_id, group_id, product_id, started_at, start_cause, started_by
      ) VALUES (
        v_seat_id, v_real_to_id, p_product_id, now(), 'regrouped', v_actor
      );
    END IF;
  END LOOP;

  -- The removals' sweeps, against the batch's end state. Each is the same
  -- fixpoint every other unseating runs, so a chain that starts here unwinds
  -- exactly as it does there.
  FOR v_sweep IN
    SELECT DISTINCT s.group_id, s.session_date
      FROM unnest(v_sweep_groups, v_sweep_dates) AS s(group_id, session_date)
  LOOP
    PERFORM public.cascade_withdraw_orphaned_substitution_requests(
              v_sweep.group_id, v_sweep.session_date
            );
  END LOOP;

  RETURN jsonb_build_object('tempMap', v_temp_map);
END;
$$;

COMMENT ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) IS 'The admin groups panel''s whole batch, applied in one transaction: end assignments, delete groups, rename groups, add groups (each with its educators inline), add assignments, and move seats between groups. Admin-only, guard-first, and it takes the PRODUCT row''s lock first so two admins editing one product''s groups serialize rather than interleave. Every period the batch starts or ends records the acting admin as started_by or ended_by. An assignment is a PERIOD, and every assignment period the batch ends or starts is stamped with ONE clock_timestamp() read under that lock: a removal { groupId, geduId } ends the current period at that instant with cause unassigned (no current period is a silent no-op) and never deletes it; an add { groupId, geduId, role } is a no-op when the gedu is current on that group in that role, a ROLE CHANGE when current there in another role — the period ends and one in the new role starts at the same instant, both with cause role_changed, so past sessions keep the role they were taught in, except that a period begun in this same batch has its role corrected in place rather than leave a period of no length — and otherwise starts a new period at that instant with cause assigned. Re-adding a gedu who was removed is a new row; the gap belongs to neither. Removes run BEFORE adds, so moving an educator from group A to group B is one batch: A''s period ends where B''s begins, and the one-live-period-per-product index would otherwise refuse the add, as it refuses assigning one gedu to two groups of a product. A seat move { seatId, toGroupId } (toGroupId NULL for the unassigned inbox) ends the seat''s live placement and starts the next at one instant, now() as every placement writer stamps it, both with cause regrouped; a move to the group the seat is already in writes nothing, and a move of a seat that no longer holds its place (is_held_seat) is skipped silently, so an ended seat keeps the group it ended in. Deleting a group deletes its assignments, sessions and seat placements by their foreign keys, which leaves its seats in the unassigned inbox. Newly added groups are addressed by a client-minted `tempId` and the returned `tempMap` hands back the real ids, which is what lets one batch create a group and move seats into it. An added GROUP''s educators arrive as gedus: [{ geduId, role }] and are added exactly as explicit adds are, ahead of them. An omitted role is a primary, which is also the column''s default. This function is DELIBERATELY ASSIGNMENT-ONLY with respect to session substitutions, and is annotated as such in the completeness check: it is the writer of the permanent relationship, not a gate on it. Ending an assignment also sweeps the substitution requests it orphans: for every date the removed gedu held a live request on whose session starts at or after the removal, the same fixpoint every other unseating runs — a session that started before the removal still belongs to the ended period, so nothing in the past is withdrawn. The sweeps run at the end of the batch, after the adds, so a gedu removed and re-added in one batch keeps the requests their new period covers. It remains ASSIGNMENT-ONLY as a GATE — it still gates on nothing and still writes no substitution row — but a writer that can unseat somebody has to leave the derivation consistent, or an admin could answer a request filed by a person who is no longer expected at the session. TRAINEE SEATS ride the same batch: p_trainees_removed and p_trainees_added, each element { groupId, geduId } (an added one may name a tempId), removed with the assignments and added after them, so the one-seat-per-product trigger, which refuses a gedu holding both a current assignment and a trainee seat on the product, judges the batch''s end state. An added trainee seat has no ON CONFLICT, so placing a gedu already seated on the product is refused.';

REVOKE ALL ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) TO service_role;
