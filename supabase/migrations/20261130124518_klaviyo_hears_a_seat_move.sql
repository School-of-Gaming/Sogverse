-- Klaviyo hears of a seat moving to another product.
--
-- An admin's move repoints a held seat at another product in place: the row
-- keeps its id and stays active, so the trigger, which filed events only for a
-- status the seat arrives at, filed nothing, and `SV Enrolled` went on naming
-- the first product booked. A move now files the pair a parent would see had
-- they left one product and joined the other: `cancelled` on the product the
-- seat left, with reason `moved`, and `enrolled` on the product it joined,
-- both at the one moment of the move. The seat is not ended and re-created,
-- which would break its links to the subscription, the payments and the
-- booking (owner ruling, 2026-11-30).
--
-- `moved` is a reason the event carries, not a way a seat ends, so it is not a
-- participation_end_reason.
--
-- A seat can move back and forth, so a move's two events are keyed by the
-- products and the moment rather than by the seat alone, which would let the
-- second move onto a product collapse into the first. The moment is
-- clock_timestamp(), so two moves of one seat in one transaction still differ.

CREATE OR REPLACE FUNCTION public.klaviyo_participation_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_old_status public.participation_status;
  v_booking    public.bookings;
  v_moved_at   timestamptz;
  v_move_key   text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_klaviyo_profiles(ARRAY[OLD.customer_id]);
    RETURN NULL;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY[NEW.customer_id]);

  IF TG_OP = 'UPDATE' THEN
    v_old_status := OLD.status;
  END IF;

  -- No row for a seat an admin or a partner created, which leaves every answer
  -- null in the events below.
  SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;

  -- Each event is a status the participation ARRIVES at, so a write that
  -- leaves the status where it was is not one. A seat is held once it is
  -- active, whatever the product charges. The marketing answer was given with
  -- the booking, so only the seat's own insert carries it: a seat promoted
  -- off the waitlist, or demoted and promoted again, records null, or the
  -- drain would subscribe a parent who may have unsubscribed since.
  IF NEW.status = 'active'::public.participation_status
     AND v_old_status IS DISTINCT FROM NEW.status THEN
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      CASE WHEN TG_OP = 'INSERT' THEN NEW.signed_up_at ELSE now() END,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE WHEN TG_OP = 'INSERT'
                                      THEN v_booking.school_of_gaming_marketing_opt_in
                                 END
           )
    );
  END IF;

  -- A held seat moved to another product: it left one and joined the other,
  -- at one moment, and it did not end. Both events are keyed by the product
  -- and the moment, so a seat moved back and forth files a pair per move. The
  -- move never carries the booking's marketing answer, as no re-activation
  -- does; it keeps the booking's UTM tag, as every enrolled event does.
  IF v_old_status = 'active'::public.participation_status
     AND NEW.status = 'active'::public.participation_status
     AND OLD.product_id IS DISTINCT FROM NEW.product_id THEN
    v_moved_at := clock_timestamp();
    v_move_key := to_char(v_moved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');

    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, OLD.product_id,
      v_moved_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object('reason', 'moved'),
      'cancelled:' || NEW.id::text || ':' || OLD.product_id::text || ':' || v_move_key
    );

    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      v_moved_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', NULL
           ),
      'enrolled:' || NEW.id::text || ':' || NEW.product_id::text || ':' || v_move_key
    );
  END IF;

  IF NEW.status = 'waitlisted'::public.participation_status
     AND v_old_status IS DISTINCT FROM NEW.status THEN
    -- A waitlist join is the booking on this path, so its insert carries the
    -- answer exactly as a seat taken at once does; a seat demoted back onto
    -- the waitlist later records null. The UTM tag is the visit that made the
    -- booking, read on every filing, as enrolled reads it.
    PERFORM public.enqueue_klaviyo_event(
      'waitlisted'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      COALESCE(NEW.waitlisted_at, now()),
      jsonb_build_object(
        'utm_source',       v_booking.utm_source,
        'utm_medium',       v_booking.utm_medium,
        'utm_campaign',     v_booking.utm_campaign,
        'utm_content',      v_booking.utm_content,
        'utm_term',         v_booking.utm_term,
        'marketing_opt_in', CASE WHEN TG_OP = 'INSERT'
                                 THEN v_booking.school_of_gaming_marketing_opt_in
                            END
      )
    );
  END IF;

  -- The seat's own end, whatever ended it: end_participation writes the
  -- status, ended_at and end_reason in one update. The booking's tag and
  -- answer belong to the moment of booking, so they are not repeated here.
  IF NEW.status = 'ended'::public.participation_status
     AND v_old_status IS DISTINCT FROM NEW.status THEN
    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.ended_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object('reason', NEW.end_reason)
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

