-- The writers of seats and waitlist entries start and end periods.
--
-- Every function that took, gave up or queued for a seat wrote the one
-- participations row and its status. Each now writes the table that holds what
-- it does: a seat starts as a period in the participant's enrollment on the
-- product (created with its first seat), with a placement when a group is
-- known; a seat ends at one instant together with its live placement and its
-- subscription; a place in line is a waitlist entry, inserted and deleted.
-- Every start and end names its cause and the person who acted, where there
-- was one.
--
-- WHAT THIS CHANGES
--
--  1. Two internal primitives: start_seat, the one way a seat starts, and
--     end_seat, the one way a seat ends.
--  2. The signup writers: count_live_seats, confirm_booking, create_booking,
--     admin_enroll_participant.
--  3. The waitlist writers: join_waitlist, join_product_waitlist,
--     promote_from_waitlist, demote_to_waitlist, send_seat_offer,
--     respond_seat_offer, claim_expired_seat_offer_notifications,
--     leave_my_waitlist_spot, and update_product's waitlist delete.
--  4. The leaving writers: admin_remove_seat, admin_remove_waitlist_entry,
--     cancel_my_enrollment, erase_enrollments.
--  5. The functions and the type these replace are dropped, and the comments
--     that named them name their successors.
--
-- Every function that takes an id of a seat or an entry is dropped and created
-- again, since a parameter cannot be renamed in place.

-- ---------------------------------------------------------------------------
-- 0. What is replaced
-- ---------------------------------------------------------------------------

DROP FUNCTION public.end_participation(uuid, public.participation_end_reason);
DROP FUNCTION public.admin_remove_participation(uuid, uuid);
DROP FUNCTION public.cancel_my_enrolment(uuid, public.leaving_reason, text);
DROP FUNCTION public.erase_participations(uuid[]);
DROP FUNCTION public.count_active_seats(uuid);
DROP FUNCTION public.promote_from_waitlist(uuid, uuid);
DROP FUNCTION public.demote_to_waitlist(uuid);
DROP FUNCTION public.send_seat_offer(uuid);
DROP FUNCTION public.respond_seat_offer(uuid, timestamptz, boolean);
DROP FUNCTION public.claim_expired_seat_offer_notifications(uuid);
DROP FUNCTION public.leave_my_waitlist_spot(uuid);

DROP TYPE public.participation_end_reason;

-- ---------------------------------------------------------------------------
-- 1. The primitives
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.start_seat(
  p_product_id     uuid,
  p_participant_id uuid,
  p_customer_id    uuid,
  p_booking_id     uuid,
  p_cause          public.seat_start_cause,
  p_actor_id       uuid,
  p_group_id       uuid,
  OUT seat_id       uuid,
  OUT enrollment_id uuid
)
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_enrollment_id uuid;
  v_seat_id       uuid;
BEGIN
  -- The participant's enrollment on the product, written with their first
  -- seat: a rejoin, a promotion after a demote and a second booking after
  -- leaving all add a seat to the one enrollment.
  INSERT INTO public.enrollments (product_id, participant_id)
  VALUES (p_product_id, p_participant_id)
  ON CONFLICT ON CONSTRAINT enrollments_participant_id_product_id_key DO NOTHING;

  SELECT e.id INTO v_enrollment_id
    FROM public.enrollments e
   WHERE e.participant_id = p_participant_id
     AND e.product_id = p_product_id;

  -- now(), never clock_timestamp(): is_live_seat reads now(), so a seat
  -- stamped later than the transaction's start would not be live inside the
  -- transaction that started it. A second open seat on the enrollment is
  -- refused by uq_seats_open_per_enrollment, and a seat beside a waitlist
  -- entry by validate_seat_has_no_waitlist_entry, both with unique_violation.
  INSERT INTO public.seats (
    enrollment_id, product_id, participant_id, customer_id, booking_id,
    started_at, start_cause, started_by
  ) VALUES (
    v_enrollment_id, p_product_id, p_participant_id, p_customer_id, p_booking_id,
    now(), p_cause, p_actor_id
  )
  RETURNING id INTO v_seat_id;

  -- A group named in the same step places the seat from its first instant. A
  -- group of another product is refused by the placement's composite foreign
  -- key on product_groups (id, product_id).
  IF p_group_id IS NOT NULL THEN
    INSERT INTO public.seat_placements (
      seat_id, group_id, product_id, started_at, start_cause, started_by
    ) VALUES (
      v_seat_id, p_group_id, p_product_id, now(), 'with_seat', p_actor_id
    );
  END IF;

  seat_id := v_seat_id;
  enrollment_id := v_enrollment_id;
END;
$$;

COMMENT ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid) IS 'Internal: the one way a seat starts. Inserts the participant''s enrollment on the product if this is their first seat there, then a seat in it starting at now() with p_cause, p_actor_id as started_by (NULL when the system acts) and p_booking_id, and — when p_group_id is given — a placement in that group from the same instant, cause with_seat. Returns the seat''s and the enrollment''s ids. now() rather than clock_timestamp() because is_live_seat reads now(), so the seat is live inside the transaction that started it. The caller holds the product row FOR UPDATE and has made every refusal of its own; a second open seat on the enrollment, a seat beside a waitlist entry of the participant on the product and a group of another product are refused by the tables. Granted to nobody: the SECURITY DEFINER writers call it.';

REVOKE ALL ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, OUT seat_id uuid, OUT enrollment_id uuid) FROM PUBLIC;

CREATE FUNCTION public.end_seat(
  p_seat_id  uuid,
  p_cause    public.seat_end_cause,
  p_actor_id uuid DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_ended_at                timestamptz;
  v_stripe_subscription_id  text;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The end is read again under it, so two concurrent ends see one another.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT ended_at INTO v_ended_at
    FROM public.seats
   WHERE id = p_seat_id;

  -- A seat ends once: one already ended answers noop, so a redelivered Stripe
  -- deletion writes nothing.
  IF v_ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  SELECT stripe_subscription_id INTO v_stripe_subscription_id
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id;

  -- One instant for all three, now() as every seat writer stamps. The live
  -- placement ends first: a seat may not end while a placement of it is open.
  UPDATE public.seat_placements
     SET ended_at  = now(),
         end_cause = 'seat_ended',
         ended_by  = p_actor_id
   WHERE seat_id = p_seat_id
     AND ended_at IS NULL;

  UPDATE public.seats
     SET ended_at  = now(),
         end_cause = p_cause,
         ended_by  = p_actor_id
   WHERE id = p_seat_id;

  UPDATE public.family_subscriptions
     SET status   = 'cancelled',
         ended_at = now()
   WHERE seat_id = p_seat_id;

  RETURN jsonb_build_object(
    'kind', 'cancelled',
    'product_id', v_product_id,
    'stripe_subscription_id', v_stripe_subscription_id,
    'reason', p_cause::text
  );
END;
$$;

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, at one instant, now(): the seat''s live placement ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does), and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal. The seat and its placements are kept, so the family reads the feed up to that day. A seat already ended, or not there at all, answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless. Otherwise answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

