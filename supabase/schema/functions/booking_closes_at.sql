--
-- Name: booking_closes_at(public.products); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.booking_closes_at(public.products) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  SELECT CASE
           -- An open-ended product never closes: a decision, not a NULL bound
           -- happening to plan nothing.
           WHEN ($1).end_date IS NULL THEN NULL
           -- A product booked a date at a time closes when booking its last
           -- date does: each date closes before the next one's day begins.
           WHEN public.sells_seats_by_session(($1).product_type) THEN
             public.dated_booking_closes_at(
               ($1).id,
               (SELECT max(planned.session_date)
                  FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned)
             )
           -- When its last planned session ends, so one under way can still be
           -- booked.
           ELSE (SELECT max(planned.ends_at)
                   FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned)
         END;
$_$;


--
-- Name: FUNCTION booking_closes_at(public.products); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.booking_closes_at(public.products) IS 'The instant this product stops taking bookings, as a computed field: the shop selects booking_closes_at beside the product''s columns, and create_booking and join_waitlist refuse a family''s signup once it has passed. A product is bookable while this is NULL or now() is before it. A product with an end date closes when its last planned session ends (the latest ends_at of planned_session_dates over its term, holidays left out), so one can be booked while its last session is under way, and one whose last session is over is closed though effective_status says running until its end date is over in its own zone. A product selling seats by session closes when booking its last planned date does (dated_booking_closes_at): that session''s end, or the end of its product-local day when the session runs past midnight. A product with an end date always plans a session, which ensure_product_plans_a_session holds at every write, so this is NULL only for an open-ended product — a club, or a trial, with no end date — which never closes as a whole; a trial''s dates still close one by one. Derived on every read, never stored, so a changed slot, term or holiday break moves it at once. SECURITY INVOKER over products, schedule_slots and product_holiday_breaks through planned_session_dates and dated_booking_closes_at, which every caller, anon included, reads alike, and otherwise decides from the row it is handed — so it answers every caller identically.';


--
-- Name: FUNCTION booking_closes_at(public.products); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.booking_closes_at(public.products) FROM PUBLIC;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO anon;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO authenticated;
GRANT ALL ON FUNCTION public.booking_closes_at(public.products) TO service_role;


