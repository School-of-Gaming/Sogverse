--
-- Name: admin_enroll_participant(uuid, uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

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
  -- THE PERIOD: now and open-ended, or on a trial the session the admin chose,
  -- with no horizon — the same refusals as the family path otherwise.
  SELECT bp.starts_at, bp.ends_at INTO v_starts_at, v_ends_at
    FROM public.bookable_seat_period(
      p_product_id, p_participant_id, p_session_date, NULL
    ) bp;
  -- A TRIAL IS BOOKED, whoever books it, so cancelling one before its session
  -- is recorded on its booking either way. The admin's booking is settled at
  -- once and carries no purchase, no UTM tag and no marketing answer: it is the
  -- admin's request, not a family's visit or a family's answer. Every other
  -- product's comp-enrollment writes no booking.
  IF v_product_type = 'trial' THEN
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
  -- beside the participant's waitlist entry. A trial's seats are never open, so
  -- its one upcoming session at a time is refused above.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      p_product_id, p_participant_id, v_customer_id, v_booking_id,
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


--
-- Name: FUNCTION admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated comp-enrollment: starts a seat for a participant on a product (start_seat, cause admin_enrolled, started_by the acting admin), in their enrollment there, created if it is their first, bypassing payment, seat caps and registration windows by design. Returns seat_id, enrollment_id and customer_id. Refuses only a paid consumer club — the one shape whose seat requires a Stripe subscription this function cannot create; free clubs enroll like any free camp or event. A trial is enrolled for one session: p_session_date is required for a trial and refused for any other product, and bookable_seat_period refuses what the family path refuses except the booking horizon, which an admin does not have — a date with no planned session, one already started or cancelled by every group, a gamer already holding an upcoming session of the trial, one marked present at a session of it before, and one with an earlier session of it behind them, placed in a group that did not cancel it and not yet marked at it, who is enrolled again once it is marked. A trial enrolment is booked: it writes the seat''s booking first, settled at once, with the session_date and no purchase shape, currency, UTM tag or marketing answer, since it is the admin''s request rather than a family''s visit, so a trial seat an admin enrolled is cancelled before its session on its booking exactly as a family''s is. Every other product''s comp-enrollment writes no booking. It enforces the audience: a customer profile takes a seat as their own customer and needs for_parents, anyone else is resolved through the parent link and needs for_gamers. It places the seat automatically, for the seat''s period, when the product charges nothing (billing_mode free or external_contract) AND has exactly one group, matching the family self-enrollment path; a PAID camp or event lands in the unassigned inbox, as does any product with zero or several groups, and whether the single group has a gedu assigned is not consulted. That placement is why the product read takes FOR UPDATE — the group count has to be taken under the same lock the group editor holds. A participant who already holds a seat on the product, or waits on its waitlist, is refused by the tables with unique_violation. It is the THIRD door into record_required_consents, and the only one that neither prompts nor refuses: admins are trusted, a comp-enrollment is arranged with the family off-platform, so every slug in the product''s requirement set is supplied automatically and the acceptance rows are written on the family''s behalf — customer_id the family''s, accepted_by the acting admin''s auth.uid(). It runs AFTER the seat starts, so an acceptance exists only where a seat does. There is no consent argument on this function or on the route above it: nothing about the Add button''s behaviour differs on a consent-requiring product.';


--
-- Name: FUNCTION admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) TO service_role;


