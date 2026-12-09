-- A trial seat is one session. A family books a trial by choosing one upcoming
-- session of it, and the seat is a period from that session's start to its
-- end, both in the future when the seat is written; its placement, when the
-- product's one group places it automatically, has the same period.
--
-- Capacity is one rule for every product: seat_count says that at no instant
-- are more than seat_count seats live at once, so a new seat is admitted while
-- fewer than seat_count held seats overlap its period. Every held seat of a
-- club overlaps an open-ended new one, so a club counts exactly what it did;
-- two sessions of a trial never overlap, so a trial counts per session.

-- ---------------------------------------------------------------------------
-- The booking records the session it asks for.
-- ---------------------------------------------------------------------------

ALTER TABLE public.bookings ADD COLUMN session_date date;

COMMENT ON TABLE public.bookings IS 'One row per request a family made for a place on a product: who, what, the purchase shape, the currency and the answers they gave. Written by create_booking and join_waitlist; confirm_booking turns one into a seat. A pending booking holds no seat, because count_held_seats reads seats alone, so this is not a pre-payment hold: it blocks nothing and no job cleans one up. Abandoned is derived when read: pending AND (stripe_checkout_session_id IS NULL OR checkout_closes_at < now()). That label is for display only for the first 3 days after checkout_closes_at, because a Session that completed while the webhook was failing stays pending until Stripe redelivers it. Abandoned bookings are kept as booking history for support, and a booking goes only when its account or product does (ON DELETE CASCADE). Its status records whether the request has finished processing and says nothing about a seat: seat state lives only on seats, and nothing counts seats from this table. Read by the parent who booked; a gamer has no policy.';

COMMENT ON COLUMN public.bookings.session_date IS 'The session a trial booking is for, as the product-local calendar date that keys a session everywhere else; the seat it settles into runs from that session''s start to its end. Set on every booking of a trial and on no other booking — create_booking refuses a date for any other product and requires one for a trial.';

-- ---------------------------------------------------------------------------
-- How far ahead a family may book a trial session.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.trial_booking_horizon() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT interval '4 weeks';
$$;

COMMENT ON FUNCTION public.trial_booking_horizon() IS 'How far ahead of now a family may book a trial session: create_booking refuses a session starting later, and get_trial_session_seat_counts lists the sessions up to it. The one statement of the horizon — the family booking UI reads it from here too, which is why anon and authenticated may call it. An admin enrolling a gamer on a trial has no horizon.';

REVOKE ALL ON FUNCTION public.trial_booking_horizon() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.trial_booking_horizon() TO anon;
GRANT EXECUTE ON FUNCTION public.trial_booking_horizon() TO authenticated;
GRANT EXECUTE ON FUNCTION public.trial_booking_horizon() TO service_role;

-- ---------------------------------------------------------------------------
-- The session a date names, from the plan.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
BEGIN
  SELECT pl.starts_at, pl.ends_at
    INTO starts_at, ends_at
    FROM public.planned_session_dates(p_product_id, p_session_date, p_session_date) pl
   ORDER BY pl.starts_at
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % has no session planned on %', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the start and end instants of the session a product plans on a date (planned_session_dates: the schedule inside the term, less the holiday breaks). A date the plan holds no session on is refused with check_violation. The period a trial seat for that session holds. Granted to nobody: the SECURITY DEFINER seat writers call it.';

REVOKE ALL ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- Whether a product's session on a date is off, for every group.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.product_groups g WHERE g.product_id = p_product_id
         )
     AND NOT EXISTS (
           SELECT 1
             FROM public.product_groups g
            WHERE g.product_id = p_product_id
              AND NOT public.group_session_is_cancelled(g.id, p_session_date)
         );
$$;

COMMENT ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) IS 'Internal: whether a product''s session on a date is not running for anybody — the product has groups and every one of them has it cancelled or on a holiday (group_session_is_cancelled). A date only some groups cancelled still runs for the rest, as the admin dashboard reads it. A trial session that is cancelled cannot be booked. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- The capacity rule: held seats overlapping a period.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.count_held_seats(uuid);

CREATE FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone DEFAULT NULL) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at)
     AND tstzrange(s.started_at, s.ended_at, '[)')
         && tstzrange(p_starts_at, p_ends_at, '[)');
