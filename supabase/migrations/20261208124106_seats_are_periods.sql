-- Seats are periods: participations is replaced by enrollments, seats,
-- seat_placements and waitlist_entries.
--
-- A participant's place on a product is an ENROLLMENT, one per (participant,
-- product) ever. Holding a seat is a SEAT, a period [started_at, ended_at)
-- within the enrollment, and a rejoin adds a seat to the same enrollment. Being
-- in a group is a PLACEMENT, a period within the seat, so a move between groups
-- ends one placement and starts the next and a session's register can be read
-- for any session, past ones included. A place in line is a WAITLIST ENTRY,
-- which holds no seat. Every start and end names its cause, and the actor
-- where there was one.
--
-- WHAT THIS CHANGES
--
--  1. The cause enums.
--  2. product_groups gains UNIQUE (id, product_id), the target of the
--     placements' composite foreign key.
--  3. The helpers: is_live_seat over a period, group_placements_during and
--     group_session_ends_at.
--  4. The four tables, with their keys, checks, indexes, policies and grants.
--  5. Their validating triggers: periods, placements within their seat, the
--     waitlist and a seat excluding each other, a seat ending only after its
--     placements, and the delete guard.
--  6. gedu_group_assignments gains its causes, backfilled.
--  7. The existing participations are copied in: seat and entry ids are the
--     participation ids. A demoted participation that money or feedback
--     still names also gets its seat back, ended at the demotion, under a
--     new id.
--  8. family_subscriptions, payments and leaving_feedback follow the seat.
--  9. product_seat_counts and the Klaviyo outbox are fed from the new tables.
-- 10. participations goes, with the trigger functions and the type only it
--     used. participation_end_reason stays: end_participation still takes it as
--     an argument type.
--
-- The functions that read or write participations are rewritten separately;
-- until then their bodies name a table that no longer exists.

-- ---------------------------------------------------------------------------
-- 1. The cause enums
-- ---------------------------------------------------------------------------

CREATE TYPE public.seat_start_cause AS ENUM (
  'booked',
  'admin_enrolled',
  'promoted_from_waitlist',
  'seat_offer_accepted',
  'club_switched',
  'moved',
  'adopted',
  'unknown'
);

COMMENT ON TYPE public.seat_start_cause IS 'Why a seat started, one value per writer. booked: confirm_booking turned a booking into the seat (a free or external booking through create_booking, a paid one through the Stripe webhook). admin_enrolled: admin_enroll_participant. promoted_from_waitlist: promote_from_waitlist. seat_offer_accepted: the family accepted a seat offer (respond_seat_offer). club_switched: admin_move_participation started it on the club switched to. moved: admin_move_unsubscribed_participation started it on the product moved to. adopted: a Stripe subscription created outside Sogverse was adopted onto it by hand. unknown: a seat copied in from before seats were periods whose start cannot be told.';

CREATE TYPE public.seat_end_cause AS ENUM (
  'subscription_cancelled',
  'admin_removed',
  'parent_left',
  'demoted_to_waitlist',
  'club_switched',
  'moved'
);

COMMENT ON TYPE public.seat_end_cause IS 'Why a seat ended. subscription_cancelled: its Stripe subscription was deleted, whether the family cancelled in the portal or Stripe gave up on the payments. admin_removed: an admin took the seat away. parent_left: the parent cancelled it from My SOG, on a seat with no live subscription to cancel. demoted_to_waitlist: an admin moved it back onto the waitlist, which files a waitlist entry in its place. club_switched: an admin switched the participant to another club, which starts a seat there. moved: an admin moved an unsubscribed participant to another product, which starts a seat there.';

CREATE TYPE public.placement_start_cause AS ENUM (
  'with_seat',
  'regrouped',
  'unknown'
);

COMMENT ON TYPE public.placement_start_cause IS 'Why a placement started. with_seat: the seat was placed in the same step that started it, and the seat''s start cause names the writer. regrouped: an admin placed the seat in a group, or moved it from one group to another (apply_group_changes). unknown: a placement copied in from before seats were periods.';

CREATE TYPE public.placement_end_cause AS ENUM (
  'regrouped',
  'seat_ended'
);

COMMENT ON TYPE public.placement_end_cause IS 'Why a placement ended. regrouped: an admin moved the seat to another group or out of every group (apply_group_changes). seat_ended: its seat ended, at the same instant.';

CREATE TYPE public.assignment_start_cause AS ENUM (
  'assigned',
  'role_changed'
);

COMMENT ON TYPE public.assignment_start_cause IS 'Why a gedu assignment period started. assigned: an admin put the gedu on the group. role_changed: the gedu''s role on the group changed, which ends one period and starts this one at the same instant.';

CREATE TYPE public.assignment_end_cause AS ENUM (
  'unassigned',
  'role_changed'
);

COMMENT ON TYPE public.assignment_end_cause IS 'Why a gedu assignment period ended. unassigned: an admin took the gedu off the group. role_changed: the gedu''s role on the group changed, and the next period starts at this one''s end.';

-- ---------------------------------------------------------------------------
-- 2. product_groups: (id, product_id) is a key
-- ---------------------------------------------------------------------------

ALTER TABLE public.product_groups
  ADD CONSTRAINT product_groups_id_product_id_key UNIQUE (id, product_id);

-- ---------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.is_live_seat(p_started_at timestamptz, p_ended_at timestamptz) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT p_started_at <= now() AND (p_ended_at IS NULL OR now() < p_ended_at);
$$;

COMMENT ON FUNCTION public.is_live_seat(p_started_at timestamptz, p_ended_at timestamptz) IS 'Whether a seat with this period is held now: started at or before now() and not yet ended. The one definition of "held now" — a reader meaning who is in the club asks this rather than restating it, and never reads ended_at IS NULL alone, since a period may start or end at an instant still in the future. now() is the transaction''s start, so a seat started at clock_timestamp() inside the same transaction is not yet live to it.';

REVOKE ALL ON FUNCTION public.is_live_seat(p_started_at timestamptz, p_ended_at timestamptz) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_live_seat(p_started_at timestamptz, p_ended_at timestamptz) TO service_role;

CREATE FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) RETURNS timestamptz
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           -- A stored session keeps the end it was written with.
           (SELECT gs.ends_at
              FROM public.group_sessions gs
             WHERE gs.group_id     = p_group_id
               AND gs.session_date = p_session_date),
           -- Otherwise the plan's end, a holiday-withdrawn date included, from
           -- the same planned session group_session_starts_at takes its start
           -- from.
           (SELECT planned.ends_at
              FROM public.product_groups g
             CROSS JOIN LATERAL public.planned_session_dates(
                     g.product_id, p_session_date, p_session_date, true
                   ) AS planned
             WHERE g.id = p_group_id
             ORDER BY planned.starts_at
             LIMIT 1),
           -- A date the plan has no session on: the session is its start
           -- instant alone.
           public.group_session_starts_at(p_group_id, p_session_date)
         );
$$;

