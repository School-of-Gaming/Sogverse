-- An admin puts a gamer in one date's line, as on every other product a gamer
-- is put on the waitlist: a booked date is sent back to wait, and a place in
-- one date's line is moved to another date's. Either way the place joins the
-- back of the line of the date the admin names, which is one a family could
-- wait for: on the plan, booking it not closed, not cancelled by every group.
--
-- A demotion: the seat goes — deleted while its session has not started,
-- ended now once it has — and the booking is not cancelled: the family's
-- request goes on in the place in line, which carries it as a club's demotion
-- does. Klaviyo hears what a club's demotion sends: a cancelled event with
-- reason demoted_to_waitlist, then the waitlisted event of the place, carrying
-- no marketing answer.
--
-- A move of a place: an entry's date never moves, so the place leaves its
-- line and a new one is filed at the back of the other date's, in one
-- transaction, carrying the same booking. Klaviyo hears the new place's
-- waitlisted event, with the new date's session start.
--
-- An admin adding a gamer to a date's line: the place joins the back of it as
-- a family's join would, but past a family's own limits as an admin's booking
-- of a date is — no booking horizon, no once-per-trial rule, and the date
-- need not be full. The request is the admin's, written as a settled booking
-- with no visit or marketing answer behind it.
--
-- A promotion names the date the seat is for: a place in one date's line is
-- booked onto another date in one transaction, through the gates of an
-- admin's booking of that date, and Klaviyo hears what a promotion sends.

-- ---------------------------------------------------------------------------
-- A date a place can be put in line for.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.refuse_closed_line(p_product_id uuid, p_session_date date) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- The gates bookable_dated_seat opens with, the three waitlist_entry_is_open
  -- reads an entry as open by: the plan holds the date (planned_session_period
  -- refuses one it does not), booking it has not closed, and not every group
  -- cancelled it.
  PERFORM public.planned_session_period(p_product_id, p_session_date);
  -- The clock, not now(): the caller holds the product lock, and its now()
  -- predates it.
  IF public.dated_booking_closes_at(p_product_id, p_session_date) <= clock_timestamp() THEN
    RAISE EXCEPTION 'the session of trial % on % has already ended', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.product_session_is_cancelled(p_product_id, p_session_date) THEN
    RAISE EXCEPTION 'the session of trial % on % is cancelled', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.refuse_closed_line(p_product_id uuid, p_session_date date) IS 'Internal: refuses, with check_violation, a date of a product selling seats by session that an admin cannot put a place in line for — one the plan holds no session on (planned_session_period), whose booking has closed by the clock (dated_booking_closes_at), or that every group cancelled (product_session_is_cancelled): a date a family could not wait for, as waitlist_entry_is_open reads an entry dead on it. Its refusals share their wording with bookable_dated_seat''s, which the admin routes translate. Asked under the product lock by demote_to_waitlist and admin_move_waitlist_entry. Granted to nobody.';

REVOKE ALL ON FUNCTION public.refuse_closed_line(p_product_id uuid, p_session_date date) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- A demotion names the date whose line it joins.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.demote_to_waitlist(uuid);