$$;

COMMENT ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'The seats on a product that hold their place (is_held_seat) and overlap the period [p_starts_at, p_ends_at), p_ends_at NULL meaning open-ended — the number a product''s seat cap is measured against for a new seat with that period, since the cap says that at no instant are more than seat_count seats live at once. A club''s new seat starts now and is open, and every held seat overlaps it, so a club counts every held seat; a trial''s new seat is one session, and only the seats of that session overlap it. A waitlist entry and a pending booking hold no seat and are not counted. Asked by a writer holding the product lock, and by the seat-count reads. service_role only.';

REVOKE ALL ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;

-- ---------------------------------------------------------------------------
-- The period a new seat would hold, and what a booking may not ask for.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone)
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
BEGIN
  SELECT p.product_type INTO v_product_type
    FROM public.products p
   WHERE p.id = p_product_id;
  -- Any product but a trial: the seat starts now and stays open, and there is
  -- no session to choose.
  IF v_product_type <> 'trial' THEN
    IF p_session_date IS NOT NULL THEN
      RAISE EXCEPTION 'product % is not a trial, so a booking names no session', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
    starts_at := now();
    ends_at := NULL;
    RETURN;
  END IF;
  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a booking of trial % names the session it is for', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT sp.starts_at, sp.ends_at INTO starts_at, ends_at
    FROM public.planned_session_period(p_product_id, p_session_date) sp;
  -- The clock, not now(): the caller holds the product lock, and its now()
  -- predates it.
  IF starts_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'the session of trial % on % has already started', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_until IS NOT NULL AND starts_at > p_until THEN
    RAISE EXCEPTION 'the session of trial % on % is beyond the booking horizon', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.product_session_is_cancelled(p_product_id, p_session_date) THEN
    RAISE EXCEPTION 'the session of trial % on % is cancelled', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  -- One upcoming session at a time: a seat that still holds its place is a
  -- session booked and not yet over.
  IF EXISTS (
    SELECT 1 FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND public.is_held_seat(s.ended_at)
  ) THEN
    RAISE EXCEPTION 'participant % already holds a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  -- Once per participant: marked present at a session of the trial. A mark is
  -- written only for somebody on the session's register, from its start, so a
  -- present mark is a session they held a seat for and came to. An absent mark,
  -- or none, costs nothing.
  IF EXISTS (
    SELECT 1
      FROM public.session_attendance a
      JOIN public.group_sessions gs ON gs.id = a.session_id
      JOIN public.product_groups g ON g.id = gs.group_id
     WHERE g.product_id = p_product_id
       AND a.participant_id = p_participant_id
       AND a.status = 'present'
  ) THEN
    RAISE EXCEPTION 'participant % has already attended trial %', p_participant_id, p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the period a new seat for this participant on this product would hold, after refusing what a booking may not ask for. Any product but a trial: now() and open-ended, and a session date is refused. A trial: the session the date names, required, from planned_session_period, refused (check_violation) when the plan holds none, when it has started by the clock, when it starts after p_until (the family''s booking horizon; NULL for an admin, who has none), when every group of the product cancelled it, or when the participant was marked present at a session of the trial — a trial is tried once, and a cancellation or an absence costs nothing. A participant whose trial seat still holds its place is refused with unique_violation: one upcoming session at a time. The caller holds the product lock. Granted to nobody: the SECURITY DEFINER seat writers call it.';

REVOKE ALL ON FUNCTION public.bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- A seat starts with a period.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.start_seat(uuid, uuid, uuid, uuid, public.seat_start_cause, uuid, uuid);

CREATE FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone DEFAULT NULL, p_ends_at timestamp with time zone DEFAULT NULL, OUT seat_id uuid, OUT enrollment_id uuid) RETURNS record
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_enrollment_id uuid;
  v_seat_id       uuid;
  v_starts_at     timestamptz;