REVOKE ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The signup writers
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.count_live_seats(p_product_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND (s.ended_at IS NULL OR s.ended_at > now());
$$;

COMMENT ON FUNCTION public.count_live_seats(p_product_id uuid) IS 'The seats on a product that have not ended — every open seat, and one ending at an instant still to come — the number its seat cap is measured against, asked by a writer holding the product lock. Not is_live_seat: that asks about the transaction''s now(), which predates the lock, so a seat another writer started while this one queued would not yet be live to it and the cap would let one more through. A waitlist entry and a pending booking hold no seat and are not counted. service_role only.';

REVOKE ALL ON FUNCTION public.count_live_seats(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.count_live_seats(p_product_id uuid) TO service_role;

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
       AND (s.ended_at IS NULL OR s.ended_at > now());
    RETURN v_facts || jsonb_build_object(
      'kind', 'settled',
      'seat_id', v_seat_id,
      'enrollment_id', v_enrollment_id,
      'idempotent', TRUE
    );
  END IF;

  -- Already in: a seat that has not ended, or a place in line. Not
  -- is_live_seat: this transaction's now() predates the product lock, so a
  -- seat a concurrent confirmation started while this one queued would not
  -- yet be live to it. The tables refuse a second open seat and a seat beside
  -- an entry as the backstop.
  SELECT s.id INTO v_existing_seat_id
    FROM public.seats s
   WHERE s.product_id = v_booking.product_id
     AND s.participant_id = v_booking.participant_id
     AND (s.ended_at IS NULL OR s.ended_at > now());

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

COMMENT ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) IS 'Turns a booking into a seat: the one path, called in the same transaction for a free or external booking and from the Stripe webhook for a paid one. Locks the product, then the booking. A booking already settled returns kind=settled with idempotent=true and the seat_id and enrollment_id of the seat it confirmed, both NULL if that seat has ended, and writes nothing, so a redelivered event never puts a seat back. A booking already duplicate returns kind=duplicate_payment again. A session id other than the one the booking stores raises check_violation, and that includes passing one to a booking that stores none. If the participant holds a seat on the product that has not ended (read so, not as is_live_seat, because the transaction''s now() predates the lock), or has a waitlist entry there, the booking becomes duplicate and returns kind=duplicate_payment with existing_seat_id and existing_waitlist_entry_id, one of them set (both NULL on a repeat if what was there has since gone). Otherwise it starts the seat through start_seat — cause booked, started_by the booking''s customer, in the participant''s enrollment on the product, created if it is their first — placed automatically when the product charges nothing and has exactly one group, and returns kind=settled with seat_id, enrollment_id and idempotent=false. Every return carries the booking''s booking_id, customer_id, participant_id, product_id, purchase_shape and currency, so the webhook reads nothing from Stripe metadata. Deliberately audience-ungated: validation happened before the money, and an after-money recorder refusing would strand a charge with no seat. service_role only: it has no auth.uid() and trusts the calling route.';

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
  -- conflicts on — a seat that has not ended, or a place in line — or a
  -- signup can pass here, take the parent's money, and then be refused at
  -- confirmation with nothing to show for it.
  IF EXISTS (
    SELECT 1 FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND (s.ended_at IS NULL OR s.ended_at > now())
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
    v_seats_taken := public.count_live_seats(p_product_id);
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

COMMENT ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) IS 'The family self-enrollment gate: validates one signup against the product (audience, effective status, registration window, currency, purchase shape, a seat not yet ended or a waitlist entry already there, seat cap), records the required consents and writes the booking with the parent''s UTM tag and School of Gaming answer. Free and external bookings are settled in the same transaction and return kind=free_active or kind=external_active with the seat_id and enrollment_id confirm_booking started. Paid shapes return kind=pending with booking_id and open_checkout_sessions, the session ids of any other pending booking for this product and participant whose Session is still open, for the route to expire; the seat waits for the Stripe webhook to call confirm_booking, and a pending booking holds no seat. A full product (count_live_seats at the cap) returns kind=full before any of it, because nobody enrolled. Holds the product row FOR UPDATE from its first statement, which is what makes the seat-cap count race-free against a concurrent signup. record_required_consents runs for EVERY purchase shape, because the parent agreed here, and an acceptance behind an abandoned Checkout is a harmless true statement; it names p_customer_id as accepted_by as well as customer, which tells these rows apart from the ones admin_enroll_participant writes. service_role only: this function has no auth.uid() and trusts the calling route to have pinned p_customer_id to the session user, and to pass the UTM tag only under marketing cookie consent.';

CREATE OR REPLACE FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid) RETURNS jsonb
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
  -- beside the participant's waitlist entry. Re-checking it here would be a
  -- race, not a safeguard.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      p_product_id, p_participant_id, v_customer_id, NULL,
      'admin_enrolled', (SELECT auth.uid()), v_auto_group_id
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

COMMENT ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid) IS 'Admin-gated comp-enrollment: starts a seat for a participant on a product (start_seat, cause admin_enrolled, started_by the acting admin), in their enrollment there, created if it is their first, bypassing payment, seat caps and registration windows by design. Returns seat_id, enrollment_id and customer_id. Refuses only a paid consumer club — the one shape whose seat requires a Stripe subscription this function cannot create; free clubs enroll like any free camp or event. It enforces the audience: a customer profile takes a seat as their own customer and needs for_parents, anyone else is resolved through the parent link and needs for_gamers. It places the seat automatically when the product charges nothing (billing_mode free or external_contract) AND has exactly one group, matching the family self-enrollment path; a PAID camp or event lands in the unassigned inbox, as does any product with zero or several groups, and whether the single group has a gedu assigned is not consulted. That placement is why the product read takes FOR UPDATE — the group count has to be taken under the same lock the group editor holds. A participant who already holds a seat on the product, or waits on its waitlist, is refused by the tables with unique_violation. It is the THIRD door into record_required_consents, and the only one that neither prompts nor refuses: admins are trusted, a comp-enrollment is arranged with the family off-platform, so every slug in the product''s requirement set is supplied automatically and the acceptance rows are written on the family''s behalf — customer_id the family''s, accepted_by the acting admin''s auth.uid(). It runs AFTER the seat starts, so an acceptance exists only where a seat does. There is no consent argument on this function or on the route above it: nothing about the Add button''s behaviour differs on a consent-requiring product.';