CREATE FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id UUID;
  v_dated      BOOLEAN;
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
  SELECT public.sells_seats_by_session(p.product_type) INTO v_dated
    FROM public.products p
   WHERE p.id = v_product_id
     FOR UPDATE;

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

  -- THE DATE. A product selling seats by session keeps one line per date, and
  -- the place is filed in the line of the date the admin names, one a family
  -- could wait for (refuse_closed_line). Any other product's line names no
  -- date.
  IF v_dated THEN
    IF p_session_date IS NULL THEN
      RAISE EXCEPTION 'a demotion of seat % names the date whose line it joins', p_seat_id
        USING ERRCODE = 'check_violation';
    END IF;
    PERFORM public.refuse_closed_line(v_product_id, p_session_date);
  ELSIF p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so a place in its line names no date', v_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Read again under the lock: a booking cancelled meanwhile is gone.
  SELECT * INTO v_seat FROM public.seats WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Seat not found' USING ERRCODE = 'P0002';
  END IF;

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

  -- A dated seat whose session has ended ran as it was booked, though it holds
  -- the rest of its day: it holds no booking up, and is not sent back to wait.
  IF NOT public.holds_booking_up(v_product_id, v_seat.session_date, v_seat.ended_at) THEN
    RAISE EXCEPTION 'the session of seat % on % has already ended, so it stays as it ran',
      p_seat_id, v_seat.session_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- The seat ends, its placement with it, then the entry is filed: no entry
  -- exists beside a seat that holds a booking up. A dated seat whose session
  -- has not started is deleted instead, and end_seat files its cancelled
  -- event with this cause, leaving its booking uncancelled for the entry to
  -- carry.
  PERFORM public.end_seat(p_seat_id, 'demoted_to_waitlist', (SELECT auth.uid()));

  -- Back of the line: clock_timestamp() under the gate lock is monotonic with
  -- real ordering, the rule for every cross-transaction ordering key. The
  -- entry carries the seat's booking, the payment marker a later promotion
  -- reads, and the booking the seat a promotion starts carries in turn.
  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, booking_id, waitlisted_at,
    session_date
  ) VALUES (
    v_product_id, v_seat.participant_id, v_seat.customer_id, v_seat.booking_id,
    clock_timestamp(), p_session_date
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

COMMENT ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) IS 'Admin-gated demotion of a seat to the back of its product''s waitlist, under the product gate lock: ends the seat through end_seat (cause demoted_to_waitlist, ended_by the acting admin), which ends its placement at the same instant, then files a waitlist entry stamped with clock_timestamp() carrying the seat''s booking. On a product that sells seats by session the entry waits for p_session_date, the date the admin names — the seat''s own or another — which must be one a family could wait for (refuse_closed_line: on the plan, booking it not closed, not cancelled by every group); a missing date, and any date on another product, is refused with check_violation, as each of those gates is. There a seat whose session has not started is deleted by end_seat rather than ended, its booking left uncancelled for the entry to carry and its Klaviyo cancelled event filed with reason demoted_to_waitlist; a seat whose session is under way ends now; one whose session has ended holds no booking up (holds_booking_up) and is refused with check_violation. Returns kind=demoted with seat_id, waitlist_entry_id and product_id. Refuses any seat carrying a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — on any product type, because ending the seat ends its subscription row while Stripe would go on billing; raised with object_not_in_prerequisite_state, the errcode admin_remove_seat uses for the same condition. A ''cancelled'' row is explicitly not live: dunning-exhausted subscriptions are stored that way and never fire subscription.deleted, so counting them would hold the seat hostage forever. A seat already demoted and ended answers kind=noop; one ended any other way raises check_violation; one that does not exist, a deleted one included, raises P0002.';

REVOKE ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- A place in one date's line moves to another date's.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
  v_entry      public.waitlist_entries;
  v_entry_id   uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'waitlist entry % does not exist', p_waitlist_entry_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The product gate lock, as every writer of the line takes it. The entry is
  -- read again under it, so one promoted or removed meanwhile is seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'waitlist entry % does not exist', p_waitlist_entry_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A place on any other product waits for any seat of it, so it has no date
  -- to move to.
  IF v_entry.session_date IS NULL THEN
    RAISE EXCEPTION 'waitlist entry % waits for no date, so it has no date to move to', p_waitlist_entry_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a move of waitlist entry % names the date whose line it joins', p_waitlist_entry_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- A drop let go twice: the place already waits for the date.
  IF v_entry.session_date = p_session_date THEN
    RETURN jsonb_build_object(
      'kind',              'noop',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id
    );
  END IF;

  PERFORM public.refuse_closed_line(v_product_id, p_session_date);

  -- An entry's date never moves (validate_waitlist_entry_date), so the place
  -- leaves its line, an offer on it with it, and a new one is filed at the
  -- back of the other date's: clock_timestamp() under the gate lock, the rule
  -- for every cross-transaction ordering key. It carries the same booking,
  -- the payment marker a later promotion reads.
  DELETE FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, booking_id, waitlisted_at,
    session_date
  ) VALUES (
    v_product_id, v_entry.participant_id, v_entry.customer_id, v_entry.booking_id,
    clock_timestamp(), p_session_date
  )
  RETURNING id INTO v_entry_id;

  RETURN jsonb_build_object(
    'kind',                   'moved',
    'product_id',             v_product_id,
    'from_waitlist_entry_id', p_waitlist_entry_id,
    'from_session_date',      v_entry.session_date,
    'waitlist_entry_id',      v_entry_id,
    'session_date',           p_session_date
  );
