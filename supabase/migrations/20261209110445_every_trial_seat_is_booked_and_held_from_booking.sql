-- Every trial seat is booked, and a trial seat holds its place from booking
-- everywhere that place is read.
--
-- An admin enrolling a gamer on a trial now writes the seat's booking too —
-- settled, with the session, and none of a family's answers — so cancelling
-- any trial seat before its session is recorded on its booking. The admin's
-- session picker can list sessions past the family's booking horizon. The
-- Klaviyo enrolment carries a trial's booked session start, and the readers
-- that mean "holds a seat on the product" — the parent profile Klaviyo reads,
-- who staffs a family's product, a gedu's head counts — ask whether a seat
-- holds its place rather than whether it has started.

-- ---------------------------------------------------------------- bookings

-- A booking with no purchase and a session is an admin's trial enrolment: the
-- admin's request, which carries none of the answers a family gives.
ALTER TABLE public.bookings
  ADD CONSTRAINT chk_bookings_admin_session_booking_has_no_answers CHECK (
    purchase_shape IS NOT NULL
    OR session_date IS NULL
    OR (utm_source IS NULL AND school_of_gaming_marketing_opt_in IS NULL)
  );

COMMENT ON CONSTRAINT chk_bookings_admin_session_booking_has_no_answers ON public.bookings IS 'A booking with a session_date and no purchase_shape is an admin''s enrolment on a trial, and carries no UTM tag (whole or absent, so utm_source stands for all five) and no School of Gaming marketing answer: those are a family''s, given on its own visit.';

COMMENT ON TABLE public.bookings IS 'One row per request a family made for a place on a product: who, what, the purchase shape, the currency and the answers they gave. Written by create_booking and join_waitlist, and by admin_enroll_participant for a trial, whose every seat is booked; confirm_booking turns one into a seat. A pending booking holds no seat, because count_held_seats reads seats alone, so this is not a pre-payment hold: it blocks nothing and no job cleans one up. Abandoned is derived when read: pending AND (stripe_checkout_session_id IS NULL OR checkout_closes_at < now()). That label is for display only for the first 3 days after checkout_closes_at, because a Session that completed while the webhook was failing stays pending until Stripe redelivers it. Cancelled is stored, because it is something that happened: a trial booking cancelled before its session carries cancelled_at and cancelled_by, and its seat is gone. Abandoned and cancelled bookings are kept as booking history for support, and a booking goes only when its account or product does (ON DELETE CASCADE). Its status records whether the request has finished processing and says nothing about a seat: seat state lives only on seats, and nothing counts seats from this table. Read by the parent who booked; a gamer has no policy.';
COMMENT ON COLUMN public.bookings.customer_id IS 'The parent the booking is for: the one who booked, or on an admin''s trial enrolment the family the admin booked for. The only reader of the row.';
COMMENT ON COLUMN public.bookings.purchase_shape IS 'subscription_monthly, single_payment, free or external. NULL exactly on a booking with no purchase in it: a waitlist join, or an admin''s enrolment on a trial (which alone carries a session_date with no shape, and so no UTM tag and no marketing answer, by chk_bookings_admin_session_booking_has_no_answers), and then currency is NULL too (chk_bookings_shape_iff_currency) and the booking is settled with no Checkout Session (chk_bookings_no_shape_is_settled_without_session). A paid shape is what a seat''s payment marker reads.';
COMMENT ON COLUMN public.bookings.session_date IS 'The session a trial booking is for, as the product-local calendar date that keys a session everywhere else; the seat it settles into runs from that session''s start to its end. Set on every booking of a trial and on no other booking — create_booking and admin_enroll_participant refuse a date for any other product and require one for a trial.';
COMMENT ON COLUMN public.bookings.cancelled_at IS 'When the trial session this booking was for was cancelled, before it started; NULL on every booking that was not. Set once, by end_seat, in the transaction that deletes the seat the booking settled into: a seat that never started held no place, so the booking is the record that it was booked and given up. Only a settled trial booking is ever cancelled (chk_bookings_cancelled_only_settled_trial). Every trial seat is booked, an admin''s enrolment included, so every cancellation is recorded.';

-- --------------------------------------------- an admin enrolment on a trial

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