-- ---------------------------------------------------------------------------
-- 3. The waitlist writers
-- ---------------------------------------------------------------------------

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

  -- A seat that has not ended, as the gate in create_booking reads it: a seat
  -- started while this call queued on the lock counts.
  SELECT s.id INTO v_seat_id
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.participant_id = p_participant_id
     AND (s.ended_at IS NULL OR s.ended_at > now());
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

CREATE OR REPLACE FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.assert_role('customer');

  -- Everything else — product lock, parent-of-gamer check, waitlist_enabled
  -- gate, idempotency, the consent gate, the clock_timestamp() ordering stamp,
  -- the entry's tag and answer — lives in the engine. This function's whole job
  -- is authorization plus pinning the actor to the session.
  RETURN public.join_waitlist(
    p_product_id, p_participant_id, (SELECT auth.uid()), p_consented_documents,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in
  );
END;
$$;

COMMENT ON FUNCTION public.join_product_waitlist(p_product_id uuid, p_participant_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) IS 'Guarded, authenticated-facing entry point for joining a product waitlist, returning join_waitlist''s answer. The customer is auth.uid(); the parent-of-gamer check and the required-consent gate both live in join_waitlist. The UTM tag and School of Gaming mailing answer are written onto the booking a fresh join inserts. The waitlist route passes the tag only under the request''s marketing cookie consent; a parent calling this function directly can label only their own place in line, with values they typed themselves rather than ones read off a tracked visit, and the label grants nothing.';

CREATE FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    UUID;
  v_entry         public.waitlist_entries;
  v_seat_id       UUID;
  v_enrollment_id UUID;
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
  -- product is refused by the placement's foreign key.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      v_product_id, v_entry.participant_id, v_entry.customer_id,
      v_entry.booking_id, 'promoted_from_waitlist', (SELECT auth.uid()), p_group_id
    ) st;

  RETURN jsonb_build_object(
    'kind', 'promoted',
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'product_id', v_product_id,
    'group_id', p_group_id
  );
END;
$$;

COMMENT ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) IS 'Admin-gated promotion of a waitlist entry into a seat, under the product gate lock. Deletes the entry, offer stamps and all — an admin dragging an invited entry is honouring that offer by hand, which ends it, and the emailed link stops validating because its entry is gone — then starts the seat through start_seat: cause promoted_from_waitlist, started_by the acting admin, carrying the entry''s booking, in the participant''s enrollment on the product (created if it is their first), placed from its first instant in p_group_id when one is given (a group of another product is refused by the placement''s foreign key), else in the unassigned inbox. No seat-count gate by design — promoting from a full waitlist is a deliberate capacity override. Returns kind=promoted with seat_id, enrollment_id, product_id and group_id. An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop.';

REVOKE ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid) TO service_role;

CREATE FUNCTION public.demote_to_waitlist(p_seat_id uuid) RETURNS jsonb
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

  IF v_seat.ended_at IS NOT NULL THEN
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

CREATE FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product        public.products;
  v_product_id     uuid;
  v_sent_at        timestamptz;
  v_customer_id    uuid;
  v_participant_id uuid;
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
  SELECT seat_offer_sent_at, customer_id, participant_id
    INTO v_sent_at, v_customer_id, v_participant_id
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
  -- button twice.
  IF v_sent_at IS NOT NULL AND v_sent_at + interval '5 days' > now() THEN
    RETURN jsonb_build_object(
      'kind',              'offered',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id,
      'customer_id',       v_customer_id,
      'participant_id',    v_participant_id,
      'sent_at',           v_sent_at,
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
  RETURNING seat_offer_sent_at INTO v_sent_at;

  RETURN jsonb_build_object(
    'kind',              'offered',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id',        v_product_id,
    'customer_id',       v_customer_id,
    'participant_id',    v_participant_id,
    'sent_at',           v_sent_at,
    'idempotent',        FALSE
  );
END;
$$;

COMMENT ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) IS 'Offer an open seat to one waitlist entry, under the product gate lock. Refuses anything but a no-charge product (free or external_contract) and anything but exactly one group — accepting has to place the child, and the family is never asked to choose. Stamps the entry''s seat_offer_sent_at with now() truncated to MILLISECONDS, which is load-bearing: the emailed token is signed over the entry id and that exact instant and compared back through a JavaScript Date, which cannot hold microseconds. Returns kind=offered with waitlist_entry_id, product_id, customer_id, participant_id, the stored stamp as sent_at (never the caller''s idea of it) and idempotent — false only on the call that wrote a stamp, true when a LIVE offer was already standing. The mail keys on idempotent = false, the same signal join_waitlist returns for the same reason; a replay deliberately does not refresh the deadline, because a family reading a date in their inbox must not have it moved. An EXPIRED offer is re-offerable and clears the old expiry-notification stamp with it. An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop. No EXECUTE grant to authenticated: the admin route calls it through the service-role client, having established the admin''s identity itself.';

REVOKE ALL ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) TO service_role;

CREATE FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamptz, p_accept boolean) RETURNS jsonb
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
  -- under the lock.
  v_within_window := v_entry.seat_offer_sent_at + interval '5 days' > now();

  IF p_accept AND NOT v_within_window THEN
    RETURN jsonb_build_object(
      'kind',              'expired',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id
    );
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
    -- accepted, so they started the seat, which carries the entry's booking.
    SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
      FROM public.start_seat(
        v_product_id, v_entry.participant_id, v_entry.customer_id,
        v_entry.booking_id, 'seat_offer_accepted', v_entry.customer_id, v_group_id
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

COMMENT ON FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamptz, p_accept boolean) IS 'A family''s answer to a seat offer on a waitlist entry, under the product gate lock. Compare-and-swap on p_offer_sent_at against the entry''s stored stamp: every way an offer ends moves that value or takes the entry away, so a used link, a stale tab and a superseded offer all come back ''stale'' (or ''not_found'' once the entry is gone) with no revocation table anywhere. The five-day window is re-checked here rather than trusted from the token, because the in-app path (a parent pressing Accept in My SOG) carries no token. THE WINDOW BINDS ACCEPT ALONE; an accept after it answers kind=expired with waitlist_entry_id and product_id and writes nothing. A DECLINE succeeds for as long as the entry exists, late or not: the deadline is there to stop a seat being claimed after we have offered it elsewhere, and none of that reasoning reaches a family giving a place back. THE DECLINED RESULT CARRIES TWO FLAGS AND THEY ANSWER DIFFERENT QUESTIONS. within_window says the answer beat the deadline. already_notified says seat_offer_expiry_notified_at was set when we read it — read before the DELETE, because the DELETE takes the column with it. The caller mails on within_window OR NOT already_notified, which skips the mail only where the no-response mail demonstrably went: expiry here is OBSERVED rather than scheduled, so an offer nobody looked at between its fifth day and a late answer was never reported. The already_notified read is deliberately not locked against a concurrent sweep, so the worst case is one duplicate staff mail, which is the recoverable direction. THE PRODUCT IS RE-CHECKED BY ID ON THE LOCK: a MISSING product answers ''stale'' and grants nothing. That is the boundary of this function''s grandfathering — the TERMS the offer went out on survive an admin''s edit (the billing mode is deliberately not re-read), but the product''s own existence is not a term. That guard is also the one refusal that stays generic all the way out to the reader: every other ''stale'' resolves to ''used'' when the caller re-reads the entry, and only an entry still holding this exact live offer resolves to ''invalid''. ACCEPT deletes the entry and starts the seat through start_seat — cause seat_offer_accepted, started_by the entry''s customer, carrying the entry''s booking, in the participant''s enrollment (created if it is their first) — placed in the product''s single group, resolved again at answer time; if the product no longer has exactly one group the seat is still granted and lands unassigned. It answers kind=accepted with waitlist_entry_id, seat_id, enrollment_id, product_id, group_id, customer_id and participant_id. There is no seat-count gate, deliberately: the same capacity override promote_from_waitlist makes, with a stronger claim behind it. DECLINE deletes the entry, matching leave_my_waitlist_spot, and answers kind=declined with waitlist_entry_id, product_id, customer_id, participant_id and the two flags, because none of it can be read afterwards. No EXECUTE grant to authenticated: the public landing route has no session to guard on — the signed token is the authorization — and the in-app route establishes the parent''s ownership before calling.';

