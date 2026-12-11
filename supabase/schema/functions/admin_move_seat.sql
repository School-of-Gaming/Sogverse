--
-- Name: admin_move_seat(uuid, uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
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

  -- A trial seat is the one session it was booked for: it is cancelled
  -- (admin_remove_seat), never moved. Asked of the product's seat shape, as
  -- every rule about a dated seat is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_source_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    RAISE EXCEPTION 'seat % is a trial''s booked session, which is cancelled, never moved', p_seat_id
      USING ERRCODE = 'P0036';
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


--
-- Name: FUNCTION admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) IS 'Admin-gated move of a seat with nothing to bill: ends one open seat that carries no live subscription — a free or municipality seat, or a paid one-time camp or event — and starts one on any product that is not subscription-shaped (is_subscription_shaped false: free and municipality clubs, and every camp and event, paid or free). No money moves. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins moving seats in opposite directions from deadlocking. The new seat starts through start_seat, cause moved, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause moved, ended_by the acting admin, at the same instant, with its placement. Refusals, each with its errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is a subscription club, the target is not open to the participant''s audience (a customer profile needs for_parents, any other role for_gamers — the rule admin_enroll_participant applies), or p_group_id names a group that is not the target''s (check_violation); the seat carries a live subscription — a family_subscriptions row whose status is anything but cancelled — and so moves through admin_switch_club instead (object_not_in_prerequisite_state). p_group_id is the admin''s placement on the target; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target: a no-charge product with exactly one group places the seat there, anything else lands it in the unassigned inbox. Seat cap, age range, region lock, product status and end date are deliberately NOT enforced: admins are trusted, in the posture the club switch and comp-enrolment already take. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505. After the seat starts, the target''s required consents are recorded through record_required_consents exactly as admin_enroll_participant records them: every required slug supplied automatically, customer_id the family''s, accepted_by the acting admin. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id, customer_id and participant_id. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';


--
-- Name: FUNCTION admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) TO service_role;