BEGIN
  -- A trial seat is one session, so a writer that has no session to give it —
  -- a move onto a trial — is refused here, at the one way a seat starts.
  IF p_ends_at IS NULL AND EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = p_product_id
       AND p.product_type = 'trial'
  ) THEN
    RAISE EXCEPTION 'a seat on trial % is one session, and starts only from a booking or an enrolment naming it', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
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
  -- transaction that started it. A trial seat names its session's start
  -- instead. A second open seat on the enrollment is refused by
  -- uq_seats_open_per_enrollment, an overlapping one by validate_seat_periods,
  -- and a seat beside a waitlist entry by validate_seat_has_no_waitlist_entry.
  v_starts_at := COALESCE(p_starts_at, now());
  INSERT INTO public.seats (
    enrollment_id, product_id, participant_id, customer_id, booking_id,
    started_at, start_cause, started_by, ended_at, end_cause
  ) VALUES (
    v_enrollment_id, p_product_id, p_participant_id, p_customer_id, p_booking_id,
    v_starts_at, p_cause, p_actor_id, p_ends_at,
    CASE WHEN p_ends_at IS NOT NULL THEN 'session_over'::public.seat_end_cause END
  )
  RETURNING id INTO v_seat_id;
  -- A group named in the same step places the seat for the whole of it. A
  -- group of another product is refused by the placement's composite foreign
  -- key on product_groups (id, product_id).
  IF p_group_id IS NOT NULL THEN
    INSERT INTO public.seat_placements (
      seat_id, group_id, product_id, started_at, start_cause, started_by,
      ended_at, end_cause
    ) VALUES (
      v_seat_id, p_group_id, p_product_id, v_starts_at, 'with_seat', p_actor_id,
      p_ends_at,
      CASE WHEN p_ends_at IS NOT NULL THEN 'seat_ended'::public.placement_end_cause END
    );
  END IF;
  seat_id := v_seat_id;
  enrollment_id := v_enrollment_id;
END;
$$;

COMMENT ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid) IS 'Internal: the one way a seat starts. Inserts the participant''s enrollment on the product if this is their first seat there, then a seat in it with p_cause, p_actor_id as started_by (NULL when the system acts) and p_booking_id, and — when p_group_id is given — a placement in that group for the same period, cause with_seat. The period is [now(), open) for every seat but a trial''s, which is the one session it was booked for: [p_starts_at, p_ends_at), ending with cause session_over and its placement with seat_ended. A seat on a trial without that period is refused with check_violation, so no writer can start an open-ended one. Returns the seat''s and the enrollment''s ids. now() rather than clock_timestamp() because is_live_seat reads now(), so a seat is live inside the transaction that started it. The caller holds the product row FOR UPDATE and has made every refusal of its own; a second open seat on the enrollment, an overlapping one, a seat beside a waitlist entry of the participant on the product and a group of another product are refused by the tables. Granted to nobody: the SECURITY DEFINER writers call it.';

REVOKE ALL ON FUNCTION public.start_seat(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_booking_id uuid, p_cause public.seat_start_cause, p_actor_id uuid, p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, OUT seat_id uuid, OUT enrollment_id uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The family path.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.create_booking(uuid, uuid, uuid, text, text, text[], text, text, text, text, text, boolean);

CREATE FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean, p_session_date date DEFAULT NULL::date) RETURNS jsonb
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
  -- confirmation with nothing to show for it. On a trial a seat holds its place
  -- until its session ends, so this is also what keeps a gamer to one upcoming
  -- trial session at a time.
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
  -- THE PERIOD the seat would hold: now and open-ended, or on a trial the
  -- session the family chose, within the booking horizon.
  SELECT bp.starts_at, bp.ends_at INTO v_starts_at, v_ends_at
    FROM public.bookable_seat_period(
      p_product_id, p_participant_id, p_session_date,
      clock_timestamp() + public.trial_booking_horizon()
    ) bp;
  -- Seat-count gate, for every shape, so an explicit cap on a no-charge product
  -- (the schema permits it, incl. municipality clubs) is honored. A parent's own
  -- seat counts here like anybody else's: the cap is on seats, not on children.
  -- Measured over the seat's period, so a trial is full per session.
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

