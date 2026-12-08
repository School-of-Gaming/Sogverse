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

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    -- A waitlist join is the booking on this path, so its entry carries the
    -- answer exactly as a seat taken at once does. An entry a demotion filed
    -- carries the booking of the seat that ended, which that seat names, and
    -- records null. The UTM tag is the visit that made the booking, read on
    -- every filing, as enrolled reads it.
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
                              WHEN NOT EXISTS (
                                     SELECT 1 FROM public.seats s
                                      WHERE s.booking_id = NEW.booking_id
                                   )
                              THEN v_booking.school_of_gaming_marketing_opt_in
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


--
-- Name: FUNCTION klaviyo_waitlist_entry_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_waitlist_entry_changed() IS 'Trigger on waitlist_entries, after an insert, a delete, or an update of seat_offer_sent_at that changes it: files the entry''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<entry id>`. waitlisted when an entry is inserted, at its waitlisted_at, with the booking''s UTM tag and — when the booking is the waitlist join itself rather than the booking of a seat a demotion ended — its School of Gaming marketing answer. seat_offered when a seat offer is first stamped on the entry. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_waitlist_entry_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_waitlist_entry_changed() FROM PUBLIC;


