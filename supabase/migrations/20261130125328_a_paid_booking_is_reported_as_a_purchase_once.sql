-- A paid booking is reported to the advertising platforms as a purchase, once.
--
-- A paid seat is settled by the Stripe webhook, whose request carries nothing
-- a report needs: no consent cookie, no IP, no user agent, no vendor cookie.
-- The parent's own landing on the confirmation page does, so the purchase is
-- reported from there (`POST /api/purchase-events`). That page can be reloaded
-- and revisited, so the booking carries a claim the route takes atomically
-- before reporting: the first request that sets it reports, every later one
-- finds it set and reports nothing.
--
-- No grant changes: the table-level grants already cover a new column, so the
-- parent who booked may read it and only the service role writes it.

ALTER TABLE public.bookings
  ADD COLUMN ad_purchase_reported_at timestamp with time zone;

COMMENT ON COLUMN public.bookings.ad_purchase_reported_at IS 'When the purchase in this booking was claimed for reporting to the advertising platforms, or NULL while it has not been. Set once, by the purchase-events route on the service role, with an UPDATE that matches only a NULL value, so of any number of requests for one booking exactly one reports. Set to settled_at for every booking that had left pending before reporting existed, so no earlier purchase can be reported as new. A booking with no Checkout Session is never claimed: the route reads the booking by its session.';

-- Every booking that has left pending has a settled_at: confirm_booking and
-- join_waitlist stamp it with the status, and the bookings backfilled from
-- seats were stamped with the seat's creation.
UPDATE public.bookings
   SET ad_purchase_reported_at = settled_at
 WHERE status <> 'pending';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.bookings
     WHERE status <> 'pending'
       AND ad_purchase_reported_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a booking that has left pending is still unclaimed';
  END IF;
END
$$;
