--
-- Name: booking_closes_at(public.products); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_closes_at(public.products) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  SELECT COALESCE(
           -- A camp or an event closes when its last planned session ends,
           -- so one under way can still be booked.
           CASE WHEN ($1).product_type IN ('camp'::public.product_type, 'event'::public.product_type) THEN
             (SELECT max(planned.ends_at)
                FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned)
           END,
           -- Every other type closes when its end date is over in its own
           -- zone, and never when it has none. So does a camp or an event
           -- with no planned session: nothing refuses slots on weekdays its
           -- term never reaches, such as an event whose one slot is not on
           -- its date's weekday.
           ((($1).end_date + 1)::timestamp AT TIME ZONE ($1).timezone)
         );
$_$;


--
-- Name: FUNCTION booking_closes_at(public.products); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.booking_closes_at(public.products) IS 'The instant this product stops taking bookings, as a computed field: the shop selects booking_closes_at beside the product''s columns, and create_booking and join_waitlist refuse a family''s signup once it has passed. A product is bookable while this is NULL or now() is before it. A camp or an event closes when its last planned session ends (the latest ends_at of planned_session_dates over its term), so one can be booked while its last session is under way. A club, consumer or municipality, closes at local midnight after its end_date in products.timezone, the moment effective_status turns completed, and an open-ended club never closes (NULL). A camp or an event with no planned session at all, which slots on weekdays its term never reaches leave it with, falls back to the club rule: nothing refuses such a schedule. Derived on every read, never stored, so a changed slot or term moves it at once. SECURITY INVOKER over products, schedule_slots and product_holiday_breaks through planned_session_dates, which every caller, anon included, reads alike, and otherwise decides from the row it is handed — so it answers every caller identically.';


--
-- Name: FUNCTION booking_closes_at(public.products); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.booking_closes_at(public.products) FROM PUBLIC;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO anon;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO authenticated;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO service_role;