REVOKE ALL ON FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamptz, p_accept boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamptz, p_accept boolean) TO service_role;

CREATE FUNCTION public.claim_expired_seat_offer_notifications(p_waitlist_entry_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_claimed jsonb;
BEGIN
  -- One statement, and that is the design. The UPDATE both selects the entries
  -- to notify about and marks them notified, so the set it returns is the set
  -- this caller owns: a concurrent sweep re-evaluates
  -- `seat_offer_expiry_notified_at IS NULL` after this one commits and finds
  -- nothing. Exactly-once by construction, with no advisory lock and nothing
  -- held across the Brevo call.
  --
  -- There is no cron job. Expiry is observed rather than scheduled — an admin
  -- opening the dashboard or the groups panel runs this, and so does a family
  -- clicking a link that has already run out, which is itself an observation.
  -- The cost of that is latency (staff hear about a silent family the next time
  -- somebody looks) and the benefit is that nothing has to be provisioned,
  -- monitored or reasoned about at 3am.
  --
  -- THE SCOPE ARGUMENT, AND WHY IT IS NOT DECORATION
  --
  -- NULL is the platform-wide sweep, and it is what the ADMIN surfaces pass:
  -- an admin opening the dashboard or a groups panel is entitled to observe
  -- every lapsed offer, and a global claim is the whole point of a sweep on
  -- mount. A non-NULL id claims THAT ENTRY AND NOTHING ELSE, and it is what
  -- every family-triggered observation passes.
  --
  -- The split is a security boundary rather than an optimisation. The emailed
  -- link is a signed token that names exactly one entry and never expires as a
  -- signature — the five-day window is checked against the entry, not against
  -- the token's age — so an old leaked link is a credential that goes on
  -- working as a trigger forever. Unscoped, that made it a permanent,
  -- unthrottled trigger for a platform-wide write and a fan-out of staff mail
  -- about families the clicker has nothing to do with. Scoped, the worst a
  -- leaked link can do is claim the notification for the one entry it already
  -- names. The in-app answer passes its own id for the same reason: a
  -- credential that names one entry may only claim that entry, whatever kind
  -- of credential it is.
  --
  -- SILENCE COSTS THE PLACE IN LINE, AND IT IS SPENT HERE
  --
  -- The claim is also where the family goes to the back of the queue. An offer
  -- that ran out unanswered is a turn that came up and was not taken, and
  -- holding the position through it would mean the same family is asked first
  -- again next time while everybody behind them waits a second round for an
  -- answer that never comes.
  --
  -- `clock_timestamp()`, NOT `now()`, which is this schema's rule for every
  -- cross-transaction ordering key rather than a preference: `waitlisted_at`
  -- is the key that ORDERS ENTRIES AGAINST EACH OTHER, and `now()` is frozen at
  -- transaction start — so a platform-wide sweep claiming three lapsed offers
  -- in one statement would stamp all three identically and leave their new
  -- order to the `id` tiebreaker rather than to anything meaningful.
  -- `seat_offer_expiry_notified_at` beside it keeps `now()` for the opposite
  -- reason: it is a deadline-shaped record of when we told staff, compared
  -- against nothing but itself.
  --
  -- The two offer stamps are deliberately LEFT ALONE. `seat_offer_sent_at`
  -- surviving is what the emailed token's compare-and-swap still matches
  -- against — a late decline has to keep working, and the landing page tells an
  -- expired link apart from a used one by exactly that value — and the notified
  -- stamp is what makes this claim exactly-once. A re-offer replaces both, so
  -- the entry is still re-offerable and a second silence notifies again.
  WITH claimed AS (
    UPDATE public.waitlist_entries w
       SET seat_offer_expiry_notified_at = now(),
           waitlisted_at                 = clock_timestamp()
     WHERE w.seat_offer_sent_at IS NOT NULL
       AND w.seat_offer_sent_at + interval '5 days' <= now()
       AND w.seat_offer_expiry_notified_at IS NULL
       AND (p_waitlist_entry_id IS NULL OR w.id = p_waitlist_entry_id)
    RETURNING w.id, w.product_id, w.customer_id, w.participant_id, w.seat_offer_sent_at
  )
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'waitlist_entry_id', c.id,
               'product_id',        c.product_id,
               'customer_id',       c.customer_id,
               'participant_id',    c.participant_id,
               'sent_at',           c.seat_offer_sent_at
             )
             ORDER BY c.seat_offer_sent_at, c.id
           ),
           '[]'::jsonb
         )
    INTO v_claimed
    FROM claimed c;

  RETURN v_claimed;
END;
$$;