COMMENT ON FUNCTION public.admin_enroll_participant(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated comp-enrollment: starts a seat for a participant on a product (start_seat, cause admin_enrolled, started_by the acting admin), in their enrollment there, created if it is their first, bypassing payment, seat caps and registration windows by design. Returns seat_id, enrollment_id and customer_id. Refuses only a paid consumer club — the one shape whose seat requires a Stripe subscription this function cannot create; free clubs enroll like any free camp or event. A trial is enrolled for one session: p_session_date is required for a trial and refused for any other product, and bookable_seat_period refuses what the family path refuses except the booking horizon, which an admin does not have — a date with no planned session, one already started or cancelled by every group, a gamer already holding an upcoming session of the trial, and one marked present at a session of it before. A trial enrolment is booked: it writes the seat''s booking first, settled at once, with the session_date and no purchase shape, currency, UTM tag or marketing answer, since it is the admin''s request rather than a family''s visit, so a trial seat an admin enrolled is cancelled before its session on its booking exactly as a family''s is. Every other product''s comp-enrollment writes no booking. It enforces the audience: a customer profile takes a seat as their own customer and needs for_parents, anyone else is resolved through the parent link and needs for_gamers. It places the seat automatically, for the seat''s period, when the product charges nothing (billing_mode free or external_contract) AND has exactly one group, matching the family self-enrollment path; a PAID camp or event lands in the unassigned inbox, as does any product with zero or several groups, and whether the single group has a gedu assigned is not consulted. That placement is why the product read takes FOR UPDATE — the group count has to be taken under the same lock the group editor holds. A participant who already holds a seat on the product, or waits on its waitlist, is refused by the tables with unique_violation. It is the THIRD door into record_required_consents, and the only one that neither prompts nor refuses: admins are trusted, a comp-enrollment is arranged with the family off-platform, so every slug in the product''s requirement set is supplied automatically and the acceptance rows are written on the family''s behalf — customer_id the family''s, accepted_by the acting admin''s auth.uid(). It runs AFTER the seat starts, so an acceptance exists only where a seat does. There is no consent argument on this function or on the route above it: nothing about the Add button''s behaviour differs on a consent-requiring product.';

-- ----------------------------------------- a seat cancelled before it starts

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
  -- never held a place, so it is deleted with its placement, and its booking
  -- records the cancellation — the family's, or the one an admin's enrolment
  -- wrote, since every trial seat is booked. Klaviyo heard enrolled when the
  -- seat was written, so it hears cancelled now; filed here because the row
  -- that would otherwise announce it is the one being deleted.
  IF v_seat.started_at > now() THEN
    UPDATE public.bookings
       SET cancelled_at = now(),
           cancelled_by = p_actor_id
     WHERE id = v_seat.booking_id;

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

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless and a trial whose session is over is left as it ended. A seat that has not started by now() — a trial booking before its session — is cancelled: its booking — every trial seat has one, the family''s or the one an admin''s enrolment wrote — gets cancelled_at now() and cancelled_by p_actor_id, a Klaviyo cancelled event is filed with p_cause as reason, and the seat is deleted with its placement (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a trial seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat and its placements are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

-- ------------------------------------------- a trial's sessions, and later ones

DROP FUNCTION public.get_trial_session_seat_counts(uuid);

CREATE FUNCTION public.get_trial_session_seat_counts(
  p_product_id uuid,
  p_weeks_past_horizon integer DEFAULT 0
) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         public.count_held_seats(p.id, pl.starts_at, pl.ends_at),
         public.product_session_is_cancelled(p.id, pl.session_date)
    FROM public.products p
         -- The list's end: the booking horizon, and the admin's later weeks.
   CROSS JOIN LATERAL (
         SELECT now() + public.trial_booking_horizon()
                      + make_interval(weeks => p_weeks_past_horizon) AS ends_at
         ) AS span
   CROSS JOIN LATERAL public.planned_session_dates(
           p.id,
           (now() AT TIME ZONE p.timezone)::date,
           (span.ends_at AT TIME ZONE p.timezone)::date
         ) AS pl
   WHERE p.id = p_product_id
     AND p.product_type = 'trial'
     AND pl.starts_at > now()
     AND pl.starts_at <= span.ends_at
   ORDER BY pl.starts_at;
$$;

COMMENT ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) IS 'A trial''s sessions ahead: every planned session (planned_session_dates) starting after now and no later than trial_booking_horizon() from now — the window create_booking admits — or, for the admin enrolling a gamer, who has no horizon, p_weeks_past_horizon weeks later than that; 0, the default, is the family''s window. Each comes with held_count, the seats booked on it (count_held_seats over the session''s period, which is what its seat cap is measured against), and cancelled, whether every group has it off (product_session_is_cancelled), which create_booking refuses. No rows for a product that is not a trial. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included, and the span is the plan''s own, clamped where planned_session_dates clamps it. A live view subscribes to product_seat_changes and reads this again.';

REVOKE ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO anon;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;

COMMENT ON FUNCTION public.trial_booking_horizon() IS 'How far ahead of now a family may book a trial session: create_booking refuses a session starting later, and get_trial_session_seat_counts lists the sessions up to it unless the admin asks for later weeks. The one statement of the horizon — the family booking UI reads it from here too, which is why anon and authenticated may call it. An admin enrolling a gamer on a trial has no horizon.';


-- ------------------------------------------------------------------- Klaviyo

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
  -- visit that made the seat's booking, read on every seat written. A trial
  -- seat is its booked session, so its start is that session's, which a
  -- reminder before the session is built on; every other seat has none.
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
                                 END,
             'session_starts_at', CASE WHEN EXISTS (
                                        SELECT 1 FROM public.products p
                                         WHERE p.id = NEW.product_id
                                           AND p.product_type = 'trial'::public.product_type
                                      )
                                      THEN NEW.started_at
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

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>`. enrolled when a seat is written, on a product of any billing mode, at its created_at — the instant the family booked or the admin acted, which is the seat''s start on every product but a trial, whose seat is written at booking with its session still ahead — with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes), and session_starts_at, the seat''s start on a trial, which is its booked session''s start, and null on every other product. cancelled when a seat ends with a cause other than the one it had, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. A trial seat, written with its session''s end (session_over), files no cancelled event: its session running its course is nobody leaving; an admin removing the gamer during it brings the end forward as admin_removed, which does. A deleted seat files only its parent: a trial seat deleted before its session has its cancelled event filed by end_seat, and an erased one is leaving Klaviyo altogether. Granted to nobody.';

COMMENT ON COLUMN public.klaviyo_event_outbox.facts IS 'The facts of the moment, as they stood when the event was filed. enrolled: seat_holder (parent or gamer), gamer_birth_year and gamer_gender (null on a parent''s own seat), the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the seat''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the booking itself, null on every later activation and on a move), and session_starts_at (the seat''s start on a trial, its booked session''s start; null on every other product). session: attended, session_date, session_starts_at, and the same seat_holder, gamer_birth_year and gamer_gender. cancelled: the same seat_holder, gamer_birth_year and gamer_gender, and reason (the seat''s end_reason, or moved when a held seat moved to another product and the event names the product it left). waitlisted: the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the row''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the waitlist join itself, null when a seat is demoted onto the waitlist). Empty for account_created and seat_offered.';

-- An enrolment filed before this migration and not yet sent goes out with the
-- property too: a trial seat's start, or null.
UPDATE public.klaviyo_event_outbox e
   SET facts = e.facts || jsonb_build_object(
         'session_starts_at',
         (SELECT s.started_at
            FROM public.seats s
            JOIN public.products p ON p.id = s.product_id
           WHERE s.id = e.source_id
             AND p.product_type = 'trial'::public.product_type)
       )
 WHERE e.kind = 'enrolled'::public.klaviyo_event_kind
   AND NOT e.facts ? 'session_starts_at';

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

COMMENT ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) IS 'The single definition of what Klaviyo is told about a parent: one row per named id that is a parent (role customer), and none for any other — a parent deleted, an account promoted to gedu, or one that was never a parent — which tells the sync to delete that Klaviyo profile, or never create it. `profile`: id, email, names, phone, locale, spoken_languages, currency, created_at, email_verified_at and home_location ({id, name, country_code}, null when unset; the canonical name only). `attribution`: the five utm_* values, signup_intent_kind and signup_intent_id, and registration_marketing_consent — all write-once. `gamers`: every linked gamer as {birth_year, gender, minecraft, roblox}, the last two whether a username is linked — no name and no birth month. `seats`: every seat the parent pays for that holds its place now (is_held_seat), started or still to start, so a trial booked ahead is on the profile from booking, as {id, enrollment_id, product}, product being klaviyo_product_document; an ended seat is left out. `waitlist_entries`: every place in line the parent holds as {id, product}, in line order. `subscriptions`: every subscription that has not ended with its seat as {seat_id, current_period_end}. `payments`: {first_at, last_at, lifetime_cents}, lifetime_cents an object of summed amount_cents per currency, refunded duplicates (reservation_duplicate) left out of all three. Gamer facts and the parent''s phone are in it, so it is for the service role alone.';

-- -------------------------------------- holding a seat on a product, by the caller

-- Replaces has_live_seat_on_product, whose name said live: a family whose trial
-- is booked weeks ahead holds a seat on it, and reads who staffs it from then.
CREATE FUNCTION public.holds_place_on_product(p_product_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = p_product_id
       AND (s.customer_id = (SELECT auth.uid()) OR s.participant_id = (SELECT auth.uid()))
       AND public.is_held_seat(s.ended_at)
  );
$$;

COMMENT ON FUNCTION public.holds_place_on_product(p_product_id uuid) IS 'Whether the CALLER pays for or holds a seat on this product that holds its place now (is_held_seat), started or still to start, placed in a group or not — so a family reads who staffs a trial from the moment they booked it. A club''s seat starts when it is written, so on a club this is a seat live now. Self-scoping: it answers only about auth.uid(), and an unknown product is false. SECURITY DEFINER because the policy on gedu_group_assignments calls it as the querying role. Exposed to `authenticated` because that policy must be able to call it.';

REVOKE ALL ON FUNCTION public.holds_place_on_product(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.holds_place_on_product(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.holds_place_on_product(p_product_id uuid) TO service_role;

ALTER POLICY customers_read_assignments_via_gamers ON public.gedu_group_assignments
  USING (
    ((SELECT public.get_user_role()) = 'customer'::public.user_role)
    AND (SELECT public.holds_place_on_product(gedu_group_assignments.product_id))
    AND (ended_at IS NULL)
  );

DROP FUNCTION public.has_live_seat_on_product(uuid);


-- ------------------------------------------------------ a gedu's head counts

CREATE OR REPLACE FUNCTION public.gedu_assigned_products(p_gedu_id uuid) RETURNS TABLE(group_id uuid, product jsonb, group_count integer, participant_count integer, kind text, substitution_date date, substitution_cancelled boolean, upcoming_sessions jsonb, substitution_starts_at timestamp with time zone, substitution_ends_at timestamp with time zone, last_session_date date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Four arms, discriminated by `kind`: a CURRENT ASSIGNMENT (one row per
  -- current period, `substitution_date` null), an unexpired SUBSTITUTION (one
  -- row per substituted date, `substitution_date` set), a TRAINEE seat, and an
  -- ENDED ASSIGNMENT still in its window (one row per group). They share every
  -- product fact, which is why they are one RPC — the card the dashboard draws
  -- differs in its chrome, not in the facts it needs — and every arm states the
  -- product through the same shell every substitution surface uses.
  RETURN QUERY
  SELECT
    a.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_held_seat(s.ended_at)
    ),
    'assignment'::text,
    NULL::date,
    false,
    public.group_upcoming_planned_sessions(a.group_id),
    NULL::timestamptz,
    NULL::timestamptz,
    NULL::date
  FROM public.gedu_group_assignments a
  JOIN public.products p ON p.id = a.product_id
  WHERE a.gedu_id = p_gedu_id
    AND a.ended_at IS NULL

  UNION ALL

  -- The gedu's UNEXPIRED substitutions: one row per substituted (group, date) the gedu
  -- still holds. `gedu_holds_unexpired_substitution` carries the whole of that — it is
  -- keyed to the gedu asked about, requires the holder to still be certified, and applies
  -- the window's END — so nothing here restates any of it. The status test
  -- beside it is not redundant either: it is what makes the join read as "a
  -- substituted request", and the predicate then decides whether it is still
  -- current.
  --
  -- Deliberately NOT gedu_substitutes_session, which would also require the session
  -- to be within 48 hours: this is the row the substitution card on My SOG is drawn
  -- from, and a sub has to see the afternoon they accepted from the moment it
  -- is theirs, not from the moment they can open the group. The workspace the
  -- card links to is the thing that stays shut, and it is gated on
  -- gedu_substitutes_session like every other access surface.
  SELECT
    r.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_held_seat(s.ended_at)
    ),
    'substitution'::text,
    r.session_date,
    -- Asked of the substituted date itself: the card stands for days after
    -- its date, so the flag has to hold once the date is behind today.
    public.group_session_is_cancelled(r.group_id, r.session_date),
    -- A substitution is one afternoon, not a run: its card and the picker read
    -- the substituted session's own instants below, never the group's plan.
    '[]'::jsonb,
    lower(sw.session_window),
    upper(sw.session_window),
    NULL::date
  FROM public.session_substitution_requests r
  JOIN public.product_groups g ON g.id = r.group_id
  JOIN public.products p       ON p.id = g.product_id
  -- NULL on a date the plan no longer has: the card then states the date alone.
  CROSS JOIN LATERAL public.derive_group_session_window(r.group_id, r.session_date) AS sw(session_window)
  WHERE r.substitute_id = p_gedu_id
    AND r.status     = 'substituted'::public.substitution_request_status
    AND public.gedu_holds_unexpired_substitution(p_gedu_id, r.group_id, r.session_date)

  UNION ALL

  -- The gedu's TRAINEE seats, one row per seat, shaped like an assignment
  -- row. The card links to the trainee's own workspace.
  SELECT
    t.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_held_seat(s.ended_at)
    ),
    'trainee'::text,
    NULL::date,
    false,
    public.group_upcoming_planned_sessions(t.group_id),
    NULL::timestamptz,
    NULL::timestamptz,
    NULL::date
  FROM public.gedu_group_trainees t
  JOIN public.products p ON p.id = t.product_id
  WHERE t.gedu_id = p_gedu_id

  UNION ALL

  -- The gedu's ENDED assignments still in their window: one row per group,
  -- however many ended periods (a role change) the gedu held it in, dated by
  -- the latest session still open to them. A gedu current on the group gets
  -- no row here: gedu_unexpired_ended_assignment_dates is empty for them.
  SELECT
    e.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    (
      SELECT count(*)::integer
        FROM public.seats s
       WHERE s.product_id = p.id
         AND public.is_held_seat(s.ended_at)
    ),
    'ended_assignment'::text,
    NULL::date,
    -- A cancelled date never holds the window, so the date below never is.
    false,
    -- The run is no longer theirs: no plan.
    '[]'::jsonb,
    lower(sw.session_window),
    upper(sw.session_window),
    last_open.session_date
  FROM (
    SELECT DISTINCT a.group_id, a.product_id
      FROM public.gedu_group_assignments a
     WHERE a.gedu_id = p_gedu_id
       AND a.ended_at IS NOT NULL
  ) e
  JOIN public.products p ON p.id = e.product_id
  CROSS JOIN LATERAL (
    SELECT max(d.session_date) AS session_date
      FROM public.gedu_unexpired_ended_assignment_dates(p_gedu_id, e.group_id) d
  ) last_open
  CROSS JOIN LATERAL public.derive_group_session_window(e.group_id, last_open.session_date) AS sw(session_window)
  WHERE last_open.session_date IS NOT NULL;
END;
$$;

COMMENT ON FUNCTION public.gedu_assigned_products(p_gedu_id uuid) IS 'Every product the given gedu has a seat on, one row per seat, with the product as session_product_document describes it — the one shell every substitution surface shares, slots included — how many groups it has and how many seats hold their place on it now (participant_count, is_held_seat, started or still to start, so a trial session booked ahead counts from booking, placed in a group or not — a seat may be held by an adult as well as by a child). FOUR KINDS OF SEAT, discriminated by `kind`: an `assignment` row per CURRENT gedu_group_assignments period, with `substitution_date` null; a `substitution` row per UNEXPIRED substitution date, with `substitution_date` set — a `substituted` request whose holder is still certified and whose window has not closed, which is the whole of what gedu_holds_unexpired_substitution decides; a `trainee` row per gedu_group_trainees seat, shaped like an assignment row (substitution_date null, substitution_cancelled false); and an `ended_assignment` row per group the gedu was taken off and still holds through gedu_unexpired_ended_assignment_dates — some session they were expected at in an ended period whose substitute window is still open, while they are still certified — with `last_session_date` the latest such date, never for a group the gedu is current on. gedu_holds_unexpired_substitution rather than gedu_substitutes_session, and the difference is the point: this read draws the substitution CARD on My SOG, which stands from approval, where the workspace the card links to opens 48 hours before the substituted session. A substitution row therefore reaches a sub who cannot yet open the group, and carries nothing that would not be theirs to read then: the product shell, a date, two head counts; `substitution_cancelled` — whether the substituted date itself is cancelled (group_session_is_cancelled), asked of the date because the substitution card stands for days after it, and false on the other kinds; and `substitution_starts_at`/`substitution_ends_at` — the instants of the session the row is dated by (the substituted date, or an ended assignment''s `last_session_date`), derive_group_session_window''s bounds, NULL where the plan has no session on the date and NULL on the other kinds. `upcoming_sessions` is the standing seat''s group''s plan (group_upcoming_planned_sessions: {session_date, starts_at, ends_at, cancelled} from the day before the product-local today to the group''s plan horizon), which the card names its next session from and the absence picker lists; the empty array on a substitution or an ended row, neither of which is a run. `last_session_date` is NULL on every kind but `ended_assignment`. One RPC rather than four because the kinds share every product fact and the dashboard card differs in its chrome rather than in the facts it needs.';

-- --------------------------------------------- the family's planned sessions

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat holding its place (is_held_seat) — as the buyer or as the one in the seat — started or still to start, placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the seat''s group has cancelled that date and false on an unplaced seat. So a trial booked weeks ahead has its card''s plan from booking. An enrollment holds at most one seat that holds its place, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled. Only the sessions the seat''s period overlaps: none that ended before the seat started and none starting after a seat with a known end ends, so a trial seat''s plan is its one booked session. The span runs from the day before the earlier of the product-local today and the product-local date of the placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s current_period_end falls on and to the date a seat with a known end ends. That span holds the three things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; and the prep window, the second session starting at or after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a club seat''s moment is never after now, while a trial seat''s plan is its one session whatever its moment. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';

-- ---------------------------------------- which seat predicate a reader asks

COMMENT ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) IS 'Whether a seat whose period ends at p_ended_at holds its place on the product: it has not ended by the clock at the moment of asking (clock_timestamp()) — it is open, or ends at an instant still to come — whether it has started or is still to start. The question capacity and the seat writers'' gates ask: the seat cap and the seat counts read for families (count_held_seats), whether a participant already holds a seat, and the exclusion between a seat and a waitlist entry. A writer asks under the product lock, and its now() is its transaction''s start, which predates the lock, so neither side of the question can be asked of now(). The start is not asked at all: a seat another writer started while this one queued began after this one''s now(), is not yet live to it (is_live_seat), and yet holds its place. The end is asked of the clock: writers stamp an end with their own now(), so a seat another writer ended while this one queued can carry an end later than this one''s now(), and read against now() it would still hold its place — a paid booking confirmed as a duplicate, a rejoin refused, a place counted twice. The clock when asked is past every end a committed writer stamped and every end this transaction stamped itself, so none of those seats holds its place. Readers ask it too when they mean holding a seat, started or still to start — a group''s roster, access to who staffs the product, a gedu''s head count, the parent''s Klaviyo profile — so a trial booked ahead counts from booking; a reader meaning a seat under way this instant asks is_live_seat. VOLATILE because it reads the clock.';

COMMENT ON FUNCTION public.is_live_seat(p_started_at timestamp with time zone, p_ended_at timestamp with time zone) IS 'Whether a seat with this period is live now: started at or before now() and not yet ended at now(). The question a reader asks when it means a seat under way this instant — who may join a game server now, the places a partner sees — rather than restating it, and never ended_at IS NULL alone, since a period may start or end at an instant still in the future. now() is the transaction''s start, so a writer holding the product lock does not ask it: seats other writers started or ended while it queued are dated after its now(), so one started there is not yet live to it and one ended there still is. Capacity and the writers'' gates ask is_held_seat, whether a seat holds its place, which reads the clock for the end and does not ask about the start.';