END;
$$;

COMMENT ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) IS 'Admin-gated move of a place in one date''s line to the back of another date''s, on a product selling seats by session, in one transaction under the product lock and with no mail. An entry''s date never moves, so the entry is deleted — a seat offer on it goes with it — and a new one is filed for p_session_date, stamped with clock_timestamp() and carrying the same participant, customer and booking; Klaviyo hears the new place''s waitlisted event, carrying the new date''s session start and no marketing answer. The date must be one a family could wait for (refuse_closed_line: on the plan, booking it not closed, not cancelled by every group), refused with check_violation, as are an entry waiting for no date and a move naming none; a missing entry raises no_data_found, and a move to the date it already waits for answers kind=noop with waitlist_entry_id and product_id. Answers kind=moved with product_id, from_waitlist_entry_id, from_session_date, waitlist_entry_id (the new place) and session_date.';

REVOKE ALL ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_move_waitlist_entry(p_waitlist_entry_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- A demotion cancels no booking.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_seat                    public.seats;
  v_stripe_subscription_id  text;
  v_session_starts_at       timestamptz;
  v_session_ends_at         timestamptz;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The seat is read again under it, so two concurrent ends see one another,
  -- and a cancel that deleted it meanwhile is seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;

  -- A seat ends once: one gone, or ended by the clock, answers noop, so a
  -- redelivered Stripe deletion writes nothing.
  IF NOT FOUND OR NOT public.is_held_seat(v_seat.ended_at) THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A dated seat is the day of one session, and that session decides: one
  -- that has run its course is left as it ran, its seat ending with the day as
  -- it was written to, since the gamer was booked and the session happened.
  -- The plan holds a held seat's date, which refuse_trial_bookings_off_plan
  -- keeps so.
  IF v_seat.session_date IS NOT NULL THEN
    SELECT sp.starts_at, sp.ends_at INTO v_session_starts_at, v_session_ends_at
      FROM public.planned_session_period(v_seat.product_id, v_seat.session_date) sp;
    IF v_session_ends_at <= now() THEN
      RETURN jsonb_build_object('kind', 'noop');
    END IF;
  END IF;

  -- Not started yet: a dated booking cancelled before its session. The seat
  -- held no place anybody was taught in, so it is deleted with its placement,
  -- and its booking records the cancellation — the family's, or the one an
  -- admin's enrolment wrote, since every dated seat is booked. A move to
  -- another date, or a demotion to a date's line, cancels nothing: the
  -- booking goes on, carried by the seat the move starts or the place in line
  -- the demotion files, so it is left as it is. Klaviyo heard
  -- enrolled when the seat was written, so it hears cancelled now; filed here
  -- because the row that would otherwise announce it is the one being deleted.
  -- A seat on any other product starts when it is written, so none is ever
  -- before its start.
  IF v_session_starts_at > now() THEN
    IF p_cause NOT IN ('moved'::public.seat_end_cause,
                       'demoted_to_waitlist'::public.seat_end_cause) THEN
      UPDATE public.bookings
         SET cancelled_at = now(),
             cancelled_by = p_actor_id
       WHERE id = v_seat.booking_id;
    END IF;

    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      v_seat.id, v_seat.customer_id, v_seat.product_id,
      now(),
      public.klaviyo_seat_holder_facts(v_seat.participant_id, v_seat.customer_id)
        || jsonb_build_object('reason', p_cause::text)
    );

    DELETE FROM public.seats WHERE id = p_seat_id;

    RETURN jsonb_build_object(
      'kind', 'cancelled_before_start',
      'product_id', v_product_id,
      'reason', p_cause::text
    );
  END IF;

  SELECT stripe_subscription_id INTO v_stripe_subscription_id
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id;

  -- One instant for all three, now() as every seat writer stamps. The
  -- placement holding the seat's place ends first — an open one, or one
  -- written to run to a trial's end still to come — since a seat may not end
  -- while a placement of it is open or runs past its end.
  UPDATE public.seat_placements
     SET ended_at  = now(),
         end_cause = 'seat_ended',
         ended_by  = p_actor_id
   WHERE seat_id = p_seat_id
     AND (ended_at IS NULL OR ended_at > now());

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

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless; so does a dated seat (seats.session_date) whose session has ended by now(), which is left to end with its day as it was written to. A dated seat whose session has not started by now() — a booking cancelled before its session — is cancelled: its booking — every dated seat has one, the family''s or the one an admin''s enrolment wrote — gets cancelled_at now() and cancelled_by p_actor_id, except on a move to another date (p_cause moved) or a demotion to a date''s line (p_cause demoted_to_waitlist), whose booking goes on with the seat the move starts or the place in line the demotion files, a Klaviyo cancelled event is filed with p_cause as reason, and the seat is deleted with its placement (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a dated seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat and its placements are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

-- ---------------------------------------------------------------------------
-- A demoted place carries no marketing answer, its seat deleted or ended.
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
    -- answer exactly as a seat taken at once does: join_waitlist settles the
    -- booking and files the entry at one instant. An entry a demotion filed
    -- carries the booking of the seat that ended, settled before it, and
    -- records null — whether that seat was ended or, a date not yet started,
    -- deleted. The UTM tag is the visit that made the booking, read on every
    -- filing, as enrolled reads it. A date's entry waits for one session,
    -- whose start it carries as a dated seat's enrolled does; every other
    -- entry has none. The plan holds the date when the entry is filed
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
                              WHEN v_booking.settled_at = NEW.waitlisted_at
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

COMMENT ON FUNCTION public.klaviyo_waitlist_entry_changed() IS 'Trigger on waitlist_entries, after an insert, a delete, or an update of seat_offer_sent_at that changes it: files the entry''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<entry id>`. waitlisted when an entry is inserted, at its waitlisted_at, with the booking''s UTM tag, its School of Gaming marketing answer when the booking is the waitlist join itself — settled at the entry''s own waitlisted_at, as join_waitlist stamps both — rather than the booking of a seat a demotion ended or deleted, and on an entry waiting for a date (session_date) that date''s session''s start (planned_session_period), as a dated seat''s enrolled carries it; null on every other entry. seat_offered when a seat offer is first stamped on the entry. Granted to nobody.';

-- ---------------------------------------------------------------------------
-- A promotion names the date the seat is for.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.promote_from_waitlist(uuid, uuid);

CREATE FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid DEFAULT NULL::uuid, p_session_date date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    UUID;
  v_entry         public.waitlist_entries;
  v_session_date  DATE;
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

  -- A place on any other product waits for any seat of it, so it is booked
  -- onto no date.
  IF v_entry.session_date IS NULL AND p_session_date IS NOT NULL THEN
    RAISE EXCEPTION 'waitlist entry % waits for no date, so it is booked onto none', p_waitlist_entry_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- A DATE'S ENTRY IS PROMOTED INTO A DATE: the one it waited for, or the one
  -- the admin names. Either way the date passes the gates an admin's booking
  -- of it passes (bookable_dated_seat): on the plan, its session not ended,
  -- not every group cancelling it, with no booking horizon, once-per-trial
  -- rule or seat cap.
  v_session_date := COALESCE(p_session_date, v_entry.session_date);
  IF v_session_date IS NOT NULL THEN
    PERFORM public.bookable_dated_seat(
      v_product_id, v_entry.participant_id, v_session_date, true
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
  -- product is refused by the placement's foreign key. A dated seat holds the
  -- date it was promoted into, in its product's one group.
  SELECT st.seat_id, st.enrollment_id, st.group_id
    INTO v_seat_id, v_enrollment_id, v_group_id
    FROM public.start_seat(
      v_product_id, v_entry.participant_id, v_entry.customer_id,
      v_entry.booking_id, 'promoted_from_waitlist', (SELECT auth.uid()), p_group_id,
      v_session_date
    ) st;

  RETURN jsonb_build_object(
    'kind', 'promoted',
    'seat_id', v_seat_id,
    'enrollment_id', v_enrollment_id,
    'product_id', v_product_id,
    'group_id', v_group_id,
    'session_date', v_session_date
  );
END;
$$;

COMMENT ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid, p_session_date date) IS 'Admin-gated promotion of a waitlist entry into a seat, under the product gate lock. Deletes the entry, offer stamps and all — an admin dragging an invited entry is honouring that offer by hand, which ends it, and the emailed link stops validating because its entry is gone — then starts the seat through start_seat: cause promoted_from_waitlist, started_by the acting admin, carrying the entry''s booking, in the participant''s enrollment on the product (created if it is their first), placed from its first instant in p_group_id when one is given (a group of another product is refused by the placement''s foreign key), else in the unassigned inbox — except a date''s entry, whose seat start_seat places in its product''s one group, a product selling seats by session having exactly one. A date''s entry is promoted into p_session_date when one is given, else into the date it waited for, held first to the gates of an admin''s booking of that date (bookable_dated_seat, raising their refusals): the date on the plan, its session not ended, not every group cancelling it; no booking horizon, no once-per-trial rule. A p_session_date on an entry that waits for no date is refused with check_violation. Klaviyo hears what every promotion sends: the entry''s deletion files its parent''s profile, and the seat''s enrolled event carries its session''s start. No seat-count gate by design — promoting from a full waitlist is a deliberate capacity override. Returns kind=promoted with seat_id, enrollment_id, product_id, group_id, the group the seat was placed in (NULL for the inbox), and session_date, the date the seat holds (NULL on any other product). An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop.';

REVOKE ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.promote_from_waitlist(p_waitlist_entry_id uuid, p_group_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- An admin adds a gamer to a date's line.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product          public.products;
  v_participant_role public.user_role;
  v_customer_id      uuid;
  v_required_slugs   text[];
  v_entry_ts         timestamptz;
  v_booking_id       uuid;
  v_entry_id         uuid;
BEGIN
  PERFORM public.assert_admin();

  -- The product gate lock, as every writer of the line takes it.
  SELECT * INTO v_product
    FROM public.products
   WHERE id = p_product_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The customer, derived as admin_enroll_participant derives it and refused
  -- in its words: an adult waits on their own account, a child through the
  -- oldest parent link.
  SELECT role INTO v_participant_role
    FROM public.profiles WHERE id = p_participant_id;
  IF v_participant_role = 'customer' THEN
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
    v_customer_id := p_participant_id;
  ELSE
    SELECT parent_id INTO v_customer_id
      FROM public.parent_gamer
     WHERE gamer_id = p_participant_id
     ORDER BY created_at ASC
     LIMIT 1;
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'gamer % has no linked parent', p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT v_product.for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- One line per date, on the products that keep one.
  IF NOT public.sells_seats_by_session(v_product.product_type) THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so an admin adds nobody to a date''s line of it', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT v_product.waitlist_enabled THEN
    RAISE EXCEPTION 'waitlist is not enabled for this product'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a place in the line of trial % names the session it waits for', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- A date a family could wait for: on the plan, booking it not closed, not
  -- cancelled by every group. A family's own limits — the booking horizon,
  -- the once-per-trial rule, and a line only for a full date — an admin
  -- overrides, as their booking of a date overrides them.
  PERFORM public.refuse_closed_line(p_product_id, p_session_date);

  -- A seat whose session has ended holds no booking up and ends here, and a
  -- place whose date can no longer be had gives way, before the gamer's
  -- current places are read.
  PERFORM public.end_passed_dated_seat(p_product_id, p_participant_id);
  PERFORM public.drop_dead_waitlist_entry(p_product_id, p_participant_id);

  -- A gamer holds a booking or one place in line, never both.
  IF EXISTS (
    SELECT 1 FROM public.waitlist_entries
     WHERE product_id = p_product_id
       AND participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'participant % is already waiting for a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  IF public.upcoming_seat_id(p_product_id, p_participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'participant % already holds a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;

  -- Back of the line: clock_timestamp() under the gate lock, the rule for
  -- every cross-transaction ordering key. The request is the admin's, settled
  -- at the same instant, with no purchase, visit or marketing answer behind
  -- it, as an admin's booking of a date is.
  v_entry_ts := clock_timestamp();

  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, status, settled_at, session_date
  ) VALUES (
    p_product_id, p_participant_id, v_customer_id, 'settled', v_entry_ts, p_session_date
  )
  RETURNING id INTO v_booking_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, waitlisted_at, booking_id,
    session_date
  ) VALUES (
    p_product_id, p_participant_id, v_customer_id, v_entry_ts, v_booking_id,
    p_session_date
  )
  RETURNING id INTO v_entry_id;

  -- The enrolment conditions bind to the place as they bind to a family's
  -- join, supplied on the family's behalf with the admin as the actor, as an
  -- admin's enrolment supplies them.
  SELECT array_agg(prc.document_slug ORDER BY prc.document_slug)
    INTO v_required_slugs
    FROM public.product_required_consents prc
   WHERE prc.product_id = p_product_id;
  PERFORM public.record_required_consents(
    p_product_id, v_customer_id, p_participant_id, (SELECT auth.uid()),
    v_required_slugs
  );

  RETURN jsonb_build_object(
    'kind',              'waitlisted',
    'waitlist_entry_id', v_entry_id,
    'customer_id',       v_customer_id,
    'waitlist_position', public.waitlist_position(v_entry_id)
  );
END;
$$;

COMMENT ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated: puts a participant at the back of one date''s line on a product selling seats by session, under the product gate lock, with no mail. The customer is derived as admin_enroll_participant derives it, refused in its words: a customer profile waits on their own account and needs for_parents, anyone else through the oldest parent link and needs for_gamers, and a gamer with no parent is refused. Refused with check_violation: a product that does not sell seats by session, a waitlist that is off, a missing date, and a date a family could not wait for (refuse_closed_line: on the plan, booking it not closed, not cancelled by every group). A family''s own limits are overridden, as an admin''s booking overrides them: no booking horizon, no once-per-trial rule, and the date need not be full. A passed dated seat of the participant ends (end_passed_dated_seat) and a dead place gives way (drop_dead_waitlist_entry) first; then a participant already waiting on the product, or holding a date whose session has not ended (upcoming_seat_id), is refused with unique_violation. Writes a settled booking for the date, with no purchase shape, UTM tag or marketing answer, and the entry carrying it, both stamped with one clock_timestamp(); Klaviyo hears the entry''s waitlisted event with the session''s start and no marketing answer. The product''s required consents are recorded on the family''s behalf with the admin as accepted_by, as admin_enroll_participant records them. Answers kind=waitlisted with waitlist_entry_id, customer_id and waitlist_position.';

REVOKE ALL ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) TO service_role;
