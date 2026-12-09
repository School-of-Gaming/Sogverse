-- A seat says whether it is live and whether it holds its place, on the
-- database's clock, as two computed fields a reader selects or filters on
-- beside the seat's own columns. The rule stays in is_live_seat and
-- is_held_seat; these hand it to the Data API, so no reader compares a seat's
-- instants against a clock of its own.
--
-- The fields run as their caller, so the caller needs the two predicates as
-- well. Both are pure functions of the instants they are handed and now(),
-- reading no table, so granting them exposes nothing.

GRANT EXECUTE ON FUNCTION public.is_live_seat(timestamp with time zone, timestamp with time zone) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_held_seat(timestamp with time zone) TO authenticated;

CREATE FUNCTION public.is_live(public.seats) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT public.is_live_seat(($1).started_at, ($1).ended_at);
$$;

COMMENT ON FUNCTION public.is_live(public.seats) IS 'Whether this seat is live now (is_live_seat), as a computed field: a reader selects or filters on is_live beside the seat''s columns, so the answer comes from the database''s clock, which stamped the seat, and never from the reader''s, which runs apart from it. It runs as its caller and decides from the row it is handed, reading no table, so it says nothing about a seat the caller''s own read could not already see.';

REVOKE ALL ON FUNCTION public.is_live(public.seats) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_live(public.seats) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_live(public.seats) TO service_role;

CREATE FUNCTION public.is_held(public.seats) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT public.is_held_seat(($1).ended_at);
$$;

COMMENT ON FUNCTION public.is_held(public.seats) IS 'Whether this seat holds its place now (is_held_seat): not ended, started or still to start. A computed field, read beside the seat''s columns as is_live is, and for the same reason: a seat ended a moment ago by the database must not read as held on a reader''s clock running behind it. It runs as its caller and decides from the row it is handed, reading no table, so it says nothing about a seat the caller''s own read could not already see.';

REVOKE ALL ON FUNCTION public.is_held(public.seats) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_held(public.seats) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_held(public.seats) TO service_role;

COMMENT ON COLUMN public.payments.product_id IS 'The product this payment paid for: the product of the seat it paid for, which a seat never leaves — a club switch ends the seat and starts another on the target product. Set on every checkout (single_payment, subscription_invoice, reservation_duplicate) and every renewal. NULL only on a row written before this column whose product could not be recovered — a renewal whose seat had been deleted, or a bundle row carrying no product. ON DELETE RESTRICT: a product money was taken for is not deleted.';

COMMENT ON COLUMN public.seats.booking_id IS 'The booking this seat came from, where the UTM tag and the School of Gaming answer live and which says whether money was involved. A seat started as booked names its booking when it is written, and is the one seat that booking confirms (uq_seats_booked_booking). A promotion or an accepted seat offer carries the waitlist entry''s booking, and a seat started by a switch or a move carries the booking of the seat it replaced, so its booking''s product can differ from the seat''s and one booking can be named by several seats. NULL for a seat an admin or a partner created, and on any seat once an erasure has deleted its booking (ON DELETE SET NULL), which it does before it deletes the seats; so no check requires the booking even on a seat started as booked.';
