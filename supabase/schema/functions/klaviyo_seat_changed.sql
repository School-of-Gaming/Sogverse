--
-- Name: klaviyo_seat_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_seat_changed() RETURNS trigger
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
  -- visit that made the seat's booking, read on every seat written. A dated
  -- seat is booked for one session, whose start a reminder before the session
  -- is built on; every other seat has none. Both events name the seat as
  -- seat_id, the id of its SV Seat record.
  IF TG_OP = 'INSERT' THEN
    -- No row for a seat with no booking, which leaves every answer null.
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.created_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'seat_id',          NEW.id,
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE WHEN NEW.start_cause = 'booked'::public.seat_start_cause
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
             'seat_id', NEW.id,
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


--
-- Name: FUNCTION klaviyo_seat_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>` and each with the seat''s id as seat_id. enrolled when a seat is written, on a product of any billing mode, at its created_at — the instant the family booked or the admin acted, which is the seat''s start on every product but a trial, whose seat is written at booking with its session still ahead — with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes), and session_starts_at, the start of the session a dated seat was booked for (planned_session_period on seats.session_date), and null on every other seat. cancelled when a seat ends with a cause other than the one it had, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. A trial seat, written with its session''s end (session_over), files no cancelled event: its session running its course is nobody leaving; an admin removing the gamer during it brings the end forward as admin_removed, which does. A deleted seat files only its parent: a trial seat deleted before its session has its cancelled event filed by end_seat, and an erased one is leaving Klaviyo altogether. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_seat_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_seat_changed() FROM PUBLIC;