COMMENT ON FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) IS 'Internal: the end instant of the session a (group, date) names, the twin of group_session_starts_at. The stored group_sessions row''s ends_at when there is one; else the plan''s end from planned_session_dates, holiday-withdrawn dates included; else the session''s start, so a date the plan has no session on is the single instant group_session_starts_at gives. NULL only for a group that does not exist. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_session_ends_at(p_group_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. The tables
-- ---------------------------------------------------------------------------

-- enrollments ---------------------------------------------------------------

CREATE TABLE public.enrollments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT enrollments_pkey PRIMARY KEY (id),
    CONSTRAINT enrollments_participant_id_product_id_key UNIQUE (participant_id, product_id),
    CONSTRAINT enrollments_id_product_id_participant_id_key UNIQUE (id, product_id, participant_id),
    CONSTRAINT enrollments_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE,
    CONSTRAINT enrollments_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.profiles(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.enrollments IS 'One participant on one product, ever: what a family''s My SOG card and the family product page are about. Its seats are the periods it held a seat in; leaving and rejoining adds a seat to the same enrollment, never a second enrollment. Live while any of its seats is live (is_live_seat) — derived, never stored. Written only together with its first seat: a booking, an admin''s enrolment, a promotion or a switch that is the participant''s first on the product creates it. It can be left holding no seat: erasing a parent deletes the seats they paid for (seats.customer_id ON DELETE CASCADE) and keeps the enrollment, which is the participant''s. Deleted with its product or participant, which takes its seats with it, and by erase_enrollments.';

COMMENT ON COLUMN public.enrollments.participant_id IS 'The profile enrolled: a gamer enrolled by their parent, or — on a product whose audience admits adults — the paying customer themselves. Who pays is on each seat (seats.customer_id), since two guardians may pay different seats of one enrollment.';

COMMENT ON CONSTRAINT enrollments_id_product_id_participant_id_key ON public.enrollments IS 'The target of the seats'' composite foreign key, which is what keeps a seat''s product_id and participant_id equal to its enrollment''s.';

CREATE INDEX idx_enrollments_product ON public.enrollments USING btree (product_id);

ALTER TABLE public.enrollments ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_full_access_enrollments ON public.enrollments TO authenticated
  USING ((SELECT public.is_admin() AS is_admin))
  WITH CHECK ((SELECT public.is_admin() AS is_admin));

-- The customer's policy reads seats, so it follows that table.

CREATE POLICY gamer_select_own_enrollments ON public.enrollments FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role)
         AND participant_id = (SELECT auth.uid() AS uid));

GRANT SELECT ON TABLE public.enrollments TO anon;
GRANT SELECT ON TABLE public.enrollments TO authenticated;
GRANT ALL ON TABLE public.enrollments TO service_role;

-- seats ---------------------------------------------------------------------

CREATE TABLE public.seats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    enrollment_id uuid NOT NULL,
    product_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    booking_id uuid,
    started_at timestamp with time zone NOT NULL,
    start_cause public.seat_start_cause NOT NULL,
    started_by uuid,
    ended_at timestamp with time zone,
    end_cause public.seat_end_cause,
    ended_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT seats_pkey PRIMARY KEY (id),
    CONSTRAINT seats_id_product_id_key UNIQUE (id, product_id),
    CONSTRAINT chk_seats_ends_after_start CHECK ((ended_at > started_at)),
    CONSTRAINT chk_seats_ended_iff_end_cause CHECK (((ended_at IS NULL) = (end_cause IS NULL))),
    CONSTRAINT chk_seats_ended_by_needs_end CHECK (((ended_at IS NOT NULL) OR (ended_by IS NULL))),
    CONSTRAINT seats_enrollment_fkey FOREIGN KEY (enrollment_id, product_id, participant_id)
      REFERENCES public.enrollments(id, product_id, participant_id) ON DELETE CASCADE,
    CONSTRAINT seats_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT seats_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL,
    CONSTRAINT seats_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.profiles(id) ON DELETE SET NULL,
    CONSTRAINT seats_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES public.profiles(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.seats IS 'A seat held on a product, as a PERIOD within its enrollment: [started_at, ended_at), ended_at NULL while it is open. Held now is is_live_seat(started_at, ended_at), never ended_at IS NULL alone, because a period may start or end at an instant still in the future. A seat that ends is kept, never deleted, so the history of who held a seat in which club survives; leaving and rejoining adds a new seat to the same enrollment. No two seats of one enrollment overlap, closed ones included, and at most one is open (validate_seat_periods and uq_seats_open_per_enrollment); its start never moves and its end is set once. A club switch or a move ends the seat and starts one on the other product''s enrollment, so a seat never changes product. product_id and participant_id are its enrollment''s, carried because capacity, rosters and policies filter on them, and held equal to it by the composite foreign key. A seat may not end while a placement of it is open or runs past its end (validate_seat_end_after_placements), and no seat live or not yet ended exists beside a waitlist entry of the same participant on the product (validate_seat_has_no_waitlist_entry). Deleted only by an erasure (guard_seat_delete), so a product or a profile still holding seats is not deleted outside one.';

COMMENT ON COLUMN public.seats.customer_id IS 'Who pays for this seat: the parent of a gamer, or the participant themselves on a seat they hold for themselves.';

COMMENT ON COLUMN public.seats.booking_id IS 'The booking this seat came from, where the UTM tag and the School of Gaming answer live and which says whether money was involved. Required on a seat started as booked, which is the one seat its booking confirms (uq_seats_booked_booking). A promotion or an accepted seat offer carries the waitlist entry''s booking, and a seat started by a switch or a move carries the booking of the seat it replaced, so its booking''s product can differ from the seat''s and one booking can be named by several seats. NULL for a seat an admin or a partner created.';

COMMENT ON COLUMN public.seats.started_at IS 'The instant the seat began. No default — every writer names it. Never changed once written.';

COMMENT ON COLUMN public.seats.started_by IS 'Who started the seat: the parent whose booking or accepted offer it was, or the admin who enrolled, promoted, switched or moved it. NULL when the system started it with no person acting, and on a seat copied in from before seats were periods.';

COMMENT ON COLUMN public.seats.ended_at IS 'The instant the seat ended, exclusive. NULL while it is open. Set once and never moved; its placement ends at the same instant.';

COMMENT ON COLUMN public.seats.end_cause IS 'Why the seat ended; NULL exactly while it is open (chk_seats_ended_iff_end_cause).';

COMMENT ON COLUMN public.seats.ended_by IS 'Who ended the seat: the parent who left or the admin who removed, demoted, switched or moved it. NULL when the Stripe webhook ended it, on every open seat, and on a seat copied in from before seats were periods.';

CREATE INDEX idx_seats_enrollment ON public.seats USING btree (enrollment_id);
CREATE INDEX idx_seats_product ON public.seats USING btree (product_id);
CREATE INDEX idx_seats_customer ON public.seats USING btree (customer_id);
CREATE INDEX idx_seats_participant ON public.seats USING btree (participant_id);
CREATE INDEX idx_seats_booking ON public.seats USING btree (booking_id) WHERE (booking_id IS NOT NULL);
CREATE UNIQUE INDEX uq_seats_open_per_enrollment ON public.seats USING btree (enrollment_id) WHERE (ended_at IS NULL);
CREATE UNIQUE INDEX uq_seats_booked_booking ON public.seats USING btree (booking_id) WHERE (start_cause = 'booked'::public.seat_start_cause);

ALTER TABLE public.seats ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_full_access_seats ON public.seats TO authenticated
  USING ((SELECT public.is_admin() AS is_admin))
  WITH CHECK ((SELECT public.is_admin() AS is_admin));

CREATE POLICY customer_select_own_seats ON public.seats FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role)
         AND customer_id = (SELECT auth.uid() AS uid));

