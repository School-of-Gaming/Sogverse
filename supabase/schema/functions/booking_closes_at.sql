--
-- Name: booking_closes_at(public.products); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_closes_at(public.products) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  SELECT CASE
           -- An open-ended club never closes: a decision, not a NULL bound
           -- happening to plan nothing.
           WHEN ($1).end_date IS NULL THEN NULL
           ELSE COALESCE(
             -- When its last planned session ends, so one under way can still
             -- be booked.
             (SELECT max(planned.ends_at)
                FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned),
             -- A term that plans no session closes when its end date is over
             -- in its own zone. Nothing refuses one: slots on weekdays the
             -- term never reaches, such as an event whose one slot is not on
             -- its date's weekday, or a club whose holiday breaks cover every
             -- date it would meet.
             ((($1).end_date + 1)::timestamp AT TIME ZONE ($1).timezone)
           )
         END;
$_$;


--
-- Name: FUNCTION booking_closes_at(public.products); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.booking_closes_at(public.products) IS 'The instant this product stops taking bookings, as a computed field: the shop selects booking_closes_at beside the product''s columns, and create_booking and join_waitlist refuse a family''s signup once it has passed. A product is bookable while this is NULL or now() is before it. Every type alike closes when its last planned session ends (the latest ends_at of planned_session_dates over its term, holidays left out), so one can be booked while its last session is under way, and one whose last session is over is closed though effective_status says running until its end date is over in its own zone. An open-ended club never closes (NULL). A term with no planned session at all, which slots on weekdays it never reaches or holiday breaks covering every date it would meet leave it with, closes at local midnight after its end_date in products.timezone: nothing refuses such a schedule. Derived on every read, never stored, so a changed slot or term moves it at once. SECURITY INVOKER over products, schedule_slots and product_holiday_breaks through planned_session_dates, which every caller, anon included, reads alike, and otherwise decides from the row it is handed — so it answers every caller identically.';


--
-- Name: FUNCTION booking_closes_at(public.products); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.booking_closes_at(public.products) FROM PUBLIC;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO anon;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO authenticated;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO service_role;


