--
-- Name: seat_offer_deadline(public.waitlist_entries); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_offer_deadline(public.waitlist_entries) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  -- LEAST skips a NULL argument, so a club, and a dated product with no
  -- planned session at all, keep the plain five days.
  SELECT LEAST(
           ($1).seat_offer_sent_at + interval '5 days',
           (SELECT max(planned.ends_at)
              FROM public.products p
             CROSS JOIN LATERAL public.planned_session_dates(
                     p.id, p.start_date, p.end_date
                   ) AS planned
             WHERE p.id = ($1).product_id
               AND p.product_type IN ('camp', 'event'))
         )
   WHERE ($1).seat_offer_sent_at IS NOT NULL;
$_$;


--
-- Name: FUNCTION seat_offer_deadline(public.waitlist_entries); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) IS 'The instant this entry''s seat offer lapses, and the only definition of it: an offer is live while seat_offer_deadline(entry) > now(), and every reader of an offer''s standing — the send, the answer, the expiry claim, the admin dashboard, the groups panel and the family''s own My SOG read — asks this function. NULL when no offer was sent. Otherwise five days after seat_offer_sent_at, cut short on a camp or an event to the moment booking closes: the end of its last planned session (planned_session_dates over the product''s term, holidays excluded). A camp or an event can be booked until its last planned session ends, while it is running included, and an offer is never stricter than the shop. An offer on a camp or an event that is already over therefore lapses the moment it is sent, since its last session ended before the stamp. A dated product with no planned session at all has no such instant, and its offer keeps the five days. Clubs (consumer and municipality) keep the five days too: they run on, and a place on an ongoing club is still worth taking. Group cancellations are not consulted: the plan alone decides. The booking gates derive the same booking-close instant on another branch; when both have landed, the two become one function. A computed field on waitlist_entries, SECURITY INVOKER: it decides from the row the caller''s own RLS handed it and from catalogue facts (products, schedule_slots, holiday breaks) every caller, anon included, reads alike, so it says nothing about an entry the caller could not already see.';


--
-- Name: FUNCTION seat_offer_deadline(public.waitlist_entries); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) TO authenticated;
GRANT ALL ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) TO service_role;


