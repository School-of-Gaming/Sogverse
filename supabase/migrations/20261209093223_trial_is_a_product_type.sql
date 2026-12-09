-- A trial: a free product a gamer tries once. Admin-side it is run like a
-- consumer club — weekly slots, open-ended, groups, gedus, holiday calendars —
-- and family-side a gamer books one chosen upcoming session of it.
--
-- A trial seat is that one session, so it is written with its end already set,
-- and the end needs a cause of its own: nobody ended it, its session did.
--
-- On its own because Postgres cannot use an enum value inside the transaction
-- that adds it; the rules that use them follow.

ALTER TYPE public.product_type ADD VALUE 'trial';

ALTER TYPE public.seat_end_cause ADD VALUE 'session_over';

COMMENT ON TYPE public.seat_end_cause IS 'Why a seat ended. subscription_cancelled: its Stripe subscription was deleted, whether the family cancelled in the portal or Stripe gave up on the payments. admin_removed: an admin took the seat away. parent_left: the parent cancelled it from My SOG, on a seat with no live subscription to cancel. demoted_to_waitlist: an admin moved it back onto the waitlist, which files a waitlist entry in its place. club_switched: an admin switched the participant to another club, which starts a seat there. moved: an admin moved an unsubscribed participant to another product, which starts a seat there. session_over: a trial seat, which is one session and is written with that session''s end as its own.';