CREATE POLICY gamer_select_own_seats ON public.seats FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role)
         AND participant_id = (SELECT auth.uid() AS uid));

GRANT SELECT ON TABLE public.seats TO anon;
GRANT SELECT ON TABLE public.seats TO authenticated;
GRANT ALL ON TABLE public.seats TO service_role;

CREATE POLICY customer_select_own_enrollments ON public.enrollments FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role)
         AND EXISTS (
               SELECT 1
                 FROM public.seats s
                WHERE s.enrollment_id = enrollments.id
                  AND s.customer_id = (SELECT auth.uid() AS uid)
             ));

-- seat_placements -----------------------------------------------------------

CREATE TABLE public.seat_placements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    seat_id uuid NOT NULL,
    group_id uuid NOT NULL,
    product_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    start_cause public.placement_start_cause NOT NULL,
    started_by uuid,
    ended_at timestamp with time zone,
    end_cause public.placement_end_cause,
    ended_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT seat_placements_pkey PRIMARY KEY (id),
    CONSTRAINT chk_seat_placements_ends_after_start CHECK ((ended_at > started_at)),
    CONSTRAINT chk_seat_placements_ended_iff_end_cause CHECK (((ended_at IS NULL) = (end_cause IS NULL))),
    CONSTRAINT chk_seat_placements_ended_by_needs_end CHECK (((ended_at IS NOT NULL) OR (ended_by IS NULL))),
    CONSTRAINT seat_placements_seat_fkey FOREIGN KEY (seat_id, product_id)
      REFERENCES public.seats(id, product_id) ON DELETE CASCADE,
    CONSTRAINT seat_placements_group_fkey FOREIGN KEY (group_id, product_id)
      REFERENCES public.product_groups(id, product_id) ON DELETE CASCADE,
    CONSTRAINT seat_placements_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.profiles(id) ON DELETE SET NULL,
    CONSTRAINT seat_placements_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES public.profiles(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.seat_placements IS 'Which group a seat sits in, as PERIODS: a row is one seat in one group from started_at until ended_at, NULL while current. A seat with no live placement is in its product''s unassigned inbox. Moving a seat between groups of its product ends one placement and starts the next at one instant (regrouped); a seat''s end ends its placement at the same instant (seat_ended). No two placements of one seat overlap, at most one is open (uq_seat_placements_open_per_seat), and each lies within its seat''s period (validate_placement_periods); its start never moves and its end is set once. The two composite foreign keys hold the group and the seat on one product. Deleting a group deletes its placements, as it does its assignments and sessions, which leaves its live members unassigned. A gamer is on a session''s register when a placement of theirs in the group overlaps the session (group_placements_during); a reader meaning now asks for the live placement of a live seat.';

COMMENT ON COLUMN public.seat_placements.started_at IS 'The instant the seat entered the group. No default — every writer names it. Never changed once written. Never before its seat''s start.';

COMMENT ON COLUMN public.seat_placements.ended_at IS 'The instant the seat left the group, exclusive. NULL while current. Set once and never moved; never after its seat''s end.';

COMMENT ON COLUMN public.seat_placements.started_by IS 'The admin who placed the seat in the group, or the person who started the seat when it was placed with it. NULL when the system acted, and on a placement copied in from before seats were periods.';

COMMENT ON COLUMN public.seat_placements.ended_by IS 'The admin who moved the seat out of the group, or the person who ended the seat. NULL while current, when the system acted, and on a placement copied in from before seats were periods.';

CREATE INDEX idx_seat_placements_seat ON public.seat_placements USING btree (seat_id);
CREATE INDEX idx_seat_placements_group ON public.seat_placements USING btree (group_id);
CREATE UNIQUE INDEX uq_seat_placements_open_per_seat ON public.seat_placements USING btree (seat_id) WHERE (ended_at IS NULL);

ALTER TABLE public.seat_placements ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_full_access_seat_placements ON public.seat_placements TO authenticated
  USING ((SELECT public.is_admin() AS is_admin))
  WITH CHECK ((SELECT public.is_admin() AS is_admin));

CREATE POLICY customer_select_own_seat_placements ON public.seat_placements FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role)
         AND EXISTS (
               SELECT 1
                 FROM public.seats s
                WHERE s.id = seat_placements.seat_id
                  AND s.customer_id = (SELECT auth.uid() AS uid)
             ));

CREATE POLICY gamer_select_own_seat_placements ON public.seat_placements FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role)
         AND EXISTS (
               SELECT 1
                 FROM public.seats s
                WHERE s.id = seat_placements.seat_id
                  AND s.participant_id = (SELECT auth.uid() AS uid)
             ));

GRANT SELECT ON TABLE public.seat_placements TO anon;
GRANT SELECT ON TABLE public.seat_placements TO authenticated;
GRANT ALL ON TABLE public.seat_placements TO service_role;

-- waitlist_entries ----------------------------------------------------------

CREATE TABLE public.waitlist_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    booking_id uuid,
    waitlisted_at timestamp with time zone NOT NULL,
    seat_offer_sent_at timestamp with time zone,
    seat_offer_expiry_notified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT waitlist_entries_pkey PRIMARY KEY (id),
    CONSTRAINT waitlist_entries_product_id_participant_id_key UNIQUE (product_id, participant_id),
    CONSTRAINT waitlist_entries_booking_id_key UNIQUE (booking_id),
    CONSTRAINT chk_waitlist_entries_offer_notice_needs_offer CHECK (((seat_offer_expiry_notified_at IS NULL) OR (seat_offer_sent_at IS NOT NULL))),
    CONSTRAINT waitlist_entries_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE,
    CONSTRAINT waitlist_entries_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT waitlist_entries_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT waitlist_entries_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.waitlist_entries IS 'A place in a product''s waitlist: a participant waiting for a seat, holding none. The line is ordered by waitlisted_at, then id. An entry is deleted when it leaves the line — the family leaves or declines an offer, an admin promotes or removes it, the family accepts an offer, or the waitlist is turned off — and its history goes with it. A demoted seat ends and files an entry in its place. One entry per (product, participant), and none while the participant holds a seat on the product that is live or not yet ended (validate_waitlist_entry_has_no_seat, with its twin on seats).';