COMMENT ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) IS 'The family self-enrollment gate: validates one signup against the product (audience, effective status, registration window, currency, purchase shape, a seat that holds its place or a waitlist entry already there, the session asked for, seat cap), records the required consents and writes the booking with the parent''s UTM tag, School of Gaming answer and session. A trial is booked for one session: p_session_date is required for a trial and refused for any other product, and bookable_seat_period refuses a date the plan holds no session on, one already started, one beyond trial_booking_horizon(), one every group cancelled, and a participant marked present at a session of the trial before; a trial seat still holding its place refuses a second booking, so a gamer holds one upcoming session at a time. Free and external bookings are settled in the same transaction and return kind=free_active or kind=external_active with the seat_id and enrollment_id confirm_booking started. Paid shapes return kind=pending with booking_id and open_checkout_sessions, the session ids of any other pending booking for this product and participant whose Session is still open, for the route to expire; the seat waits for the Stripe webhook to call confirm_booking, and a pending booking holds no seat. A full product returns kind=full before any of it, because nobody enrolled: full is count_held_seats over the new seat''s period at the cap, which on a trial is per session. Holds the product row FOR UPDATE from its first statement, which is what makes the seat-cap count race-free against a concurrent signup. record_required_consents runs for EVERY purchase shape, because the parent agreed here, and an acceptance behind an abandoned Checkout is a harmless true statement; it names p_customer_id as accepted_by as well as customer, which tells these rows apart from the ones admin_enroll_participant writes. service_role only: this function has no auth.uid() and trusts the calling route to have pinned p_customer_id to the session user, and to pass the UTM tag only under marketing cookie consent.';

REVOKE ALL ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- The booking becomes a seat for the session it names.
-- ---------------------------------------------------------------------------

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
  v_starts_at         TIMESTAMPTZ;
  v_ends_at           TIMESTAMPTZ;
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
  -- A trial booking names its session, and the seat is that session. Every
  -- other booking's seat starts now and stays open.
  IF v_booking.session_date IS NOT NULL THEN
    SELECT sp.starts_at, sp.ends_at INTO v_starts_at, v_ends_at
      FROM public.planned_session_period(v_booking.product_id, v_booking.session_date) sp;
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
      p_booking_id, 'booked', v_booking.customer_id, v_group_id,
      v_starts_at, v_ends_at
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

COMMENT ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) IS 'Turns a booking into a seat: the one path, called in the same transaction for a free or external booking and from the Stripe webhook for a paid one. Locks the product, then the booking. A booking already settled returns kind=settled with idempotent=true and the seat_id and enrollment_id of the seat it confirmed, both NULL if that seat has ended, and writes nothing, so a redelivered event never puts a seat back. A booking already duplicate returns kind=duplicate_payment again. A session id other than the one the booking stores raises check_violation, and that includes passing one to a booking that stores none. If the participant holds a seat on the product that holds its place (is_held_seat, not is_live_seat, because the transaction''s now() predates the lock), or has a waitlist entry there, the booking becomes duplicate and returns kind=duplicate_payment with existing_seat_id and existing_waitlist_entry_id, one of them set (both NULL on a repeat if what was there has since gone). Otherwise it starts the seat through start_seat — cause booked, started_by the booking''s customer, in the participant''s enrollment on the product, created if it is their first; on a trial for the period of the session the booking names (planned_session_period), on anything else from now and open-ended — placed automatically, for the same period, when the product charges nothing and has exactly one group, and returns kind=settled with seat_id, enrollment_id and idempotent=false. Every return carries the booking''s booking_id, customer_id, participant_id, product_id, purchase_shape and currency, so the webhook reads nothing from Stripe metadata. Deliberately audience-ungated: validation happened before the money, and an after-money recorder refusing would strand a charge with no seat. service_role only: it has no auth.uid() and trusts the calling route.';

-- ---------------------------------------------------------------------------
-- The admin path: a session for a trial, with no horizon.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.admin_enroll_participant(uuid, uuid);

