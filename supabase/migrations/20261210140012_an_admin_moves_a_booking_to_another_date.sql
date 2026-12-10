-- An admin moves a gamer's booked date to another date of the same product:
-- the seat for the old date goes — deleted while its session has not started,
-- ended now once it has — and a seat for the new date starts in the same
-- enrollment, in one transaction, with no mail. The booking is not cancelled:
-- it was the family's request, and the seat the move starts carries it on.
-- Klaviyo hears the move as admin moves and club switches are heard: a
-- cancelled event with reason moved, then an enrolled event carrying the new
-- session's start.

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
  -- another date cancels nothing: the booking goes on, carried by the seat
  -- the move starts, so it is left as it is. Klaviyo heard
  -- enrolled when the seat was written, so it hears cancelled now; filed here
  -- because the row that would otherwise announce it is the one being deleted.
  -- A seat on any other product starts when it is written, so none is ever
  -- before its start.
  IF v_session_starts_at > now() THEN
    IF p_cause <> 'moved'::public.seat_end_cause THEN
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

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless; so does a dated seat (seats.session_date) whose session has ended by now(), which is left to end with its day as it was written to. A dated seat whose session has not started by now() — a booking cancelled before its session — is cancelled: its booking — every dated seat has one, the family''s or the one an admin''s enrolment wrote — gets cancelled_at now() and cancelled_by p_actor_id, except on a move to another date (p_cause moved), whose booking goes on with the seat the move starts, a Klaviyo cancelled event is filed with p_cause as reason, and the seat is deleted with its placement (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a dated seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat and its placements are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

CREATE FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    uuid;
  v_seat          public.seats;
  v_session_ends  timestamptz;
  v_group_id      uuid;
  v_removed       jsonb;
  v_seat_id       uuid;
  v_enrollment_id uuid;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The seat is read again under it, so a cancel that deleted it meanwhile is
  -- seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'seat % does not exist', p_seat_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A seat on any other product is open-ended and moves between products
  -- (admin_move_seat), never between dates.
  IF v_seat.session_date IS NULL THEN
    RAISE EXCEPTION 'seat % is not booked for a date, so it has no date to move to', p_seat_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a move of seat % names the date it moves to', p_seat_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- Only a booking that still holds its date moves: a seat someone removed or
  -- cancelled has ended with a cause of its own, and one whose session has
  -- ended ran as it was booked. The session is asked of now(), as end_seat
  -- asks it, so the two never disagree about which seat is still to be had.
  IF NOT public.is_held_seat(v_seat.ended_at)
     OR v_seat.end_cause IS DISTINCT FROM 'session_over'::public.seat_end_cause THEN
    RAISE EXCEPTION 'seat % has ended (%) — only a booking still held can be moved',
      p_seat_id, v_seat.end_cause
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT sp.ends_at INTO v_session_ends
    FROM public.planned_session_period(v_product_id, v_seat.session_date) sp;
  IF v_session_ends <= now() THEN
    RAISE EXCEPTION 'the session of seat % on % has already ended, so it stays as it ran',
      p_seat_id, v_seat.session_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- A sheet pressed twice: the seat is already on the date.
  IF v_seat.session_date = p_session_date THEN
    RETURN jsonb_build_object(
      'kind',       'noop',
      'seat_id',    p_seat_id,
      'product_id', v_product_id
    );
  END IF;

  -- The group the booking is in, which the new date's seat is placed in too;
  -- a seat in the unassigned inbox stays there.
  SELECT sp.group_id INTO v_group_id
    FROM public.seat_placements sp
   WHERE sp.seat_id = p_seat_id
     AND public.is_held_placement(sp.ended_at)
   ORDER BY sp.started_at DESC
   LIMIT 1;

  -- The old date goes first, so the gates below see the participant holding
  -- no upcoming date: deleted with its placement while its session has not
  -- started, ended now with its placement once it has. Either way Klaviyo
  -- hears a cancelled event with reason moved — end_seat files it itself for
  -- a seat it deletes — and the booking is not cancelled.
  v_removed := public.end_seat(p_seat_id, 'moved', (SELECT auth.uid()));

  -- The new date as an admin books it (bookable_dated_seat): on the plan, its
  -- session not ended and not cancelled by every group, the participant's
  -- last session marked. No booking horizon and no seat cap: an admin
  -- overrides both. A refusal rolls the whole move back, the old date with it.
  PERFORM public.bookable_dated_seat(v_product_id, v_seat.participant_id, p_session_date, true);

  -- The same enrollment (start_seat finds it), the same payer, and the same
  -- booking, which the move carries on rather than cancels. The enrolled
  -- event it files carries the new session's start.
  SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
    FROM public.start_seat(
      v_product_id, v_seat.participant_id, v_seat.customer_id,
      v_seat.booking_id, 'moved', (SELECT auth.uid()), v_group_id,
      p_session_date
    ) st;

  RETURN jsonb_build_object(
    'kind',              'moved',
    'product_id',        v_product_id,
    'from_seat_id',      p_seat_id,
    'from_session_date', v_seat.session_date,
    'from_deleted',      (v_removed->>'kind') = 'cancelled_before_start',
    'seat_id',           v_seat_id,
    'enrollment_id',     v_enrollment_id,
    'session_date',      p_session_date,
    'group_id',          v_group_id
  );
END;
$$;

COMMENT ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) IS 'Admin-gated move of a booked date to another date of the same product, on a product selling seats by session, in one transaction under the product lock and with no mail. The seat must still hold its date — not ended with a cause of its own, its session not ended by now() — or it is refused with check_violation, as is a seat with no date and a move naming none; a missing seat raises no_data_found, and a move to the date it already holds answers kind=noop. The seat goes through end_seat with cause moved: deleted with its placement while its session has not started, ended now with its placement once it is under way, and either way Klaviyo hears a cancelled event with reason moved while the booking is not cancelled. The target date is then held to the gates of an admin''s booking of it (bookable_dated_seat: on the plan, its session not ended, not cancelled by every group, the participant''s last session marked; no booking horizon and no seat cap), whose refusals roll the whole move back. A seat for the date starts through start_seat in the participant''s enrollment — cause moved, started_by the admin, the old seat''s customer and booking, placed in the group the old seat held a place in or left unassigned with it — and Klaviyo hears an enrolled event carrying the new session''s start. Answers kind=moved with product_id, from_seat_id, from_session_date, from_deleted (whether the old seat was deleted rather than ended), seat_id, enrollment_id, session_date and group_id.';

