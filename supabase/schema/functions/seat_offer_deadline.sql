--
-- Name: seat_offer_deadline(public.waitlist_entries); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.seat_offer_deadline(public.waitlist_entries) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $_$
  -- LEAST skips a NULL argument, so an open-ended club, whose booking never
  -- closes, keeps the plain five days. A date's entry is offered that date,
  -- so its offer lapses when the date's session ends — the plan's first
  -- session on it, as planned_session_period reads it; a date the plan no
  -- longer holds has nothing to offer, and its offer lapses the moment it was
  -- sent.
  SELECT LEAST(
           ($1).seat_offer_sent_at + interval '5 days',
           CASE
             WHEN ($1).session_date IS NULL THEN
               (SELECT public.booking_closes_at(p)
                  FROM public.products p
                 WHERE p.id = ($1).product_id)
             ELSE
               COALESCE(
                 (SELECT pl.ends_at
                    FROM public.planned_session_dates(
                           ($1).product_id, ($1).session_date, ($1).session_date
                         ) pl
                   ORDER BY pl.starts_at
                   LIMIT 1),
                 ($1).seat_offer_sent_at
               )
           END
         )
   WHERE ($1).seat_offer_sent_at IS NOT NULL;
$_$;


--
-- Name: FUNCTION seat_offer_deadline(public.waitlist_entries); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) IS 'The instant this entry''s seat offer lapses, and the only definition of it: an offer is live while seat_offer_deadline(entry) > now(), and every reader of an offer''s standing — the send, the answer, the expiry claim, the admin dashboard, the groups panel, the sessions board and the family''s own My SOG read — asks this function. NULL when no offer was sent. Otherwise five days after seat_offer_sent_at, cut short to the moment booking what it offers closes. On an entry with no date that is the product''s booking_closes_at: a product with an end date, whatever its type, can be booked until its last planned session ends, while it is running included, and an offer is never stricter than the shop nor outlasts it; an offer on a product whose last session is already over therefore lapses the moment it is sent, and an open-ended club never closes, so its offers keep the five days. On a date''s entry, on a product selling seats by session, it is the end of that date''s session, when booking the date closes — or the moment the offer was sent, when the plan no longer holds the date. Group cancellations are not consulted: the plan alone decides. A computed field on waitlist_entries, SECURITY INVOKER: it decides from the row the caller''s own RLS handed it and from catalogue facts (products, schedule_slots, holiday breaks) every caller, anon included, reads alike, so it says nothing about an entry the caller could not already see.';


--
-- Name: FUNCTION seat_offer_deadline(public.waitlist_entries); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) TO authenticated;
GRANT ALL ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) TO service_role;