COMMENT ON FUNCTION public.claim_expired_seat_offer_notifications(p_waitlist_entry_id uuid) IS 'Claim seat offers that have run out unanswered and have not been reported to staff, and return what the mails need: per entry, waitlist_entry_id, product_id, customer_id, participant_id and sent_at. One data-modifying CTE does both halves, which is what makes the notification exactly-once under concurrency: a second sweep re-evaluates seat_offer_expiry_notified_at IS NULL after the first commits and claims nothing, with no advisory lock and nothing held across the send. TWO MODES, and the argument is a security boundary rather than an optimisation. p_waitlist_entry_id NULL sweeps the whole platform and is what the ADMIN surfaces pass — an admin opening the dashboard or a groups panel is entitled to observe every lapsed offer. A non-NULL id claims that entry and nothing else, and is what every FAMILY-triggered observation passes: the emailed link is a signed token naming exactly one entry whose signature never expires, so unscoped it was a permanent unthrottled trigger for a platform-wide write; scoped, the worst a leaked link can do is claim the notification for the entry it already names. The in-app answer passes its own id on the same rule — a credential that names one entry may only claim that entry. There is deliberately no cron job — expiry is OBSERVED rather than scheduled. SILENCE COSTS THE PLACE IN LINE: the same statement re-stamps waitlisted_at with clock_timestamp(), moving each claimed family to the back of the queue, because a turn that came up and was not taken must not be offered first again while everybody behind waits another round. clock_timestamp() rather than now(), the rule for every cross-transaction ordering key — waitlisted_at orders entries against each other, and a sweep claiming several in one frozen transaction time would stamp them all identically. The two offer stamps are left alone: seat_offer_sent_at is what the emailed token still compares against (a late decline keeps working, and the landing page tells an expired link from a used one by that value) and the notified stamp is what makes this claim exactly-once. The claimed entries stay in the line, so the offer is still re-offerable and a second silence notifies again. Service-role only; the route establishes who is calling.';

REVOKE ALL ON FUNCTION public.claim_expired_seat_offer_notifications(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_expired_seat_offer_notifications(p_waitlist_entry_id uuid) TO service_role;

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

COMMENT ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) IS 'Give up a place in a waitlist. Authorized to the purchasing parent (customer_id = auth.uid()): an entry that is someone else''s, or not there, answers kind=not_found alike. Under the product gate lock it deletes the entry — a place in line is not a seat, so there is no history to keep, including an entry an admin''s demotion filed — and answers kind=left with waitlist_entry_id and product_id. An entry that left the line between the ownership read and the lock (an admin''s promotion, a decline in another tab) answers kind=noop and deletes nothing.';

REVOKE ALL ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.leave_my_waitlist_spot(p_waitlist_entry_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer DEFAULT NULL::integer, p_max_age integer DEFAULT NULL::integer, p_is_visible boolean DEFAULT false, p_waitlist_enabled boolean DEFAULT true, p_location_id uuid DEFAULT NULL::uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_seat_count integer DEFAULT NULL::integer, p_schedule_slots jsonb DEFAULT NULL::jsonb, p_prices jsonb DEFAULT NULL::jsonb, p_primary_gedu_fee_cents integer DEFAULT NULL::integer, p_assistant_gedu_fee_cents integer DEFAULT NULL::integer, p_municipality_fee_cents integer DEFAULT NULL::integer, p_material_url text DEFAULT NULL::text, p_tag public.product_tag DEFAULT NULL::public.product_tag, p_region_lock_country text DEFAULT NULL::text, p_required_consent_slugs text[] DEFAULT NULL::text[], p_requires_gamer_creations boolean DEFAULT false, p_invoice_customer_id uuid DEFAULT NULL::uuid, p_holiday_calendar_ids uuid[] DEFAULT NULL::uuid[], p_voice_room_mode public.voice_room_mode DEFAULT 'sogverse'::public.voice_room_mode, p_external_voice_url text DEFAULT NULL::text, p_soft_min_age integer DEFAULT NULL::integer, p_soft_max_age integer DEFAULT NULL::integer) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_slot          JSONB;
  v_price         JSONB;
  v_translation   JSONB;
  v_locales       TEXT[];
  v_material_url  TEXT := NULLIF(btrim(COALESCE(p_material_url, '')), '');
