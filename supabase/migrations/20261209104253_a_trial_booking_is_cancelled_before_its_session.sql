-- A trial booking is cancelled before its session starts, by the parent who
-- booked it or by an admin. The booking records the cancellation — when and by
-- whom — and the seat, which has not started and so never held a place in
-- anybody's history, is deleted with its placement. That is the one seat ever
-- deleted outside an erasure, and the delete guard allows exactly it: a seat
-- whose start is still ahead of the deleting writer's now(), which only a
-- trial produces.
--
-- Once the session has started the parent can no longer cancel; an admin
-- removing the gamer then brings the seat's end forward to now, with its
-- placement. A seat whose session is over is ended already, and ending it
-- again does nothing. A trial seat is never demoted, moved or switched.

-- ---------------------------------------------------------------------------
-- The booking records its cancellation.
-- ---------------------------------------------------------------------------

ALTER TABLE public.bookings
  ADD COLUMN cancelled_at timestamp with time zone,
  ADD COLUMN cancelled_by uuid,
  ADD CONSTRAINT bookings_cancelled_by_fkey FOREIGN KEY (cancelled_by)
    REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT chk_bookings_cancelled_by_needs_cancel
    CHECK (cancelled_at IS NOT NULL OR cancelled_by IS NULL),
  ADD CONSTRAINT chk_bookings_cancelled_only_settled_trial
    CHECK (cancelled_at IS NULL OR (status = 'settled'::public.booking_status AND session_date IS NOT NULL));

COMMENT ON TABLE public.bookings IS 'One row per request a family made for a place on a product: who, what, the purchase shape, the currency and the answers they gave. Written by create_booking and join_waitlist; confirm_booking turns one into a seat. A pending booking holds no seat, because count_held_seats reads seats alone, so this is not a pre-payment hold: it blocks nothing and no job cleans one up. Abandoned is derived when read: pending AND (stripe_checkout_session_id IS NULL OR checkout_closes_at < now()). That label is for display only for the first 3 days after checkout_closes_at, because a Session that completed while the webhook was failing stays pending until Stripe redelivers it. Cancelled is stored, because it is something that happened: a trial booking cancelled before its session carries cancelled_at and cancelled_by, and its seat is gone. Abandoned and cancelled bookings are kept as booking history for support, and a booking goes only when its account or product does (ON DELETE CASCADE). Its status records whether the request has finished processing and says nothing about a seat: seat state lives only on seats, and nothing counts seats from this table. Read by the parent who booked; a gamer has no policy.';

COMMENT ON COLUMN public.bookings.cancelled_at IS 'When the trial session this booking was for was cancelled, before it started; NULL on every booking that was not. Set once, by end_seat, in the transaction that deletes the seat the booking settled into: a seat that never started held no place, so the booking is the record that it was booked and given up. Only a settled trial booking is ever cancelled (chk_bookings_cancelled_only_settled_trial). A seat an admin enrolled has no booking, so its cancellation leaves no record.';

COMMENT ON COLUMN public.bookings.cancelled_by IS 'Who cancelled the booking: the parent, or an admin. NULL while it is not cancelled (chk_bookings_cancelled_by_needs_cancel), and once the canceller''s profile is gone (ON DELETE SET NULL).';

-- ---------------------------------------------------------------------------
-- The delete guard: erasure, or a seat that has not started.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.guard_seat_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- An erasure deletes any seat, the cascade from its enrollment included.
  IF current_setting('sogverse.erasure', true) = 'on' THEN
    RETURN OLD;
  END IF;
  -- A seat that has not started by the writer's now() never held a place, so
  -- it has no history to keep: a trial booking cancelled before its session.
  IF OLD.started_at > now() THEN
    RETURN OLD;
  END IF;
  -- Every other seat is history: a product or a profile that still holds one
  -- is refused rather than taking it with them.
  RAISE EXCEPTION 'seat % is history and is ended, not deleted; only an erasure deletes it',
    OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;

COMMENT ON FUNCTION public.guard_seat_delete() IS 'BEFORE DELETE trigger on seats: a seat is history, so deleting it is refused (restrict_violation) unless the transaction set sogverse.erasure to on, or the seat has not started by the deleting transaction''s now() — a trial booking cancelled before its session, which never held a place. The cascade from its enrollment counts, so a product or a profile holding a started seat cannot be deleted outside an erasure. Granted to nobody.';