COMMENT ON FUNCTION public.klaviyo_participation_changed() IS 'Trigger on participations, after an insert, a delete, or an update of status, product_id or seat_offer_sent_at that changes it: files the participation''s parent in the Klaviyo profile outbox, and files the events it shows — enrolled when it arrives at active (by insert or from the waitlist) on a product of any billing mode, with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on the insert that books the seat only — its School of Gaming marketing answer (null on a later activation, so a re-activated seat never re-subscribes); waitlisted when it arrives at waitlisted, with the booking''s UTM tag and — on the insert that joins the waitlist only — the same answer (null when a seat is demoted onto it); cancelled when it arrives at ended, on a product of any billing mode, with klaviyo_seat_holder_facts and its end_reason as reason, at its ended_at; seat_offered when a seat offer is first stamped on it. A held seat moved to another product (active before and after, product_id changed) files a pair at the clock_timestamp() of the move: cancelled on the product it left, with klaviyo_seat_holder_facts and reason moved, and enrolled on the product it joined, with klaviyo_seat_holder_facts, the booking''s UTM tag and a null marketing answer — each under the unique id `<kind>:<seat id>:<product id>:<moment>`, the moment in UTC to the microsecond, so every move files its own pair. A seat with no booking files every booking answer null. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_participation_changed() FROM PUBLIC;

COMMENT ON TYPE public.klaviyo_event_kind IS 'What happened to a parent, as a Klaviyo event: account_created (they accepted the terms for the first time, which only a parent''s registration does), enrolled (a participation on a product of any billing mode became active, or a held one moved onto the product), waitlisted (a participation joined a waitlist), seat_offered (a waitlisted participation was offered a seat), cancelled (a participation on a product of any billing mode ended, or a held one moved off the product) and session (an attendance mark was written, or its status changed). The sync sends each with the unique id stored on its outbox row, so a retry, or the same transition happening twice, is never counted twice.';

COMMENT ON COLUMN public.klaviyo_event_outbox.occurred_at IS 'When it happened, taken from the source row: the profile''s creation, the participation''s activation, waitlisting, seat offer or ended_at, the attendance mark''s recorded_at — and, for the pair a seat''s move to another product files, the moment of the move.';

COMMENT ON COLUMN public.klaviyo_event_outbox.facts IS 'The facts of the moment, as they stood when the event was filed. enrolled: seat_holder (parent or gamer), gamer_birth_year and gamer_gender (null on a parent''s own seat), the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the seat''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the booking itself, null on every later activation and on a move). session: attended, session_date, session_starts_at, and the same seat_holder, gamer_birth_year and gamer_gender. cancelled: the same seat_holder, gamer_birth_year and gamer_gender, and reason (the seat''s end_reason, or moved when a held seat moved to another product and the event names the product it left). waitlisted: the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the row''s booking, and marketing_opt_in (its school_of_gaming_marketing_opt_in on the waitlist join itself, null when a seat is demoted onto the waitlist). Empty for account_created and seat_offered.';

COMMENT ON COLUMN public.klaviyo_event_outbox.unique_id IS 'Klaviyo''s unique id for the event, which it deduplicates on: `<kind>:<source id>` for every kind but two. A session''s is `session:<session id>:<participant id>:<status>`, so that a mark corrected to another status is a second event. The cancelled and enrolled pair a seat''s move to another product files is `<kind>:<seat id>:<product id>:<moment>`, the product the event names and the moment of the move in UTC to the microsecond, so that a seat moved back and forth files a pair per move.';