BEGIN
  PERFORM public.assert_admin();

  -- The product gate lock: this function deletes the product's waitlist, so
  -- it serializes against the writers of seats and waitlist entries
  -- (join_waitlist et al) exactly as they serialize against each other.
  PERFORM 1 FROM public.products WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  IF p_translations IS NULL OR jsonb_array_length(p_translations) = 0 THEN
    RAISE EXCEPTION 'At least one translation is required'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Every product has at least one weekly slot. The deferred constraint
  -- triggers on products and schedule_slots hold that at commit whoever
  -- writes; refusing here as well names the problem before anything is written.
  IF p_schedule_slots IS NULL OR jsonb_array_length(p_schedule_slots) = 0 THEN
    RAISE EXCEPTION 'At least one schedule slot is required'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Every editable column is assigned on every call, which is why a new column
  -- has to reach this statement in the same change that adds it — a column this
  -- function does not know about is nulled by the next admin edit. `tag` is the
  -- case that shows why the rule needs stating: its parameter is defaulted, so
  -- an omitting caller clears the tag silently and legally. That is the
  -- intended way to clear one; what stops it happening by accident is the wire
  -- schema demanding the field on every update.
  -- `region_lock_country` is the same shape for the same reasons, and a region
  -- lock is editable for a product's whole life on purpose: it gates future
  -- enrolments only and never revisits an existing seat.
  -- `requires_gamer_creations` obeys the same rule with one difference: its
  -- parameter defaults FALSE, not null, because the column is NOT NULL — so an
  -- omitting caller UNFLAGS the product rather than failing, which is the same
  -- "omission clears it" semantics `tag` has, and the same required wire field
  -- is what keeps it deliberate.
  -- `invoice_customer_id` is `tag`'s shape exactly: a defaulted parameter whose
  -- omission clears the club's Fennoa customer, kept deliberate by a
  -- required-nullable wire field. Editable for a club's whole life, because who
  -- buys a club can genuinely change between terms.
  --
  -- The voice room pair is `requires_gamer_creations`' shape: the mode's
  -- parameter defaults to 'sogverse' (the column is NOT NULL) and the link's
  -- to NULL, so an omitting caller puts the product back on a Sogverse room
  -- with no link. Required wire fields keep that deliberate.
  --
  -- `start_date` is the one editable column omission cannot clear: the column
  -- is NOT NULL, so an omitting caller is refused by the column rather than
  -- quietly blanking the date on a club that is already running.
  --
  -- `image_path` is the one editable-looking column this statement must NOT
  -- name: it is derived from image_id by trg_products_apply_image_path, which
  -- runs on this very UPDATE, so assigning it here would only ever write a
  -- value the trigger overwrote a moment later.
  UPDATE public.products SET
    billing_mode             = p_billing_mode,
    topic                    = p_topic,
    min_age                  = p_min_age,
    max_age                  = p_max_age,
    soft_min_age             = p_soft_min_age,
    soft_max_age             = p_soft_max_age,
    for_gamers               = p_for_gamers,
    for_parents              = p_for_parents,
    tag                      = p_tag,
    region_lock_country      = p_region_lock_country,
    spoken_language_code     = p_spoken_language_code,
    location_id              = p_location_id,
    delivery_mode            = p_delivery_mode,
    start_date               = p_start_date,
    end_date                 = p_end_date,
    timezone                 = p_timezone,
    seat_count               = p_seat_count,
    waitlist_enabled         = p_waitlist_enabled,
    registration_opens_at    = p_registration_opens_at,
    is_visible               = p_is_visible,
    primary_gedu_fee_cents   = p_primary_gedu_fee_cents,
    assistant_gedu_fee_cents = p_assistant_gedu_fee_cents,
    municipality_fee_cents   = p_municipality_fee_cents,
    requires_gamer_creations = p_requires_gamer_creations,
    invoice_customer_id      = p_invoice_customer_id,
    voice_room_mode          = p_voice_room_mode,
    external_voice_url       = p_external_voice_url
  WHERE id = p_id;

  -- A product with no waitlist holds no queue. The admin form turns the flag
  -- off two ways — unticking the box, or choosing Unlimited seats, which
  -- derives it false — and the groups panel draws its waitlist column only
  -- while the flag is on, so anything left queued here would be invisible to
  -- every affordance that could promote or remove it. Deleting is the clean
  -- answer rather than the harsh one: the edit that got us here means the
  -- product has seats open, so a dropped family can re-enter through the front
  -- door and land in a BETTER state than the queue they were in (free products
  -- re-enroll instantly; paid ones check out, which is what creates the
  -- subscription a promotion could never have created for them). Promoting
  -- them here instead would grant a free seat on a subscription-billed club.
  --
  -- This is silent by owner decision: no confirmation, no warning, no email.
  -- The triggering edit is expected to be accidental, and the families are told
  -- nothing — a known, accepted impact, recorded here because it is the kind of
  -- thing a future reader will assume was an oversight.
  --
  -- Keyed to the flag's VALUE, not to it changing, so a queue left stranded on
  -- a product whose waitlist is already off is cleared by the next save of
  -- anything at all on the product. A waitlist entry holds no seat and so no
  -- subscription, so every entry goes.
  IF NOT p_waitlist_enabled THEN
    DELETE FROM public.waitlist_entries
     WHERE product_id = p_id;
  END IF;

  -- Cleared means the row goes, so "no lesson material" stays the absence of a
  -- record rather than becoming a row holding NULL.
  IF v_material_url IS NULL THEN
    DELETE FROM public.product_staff_details WHERE product_id = p_id;
  ELSE
    INSERT INTO public.product_staff_details (product_id, material_url)
    VALUES (p_id, v_material_url)
    ON CONFLICT (product_id) DO UPDATE
      SET material_url = EXCLUDED.material_url;
  END IF;

  -- product_translations — UPSERT new set, then DELETE leftovers (the
  -- "≥1 row remains" trigger passes because the new rows are already in
  -- place before any delete fires).
  v_locales := ARRAY[]::TEXT[];

  FOR v_translation IN SELECT * FROM jsonb_array_elements(p_translations)
  LOOP
    INSERT INTO public.product_translations (
      product_id, locale, name, short_description, long_description,
      voice_join_instructions
    )
    VALUES (
      p_id,
      v_translation->>'locale',
      v_translation->>'name',
      COALESCE(v_translation->>'short_description', ''),
      v_translation->>'long_description',
      v_translation->>'voice_join_instructions'
    )
    ON CONFLICT (product_id, locale) DO UPDATE SET
      name              = EXCLUDED.name,
      short_description = EXCLUDED.short_description,
      long_description  = EXCLUDED.long_description,
      voice_join_instructions = EXCLUDED.voice_join_instructions,
      updated_at        = NOW();

    v_locales := array_append(v_locales, v_translation->>'locale');
  END LOOP;

  DELETE FROM public.product_translations
  WHERE product_id = p_id
    AND locale <> ALL (v_locales);

  -- The join instructions are written per locale on the translations,
  -- and belong to the no-room mode alone. A rule across two tables cannot
  -- be a CHECK, so it is enforced here, once the translations are in
  -- place: no room needs instructions in at least one language, and any
  -- other mode carries none.
  IF p_voice_room_mode = 'none' AND NOT EXISTS (
    SELECT 1 FROM public.product_translations
     WHERE product_id = p_id
       AND voice_join_instructions IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A product with no voice room needs join instructions in at least one language'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_voice_room_mode <> 'none' AND EXISTS (
    SELECT 1 FROM public.product_translations
     WHERE product_id = p_id
       AND voice_join_instructions IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Join instructions belong only to a product with no voice room'
      USING ERRCODE = 'check_violation';
  END IF;

  -- schedule_slots — wipe and replace. The product is without a slot only
  -- between these two statements; the constraint trigger that refuses a
  -- slotless product waits for commit, by which time the new set is in.
  DELETE FROM public.schedule_slots WHERE product_id = p_id;

  FOR v_slot IN SELECT * FROM jsonb_array_elements(p_schedule_slots)
  LOOP
    INSERT INTO public.schedule_slots (
      product_id, weekday, start_time, duration_minutes
    )
    VALUES (
      p_id,
      (v_slot->>'weekday')::SMALLINT,
      (v_slot->>'start_time')::TIME,
      (v_slot->>'duration_minutes')::INTEGER
    );
  END LOOP;

  -- product_prices — wipe and replace.
  DELETE FROM public.product_prices WHERE product_id = p_id;

  IF p_prices IS NOT NULL THEN
    FOR v_price IN SELECT * FROM jsonb_array_elements(p_prices)
    LOOP
      INSERT INTO public.product_prices (
        product_id, currency, price_cents
      )
      VALUES (
        p_id,
        v_price->>'currency',
        (v_price->>'price_cents')::INTEGER
      );
    END LOOP;
  END IF;

  -- product_required_consents — wipe and replace, through the join
  -- table's single guarded writer. NULL clears the set, which is the only
  -- expressible way to clear one and is why the wire schema demands the field
  -- on every update. Existing consent_acceptances are untouched: dropping a
  -- requirement changes what FUTURE enrolments must agree to and says nothing
  -- about what past ones did agree to.
  PERFORM public.set_product_required_consents(p_id, p_required_consent_slugs);

  -- The holiday calendars the club follows — replaced through that join
  -- table's single guarded writer. NULL clears the set, the consents' shape
  -- exactly, so the wire schema demands the field on every update.
  PERFORM public.set_product_holiday_calendars(p_id, p_holiday_calendar_ids);

  RETURN p_id;
END;
$$;

COMMENT ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) IS 'Admin-gated product edit: parent row plus wipe-and-replace of translations, schedule slots, prices, the staff-only material link and the set of consent documents enrolling on it requires, under the product gate lock. It also DELETES the product''s waitlist whenever the saved waitlist_enabled is false — the flag goes off by unticking it or by uncapping, and the groups panel draws its waitlist column only while it is on, so a surviving queue would be invisible to every affordance that could work it. Deletion rather than promotion: promoting would grant seats with no subscription behind them, while the edit itself opens seats, so a dropped family can simply sign up again. It is silent by owner decision — no confirmation, warning or email — and keyed to the flag''s value rather than to it changing, so a queue left stranded on a product whose waitlist is already off is cleared by the next save. A waitlist entry holds no seat and no subscription, so every entry goes. SECURITY DEFINER — waitlist_entries grants authenticated no writes, so the delete cannot run as the caller; the assert_admin() first statement is what authorizes the whole function. It assigns for_gamers/for_parents, which are non-defaulted parameters precisely because this statement assigns every editable column on every call. It also assigns tag, whose parameter IS defaulted — null is a legal tag and no CHECK backstops it, so omission is the only expressible way to clear one, and the required-nullable wire schema is what keeps that deliberate. It assigns region_lock_country the same way, and that column is deliberately editable on a live product: the lock gates future enrolments only, is never re-run against a seat already held, and is enforced in the UI alone because a family''s location is self-attested. start_date is one of two things omission CANNOT clear: it is NOT NULL, so an omitting caller is refused by the column rather than quietly blanking the date on a live product. The schedule slots are the other: p_schedule_slots is defaulted only because Postgres allows no required argument after a defaulted one, and NULL or an empty array is refused before anything is written, because every product keeps at least one weekly slot. The slots are wiped and replaced inside this one transaction, and the deferred constraint trigger that holds the rule checks at commit, so it sees the new set and never the moment between. It does NOT assign image_path and takes no p_image_path: that column is derived from image_id by trg_products_apply_image_path on this very UPDATE, so an assignment here would be overwritten a moment later. p_spoken_language_code is public.spoken_language, an enum rather than a text key into a reference table. p_required_consent_slugs replaces the requirement set through set_product_required_consents — NULL clears it, and past acceptances are never touched, because dropping a requirement changes what future enrolments must agree to and says nothing about what past ones did. It assigns requires_gamer_creations, whose parameter defaults FALSE rather than null because the column is NOT NULL — so an omitting caller unflags the product, the same "omission clears it" semantics tag has, kept deliberate by the required wire field. It assigns invoice_customer_id, the FENNOA CUSTOMER a municipality club is invoiced to — tag''s shape exactly, a defaulted parameter whose omission clears the link, kept deliberate by a required-nullable wire field, and editable for the club''s whole life because who buys a club can change between terms. It is per club and never derived from a location, and chk_products_invoice_customer_only_for_muni refuses one on any other product type. p_holiday_calendar_ids replaces the set of holiday calendars the club follows through set_product_holiday_calendars — NULL clears it, the shape p_required_consent_slugs has, kept deliberate by a required wire field. The plan follows at once, past months included. It assigns voice_room_mode and external_voice_url on every call: the mode''s parameter defaults to ''sogverse'' and the link''s to null, so an omitting caller resets the product to a Sogverse room with no link, the same "omission clears it" semantics tag has, kept deliberate by required wire fields. Each translation''s voice_join_instructions is replaced with the rest of the translation, and once the set is in place the function refuses mode none with instructions in no translation, and instructions on any translation under another mode — a rule across two tables, so it lives here rather than in a CHECK. It assigns delivery_mode from p_delivery_mode, which is non-defaulted because the column has no resting state for an omitting caller to fall back on; the CHECKs and validate_products_location hold the location and voice-room rules that follow from the mode. It assigns soft_min_age and soft_max_age beside the ages on every call, and the required wire fields are what keep clearing one deliberate. p_soft_min_age and p_soft_max_age are the soft limits beyond the age range, defaulted to NULL like the ages themselves, so omission is how a hard end reaches the column; the CHECKs on products keep each strictly outside its end of the range and refuse one without that end. They are a note to a parent and nothing more: no function refuses a seat on them, or on the range.';