COMMENT ON COLUMN public.waitlist_entries.id IS 'The entry''s id, which the emailed seat-offer token signs, so it is never reused for anything else.';

COMMENT ON COLUMN public.waitlist_entries.booking_id IS 'The booking the family joined the waitlist with, or — on an entry a demotion filed — the booking of the seat that ended. Its purchase shape tells the promote dialog whether money was involved. NULL when there was none.';

COMMENT ON COLUMN public.waitlist_entries.waitlisted_at IS 'The place in the line: the ordering key, ORDER BY waitlisted_at, id. Stamped with clock_timestamp() under the product lock by the writer, so concurrent joins follow the order they were serialised in. No default.';

COMMENT ON COLUMN public.waitlist_entries.seat_offer_sent_at IS 'When a seat offer was last sent to this entry, truncated to milliseconds. NULL on an entry never offered a seat. Whether the offer is LIVE is derived from this and nothing else: seat_offer_sent_at + interval ''5 days'' > now(). The millisecond truncation is load-bearing rather than cosmetic — the emailed token is signed over this exact instant and compared back through JavaScript, whose Date cannot represent microseconds.';

COMMENT ON COLUMN public.waitlist_entries.seat_offer_expiry_notified_at IS 'When staff were emailed that this offer ran out with no answer. Orthogonal to whether the offer is live or expired: it records that a notification happened, not the offer''s standing. Claimed atomically, by an UPDATE ... WHERE seat_offer_expiry_notified_at IS NULL, which makes the mail exactly-once under concurrency with no lock held across the send. Cleared whenever a fresh offer is stamped, so a re-offer that expires again notifies again.';

CREATE INDEX idx_waitlist_entries_line ON public.waitlist_entries USING btree (product_id, waitlisted_at);
CREATE INDEX idx_waitlist_entries_customer ON public.waitlist_entries USING btree (customer_id);
CREATE INDEX idx_waitlist_entries_participant ON public.waitlist_entries USING btree (participant_id);
CREATE INDEX idx_waitlist_entries_unnotified_seat_offers ON public.waitlist_entries USING btree (seat_offer_sent_at)
  WHERE ((seat_offer_sent_at IS NOT NULL) AND (seat_offer_expiry_notified_at IS NULL));

ALTER TABLE public.waitlist_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY admin_full_access_waitlist_entries ON public.waitlist_entries TO authenticated
  USING ((SELECT public.is_admin() AS is_admin))
  WITH CHECK ((SELECT public.is_admin() AS is_admin));

CREATE POLICY customer_select_own_waitlist_entries ON public.waitlist_entries FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role)
         AND customer_id = (SELECT auth.uid() AS uid));

CREATE POLICY gamer_select_own_waitlist_entries ON public.waitlist_entries FOR SELECT TO authenticated
  USING (((SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role)
         AND participant_id = (SELECT auth.uid() AS uid));

GRANT SELECT ON TABLE public.waitlist_entries TO anon;
GRANT SELECT ON TABLE public.waitlist_entries TO authenticated;
GRANT ALL ON TABLE public.waitlist_entries TO service_role;

-- The register helper, which needs the tables above.

CREATE FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamptz, p_ends_at timestamptz)
    RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT DISTINCT pl.seat_id, s.participant_id
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE pl.group_id = p_group_id
     AND (pl.ended_at IS NULL OR p_starts_at < pl.ended_at)
     AND CASE
           -- A session with a length: the placement began before it ended.
           WHEN p_ends_at > p_starts_at THEN pl.started_at < p_ends_at
           -- A session that is one instant: the placement holds it.
           ELSE pl.started_at <= p_starts_at
         END;
$$;