REVOKE ALL ON FUNCTION public.guard_seat_delete() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- A seat's end still to come may be brought forward.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_seat_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a seat''s start does not move (seat %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An end is set once, except that an end still to come may be brought
    -- forward to the writer's instant: an admin removing a gamer from a trial
    -- session under way. An end already passed, an end moved later or taken
    -- away, and an end brought back before now are refused, so no session
    -- that has happened changes who held a seat at it.
    IF OLD.ended_at IS NOT NULL
       AND NEW.ended_at IS DISTINCT FROM OLD.ended_at
       AND NOT (NEW.ended_at IS NOT NULL
                AND OLD.ended_at > clock_timestamp()
                AND NEW.ended_at < OLD.ended_at
                AND NEW.ended_at >= now()) THEN
      RAISE EXCEPTION 'a seat ends once (seat % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- A missing start and an end at or before the start are the NOT NULL's and
  -- the CHECK's to refuse, under their own names; a range cannot be built from
  -- either.
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  -- Every write about one enrollment's seats queues behind the others, so two
  -- racing writers cannot each find the other absent.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('enrollment_seats:' || NEW.enrollment_id::text, 0)
  );
  -- Two OPEN seats overlap as well, and are left to the partial unique index,
  -- which refuses them with a unique_violation.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.enrollment_id = NEW.enrollment_id
       AND s.id <> NEW.id
       AND NOT (s.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(s.started_at, s.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'enrollment % already holds a seat overlapping [%, %)',
      NEW.enrollment_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_periods() IS 'Trigger on seats: no two seats of one enrollment overlap, closed ones included, refused with exclusion_violation — the constraint btree_gist would otherwise express. Two open seats are left to uq_seats_open_per_enrollment and its unique_violation. Also refuses moving a seat''s start and moving an end once set (check_violation): a seat ends once, except that an end still to come by the clock may be brought forward to no earlier than the writer''s now(), which is how an admin removes a gamer from a trial session under way. Takes a transaction-scoped advisory lock on the enrollment, so racing writers queue rather than each finding the other absent. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_seat_periods() FROM PUBLIC;

COMMENT ON TABLE public.seats IS 'A seat held on a product, as a PERIOD within its enrollment: [started_at, ended_at), ended_at NULL while it is open. Live now is is_live_seat(started_at, ended_at), never ended_at IS NULL alone, because a period may start or end at an instant still in the future; the seat cap and the writers'' gates ask instead whether a seat holds its place, is_held_seat(ended_at). A seat that ends is kept, so the history of who held a seat in which club survives; leaving and rejoining adds a new seat to the same enrollment. The one seat deleted outside an erasure is one that has not started yet — a trial booking cancelled before its session, which never held a place and whose booking records the cancellation (guard_seat_delete). No two seats of one enrollment overlap, closed ones included, and at most one is open (validate_seat_periods and uq_seats_open_per_enrollment); its start never moves and its end is set once, except that an end still to come may be brought forward. A club switch or a move ends the seat and starts one on the other product''s enrollment, so a seat never changes product. product_id and participant_id are its enrollment''s, carried because capacity, rosters and policies filter on them, and held equal to it by the composite foreign key. A seat may not end while a placement of it is open or runs past its end (validate_seat_end_after_placements), and no seat that holds its place exists beside a waitlist entry of the same participant on the product (validate_seat_has_no_waitlist_entry). A product or a profile still holding a started seat is not deleted outside an erasure.';

COMMENT ON COLUMN public.seats.ended_at IS 'The instant the seat ended, exclusive. NULL while it is open. Set once; the one move is an end still to come brought forward to now, when an admin removes a gamer from a trial session under way. Its placement ends at the same instant.';

-- ---------------------------------------------------------------------------
-- The one way a seat ends — or, not started yet, is cancelled.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_seat                    public.seats;
  v_stripe_subscription_id  text;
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
  -- redelivered Stripe deletion writes nothing, and nor does removing a gamer
  -- whose trial session is over.
  IF NOT FOUND OR NOT public.is_held_seat(v_seat.ended_at) THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- Not started yet: a trial booking cancelled before its session. The seat
  -- never held a place, so it is deleted with its placement, and the booking
  -- it settled from records the cancellation. Klaviyo heard enrolled when the
  -- seat was written, so it hears cancelled now; filed here because the row
  -- that would otherwise announce it is the one being deleted.
  IF v_seat.started_at > now() THEN
    UPDATE public.bookings
       SET cancelled_at = now(),
           cancelled_by = p_actor_id
     WHERE id = v_seat.booking_id
       AND v_seat.start_cause = 'booked'::public.seat_start_cause;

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

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless and a trial whose session is over is left as it ended. A seat that has not started by now() — a trial booking before its session — is cancelled: the booking it settled from, when it was started as booked, gets cancelled_at now() and cancelled_by p_actor_id, a Klaviyo cancelled event is filed with p_cause as reason, and the seat is deleted with its placement (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a trial seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat and its placements are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

REVOKE ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) TO service_role;

COMMENT ON FUNCTION public.enqueue_klaviyo_event(p_kind public.klaviyo_event_kind, p_source_id uuid, p_customer_id uuid, p_product_id uuid, p_occurred_at timestamp with time zone, p_facts jsonb, p_unique_id text) IS 'Files one event in the Klaviyo event outbox — unless the parent is not a customer, or an event with the same unique id is already waiting — and then, once per transaction, the kick. p_unique_id is Klaviyo''s unique id for it, `<kind>:<source id>` when omitted. Called by the triggers that see an event happen, and by end_seat for the cancelled event of a trial seat it deletes before its session, whose row cannot announce it. Granted to nobody.';

-- ---------------------------------------------------------------------------
-- Klaviyo hears a trial seat's end brought forward.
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

  -- A seat written: one enrolled event per seat, on a product of any billing
  -- mode, at the instant it was written — the booking or the admin's act, and
  -- the seat's start on every seat but a trial's, which is written at booking
  -- with its session's start still ahead. The marketing answer was given with the booking, so
  -- only the seat the booking itself confirmed carries it: a promoted seat, an
  -- accepted offer, a switch or a move records null, or the drain would
  -- subscribe a parent who may have unsubscribed since. The UTM tag is the
  -- visit that made the seat's booking, read on every seat written.
  IF TG_OP = 'INSERT' THEN
    -- No row for a seat with no booking, which leaves every answer null.
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.created_at,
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
  -- is nobody leaving, so it files no cancelled event; an admin removing the
  -- gamer during it brings that end forward with a cause of its own, which
  -- does.
  IF NEW.ended_at IS NOT NULL
     AND NEW.end_cause <> 'session_over'::public.seat_end_cause
     AND (TG_OP = 'INSERT' OR OLD.end_cause IS DISTINCT FROM NEW.end_cause) THEN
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

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>`. enrolled when a seat is written, on a product of any billing mode, at its created_at — the instant the family booked or the admin acted, which is the seat''s start on every product but a trial, whose seat is written at booking with its session still ahead — with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes). cancelled when a seat ends with a cause other than the one it had, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. A trial seat, written with its session''s end (session_over), files no cancelled event: its session running its course is nobody leaving; an admin removing the gamer during it brings the end forward as admin_removed, which does. A deleted seat files only its parent: a trial seat deleted before its session has its cancelled event filed by end_seat, and an erased one is leaving Klaviyo altogether. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_seat_changed() FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The parent's cancel.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason DEFAULT NULL::public.leaving_reason, p_comment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid          uuid;
  v_product_id   uuid;
  v_seat_id      uuid;
  v_started_at   timestamptz;
  v_ended_at     timestamptz;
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

  -- The seat of the enrollment this parent holds a place with, read under the
  -- lock: an admin removal or a subscription ending can land between the read
  -- above and the lock. Holding its place, started or not, so a trial booked
  -- for a session still to come is found too. A place in line has its own
  -- leave, and an enrollment whose seats have all ended has nothing left to
  -- cancel.
  SELECT s.id, s.started_at, s.ended_at
    INTO v_seat_id, v_started_at, v_ended_at
    FROM public.seats s
   WHERE s.enrollment_id = p_enrollment_id
     AND s.customer_id = v_uid
     AND public.is_held_seat(s.ended_at);

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_active');
  END IF;

  -- A trial booked for a session still to come: the booking is cancelled and
  -- the seat goes, through end_seat. No leaving feedback is kept, since it
  -- would name a seat that no longer exists, and no try is used: only a
  -- present mark at a session uses it.
  IF v_started_at > now() THEN
    PERFORM public.end_seat(v_seat_id, 'parent_left', v_uid);
    RETURN jsonb_build_object('kind', 'booking_cancelled', 'product_id', v_product_id);
  END IF;

  -- A trial whose session is under way — the one held seat that has started
  -- with its end already set: it runs its course, and only an admin can take
  -- the gamer out of it now.
  IF v_ended_at IS NOT NULL THEN
    RETURN jsonb_build_object('kind', 'session_started');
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

COMMENT ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) IS 'A parent cancels an enrollment from My SOG: the seat of it they hold a place with. Crosses the grant lock on seats, bookings and leaving_feedback for the adult who pays for a seat of the enrollment (customer_id = auth.uid()); an enrollment that is not theirs, or not there, answers kind=not_found alike. Under the product lock: an enrollment on which the caller holds no seat holding its place (is_held_seat) answers kind=not_active and changes nothing. A trial seat whose session has not started is cancelled through end_seat with cause parent_left — the booking records the parent as cancelled_by, the seat and its placement are deleted — and answers kind=booking_cancelled with product_id; the reason and comment are not kept, since they would name a seat that is gone. A trial seat whose session has started answers kind=session_started and changes nothing: only an admin can take the gamer out of it. A seat bought through a subscription Checkout whose subscription row has not arrived yet answers kind=subscription_pending and changes nothing. Otherwise the reason and comment (trimmed, empty as none) are written to leaving_feedback against the seat when either is given, and then: a seat with a live subscription (any family_subscriptions status but cancelled) is left as it is and answers kind=subscription with stripe_subscription_id, stripe_customer_id and subscription_status, for the caller to open the portal on, and the Stripe webhook ends it when the subscription goes; any other seat ends through end_seat with cause parent_left and the parent as ended_by, and answers kind=ended with product_id. Calls nothing outside the database.';

REVOKE ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_my_enrollment(p_enrollment_id uuid, p_reason public.leaving_reason, p_comment text) TO service_role;

-- ---------------------------------------------------------------------------
-- The admin's removal: what end_seat does, for every seat state.
-- ---------------------------------------------------------------------------

COMMENT ON FUNCTION public.admin_remove_seat(p_product_id uuid, p_seat_id uuid) IS 'Admin-gated un-enrollment through end_seat, with cause admin_removed and the acting admin as actor, returning end_seat''s answer. A seat holding its place now ends, keeping the seat and its placements as history (kind=cancelled) — on a trial whose session is under way, by bringing the end it was written with forward to now. A trial seat whose session has not started is cancelled instead: its booking records the admin as cancelled_by, and the seat and its placement are deleted (kind=cancelled_before_start). A seat already ended, a trial whose session is over included, answers kind=noop. Refuses a seat that is not on the named product (no_data_found), or one with a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — which must be cancelled through Stripe first, or ending the seat would leave it billing (object_not_in_prerequisite_state). A dunning-dead subscription is stored as ''cancelled'' and does NOT refuse: counting it would leave the seat with no admin exit. A waitlist entry is removed by admin_remove_waitlist_entry instead.';

-- ---------------------------------------------------------------------------
-- A trial seat is never demoted, moved or switched.
-- ---------------------------------------------------------------------------

-- demote_to_waitlist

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

  -- A trial seat is the one session it was booked for: it is cancelled
  -- (admin_remove_seat), never demoted. Keyed on the product type, as every
  -- trial session check is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_product_id
       AND p.product_type = 'trial'
  ) THEN
    RAISE EXCEPTION 'seat % is a trial''s booked session, which is cancelled, never demoted', p_seat_id
      USING ERRCODE = 'P0036';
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

COMMENT ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) IS 'Admin-gated demotion of a seat held now to the back of the product waitlist, under the product gate lock: ends the seat through end_seat (cause demoted_to_waitlist, ended_by the acting admin), which ends its placement at the same instant, then files a waitlist entry stamped with clock_timestamp() carrying the seat''s booking. Returns kind=demoted with seat_id, waitlist_entry_id and product_id. Refuses any seat carrying a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — on any product type, because ending the seat ends its subscription row while Stripe would go on billing; raised with object_not_in_prerequisite_state, the errcode admin_remove_seat uses for the same condition. A ''cancelled'' row is explicitly not live: dunning-exhausted subscriptions are stored that way and never fire subscription.deleted, so counting them would hold the seat hostage forever. A seat already demoted answers kind=noop; one ended any other way raises check_violation; one that does not exist raises P0002. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';

-- admin_move_seat

CREATE OR REPLACE FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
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
  -- (admin_remove_seat), never moved. Keyed on the product type, as every
  -- trial session check is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_source_product_id
       AND p.product_type = 'trial'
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

COMMENT ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) IS 'Admin-gated move of a seat with nothing to bill: ends one open seat that carries no live subscription — a free or municipality seat, or a paid one-time camp or event — and starts one on any product that is not subscription-shaped (is_subscription_shaped false: free and municipality clubs, and every camp and event, paid or free). No money moves. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins moving seats in opposite directions from deadlocking. The new seat starts through start_seat, cause moved, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause moved, ended_by the acting admin, at the same instant, with its placement. Refusals, each with its errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is a subscription club, the target is not open to the participant''s audience (a customer profile needs for_parents, any other role for_gamers — the rule admin_enroll_participant applies), or p_group_id names a group that is not the target''s (check_violation); the seat carries a live subscription — a family_subscriptions row whose status is anything but cancelled — and so moves through admin_switch_club instead (object_not_in_prerequisite_state). p_group_id is the admin''s placement on the target; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target: a no-charge product with exactly one group places the seat there, anything else lands it in the unassigned inbox. Seat cap, age range, region lock, product status and end date are deliberately NOT enforced: admins are trusted, in the posture the club switch and comp-enrolment already take. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505. After the seat starts, the target''s required consents are recorded through record_required_consents exactly as admin_enroll_participant records them: every required slug supplied automatically, customer_id the family''s, accepted_by the acting admin. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id, customer_id and participant_id. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';

-- admin_switch_club

CREATE OR REPLACE FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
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

  -- A trial seat is the one session it was booked for: it is cancelled
  -- (admin_remove_seat), never switched. Keyed on the product type, as every
  -- trial session check is.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_source_product_id
       AND p.product_type = 'trial'
  ) THEN
    RAISE EXCEPTION 'seat % is a trial''s booked session, which is cancelled, never switched', p_seat_id
      USING ERRCODE = 'P0036';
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

COMMENT ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) IS 'Admin-gated club switch, database half: ends one open, SUBSCRIBED seat and starts one on another paid consumer club, and moves its family_subscriptions row to the new seat with the price id the route has already moved the Stripe subscription onto. Guard-first on assert_admin. Locks BOTH product rows in one statement ordered by id, which is what stops two admins switching in opposite directions from deadlocking. The new seat starts through start_seat, cause club_switched, started_by the acting admin, in the participant''s enrollment on the target (created if it is their first seat there), with the old seat''s customer and booking, placed in p_group_id; the old seat then ends through end_seat, cause club_switched, ended_by the acting admin, at the same instant, with its placement. The subscription row moves before the old seat ends, so it is never cancelled; payments and leaving feedback stay on the old seat. Refusals, each with its own errcode so the route can map them: the seat or the target product does not exist (no_data_found); the target IS the source (same product), the seat is not on p_expected_source_product_id or has already been switched or moved away (the seat has moved), the seat has otherwise ended (not active), the target is not a paid subscription-shaped club, p_group_id names a group that is not the target''s, or the live subscription no longer carries p_expected_stripe_price_id (the price has changed) (check_violation); the seat carries no live subscription — a family_subscriptions row whose status is anything but cancelled, the same predicate admin_remove_seat refuses ON (object_not_in_prerequisite_state). The two expected-state arguments bind the write to what the commit route actually read: Stripe replays a reused idempotency key without touching the subscription, so a stale dialog can believe it moved a price it did not. p_group_id is the admin''s placement on the target, chosen in the same dialog as the switch; omitted or NULL, placement falls to the shared automatic-placement rule applied to the target, which for a paid target is always the unassigned inbox. Seat cap, age range, region lock, product status and required consents are deliberately NOT enforced: admins are trusted and the panel raises each as a picker warning. A participant already holding an open seat on the target, or on its waitlist, is not pre-checked: the tables refuse the new seat with 23505 and the commit route pre-flights it with a plain read before touching Stripe. Returns source_seat_id, target_seat_id, target_enrollment_id, source_product_id, target_product_id, group_id and stripe_subscription_id. A seat on a trial is refused with P0036 before anything is locked: it is the one session it was booked for, and is cancelled through admin_remove_seat instead.';
REVOKE ALL ON FUNCTION public.demote_to_waitlist(p_seat_id uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_move_seat(p_seat_id uuid, p_target_product_id uuid, p_expected_source_product_id uuid, p_group_id uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_switch_club(p_seat_id uuid, p_target_product_id uuid, p_stripe_price_id text, p_expected_source_product_id uuid, p_expected_stripe_price_id text, p_group_id uuid) FROM PUBLIC;