-- ---------------------------------------------------------------------------
-- 4. The leaving writers
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_product_id uuid;
  v_live_sub        text;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_seat_product_id
    FROM public.seats WHERE id = p_seat_id;
  IF NOT FOUND OR v_seat_product_id IS DISTINCT FROM p_product_id THEN
    RAISE EXCEPTION 'seat % is not on product %',
      p_seat_id, p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A LIVE subscription, not merely a row — see demote_to_waitlist for the
  -- whole reasoning; the two refusals are deliberately one predicate. The
  -- stakes here are the sharper of the two: removal is the ONLY exit a seat has
  -- once its subscription is dead (there is nothing left for the family to
  -- cancel), so counting a `cancelled` row as live left the seat permanently
  -- occupied with no instruction that could ever free it.
  --
  -- Still refused for anything that can bill: ending the seat ends its
  -- family_subscriptions row too, and a live subscription would carry on
  -- charging a family whose seat the database says is over.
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

  RETURN public.end_seat(p_seat_id, 'admin_removed', (SELECT auth.uid()));
END;
$$;

COMMENT ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) IS 'Admin-gated un-enrollment: ends a seat through end_seat with cause admin_removed and the acting admin as ended_by, keeping the seat and its placements as history, and returns end_seat''s answer (kind=noop for a seat already ended). Refuses a seat that is not on the named product (no_data_found), or one with a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — which must be cancelled through Stripe first, or ending the seat would leave it billing (object_not_in_prerequisite_state). A dunning-dead subscription is stored as ''cancelled'' and does NOT refuse: counting it would leave the seat with no admin exit. Product type is not consulted. A waitlist entry is removed by admin_remove_waitlist_entry instead.';

REVOKE ALL ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) TO service_role;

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

COMMENT ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) IS 'Admin-gated removal of a waitlist entry: under the product gate lock, deletes it — a place in line is not a seat, so there is no history to keep — and answers kind=removed with waitlist_entry_id and product_id. Refuses an entry that is not on the named product (no_data_found); one that left the line between the read and the lock answers kind=noop. A seat is ended by admin_remove_seat instead.';

REVOKE ALL ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_remove_waitlist_entry(p_product_id uuid, p_waitlist_entry_id uuid) TO service_role;