COMMENT ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamptz, p_ends_at timestamptz) IS 'Internal: the seats placed in a group at some point during a session, each with its participant — the one register rule for gamers. A placement counts when it overlaps the session, [started_at, ended_at) against [p_starts_at, p_ends_at): placed before the session ended and not moved out or gone before it started, because a gamer who arrives late or leaves early still attended. A session whose end equals its start is that one instant, and a placement counts when it holds it. Asked with group_session_starts_at and group_session_ends_at. One row per seat, so a participant who held two seats over one session appears twice. No rows for a NULL instant. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamptz, p_ends_at timestamptz) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamptz, p_ends_at timestamptz) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Validating triggers
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.validate_seat_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a seat''s start does not move (seat %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
      RAISE EXCEPTION 'a seat ends once (seat % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- A missing start and an end at or before the start are the NOT NULL's and
  -- the CHECK's to refuse, under their own names; a range cannot be built from
  -- either.
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  -- Every write about one enrollment's seats queues behind the others, so two
  -- racing writers cannot each find the other absent.
  PERFORM pg_advisory_xact_lock(
    hashtextextended('enrollment_seats:' || NEW.enrollment_id::text, 0)
  );
  -- Two OPEN seats overlap as well, and are left to the partial unique index,
  -- which refuses them with a unique_violation.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.enrollment_id = NEW.enrollment_id
       AND s.id <> NEW.id
       AND NOT (s.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(s.started_at, s.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'enrollment % already holds a seat overlapping [%, %)',
      NEW.enrollment_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_periods() IS 'Trigger on seats: no two seats of one enrollment overlap, closed ones included, refused with exclusion_violation — the constraint btree_gist would otherwise express. Two open seats are left to uq_seats_open_per_enrollment and its unique_violation. Also refuses moving a seat''s start and moving an end once set (check_violation): a seat ends once. Takes a transaction-scoped advisory lock on the enrollment, so racing writers queue rather than each finding the other absent. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_seat_periods() FROM PUBLIC;

CREATE TRIGGER trg_validate_seat_periods
  BEFORE INSERT OR UPDATE OF enrollment_id, started_at, ended_at ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.validate_seat_periods();

CREATE FUNCTION public.validate_seat_end_after_placements() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.ended_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- The lock validate_placement_periods takes, so a placement written beside
  -- this end waits for it and then sees the seat ended.
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_placements:' || NEW.id::text, 0));
  IF EXISTS (
    SELECT 1
      FROM public.seat_placements pl
     WHERE pl.seat_id = NEW.id
       AND (pl.ended_at IS NULL OR pl.ended_at > NEW.ended_at)
  ) THEN
    RAISE EXCEPTION 'seat % has a placement open or running past %: end the placement first',
      NEW.id, NEW.ended_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_end_after_placements() IS 'Trigger on seats: a seat may not end while a placement of it is open or ends after the seat does (check_violation), so a writer ending a seat ends its placement first, at the same instant. Takes the per-seat advisory lock validate_placement_periods takes. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_seat_end_after_placements() FROM PUBLIC;

CREATE TRIGGER trg_validate_seat_end_after_placements
  BEFORE INSERT OR UPDATE OF ended_at ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.validate_seat_end_after_placements();

CREATE FUNCTION public.validate_placement_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_started_at timestamptz;
  v_seat_ended_at   timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a placement''s start does not move (placement %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
      RAISE EXCEPTION 'a placement ends once (placement % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_placements:' || NEW.seat_id::text, 0));

  -- A seat that does not exist is the foreign key's to refuse.
  SELECT s.started_at, s.ended_at
    INTO v_seat_started_at, v_seat_ended_at
    FROM public.seats s
   WHERE s.id = NEW.seat_id;
  IF FOUND THEN
    IF NEW.started_at < v_seat_started_at THEN
      RAISE EXCEPTION 'placement of seat % starts at %, before the seat does (%)',
        NEW.seat_id, NEW.started_at, v_seat_started_at
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_seat_ended_at IS NOT NULL
       AND (NEW.ended_at IS NULL OR NEW.ended_at > v_seat_ended_at) THEN
      RAISE EXCEPTION 'placement of seat % runs past the seat''s end (%)',
        NEW.seat_id, v_seat_ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Two OPEN placements are left to the partial unique index.
  IF EXISTS (
    SELECT 1
      FROM public.seat_placements pl
     WHERE pl.seat_id = NEW.seat_id
       AND pl.id <> NEW.id
       AND NOT (pl.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(pl.started_at, pl.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'seat % already has a placement overlapping [%, %)',
      NEW.seat_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_placement_periods() IS 'Trigger on seat_placements: a placement lies within its seat''s period — it starts no earlier than the seat, and on an ended seat it has ended no later than the seat (check_violation); no two placements of one seat overlap, closed ones included (exclusion_violation; two open ones are left to uq_seat_placements_open_per_seat); its start never moves and its end is set once (check_violation). Takes a transaction-scoped advisory lock on the seat, shared with validate_seat_end_after_placements. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_placement_periods() FROM PUBLIC;

CREATE TRIGGER trg_validate_placement_periods
  BEFORE INSERT OR UPDATE OF seat_id, started_at, ended_at ON public.seat_placements
  FOR EACH ROW EXECUTE FUNCTION public.validate_placement_periods();

CREATE FUNCTION public.validate_waitlist_entry_has_no_seat() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = NEW.product_id
       AND s.participant_id = NEW.participant_id
       AND (s.ended_at IS NULL OR s.ended_at > now())
  ) THEN
    RAISE EXCEPTION 'participant % holds a seat on product % that has not ended, so cannot wait for one',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_waitlist_entry_has_no_seat() IS 'Trigger on waitlist_entries: no entry for a participant who holds a seat on the product that is live or not yet ended — a seat ended at an instant still to come counts as held. Refused with unique_violation. Twin of validate_seat_has_no_waitlist_entry, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_waitlist_entry_has_no_seat() FROM PUBLIC;

CREATE TRIGGER trg_validate_waitlist_entry_has_no_seat
  BEFORE INSERT OR UPDATE OF product_id, participant_id ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.validate_waitlist_entry_has_no_seat();

CREATE FUNCTION public.validate_seat_has_no_waitlist_entry() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- A seat that has already ended takes nobody's place in the line.
  IF NEW.ended_at IS NOT NULL AND NEW.ended_at <= now() THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(
    hashtextextended('seat_or_line:' || NEW.participant_id::text || ':' || NEW.product_id::text, 0)
  );
  IF EXISTS (
    SELECT 1
      FROM public.waitlist_entries w
     WHERE w.product_id = NEW.product_id
       AND w.participant_id = NEW.participant_id
  ) THEN
    RAISE EXCEPTION 'participant % is on the waitlist of product %: the entry leaves the line before a seat starts',
      NEW.participant_id, NEW.product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_has_no_waitlist_entry() IS 'Trigger on seats: no seat that is live or not yet ended starts while the participant has a waitlist entry on the product, so a promotion or an accepted offer deletes the entry first. Refused with unique_violation. Twin of validate_waitlist_entry_has_no_seat, sharing its advisory lock on the (participant, product) pair. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_seat_has_no_waitlist_entry() FROM PUBLIC;

CREATE TRIGGER trg_validate_seat_has_no_waitlist_entry
  BEFORE INSERT OR UPDATE OF product_id, participant_id ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.validate_seat_has_no_waitlist_entry();

CREATE FUNCTION public.guard_seat_delete() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- Only an erasure deletes a seat, the cascade from its enrollment included:
  -- a product or a profile that still holds seats is refused rather than
  -- taking the history with it.
  IF current_setting('sogverse.erasure', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'seat % is history and is ended, not deleted; only an erasure deletes it',
      OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;

COMMENT ON FUNCTION public.guard_seat_delete() IS 'BEFORE DELETE trigger on seats: a seat is history, so deleting it is refused (restrict_violation) unless the transaction set sogverse.erasure to on — the cascade from its enrollment included, so a product or a profile still holding seats cannot be deleted outside an erasure. Granted to nobody.';

REVOKE ALL ON FUNCTION public.guard_seat_delete() FROM PUBLIC;

CREATE TRIGGER trg_guard_seat_delete
  BEFORE DELETE ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.guard_seat_delete();

-- ---------------------------------------------------------------------------
-- 6. gedu_group_assignments gains its causes
-- ---------------------------------------------------------------------------

ALTER TABLE public.gedu_group_assignments
  ADD COLUMN started_by uuid,
  ADD COLUMN start_cause public.assignment_start_cause,
  ADD COLUMN ended_by uuid,
  ADD COLUMN end_cause public.assignment_end_cause,
  ADD CONSTRAINT gedu_group_assignments_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT gedu_group_assignments_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- A role change ends one period and starts the next of the same (gedu, group)
-- at one instant; any other start is an assignment and any other end an
-- unassignment.
UPDATE public.gedu_group_assignments a
   SET start_cause = CASE
                       WHEN EXISTS (
                              SELECT 1
                                FROM public.gedu_group_assignments b
                               WHERE b.gedu_id  = a.gedu_id
                                 AND b.group_id = a.group_id
                                 AND b.id      <> a.id
                                 AND b.ended_at = a.started_at
                            )
                       THEN 'role_changed'::public.assignment_start_cause
                       ELSE 'assigned'::public.assignment_start_cause
                     END,
       end_cause   = CASE
                       WHEN a.ended_at IS NULL THEN NULL
                       WHEN EXISTS (
                              SELECT 1
                                FROM public.gedu_group_assignments b
                               WHERE b.gedu_id    = a.gedu_id
                                 AND b.group_id   = a.group_id
                                 AND b.id        <> a.id
                                 AND b.started_at = a.ended_at
                            )
                       THEN 'role_changed'::public.assignment_end_cause
                       ELSE 'unassigned'::public.assignment_end_cause
                     END;

ALTER TABLE public.gedu_group_assignments
  ALTER COLUMN start_cause SET NOT NULL,
  ADD CONSTRAINT chk_gedu_group_assignments_ended_iff_end_cause CHECK (((ended_at IS NULL) = (end_cause IS NULL))),
  ADD CONSTRAINT chk_gedu_group_assignments_ended_by_needs_end CHECK (((ended_at IS NOT NULL) OR (ended_by IS NULL)));

COMMENT ON COLUMN public.gedu_group_assignments.start_cause IS 'Why this period started: the gedu was assigned to the group, or their role on it changed.';

COMMENT ON COLUMN public.gedu_group_assignments.started_by IS 'The admin whose batch started this period. NULL on a period written before causes were recorded, or once that admin''s account is gone.';

COMMENT ON COLUMN public.gedu_group_assignments.end_cause IS 'Why this period ended: the gedu was taken off the group, or their role on it changed. NULL exactly while the period is current (chk_gedu_group_assignments_ended_iff_end_cause).';

COMMENT ON COLUMN public.gedu_group_assignments.ended_by IS 'The admin whose batch ended this period. NULL while current, on a period ended before causes were recorded, or once that admin''s account is gone.';

-- ---------------------------------------------------------------------------
-- 7. The existing participations are copied in
-- ---------------------------------------------------------------------------

-- A waitlisted participation becomes a waitlist entry, which holds no seat. A
-- demotion kept the participation's row, so one that held a seat before an
-- admin demoted it can still be named by the subscription, payments and
-- leaving feedback of that seat. Each such participation gets its seat back as
-- an ended seat, from its signup until the demotion (waitlisted_at), and those
-- rows are repointed to it below. The entry keeps the participation's id and
-- the rebuilt seat takes a new one, because the entry is where the place is
-- now: a seat offer's link signs the entry's id, and the partner API already
-- knows the place under it. No placement is rebuilt: the demotion cleared the
-- group.
CREATE TEMPORARY TABLE demoted_seats AS
SELECT p.id AS participation_id, gen_random_uuid() AS seat_id
  FROM public.participations p
 WHERE p.status = 'waitlisted'
   AND (EXISTS (SELECT 1 FROM public.family_subscriptions fs WHERE fs.participation_id = p.id)
        OR EXISTS (SELECT 1 FROM public.payments pm WHERE pm.participation_id = p.id)
        OR EXISTS (SELECT 1 FROM public.leaving_feedback lf WHERE lf.participation_id = p.id));

-- What the new model has no place for is refused here, by name, rather than
-- dropped.
DO $$
DECLARE
  v_count integer;
BEGIN
  -- A rebuilt seat runs from the signup to the demotion, so it needs the one
  -- before the other. A waitlist join that never held a seat has none to
  -- rebuild, and money or feedback naming one is refused.
  SELECT count(*) INTO v_count
    FROM pg_temp.demoted_seats d
    JOIN public.participations p ON p.id = d.participation_id
   WHERE p.waitlisted_at <= p.signed_up_at;
  IF v_count > 0 THEN
    RAISE EXCEPTION '% waitlisted participation(s) named by a subscription, a payment or leaving feedback were waitlisted no later than they signed up, so no seat can be rebuilt for them', v_count;
  END IF;

  -- A placement must start before its ended seat ends.
  SELECT count(*) INTO v_count
    FROM public.participations p
   WHERE p.status = 'ended'
     AND p.group_id IS NOT NULL
     AND p.group_joined_at >= p.ended_at;
  IF v_count > 0 THEN
    RAISE EXCEPTION '% ended participation(s) joined their group at or after they ended', v_count;
  END IF;
END;
$$;

-- Every seat to copy in: the active and ended participations, each under its
-- own id, and the seats rebuilt from demotions, each under its new id.
CREATE TEMPORARY VIEW seat_sources AS
SELECT p.id, p.product_id, p.participant_id, p.customer_id, p.booking_id,
       p.signed_up_at, p.ended_at,
       p.end_reason::text::public.seat_end_cause AS end_cause,
       p.created_at
  FROM public.participations p
 WHERE p.status IN ('active', 'ended')
UNION ALL
SELECT d.seat_id, p.product_id, p.participant_id, p.customer_id, p.booking_id,
       p.signed_up_at, p.waitlisted_at,
       'demoted_to_waitlist'::public.seat_end_cause,
       p.created_at
  FROM pg_temp.demoted_seats d
  JOIN public.participations p ON p.id = d.participation_id;

-- One enrollment per (participant, product) that ever held a seat: duplicate
-- rows of one pair become seats of one enrollment.
INSERT INTO public.enrollments (product_id, participant_id, created_at)
SELECT s.product_id, s.participant_id, min(s.created_at)
  FROM pg_temp.seat_sources s
 GROUP BY s.product_id, s.participant_id;

-- A seat signed up for before the previous seat of its enrollment ended starts
-- when that one ended. A seat started as booked only when its booking was a
-- purchase on the seat's own product: a booking with no purchase shape is a
-- waitlist join, so a seat that carries one came off the waitlist, by a
-- promotion or an accepted offer that cannot now be told apart.
INSERT INTO public.seats (
  id, enrollment_id, product_id, participant_id, customer_id, booking_id,
  started_at, start_cause, started_by, ended_at, end_cause, ended_by, created_at
)
SELECT o.id, o.enrollment_id, o.product_id, o.participant_id, o.customer_id, o.booking_id,
       CASE
         WHEN o.previous_ended_at IS NOT NULL AND o.signed_up_at < o.previous_ended_at
         THEN o.previous_ended_at
         ELSE o.signed_up_at
       END,
       CASE
         WHEN EXISTS (
                SELECT 1
                  FROM public.bookings b
                 WHERE b.id = o.booking_id
                   AND b.product_id = o.product_id
                   AND b.purchase_shape IS NOT NULL
              )
         THEN 'booked'::public.seat_start_cause
         ELSE 'unknown'::public.seat_start_cause
       END,
       NULL,
       o.ended_at,
       o.end_cause,
       NULL,
       o.created_at
  FROM (
    SELECT s.*,
           e.id AS enrollment_id,
           lag(s.ended_at) OVER (
             PARTITION BY s.participant_id, s.product_id
             ORDER BY s.signed_up_at, s.id
           ) AS previous_ended_at
      FROM pg_temp.seat_sources s
      JOIN public.enrollments e
        ON e.participant_id = s.participant_id
       AND e.product_id     = s.product_id
  ) o
 ORDER BY o.participant_id, o.product_id, o.signed_up_at, o.id;

-- Each seat with a group has one placement, from when it joined that group
-- (never before the seat) until the seat ended. Earlier groups were not kept.
INSERT INTO public.seat_placements (
  seat_id, group_id, product_id, started_at, start_cause, ended_at, end_cause
)
SELECT s.id, p.group_id, s.product_id,
       greatest(p.group_joined_at, s.started_at),
       'unknown'::public.placement_start_cause,
       s.ended_at,
       CASE WHEN s.ended_at IS NOT NULL THEN 'seat_ended'::public.placement_end_cause END
  FROM public.participations p
  JOIN public.seats s ON s.id = p.id
 WHERE p.group_id IS NOT NULL;

-- Each place in line keeps its participation's id, its order and its offer.
INSERT INTO public.waitlist_entries (
  id, product_id, participant_id, customer_id, booking_id, waitlisted_at,
  seat_offer_sent_at, seat_offer_expiry_notified_at, created_at
)
SELECT p.id, p.product_id, p.participant_id, p.customer_id, p.booking_id, p.waitlisted_at,
       p.seat_offer_sent_at, p.seat_offer_expiry_notified_at, p.created_at
  FROM public.participations p
 WHERE p.status = 'waitlisted';

DO $$
DECLARE
  v_expected integer;
  v_actual   integer;
BEGIN
  SELECT count(*) INTO v_expected FROM pg_temp.seat_sources;
  SELECT count(*) INTO v_actual FROM public.seats;
  IF v_expected <> v_actual THEN
    RAISE EXCEPTION 'expected % seats, copied %', v_expected, v_actual;
  END IF;

  SELECT count(*) INTO v_expected FROM public.participations WHERE status = 'waitlisted';
  SELECT count(*) INTO v_actual FROM public.waitlist_entries;
  IF v_expected <> v_actual THEN
    RAISE EXCEPTION 'expected % waitlist entries, copied %', v_expected, v_actual;
  END IF;

  SELECT count(*) INTO v_expected FROM public.participations WHERE status IN ('active', 'ended') AND group_id IS NOT NULL;
  SELECT count(*) INTO v_actual FROM public.seat_placements;
  IF v_expected <> v_actual THEN
    RAISE EXCEPTION 'expected % placements, copied %', v_expected, v_actual;
  END IF;

  -- The live seats are the active participations, one for one.
  IF EXISTS (
    SELECT 1
      FROM public.participations p
      JOIN public.seats s ON s.id = p.id
     WHERE (p.status = 'active') <> public.is_live_seat(s.started_at, s.ended_at)
  ) THEN
    RAISE EXCEPTION 'a copied seat''s liveness differs from its participation''s status';
  END IF;

  -- A rebuilt seat ended at its demotion, beside the entry the demotion filed.
  IF EXISTS (
    SELECT 1
      FROM pg_temp.demoted_seats d
      JOIN public.participations p ON p.id = d.participation_id
      LEFT JOIN public.seats s ON s.id = d.seat_id
      LEFT JOIN public.waitlist_entries w ON w.id = d.participation_id
     WHERE s.id IS NULL
        OR w.id IS NULL
        OR s.ended_at IS DISTINCT FROM p.waitlisted_at
        OR s.end_cause IS DISTINCT FROM 'demoted_to_waitlist'::public.seat_end_cause
  ) THEN
    RAISE EXCEPTION 'a seat rebuilt from a demotion is missing, misdated or has no waitlist entry beside it';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. The tables that follow the seat
-- ---------------------------------------------------------------------------

ALTER TABLE public.family_subscriptions DROP CONSTRAINT family_subscriptions_participation_id_fkey;
ALTER TABLE public.family_subscriptions RENAME COLUMN participation_id TO seat_id;
ALTER TABLE public.family_subscriptions RENAME CONSTRAINT family_subscriptions_participation_id_key TO family_subscriptions_seat_id_key;
ALTER INDEX public.idx_family_subscriptions_participation RENAME TO idx_family_subscriptions_seat;
-- The rows naming a demoted participation follow the seat rebuilt for it. The
-- subscription's updated_at stays as it was: nothing about it changed.
ALTER TABLE public.family_subscriptions DISABLE TRIGGER family_subscriptions_updated_at;
UPDATE public.family_subscriptions fs
   SET seat_id = d.seat_id
  FROM pg_temp.demoted_seats d
 WHERE fs.seat_id = d.participation_id;
ALTER TABLE public.family_subscriptions ENABLE TRIGGER family_subscriptions_updated_at;
ALTER TABLE public.family_subscriptions
  ADD CONSTRAINT family_subscriptions_seat_id_fkey FOREIGN KEY (seat_id) REFERENCES public.seats(id) ON DELETE CASCADE;

COMMENT ON COLUMN public.family_subscriptions.seat_id IS 'The seat this subscription pays for, one subscription per seat. A club switch ends the seat and starts one on the other club, and the subscription moves to the new seat. The row goes with the seat when the seat is erased.';

ALTER TABLE public.payments DROP CONSTRAINT payments_participation_id_fkey;
ALTER TABLE public.payments RENAME COLUMN participation_id TO seat_id;
ALTER INDEX public.idx_payments_participation RENAME TO idx_payments_seat;
UPDATE public.payments pm
   SET seat_id = d.seat_id
  FROM pg_temp.demoted_seats d
 WHERE pm.seat_id = d.participation_id;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_seat_id_fkey FOREIGN KEY (seat_id) REFERENCES public.seats(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.payments.seat_id IS 'The seat this payment paid for. Set on a checkout that bought a seat (single_payment, and the first subscription_invoice of a club) and on every club renewal (subscription_invoice, through its family_subscriptions row). A club switch starts a new seat and leaves the payment on the seat it paid for. NULL on reservation_duplicate, which bought no seat (the seat the family already held is metadata.existingParticipationId); on a checkout that completed after its seat had already ended; on a renewal recorded before seats were kept, whose seat had been deleted; and after the seat is erased (ON DELETE SET NULL: the payment is an accounting record and outlives it).';

ALTER TABLE public.leaving_feedback DROP CONSTRAINT leaving_feedback_participation_id_fkey;
ALTER TABLE public.leaving_feedback RENAME COLUMN participation_id TO seat_id;
ALTER INDEX public.idx_leaving_feedback_participation RENAME TO idx_leaving_feedback_seat;
UPDATE public.leaving_feedback lf
   SET seat_id = d.seat_id
  FROM pg_temp.demoted_seats d
 WHERE lf.seat_id = d.participation_id;
ALTER TABLE public.leaving_feedback
  ADD CONSTRAINT leaving_feedback_seat_id_fkey FOREIGN KEY (seat_id) REFERENCES public.seats(id) ON DELETE CASCADE;

COMMENT ON TABLE public.leaving_feedback IS 'Why a family left: the reason and comment a parent gave when cancelling an enrolment, one row per time they gave one. A known gap, accepted because it is rare: on a monthly club the answer is written before the parent reaches the billing page, so a parent who tries again after that page failed to open, who backs out of it and cancels later, or who cancels from two tabs leaves more than one row for the same seat, and nothing merges them. Kept apart from seats because it is a different fact: a seat''s end_cause records how it ended, this records why the family says they left, and for a subscription it is given before the seat ends, which may never happen if the parent changes their mind in the portal. Seats are also read by gamers, and this is for admins alone. Written only by cancel_my_enrolment, and only when the parent gave a reason or a comment (chk_leaving_feedback_says_something); readable by admins, writable by no Data API role.';

COMMENT ON COLUMN public.leaving_feedback.seat_id IS 'The seat the parent was cancelling. Its product and family are read through it; the row goes with the seat when the seat is erased.';

-- ---------------------------------------------------------------------------
-- 9. product_seat_counts and the Klaviyo outbox, from the new tables
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.refresh_product_seat_counts(p_product_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_active     INTEGER;
  v_waitlist   INTEGER;
BEGIN
  SELECT COUNT(*)
    INTO v_active
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_live_seat(s.started_at, s.ended_at);

  SELECT COUNT(*)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id;

  INSERT INTO public.product_seat_counts (
    product_id, active_count, waitlist_count, updated_at
  )
  VALUES (p_product_id, v_active, v_waitlist, NOW())
  ON CONFLICT (product_id) DO UPDATE SET
    active_count    = EXCLUDED.active_count,
    waitlist_count  = EXCLUDED.waitlist_count,
    updated_at      = EXCLUDED.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.refresh_product_seat_counts(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.refresh_product_seat_counts(p_product_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.trg_refresh_product_seat_counts() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.refresh_product_seat_counts(OLD.product_id);
    RETURN OLD;
  END IF;
  PERFORM public.refresh_product_seat_counts(NEW.product_id);
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.trg_refresh_product_seat_counts() FROM PUBLIC;
GRANT ALL ON FUNCTION public.trg_refresh_product_seat_counts() TO service_role;

CREATE TRIGGER trg_seats_refresh_counts_ins
  AFTER INSERT ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_product_seat_counts();

CREATE TRIGGER trg_seats_refresh_counts_upd
  AFTER UPDATE OF ended_at ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_product_seat_counts();

CREATE TRIGGER trg_seats_refresh_counts_del
  AFTER DELETE ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_product_seat_counts();

CREATE TRIGGER trg_waitlist_entries_refresh_counts_ins
  AFTER INSERT ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_product_seat_counts();

CREATE TRIGGER trg_waitlist_entries_refresh_counts_del
  AFTER DELETE ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.trg_refresh_product_seat_counts();

COMMENT ON TABLE public.product_seat_counts IS 'Per product, the seats held now and the entries waiting, kept by triggers on seats (insert, an end, a delete) and waitlist_entries (insert, delete) through refresh_product_seat_counts, so the parent-facing counter can subscribe to it live. A seat counts when is_live_seat holds at the moment of the write that refreshed the row. A period starting or ending at an instant still in the future when written therefore leaves this row stale until the next write on the product: the first writer of future instants must replace this table with a count derived when read.';

-- The counts the triggers would have kept are the counts the participations
-- held: nothing above changed which seats are live or who is waiting.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.product_seat_counts c
     WHERE c.active_count <> (SELECT count(*) FROM public.seats s
                               WHERE s.product_id = c.product_id
                                 AND public.is_live_seat(s.started_at, s.ended_at))
        OR c.waitlist_count <> (SELECT count(*) FROM public.waitlist_entries w
                                 WHERE w.product_id = c.product_id)
  ) THEN
    RAISE EXCEPTION 'product_seat_counts disagrees with the copied seats and waitlist entries';
  END IF;
END;
$$;

CREATE FUNCTION public.klaviyo_seat_changed() RETURNS trigger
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

  -- A seat starting: one enrolled event per seat, on a product of any billing
  -- mode, at its start. The marketing answer was given with the booking, so
  -- only the seat the booking itself confirmed carries it: a promoted seat, an
  -- accepted offer, a switch or a move records null, or the drain would
  -- subscribe a parent who may have unsubscribed since. The UTM tag is the
  -- visit that made the seat's booking, read on every start.
  IF TG_OP = 'INSERT' THEN
    -- No row for a seat with no booking, which leaves every answer null.
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.started_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE WHEN NEW.start_cause = 'booked'::public.seat_start_cause
                                      THEN v_booking.school_of_gaming_marketing_opt_in
                                 END
           )
    );
  END IF;

  -- A seat ending: one cancelled event per seat, at its end, with why. A
  -- switch and a move end the seat as a move off the product, which the event
  -- calls moved whichever admin action it was. The booking's tag and answer
  -- belong to the moment of booking, so they are not repeated here.
  IF NEW.ended_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.ended_at IS NULL) THEN
    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.ended_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'reason', CASE
                         WHEN NEW.end_cause IN ('club_switched'::public.seat_end_cause,
                                                'moved'::public.seat_end_cause)
                         THEN 'moved'
                         ELSE NEW.end_cause::text
                       END
           )
    );
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>`. enrolled when a seat starts, on a product of any billing mode, at its started_at, with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes). cancelled when a seat ends, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_seat_changed() FROM PUBLIC;

CREATE TRIGGER seats_klaviyo_written
  AFTER INSERT OR DELETE ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.klaviyo_seat_changed();

CREATE TRIGGER seats_klaviyo_ended
  AFTER UPDATE OF ended_at ON public.seats
  FOR EACH ROW WHEN ((old.ended_at IS DISTINCT FROM new.ended_at))
  EXECUTE FUNCTION public.klaviyo_seat_changed();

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

COMMENT ON FUNCTION public.klaviyo_waitlist_entry_changed() IS 'Trigger on waitlist_entries, after an insert, a delete, or an update of seat_offer_sent_at that changes it: files the entry''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<entry id>`. waitlisted when an entry is inserted, at its waitlisted_at, with the booking''s UTM tag and — when the booking is the waitlist join itself rather than the booking of a seat a demotion ended — its School of Gaming marketing answer. seat_offered when a seat offer is first stamped on the entry. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_waitlist_entry_changed() FROM PUBLIC;

CREATE TRIGGER waitlist_entries_klaviyo_written
  AFTER INSERT OR DELETE ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.klaviyo_waitlist_entry_changed();

CREATE TRIGGER waitlist_entries_klaviyo_offered
  AFTER UPDATE OF seat_offer_sent_at ON public.waitlist_entries
  FOR EACH ROW WHEN ((old.seat_offer_sent_at IS DISTINCT FROM new.seat_offer_sent_at))
  EXECUTE FUNCTION public.klaviyo_waitlist_entry_changed();

COMMENT ON TYPE public.klaviyo_event_kind IS 'What happened to a parent, as a Klaviyo event: account_created (they accepted the terms for the first time, which only a parent''s registration does), enrolled (a seat started, on a product of any billing mode), waitlisted (a waitlist entry was filed), seat_offered (a waitlist entry was offered a seat), cancelled (a seat ended, on a product of any billing mode) and session (an attendance mark was written, or its status changed). The sync sends each with the unique id stored on its outbox row, so a retry, or the same transition happening twice, is never counted twice.';

-- ---------------------------------------------------------------------------
-- 10. participations goes
-- ---------------------------------------------------------------------------

DROP VIEW pg_temp.seat_sources;
DROP TABLE pg_temp.demoted_seats;
DROP TABLE public.participations;

DROP FUNCTION public.stamp_participation_group_joined_at();
DROP FUNCTION public.validate_participations_group();
DROP FUNCTION public.guard_participation_delete();
DROP FUNCTION public.klaviyo_participation_changed();
DROP FUNCTION public.is_live_seat(public.participation_status);

DROP TYPE public.participation_status;