REVOKE ALL ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_move_dated_seat(p_seat_id uuid, p_session_date date) TO service_role;

COMMENT ON TYPE public.seat_start_cause IS 'Why a seat started, one value per writer. booked: confirm_booking turned a booking into the seat (a free or external booking through create_booking, a paid one through the Stripe webhook). admin_enrolled: admin_enroll_participant. promoted_from_waitlist: promote_from_waitlist. seat_offer_accepted: the family accepted a seat offer (respond_seat_offer). club_switched: admin_switch_club started it on the club switched to. moved: an admin moved the participant — admin_move_seat started it on the product moved to, or admin_move_dated_seat on the date moved to. adopted: a Stripe subscription created outside Sogverse was adopted onto it by hand. unknown: a seat copied in from before seats were periods whose start cannot be told.';

COMMENT ON TYPE public.seat_end_cause IS 'Why a seat ended. subscription_cancelled: its Stripe subscription was deleted, whether the family cancelled in the portal or Stripe gave up on the payments. admin_removed: an admin took the seat away. parent_left: the parent cancelled it from My SOG, on a seat with no live subscription to cancel. demoted_to_waitlist: an admin moved it back onto the waitlist, which files a waitlist entry in its place. club_switched: an admin switched the participant to another club, which starts a seat there. moved: an admin moved an unsubscribed participant to another product, which starts a seat there, or a booked date to another date of its product (admin_move_dated_seat), which starts a seat on that date. session_over: a dated seat (sells_seats_by_session), which is the product-local day of the one session it was booked for and is written with that day''s end as its own.';
