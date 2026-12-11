--
-- Name: klaviyo_waitlist_entry_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_waitlist_entry_changed() RETURNS trigger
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

  -- A place in line holds no seat, so seat_id is null on both events: the
  -- seat that may follow sends its own enrolled.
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
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'seat_id',          NULL,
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
      NEW.seat_offer_sent_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object('seat_id', NULL)
    );
  END IF;

  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION klaviyo_waitlist_entry_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_waitlist_entry_changed() IS 'Trigger on waitlist_entries, after an insert, a delete, or an update of seat_offer_sent_at that changes it: files the entry''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<entry id>` and each with klaviyo_seat_holder_facts of the participant in line and seat_id null, since a place in line holds no seat. waitlisted when an entry is inserted, at its waitlisted_at, with the booking''s UTM tag, its School of Gaming marketing answer when the booking is the waitlist join itself — settled at the entry''s own waitlisted_at, as join_waitlist stamps both — rather than the booking of a seat a demotion ended or deleted, and on an entry waiting for a date (session_date) that date''s session''s start (planned_session_period), as a dated seat''s enrolled carries it; null on every other entry. seat_offered when a seat offer is first stamped on the entry. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_waitlist_entry_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_waitlist_entry_changed() FROM PUBLIC;