CREATE FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date DEFAULT NULL::date) RETURNS jsonb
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
  v_starts_at        timestamptz;
  v_ends_at          timestamptz;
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
  -- THE PERIOD: now and open-ended, or on a trial the session the admin chose,
  -- with no horizon — the same refusals as the family path otherwise.
  SELECT bp.starts_at, bp.ends_at INTO v_starts_at, v_ends_at
    FROM public.bookable_seat_period(
      p_product_id, p_participant_id, p_session_date, NULL
    ) bp;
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
  -- beside the participant's waitlist entry. A trial's seats are never open, so
  -- its one upcoming session at a time is refused above.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      p_product_id, p_participant_id, v_customer_id, NULL,
      'admin_enrolled', (SELECT auth.uid()), v_auto_group_id,
      v_starts_at, v_ends_at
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

COMMENT ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated comp-enrollment: starts a seat for a participant on a product (start_seat, cause admin_enrolled, started_by the acting admin), in their enrollment there, created if it is their first, bypassing payment, seat caps and registration windows by design. Returns seat_id, enrollment_id and customer_id. Refuses only a paid consumer club — the one shape whose seat requires a Stripe subscription this function cannot create; free clubs enroll like any free camp or event. A trial is enrolled for one session: p_session_date is required for a trial and refused for any other product, and bookable_seat_period refuses what the family path refuses except the booking horizon, which an admin does not have — a date with no planned session, one already started or cancelled by every group, a gamer already holding an upcoming session of the trial, and one marked present at a session of it before. It enforces the audience: a customer profile takes a seat as their own customer and needs for_parents, anyone else is resolved through the parent link and needs for_gamers. It places the seat automatically, for the seat''s period, when the product charges nothing (billing_mode free or external_contract) AND has exactly one group, matching the family self-enrollment path; a PAID camp or event lands in the unassigned inbox, as does any product with zero or several groups, and whether the single group has a gedu assigned is not consulted. That placement is why the product read takes FOR UPDATE — the group count has to be taken under the same lock the group editor holds. A participant who already holds a seat on the product, or waits on its waitlist, is refused by the tables with unique_violation. It is the THIRD door into record_required_consents, and the only one that neither prompts nor refuses: admins are trusted, a comp-enrollment is arranged with the family off-platform, so every slug in the product''s requirement set is supplied automatically and the acceptance rows are written on the family''s behalf — customer_id the family''s, accepted_by the acting admin''s auth.uid(). It runs AFTER the seat starts, so an acceptance exists only where a seat does. There is no consent argument on this function or on the route above it: nothing about the Add button''s behaviour differs on a consent-requiring product.';

REVOKE ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- Klaviyo: a trial session running its course is not a family leaving.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.klaviyo_seat_changed() RETURNS trigger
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

  -- A seat starting: one enrolled event per seat, on a product of any billing
  -- mode, at its start. The marketing answer was given with the booking, so
  -- only the seat the booking itself confirmed carries it: a promoted seat, an
  -- accepted offer, a switch or a move records null, or the drain would
  -- subscribe a parent who may have unsubscribed since. The UTM tag is the
  -- visit that made the seat's booking, read on every start.
  IF TG_OP = 'INSERT' THEN
    -- No row for a seat with no booking, which leaves every answer null.
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.started_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE WHEN NEW.start_cause = 'booked'::public.seat_start_cause
                                      THEN v_booking.school_of_gaming_marketing_opt_in
                                 END
           )
    );
  END IF;

  -- A seat ending: one cancelled event per seat, at its end, with why. A
  -- switch and a move end the seat as a move off the product, which the event
  -- calls moved whichever admin action it was. The booking's tag and answer
  -- belong to the moment of booking, so they are not repeated here. A trial
  -- seat is written with its session's end, and a session running its course
  -- is nobody leaving, so it files no cancelled event.
  IF NEW.ended_at IS NOT NULL
     AND NEW.end_cause <> 'session_over'::public.seat_end_cause
     AND (TG_OP = 'INSERT' OR OLD.ended_at IS NULL) THEN
    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.ended_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'reason', CASE
                         WHEN NEW.end_cause IN ('club_switched'::public.seat_end_cause,
                                                'moved'::public.seat_end_cause)
                         THEN 'moved'
                         ELSE NEW.end_cause::text
                       END
           )
    );
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>`. enrolled when a seat starts, on a product of any billing mode, at its started_at, with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes). cancelled when a seat ends, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. A trial seat, written with its session''s end (session_over), files no cancelled event: its session running its course is nobody leaving. Granted to nobody.';