CREATE FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason DEFAULT NULL::public.leaving_reason, p_comment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid          uuid;
  v_product_id   uuid;
  v_seat_id      uuid;
  v_comment      text;
  v_sub_id       text;
  v_customer_id  text;
  v_sub_status   text;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Keyed to the adult who pays for a seat of the enrollment (customer_id: a
  -- child's parent, or the adult on their own seat), never to the
  -- enrollment's existence: someone else's enrollment is answered exactly like
  -- one that never existed.
  SELECT e.product_id INTO v_product_id
    FROM public.enrollments e
   WHERE e.id = p_enrollment_id
     AND EXISTS (
       SELECT 1 FROM public.seats s
        WHERE s.enrollment_id = e.id
          AND s.customer_id = v_uid
     );

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- The seat this parent holds on the enrollment now, read under the lock: an
  -- admin removal or a subscription ending can land between the read above
  -- and the lock. Only a held seat is cancelled here. A place in line has its
  -- own leave, and an enrollment whose seats have all ended has nothing left
  -- to cancel.
  SELECT s.id INTO v_seat_id
    FROM public.seats s
   WHERE s.enrollment_id = p_enrollment_id
     AND s.customer_id = v_uid
     AND public.is_live_seat(s.started_at, s.ended_at);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_active');
  END IF;

  -- A live subscription is one that can still bill: any status but cancelled,
  -- the predicate admin_remove_seat and demote_to_waitlist share. A
  -- dunning-dead one is stored cancelled and bills nobody, so its seat ends
  -- here like a free one.
  SELECT stripe_subscription_id, stripe_customer_id, status
    INTO v_sub_id, v_customer_id, v_sub_status
    FROM public.family_subscriptions
   WHERE seat_id = v_seat_id
     AND status <> 'cancelled';

  -- A seat bought through a subscription Checkout whose subscription row has
  -- not landed yet: the webhook confirms the seat first and writes the row
  -- after. Ending it now would leave the subscription that arrives next
  -- billing a family whose seat is over, so the parent is asked to try again.
  IF v_sub_id IS NULL AND EXISTS (
    SELECT 1
      FROM public.seats s
      JOIN public.bookings b ON b.id = s.booking_id
     WHERE s.id = v_seat_id
       AND b.purchase_shape = 'subscription_monthly'
       AND NOT EXISTS (
         SELECT 1 FROM public.family_subscriptions fs
          WHERE fs.seat_id = v_seat_id
       )
  ) THEN
    RETURN jsonb_build_object('kind', 'subscription_pending');
  END IF;

  v_comment := NULLIF(btrim(p_comment), '');
  IF p_reason IS NOT NULL OR v_comment IS NOT NULL THEN
    INSERT INTO public.leaving_feedback (seat_id, reason, comment, given_by)
    VALUES (v_seat_id, p_reason, v_comment, v_uid);
  END IF;

  -- The seat stays until Stripe says the subscription is gone; the caller
  -- sends the parent to the portal to cancel it.
  IF v_sub_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'kind', 'subscription',
      'stripe_subscription_id', v_sub_id,
      'stripe_customer_id', v_customer_id,
      'subscription_status', v_sub_status
    );
  END IF;

  PERFORM public.end_seat(v_seat_id, 'parent_left', v_uid);

  RETURN jsonb_build_object('kind', 'ended', 'product_id', v_product_id);
END;
$$;

COMMENT ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) IS 'A parent cancels an enrollment from My SOG: the seat of it they hold now. Crosses the grant lock on seats and leaving_feedback for the adult who pays for a seat of the enrollment (customer_id = auth.uid()); an enrollment that is not theirs, or not there, answers kind=not_found alike. Under the product lock: an enrollment on which the caller holds no seat now answers kind=not_active and changes nothing. A seat bought through a subscription Checkout whose subscription row has not arrived yet answers kind=subscription_pending and changes nothing. Otherwise the reason and comment (trimmed, empty as none) are written to leaving_feedback against the seat when either is given, and then: a seat with a live subscription (any family_subscriptions status but cancelled) is left as it is and answers kind=subscription with stripe_subscription_id, stripe_customer_id and subscription_status, for the caller to open the portal on, and the Stripe webhook ends it when the subscription goes; any other seat ends through end_seat with cause parent_left and the parent as ended_by, and answers kind=ended with product_id. Calls nothing outside the database.';

REVOKE ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO service_role;

CREATE FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_count integer;
BEGIN
  PERFORM set_config('sogverse.erasure', 'on', true);
  DELETE FROM public.enrollments WHERE id = ANY (p_enrollment_ids);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  PERFORM set_config('sogverse.erasure', 'off', true);
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) IS 'Deletes the named enrollments and returns how many went; their seats cascade with them past guard_seat_delete, and with the seats their placements, family_subscriptions and leaving_feedback rows (a payment keeps its row, its seat_id set NULL). This is erasure, not an ending: a seat leaving a club goes through end_seat and is kept. A waitlist entry holds no seat and is deleted directly. For the GDPR erasure procedure and for test teardown. The erasure setting is switched on only around its own DELETE. service_role only.';

REVOKE ALL ON FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.erase_enrollments(p_enrollment_ids uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. The comments that named what is replaced
-- ---------------------------------------------------------------------------

COMMENT ON TABLE public.bookings IS 'One row per request a family made for a place on a product: who, what, the purchase shape, the currency and the answers they gave. Written by create_booking and join_waitlist; confirm_booking turns one into a seat. A pending booking holds no seat, because count_live_seats reads seats alone, so this is not a pre-payment hold: it blocks nothing and no job cleans one up. Abandoned is derived when read: pending AND (stripe_checkout_session_id IS NULL OR checkout_closes_at < now()). That label is for display only for the first 3 days after checkout_closes_at, because a Session that completed while the webhook was failing stays pending until Stripe redelivers it. Abandoned bookings are kept as booking history for support, and a booking goes only when its account or product does (ON DELETE CASCADE). Its status records whether the request has finished processing and says nothing about a seat: seat state lives only on seats, and nothing counts seats from this table. Read by the parent who booked; a gamer has no policy.';

COMMENT ON COLUMN public.family_subscriptions.ended_at IS 'When this subscription ended together with its seat, set by end_seat alongside status cancelled (chk_family_subscriptions_ended_is_cancelled). A row with it set is terminal: trg_family_subscriptions_ended_is_terminal refuses any update moving it off cancelled or changing the stamp, so a late Stripe event cannot revive it. NULL on every other row, including a cancelled one whose seat is still held — a subscription Stripe gave up on after failed payments is stored cancelled while its seat lives on until an admin removes it, and that row stays updatable.';

COMMENT ON TABLE public.leaving_feedback IS 'Why a family left: the reason and comment a parent gave when cancelling an enrollment, one row per time they gave one. A known gap, accepted because it is rare: on a monthly club the answer is written before the parent reaches the billing page, so a parent who tries again after that page failed to open, who backs out of it and cancels later, or who cancels from two tabs leaves more than one row for the same seat, and nothing merges them. Kept apart from seats because it is a different fact: a seat''s end_cause records how it ended, this records why the family says they left, and for a subscription it is given before the seat ends, which may never happen if the parent changes their mind in the portal. Seats are also read by gamers, and this is for admins alone. Written only by cancel_my_enrollment, and only when the parent gave a reason or a comment (chk_leaving_feedback_says_something); readable by admins, writable by no Data API role.';
