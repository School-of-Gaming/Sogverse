-- Every seat a parent has ever had becomes a record of a Klaviyo custom object,
-- `SV Seat`, linked to the parent's profile, so that marketing can run flows
-- dated from a seat's own moments ("three days before the first session").
--
-- 1. The snapshot gains `seat_records`: every seat the parent pays or paid
--    for, held or ended, with its product, who holds it, whether it is placed
--    in a group now, and its first session — on a trial, the session of the
--    date it was booked for. `seats` stays as it was, the seats holding their
--    place that the profile's properties and lists are built from. The first
--    session is derived on every read from the plan, never stored and never
--    kept in step by a job. A seat deleted before its session (a trial booking
--    cancelled, moved to another date or demoted into a date's line) drops out
--    of the snapshot, and the sync deletes its record.
--
-- 2. A gamer's first name now goes to Klaviyo (owner ruling, 2026-12-11: a
--    business decision, with the privacy policy updated to say so): on a seat
--    record, and as gamer_first_name on every event that says who holds a
--    seat. Still no last name and no birth month. The waitlist's two events
--    gain the same holder facts, and all five events that concern a seat gain
--    seat_id: the seat's own for enrolled and cancelled, the seat that put the
--    gamer on the session's register for session, and null for waitlisted and
--    seat_offered, which come before any seat. That is every place such an
--    event is filed: the seat, waitlist and attendance triggers, and end_seat,
--    which files the cancelled event of a trial seat it deletes. Facts are frozen when an event
--    is filed, so an event already sent stays as it was; one still waiting in
--    the outbox has the new facts added from its source row, or is deleted
--    where its source row is gone and the facts the contract requires cannot
--    be derived (section 5).
--
-- 3. The snapshot now reads the plan (schedule slots, holiday breaks and the
--    calendars a club follows), the cancellations of a seat's group, the
--    seat's placements and its gamer's first name, so a write to any of them
--    files every parent whose picture it changes. A product's names already
--    did, and its fan-out already reached the parents whose seat on it ended.
--    update_product now replaces only the slots a save changed, so a save
--    that keeps the schedule files nobody.
--
-- 4. klaviyo_seat_records keeps one row per SV Seat record the sync has
--    written: the hash of what it sent, so that a record is rewritten only
--    when its content changed (a rewrite can trigger a flow again), and the
--    inventory of seat data held in Klaviyo, which has no way to list a
--    profile's object records, for an erasure to work from — and for the
--    sync to find the records of a parent's seats that no longer exist.

-- ---------------------------------------------------------------------------
-- 1. The snapshot's seat records
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) RETURNS TABLE(customer_id uuid, snapshot jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         jsonb_build_object(
           'profile', jsonb_build_object(
             'id',                p.id,
             'email',             p.email,
             'first_name',        p.first_name,
             'last_name',         p.last_name,
             'phone',             p.phone,
             'locale',            p.locale,
             'spoken_languages',  to_jsonb(p.spoken_languages),
             'currency',          p.currency,
             'created_at',        p.created_at,
             'email_verified_at', p.email_verified_at,
             'home_location', (
               SELECT jsonb_build_object(
                        'id',           l.id,
                        'name',         l.name,
                        'country_code', l.country_code
                      )
                 FROM public.locations l
                WHERE l.id = p.home_location_id
             )
           ),
           'attribution', jsonb_build_object(
             'utm_source',                     p.utm_source,
             'utm_medium',                     p.utm_medium,
             'utm_campaign',                   p.utm_campaign,
             'utm_content',                    p.utm_content,
             'utm_term',                       p.utm_term,
             'signup_intent_kind',             p.signup_intent_kind,
             'signup_intent_id',               p.signup_intent_id,
             'registration_marketing_consent', p.registration_marketing_consent
           ),
           'gamers', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'birth_year',  gp.birth_year,
                        'gender',      gp.gender,
                        'minecraft',   EXISTS (
                                         SELECT 1
                                           FROM public.minecraft_accounts m
                                          WHERE m.user_id = gp.user_id
                                            AND m.minecraft_username IS NOT NULL
                                       ),
                        'roblox',      EXISTS (
                                         SELECT 1
                                           FROM public.roblox_accounts r
                                          WHERE r.user_id = gp.user_id
                                            AND r.roblox_username IS NOT NULL
                                       )
                      )
                      ORDER BY gp.birth_year, gp.user_id
                    )
               FROM public.parent_gamer pg
               JOIN public.gamer_profiles gp ON gp.user_id = pg.gamer_id
              WHERE pg.parent_id = p.id
           ), '[]'::jsonb),
           -- The seats the parent pays for that hold their place now, started
           -- or still to start, so a trial booked weeks ahead is on the profile
           -- from booking. An ended seat is history, which the lists, the
           -- events and the seat records keep.
           'seats', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',            s.id,
                        'enrollment_id', s.enrollment_id,
                        'product',       public.klaviyo_product_document(s.product_id)
                      )
                      ORDER BY s.started_at, s.id
                    )
               FROM public.seats s
              WHERE s.customer_id = p.id
                AND public.is_held_seat(s.ended_at)
           ), '[]'::jsonb),
           -- Every seat the parent pays or paid for, held or ended: one SV Seat
           -- record each, which outlives the seat. A seat deleted before its
           -- session (a trial booking cancelled, moved to another date or
           -- demoted into a date's line) is in none, and the sync deletes its
           -- record.
           'seat_records', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',             s.id,
                        'enrollment_id',  s.enrollment_id,
                        'participant_id', s.participant_id,
                        'started_at',     s.started_at,
                        'ended_at',      s.ended_at,
                        'product',       public.klaviyo_product_document(s.product_id),
                        'gamer',         CASE
                                           WHEN s.participant_id = s.customer_id THEN NULL
                                           ELSE jsonb_build_object(
                                                  'first_name', holder.first_name,
                                                  'birth_year', gp.birth_year,
                                                  'gender',     gp.gender
                                                )
                                         END,
                        'placed',        pl.id IS NOT NULL,
                        'first_session', CASE
                                           WHEN first_planned.starts_at IS NULL THEN NULL
                                           ELSE jsonb_build_object(
                                                  'session_date', first_planned.session_date,
                                                  'starts_at',    first_planned.starts_at,
                                                  'local_start',  to_char(
                                                                    first_planned.starts_at AT TIME ZONE pr.timezone,
                                                                    'YYYY-MM-DD"T"HH24:MI:SS'
                                                                  )
                                                )
                                         END
                      )
                      ORDER BY s.started_at, s.id
                    )
               FROM public.seats s
               JOIN public.products pr ON pr.id = s.product_id
               LEFT JOIN public.profiles holder ON holder.id = s.participant_id
               LEFT JOIN public.gamer_profiles gp ON gp.user_id = s.participant_id
                    -- Placed now: the placement holding the place of a seat
                    -- that holds its own, started or still to start — the
                    -- rule group_members_now asks — so a trial is placed from
                    -- booking, in its product's one group. An ended seat's
                    -- placement ended with it.
               LEFT JOIN public.seat_placements pl
                 ON pl.seat_id = s.id
                AND public.is_held_placement(pl.ended_at)
                AND public.is_held_seat(s.ended_at)
                    -- The seat's first session. A dated seat's is the session
                    -- of the date it was booked for, whatever became of the
                    -- seat since. Any other seat's is the earliest planned one
                    -- that ends after the seat started and was not cancelled
                    -- for a group the seat was placed in during it — the
                    -- register rule, so a regroup or an end since changes
                    -- nothing about a session already past, and a seat placed
                    -- nowhere then has nothing cancelled for it. An ended
                    -- seat's first session starts before its end: a seat that
                    -- ran keeps the one it had, and one ended before any
                    -- session has none. The span runs from the product-local
                    -- day before the seat's start, so a session running past
                    -- midnight is in, to 400 days after; none there, none at
                    -- all.
               LEFT JOIN LATERAL (
                      SELECT planned.session_date, planned.starts_at
                        FROM public.planned_group_sessions(
                               pr.id,
                               COALESCE(s.session_date, (s.started_at AT TIME ZONE pr.timezone)::date - 1),
                               COALESCE(s.session_date, (s.started_at AT TIME ZONE pr.timezone)::date + 400)
                             ) AS planned
                       WHERE s.session_date IS NOT NULL
                          OR (    planned.ends_at > s.started_at
                              AND (s.ended_at IS NULL OR planned.starts_at < s.ended_at)
                              AND NOT EXISTS (
                                    SELECT 1
                                      FROM unnest(planned.cancelled_group_ids) AS cancelled(group_id)
                                     CROSS JOIN LATERAL public.group_placements_during(
                                             cancelled.group_id,
                                             public.group_session_starts_at(cancelled.group_id, planned.session_date),
                                             public.group_session_ends_at(cancelled.group_id, planned.session_date)
                                           ) AS register
                                     WHERE register.seat_id = s.id
                                  ))
                       ORDER BY planned.starts_at, planned.session_date
                       LIMIT 1
                    ) AS first_planned ON true
              WHERE s.customer_id = p.id
           ), '[]'::jsonb),
           'waitlist_entries', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',      w.id,
                        'product', public.klaviyo_product_document(w.product_id)
                      )
                      ORDER BY w.waitlisted_at, w.id
                    )
               FROM public.waitlist_entries w
              WHERE w.customer_id = p.id
                AND public.waitlist_entry_is_open(w.product_id, w.session_date)
           ), '[]'::jsonb),
           'subscriptions', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'seat_id',            fs.seat_id,
                        'current_period_end', fs.current_period_end
                      )
                      ORDER BY fs.created_at, fs.id
                    )
               FROM public.family_subscriptions fs
              WHERE fs.customer_id = p.id
                AND fs.ended_at IS NULL
           ), '[]'::jsonb),
           'payments', (
             SELECT jsonb_build_object(
                      'first_at',      min(pay.created_at),
                      'last_at',       max(pay.created_at),
                      'lifetime_cents', COALESCE((
                        SELECT jsonb_object_agg(per.currency, per.total)
                          FROM (
                            SELECT pay2.currency, sum(pay2.amount_cents) AS total
                              FROM public.payments pay2
                             WHERE pay2.customer_id = p.id
                               AND pay2.purpose <> 'reservation_duplicate'::public.payment_purpose
                             GROUP BY pay2.currency
                          ) AS per
                      ), '{}'::jsonb)
                    )
               FROM public.payments pay
              WHERE pay.customer_id = p.id
                AND pay.purpose <> 'reservation_duplicate'::public.payment_purpose
           )
         )
    FROM public.profiles p
   WHERE p.id = ANY (p_customer_ids)
     AND p.role = 'customer'::public.user_role;
$$;

COMMENT ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) IS 'The single definition of what Klaviyo is told about a parent: one row per named id that is a parent (role customer), and none for any other — a parent deleted, an account promoted to gedu, or one that was never a parent — which tells the sync to delete that Klaviyo profile, or never create it. `profile`: id, email, names, phone, locale, spoken_languages, currency, created_at, email_verified_at and home_location ({id, name, country_code}, null when unset; the canonical name only). `attribution`: the five utm_* values, signup_intent_kind and signup_intent_id, and registration_marketing_consent — all write-once. `gamers`: every linked gamer as {birth_year, gender, minecraft, roblox}, the last two whether a username is linked. `seats`: every seat the parent pays for that holds its place now (is_held_seat), started or still to start, so a trial booked ahead is on the profile from booking, as {id, enrollment_id, product}, product being klaviyo_product_document; an ended seat is left out. `seat_records`: every seat the parent pays or paid for, held or ended, in start order, as {id, enrollment_id, participant_id, started_at, ended_at, product, gamer, placed, first_session}: participant_id the seat holder, which the sync records beside the record it writes and never sends; ended_at as stored, an instant still to come on a dated seat whose day has not ended; gamer is null on the parent''s own seat and otherwise {first_name, birth_year, gender} of the participant; placed is whether a placement holding its place (is_held_placement), started or still to start, belongs to a seat holding its place (is_held_seat); first_session is, on a dated seat (seats.session_date), the session the plan holds on its date, and on any other seat the earliest planned session (planned_group_sessions: holidays left out) ending after the seat started, starting before it ended (if it has), and not cancelled for a group the seat was placed in during it (group_placements_during over group_session_starts_at and group_session_ends_at: the session''s register, so a regroup or an end since changes nothing, and a seat placed nowhere then has nothing cancelled for it), searched from the product-local day before its start to 400 days after — as {session_date, starts_at, local_start}, local_start the product-local wall clock without an offset, or null when there is none. A seat deleted before its session is in neither list. A gamer is never more than their first name, birth year, gender and linked games: no last name and no birth month. `waitlist_entries`: every open place in line the parent holds (waitlist_entry_is_open: an entry whose date''s session has ended is left out) as {id, product}, in line order. `subscriptions`: every subscription that has not ended with its seat as {seat_id, current_period_end}. `payments`: {first_at, last_at, lifetime_cents}, lifetime_cents an object of summed amount_cents per currency, refunded duplicates (reservation_duplicate) left out of all three. Gamer facts and the parent''s phone are in it, so it is for the service role alone.';

REVOKE ALL ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Event facts: the gamer's first name, and which seat — on every event
--    about a seat or a place in line, wherever it is filed
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.klaviyo_seat_holder_facts(p_participant_id uuid, p_customer_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object(
           'seat_holder',      CASE WHEN p_participant_id = p_customer_id
                                    THEN 'parent' ELSE 'gamer' END,
           'gamer_first_name', holder.first_name,
           'gamer_birth_year', gp.birth_year,
           'gamer_gender',     gp.gender
         )
    FROM (SELECT 1) AS one
    LEFT JOIN public.gamer_profiles gp
      ON gp.user_id = p_participant_id
     AND p_participant_id <> p_customer_id
    LEFT JOIN public.profiles holder
      ON holder.id = gp.user_id;
$$;

COMMENT ON FUNCTION public.klaviyo_seat_holder_facts(p_participant_id uuid, p_customer_id uuid) IS 'Who holds a seat or a place in line, as a Klaviyo event records it: seat_holder (parent when the participant is the paying customer, gamer otherwise), and the gamer''s first name, birth_year and gender as gamer_first_name, gamer_birth_year and gamer_gender — all three null on a parent''s own. No last name and no birth month. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_seat_holder_facts(p_participant_id uuid, p_customer_id uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.klaviyo_seat_changed() RETURNS trigger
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

  -- A seat written: one enrolled event per seat, on a product of any billing
  -- mode, at the instant it was written — the booking or the admin's act, and
  -- the seat's start on every seat but a trial's, which is written at booking
  -- with its session's start still ahead. The marketing answer was given with the booking, so
  -- only the seat the booking itself confirmed carries it: a promoted seat, an
  -- accepted offer, a switch or a move records null, or the drain would
  -- subscribe a parent who may have unsubscribed since. The UTM tag is the
  -- visit that made the seat's booking, read on every seat written. A dated
  -- seat is booked for one session, whose start a reminder before the session
  -- is built on; every other seat has none. Both events name the seat as
  -- seat_id, the id of its SV Seat record.
  IF TG_OP = 'INSERT' THEN
    -- No row for a seat with no booking, which leaves every answer null.
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    PERFORM public.enqueue_klaviyo_event(
      'enrolled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.created_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'seat_id',          NEW.id,
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE WHEN NEW.start_cause = 'booked'::public.seat_start_cause
                                      THEN v_booking.school_of_gaming_marketing_opt_in
                                 END,
             'session_starts_at', CASE WHEN NEW.session_date IS NOT NULL
                                      THEN (SELECT sp.starts_at
                                              FROM public.planned_session_period(
                                                     NEW.product_id, NEW.session_date
                                                   ) sp)
                                 END
           )
    );
  END IF;

  -- A seat ending: one cancelled event per seat, at its end, with why. A
  -- switch and a move end the seat as a move off the product, which the event
  -- calls moved whichever admin action it was. The booking's tag and answer
  -- belong to the moment of booking, so they are not repeated here. A trial
  -- seat is written with its session's end, and a session running its course
  -- is nobody leaving, so it files no cancelled event; an admin removing the
  -- gamer during it brings that end forward with a cause of its own, which
  -- does.
  IF NEW.ended_at IS NOT NULL
     AND NEW.end_cause <> 'session_over'::public.seat_end_cause
     AND (TG_OP = 'INSERT' OR OLD.end_cause IS DISTINCT FROM NEW.end_cause) THEN
    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.ended_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'seat_id', NEW.id,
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

COMMENT ON FUNCTION public.klaviyo_seat_changed() IS 'Trigger on seats, after an insert, a delete, or an update that ends one: files the seat''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<seat id>` and each with the seat''s id as seat_id. enrolled when a seat is written, on a product of any billing mode, at its created_at — the instant the family booked or the admin acted, which is the seat''s start on every product but a trial, whose seat is written at booking with its session still ahead — with klaviyo_seat_holder_facts, the UTM tag of the seat''s booking and — on a seat started as booked only — its School of Gaming marketing answer (null on every other start, so a promotion, an accepted offer, a switch or a move never re-subscribes), and session_starts_at, the start of the session a dated seat was booked for (planned_session_period on seats.session_date), and null on every other seat. cancelled when a seat ends with a cause other than the one it had, at its ended_at, with klaviyo_seat_holder_facts and its end_cause as reason, except that club_switched and moved are both sent as moved: the seat moved off the product, and the seat started on the other product sends its own enrolled. A trial seat, written with its session''s end (session_over), files no cancelled event: its session running its course is nobody leaving; an admin removing the gamer during it brings the end forward as admin_removed, which does. A deleted seat files only its parent: a trial seat deleted before its session has its cancelled event filed by end_seat, and an erased one is leaving Klaviyo altogether. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_seat_changed() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.klaviyo_waitlist_entry_changed() RETURNS trigger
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

  -- A place in line holds no seat, so seat_id is null on both events: the
  -- seat that may follow sends its own enrolled.
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO v_booking FROM public.bookings WHERE id = NEW.booking_id;
    -- A waitlist join is the booking on this path, so its entry carries the
    -- answer exactly as a seat taken at once does: join_waitlist settles the
    -- booking and files the entry at one instant. An entry a demotion filed
    -- carries the booking of the seat that ended, settled before it, and
    -- records null — whether that seat was ended or, a date not yet started,
    -- deleted. The UTM tag is the visit that made the booking, read on every
    -- filing, as enrolled reads it. A date's entry waits for one session,
    -- whose start it carries as a dated seat's enrolled does; every other
    -- entry has none. The plan holds the date when the entry is filed
    -- (validate_waitlist_entry_date).
    PERFORM public.enqueue_klaviyo_event(
      'waitlisted'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.waitlisted_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object(
             'seat_id',          NULL,
             'utm_source',       v_booking.utm_source,
             'utm_medium',       v_booking.utm_medium,
             'utm_campaign',     v_booking.utm_campaign,
             'utm_content',      v_booking.utm_content,
             'utm_term',         v_booking.utm_term,
             'marketing_opt_in', CASE
                                   WHEN v_booking.settled_at = NEW.waitlisted_at
                                   THEN v_booking.school_of_gaming_marketing_opt_in
                                 END,
             'session_starts_at', CASE WHEN NEW.session_date IS NOT NULL
                                       THEN (SELECT sp.starts_at
                                               FROM public.planned_session_period(
                                                      NEW.product_id, NEW.session_date
                                                    ) sp)
                                  END
           )
    );
  END IF;

  IF NEW.seat_offer_sent_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR OLD.seat_offer_sent_at IS NULL) THEN
    PERFORM public.enqueue_klaviyo_event(
      'seat_offered'::public.klaviyo_event_kind,
      NEW.id, NEW.customer_id, NEW.product_id,
      NEW.seat_offer_sent_at,
      public.klaviyo_seat_holder_facts(NEW.participant_id, NEW.customer_id)
        || jsonb_build_object('seat_id', NULL)
    );
  END IF;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_waitlist_entry_changed() IS 'Trigger on waitlist_entries, after an insert, a delete, or an update of seat_offer_sent_at that changes it: files the entry''s parent in the Klaviyo profile outbox, and files the events it shows, each under the unique id `<kind>:<entry id>` and each with klaviyo_seat_holder_facts of the participant in line and seat_id null, since a place in line holds no seat. waitlisted when an entry is inserted, at its waitlisted_at, with the booking''s UTM tag, its School of Gaming marketing answer when the booking is the waitlist join itself — settled at the entry''s own waitlisted_at, as join_waitlist stamps both — rather than the booking of a seat a demotion ended or deleted, and on an entry waiting for a date (session_date) that date''s session''s start (planned_session_period), as a dated seat''s enrolled carries it; null on every other entry. seat_offered when a seat offer is first stamped on the entry. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_waitlist_entry_changed() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.klaviyo_attendance_marked() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_group_id     uuid;
  v_session_date date;
  v_starts_at    timestamp with time zone;
  v_product_id   uuid;
  v_customer_id  uuid;
  v_seat_id      uuid;
BEGIN
  SELECT gs.group_id, gs.session_date, gs.starts_at, g.product_id
    INTO v_group_id, v_session_date, v_starts_at, v_product_id
    FROM public.group_sessions gs
    JOIN public.product_groups g ON g.id = gs.group_id
   WHERE gs.id = NEW.session_id;

  -- The seat that put the participant on the session's register, and its
  -- customer, whether or not it has moved or ended since; the latest-started
  -- when they held two over one session. With none there is nobody to tell.
  SELECT s.customer_id, s.id
    INTO v_customer_id, v_seat_id
    FROM public.group_placements_during(
           v_group_id,
           public.group_session_starts_at(v_group_id, v_session_date),
           public.group_session_ends_at(v_group_id, v_session_date)
         ) r
    JOIN public.seats s ON s.id = r.seat_id
   WHERE r.participant_id = NEW.participant_id
   ORDER BY s.started_at DESC, s.id
   LIMIT 1;

  IF v_customer_id IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM public.enqueue_klaviyo_event(
    'session'::public.klaviyo_event_kind,
    NEW.id, v_customer_id, v_product_id,
    NEW.recorded_at,
    public.klaviyo_seat_holder_facts(NEW.participant_id, v_customer_id)
      || jsonb_build_object(
           'seat_id',           v_seat_id,
           'attended',          NEW.status = 'present',
           'session_date',      v_session_date,
           'session_starts_at', v_starts_at
         ),
    'session:' || NEW.session_id::text || ':' || NEW.participant_id::text || ':' || NEW.status
  );

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_attendance_marked() IS 'Trigger on session_attendance, after an insert or a change of status: files a session event for the parent of the seat that put the participant on the session''s register (group_placements_during over group_session_starts_at and group_session_ends_at; the latest-started of two; none, nothing filed), under the unique id `session:<session id>:<participant id>:<status>`, occurring at the mark''s recorded_at, with attended, the session''s session_date and session_starts_at, that seat''s id as seat_id, and klaviyo_seat_holder_facts. A deleted mark files nothing. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_attendance_marked() FROM PUBLIC;

COMMENT ON COLUMN public.klaviyo_event_outbox.facts IS 'The facts of the moment, as they stood when the event was filed. enrolled: seat_holder (parent or gamer), gamer_first_name, gamer_birth_year and gamer_gender (null on a parent''s own seat), seat_id (the seat''s), the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the seat''s booking, marketing_opt_in (its school_of_gaming_marketing_opt_in on the booking itself, null on every later activation and on a move), and session_starts_at (the seat''s start on a trial, its booked session''s start; null on every other product). session: attended, session_date, session_starts_at, seat_id (the seat that put the participant on the session''s register), and the same seat_holder, gamer_first_name, gamer_birth_year and gamer_gender. cancelled: the same seat_holder, gamer_first_name, gamer_birth_year and gamer_gender, seat_id (the seat''s), and reason (the seat''s end_reason, or moved when a held seat moved to another product and the event names the product it left). waitlisted: the same seat_holder, gamer_first_name, gamer_birth_year and gamer_gender of the participant in line, seat_id null (a place in line holds no seat), the utm_source, utm_medium, utm_campaign, utm_content and utm_term of the row''s booking, marketing_opt_in (its school_of_gaming_marketing_opt_in on the waitlist join itself, null when a seat is demoted onto the waitlist), and session_starts_at (on an entry waiting for a date, that date''s session''s start; null on every other entry). seat_offered: the same seat_holder, gamer_first_name, gamer_birth_year and gamer_gender, and seat_id null. Empty for account_created.';

-- A dated seat cancelled before its session is deleted, so end_seat files
-- its cancelled event itself; it names the seat as the trigger does.
CREATE OR REPLACE FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_seat                    public.seats;
  v_stripe_subscription_id  text;
  v_session_starts_at       timestamptz;
  v_session_ends_at         timestamptz;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The seat is read again under it, so two concurrent ends see one another,
  -- and a cancel that deleted it meanwhile is seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;

  -- A seat ends once: one gone, or ended by the clock, answers noop, so a
  -- redelivered Stripe deletion writes nothing.
  IF NOT FOUND OR NOT public.is_held_seat(v_seat.ended_at) THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A dated seat is the day of one session, and that session decides: one
  -- that has run its course is left as it ran, its seat ending with the day as
  -- it was written to, since the gamer was booked and the session happened.
  -- The plan holds a held seat's date, which refuse_trial_bookings_off_plan
  -- keeps so.
  IF v_seat.session_date IS NOT NULL THEN
    SELECT sp.starts_at, sp.ends_at INTO v_session_starts_at, v_session_ends_at
      FROM public.planned_session_period(v_seat.product_id, v_seat.session_date) sp;
    IF v_session_ends_at <= now() THEN
      RETURN jsonb_build_object('kind', 'noop');
    END IF;
  END IF;

  -- Not started yet: a dated booking cancelled before its session. The seat
  -- held no place anybody was taught in, so it is deleted with its placement,
  -- and its booking records the cancellation — the family's, or the one an
  -- admin's enrolment wrote, since every dated seat is booked. A move to
  -- another date, or a demotion to a date's line, cancels nothing: the
  -- booking goes on, carried by the seat the move starts or the place in line
  -- the demotion files, so it is left as it is. Klaviyo heard
  -- enrolled when the seat was written, so it hears cancelled now; filed here
  -- because the row that would otherwise announce it is the one being deleted.
  -- A seat on any other product starts when it is written, so none is ever
  -- before its start.
  IF v_session_starts_at > now() THEN
    IF p_cause NOT IN ('moved'::public.seat_end_cause,
                       'demoted_to_waitlist'::public.seat_end_cause) THEN
      UPDATE public.bookings
         SET cancelled_at = now(),
             cancelled_by = p_actor_id
       WHERE id = v_seat.booking_id;
    END IF;

    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      v_seat.id, v_seat.customer_id, v_seat.product_id,
      now(),
      public.klaviyo_seat_holder_facts(v_seat.participant_id, v_seat.customer_id)
        || jsonb_build_object('seat_id', v_seat.id, 'reason', p_cause::text)
    );

    DELETE FROM public.seats WHERE id = p_seat_id;

    RETURN jsonb_build_object(
      'kind', 'cancelled_before_start',
      'product_id', v_product_id,
      'reason', p_cause::text
    );
  END IF;

  SELECT stripe_subscription_id INTO v_stripe_subscription_id
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id;

  -- One instant for all three, now() as every seat writer stamps. The
  -- placement holding the seat's place ends first — an open one, or one
  -- written to run to a trial's end still to come — since a seat may not end
  -- while a placement of it is open or runs past its end.
  UPDATE public.seat_placements
     SET ended_at  = now(),
         end_cause = 'seat_ended',
         ended_by  = p_actor_id
   WHERE seat_id = p_seat_id
     AND (ended_at IS NULL OR ended_at > now());

  UPDATE public.seats
     SET ended_at  = now(),
         end_cause = p_cause,
         ended_by  = p_actor_id
   WHERE id = p_seat_id;

  UPDATE public.family_subscriptions
     SET status   = 'cancelled',
         ended_at = now()
   WHERE seat_id = p_seat_id;

  RETURN jsonb_build_object(
    'kind', 'cancelled',
    'product_id', v_product_id,
    'stripe_subscription_id', v_stripe_subscription_id,
    'reason', p_cause::text
  );
END;
$$;

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless; so does a dated seat (seats.session_date) whose session has ended by now(), which is left to end with its day as it was written to. A dated seat whose session has not started by now() — a booking cancelled before its session — is cancelled: its booking — every dated seat has one, the family''s or the one an admin''s enrolment wrote — gets cancelled_at now() and cancelled_by p_actor_id, except on a move to another date (p_cause moved) or a demotion to a date''s line (p_cause demoted_to_waitlist), whose booking goes on with the seat the move starts or the place in line the demotion files, a Klaviyo cancelled event is filed with klaviyo_seat_holder_facts, the seat''s id as seat_id and p_cause as reason, and the seat is deleted with its placement (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a dated seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat and its placements are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

REVOKE ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Re-filing: everything the seat records read files the parent
-- ---------------------------------------------------------------------------

-- A product's schedule slots and the calendars it follows change its plan,
-- and so every seat record's first session; both rows name the product, as
-- product_translations does. A slot moved to another product files both.
CREATE OR REPLACE FUNCTION public.klaviyo_product_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    PERFORM public.enqueue_klaviyo_parents_of_product(NEW.id);
    RETURN NULL;
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM public.enqueue_klaviyo_parents_of_product(OLD.product_id);
  END IF;
  IF TG_OP = 'INSERT'
     OR (TG_OP = 'UPDATE' AND NEW.product_id IS DISTINCT FROM OLD.product_id) THEN
    PERFORM public.enqueue_klaviyo_parents_of_product(NEW.product_id);
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_product_changed() IS 'Trigger on products (topic, type, billing mode, delivery mode, spoken language, location, dates, zone), product_translations (a name written, changed or removed), schedule_slots (a slot added, removed or changed) and product_holiday_calendars (a calendar followed or given up): files in the Klaviyo profile outbox every parent paying for a seat on the product, live or ended, or holding a waitlist entry on it — both products, for a row moved from one to another. The last two change the product''s plan, which a seat record''s first session is read from. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_product_changed() FROM PUBLIC;

CREATE TRIGGER schedule_slots_klaviyo_written AFTER INSERT OR DELETE ON public.schedule_slots FOR EACH ROW EXECUTE FUNCTION public.klaviyo_product_changed();

CREATE TRIGGER schedule_slots_klaviyo_changed AFTER UPDATE OF product_id, weekday, start_time, duration_minutes ON public.schedule_slots FOR EACH ROW WHEN (((old.product_id IS DISTINCT FROM new.product_id) OR (old.weekday IS DISTINCT FROM new.weekday) OR (old.start_time IS DISTINCT FROM new.start_time) OR (old.duration_minutes IS DISTINCT FROM new.duration_minutes))) EXECUTE FUNCTION public.klaviyo_product_changed();

-- A slot written or deleted files every parent who ever held a seat on its
-- product, so update_product replaces only the slots a save changed: saving a
-- product for its price or its description files nobody.
CREATE OR REPLACE FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer DEFAULT NULL::integer, p_max_age integer DEFAULT NULL::integer, p_is_visible boolean DEFAULT false, p_waitlist_enabled boolean DEFAULT true, p_location_id uuid DEFAULT NULL::uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_seat_count integer DEFAULT NULL::integer, p_schedule_slots jsonb DEFAULT NULL::jsonb, p_prices jsonb DEFAULT NULL::jsonb, p_primary_gedu_fee_cents integer DEFAULT NULL::integer, p_assistant_gedu_fee_cents integer DEFAULT NULL::integer, p_municipality_fee_cents integer DEFAULT NULL::integer, p_material_url text DEFAULT NULL::text, p_tag public.product_tag DEFAULT NULL::public.product_tag, p_region_lock_country text DEFAULT NULL::text, p_required_consent_slugs text[] DEFAULT NULL::text[], p_requires_gamer_creations boolean DEFAULT false, p_invoice_customer_id uuid DEFAULT NULL::uuid, p_holiday_calendar_ids uuid[] DEFAULT NULL::uuid[], p_voice_room_mode public.voice_room_mode DEFAULT 'sogverse'::public.voice_room_mode, p_external_voice_url text DEFAULT NULL::text, p_soft_min_age integer DEFAULT NULL::integer, p_soft_max_age integer DEFAULT NULL::integer) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_price         JSONB;
  v_translation   JSONB;
  v_locales       TEXT[];
  v_material_url  TEXT := NULLIF(btrim(COALESCE(p_material_url, '')), '');
  v_already_run   DATE[];
BEGIN
  PERFORM public.assert_admin();

  -- The product gate lock: this function deletes the product's waitlist, so
  -- it serializes against the writers of seats and waitlist entries
  -- (join_waitlist et al) exactly as they serialize against each other.
  PERFORM 1 FROM public.products WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Read before anything changes, while the plan still holds the sessions:
  -- the refusal at the end names these dates apart.
  v_already_run := public.trial_dates_already_run(ARRAY[p_id]);

  IF p_translations IS NULL OR jsonb_array_length(p_translations) = 0 THEN
    RAISE EXCEPTION 'At least one translation is required'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Every product has at least one weekly slot. The deferred constraint
  -- triggers on products and schedule_slots hold that at commit whoever
  -- writes; refusing here as well names the problem before anything is written.
  IF p_schedule_slots IS NULL OR jsonb_array_length(p_schedule_slots) = 0 THEN
    RAISE EXCEPTION 'At least one schedule slot is required'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Every editable column is assigned on every call, which is why a new column
  -- has to reach this statement in the same change that adds it — a column this
  -- function does not know about is nulled by the next admin edit. `tag` is the
  -- case that shows why the rule needs stating: its parameter is defaulted, so
  -- an omitting caller clears the tag silently and legally. That is the
  -- intended way to clear one; what stops it happening by accident is the wire
  -- schema demanding the field on every update.
  -- `region_lock_country` is the same shape for the same reasons, and a region
  -- lock is editable for a product's whole life on purpose: it gates future
  -- enrolments only and never revisits an existing seat.
  -- `requires_gamer_creations` obeys the same rule with one difference: its
  -- parameter defaults FALSE, not null, because the column is NOT NULL — so an
  -- omitting caller UNFLAGS the product rather than failing, which is the same
  -- "omission clears it" semantics `tag` has, and the same required wire field
  -- is what keeps it deliberate.
  -- `invoice_customer_id` is `tag`'s shape exactly: a defaulted parameter whose
  -- omission clears the club's Fennoa customer, kept deliberate by a
  -- required-nullable wire field. Editable for a club's whole life, because who
  -- buys a club can genuinely change between terms.
  --
  -- The voice room pair is `requires_gamer_creations`' shape: the mode's
  -- parameter defaults to 'sogverse' (the column is NOT NULL) and the link's
  -- to NULL, so an omitting caller puts the product back on a Sogverse room
  -- with no link. Required wire fields keep that deliberate.
  --
  -- `start_date` is the one editable column omission cannot clear: the column
  -- is NOT NULL, so an omitting caller is refused by the column rather than
  -- quietly blanking the date on a club that is already running.
  --
  -- `image_path` is the one editable-looking column this statement must NOT
  -- name: it is derived from image_id by trg_products_apply_image_path, which
  -- runs on this very UPDATE, so assigning it here would only ever write a
  -- value the trigger overwrote a moment later.
  UPDATE public.products SET
    billing_mode             = p_billing_mode,
    topic                    = p_topic,
    min_age                  = p_min_age,
    max_age                  = p_max_age,
    soft_min_age             = p_soft_min_age,
    soft_max_age             = p_soft_max_age,
    for_gamers               = p_for_gamers,
    for_parents              = p_for_parents,
    tag                      = p_tag,
    region_lock_country      = p_region_lock_country,
    spoken_language_code     = p_spoken_language_code,
    location_id              = p_location_id,
    delivery_mode            = p_delivery_mode,
    start_date               = p_start_date,
    end_date                 = p_end_date,
    timezone                 = p_timezone,
    seat_count               = p_seat_count,
    waitlist_enabled         = p_waitlist_enabled,
    registration_opens_at    = p_registration_opens_at,
    is_visible               = p_is_visible,
    primary_gedu_fee_cents   = p_primary_gedu_fee_cents,
    assistant_gedu_fee_cents = p_assistant_gedu_fee_cents,
    municipality_fee_cents   = p_municipality_fee_cents,
    requires_gamer_creations = p_requires_gamer_creations,
    invoice_customer_id      = p_invoice_customer_id,
    voice_room_mode          = p_voice_room_mode,
    external_voice_url       = p_external_voice_url
  WHERE id = p_id;

  -- A product with no waitlist holds no queue. The admin form turns the flag
  -- off two ways — unticking the box, or choosing Unlimited seats, which
  -- derives it false — and the groups panel draws its waitlist column only
  -- while the flag is on, so anything left queued here would be invisible to
  -- every affordance that could promote or remove it. Deleting is the clean
  -- answer rather than the harsh one: the edit that got us here means the
  -- product has seats open, so a dropped family can re-enter through the front
  -- door and land in a BETTER state than the queue they were in (free products
  -- re-enroll instantly; paid ones check out, which is what creates the
  -- subscription a promotion could never have created for them). Promoting
  -- them here instead would grant a free seat on a subscription-billed club.
  --
  -- This is silent by owner decision: no confirmation, no warning, no email.
  -- The triggering edit is expected to be accidental, and the families are told
  -- nothing — a known, accepted impact, recorded here because it is the kind of
  -- thing a future reader will assume was an oversight.
  --
  -- Keyed to the flag's VALUE, not to it changing, so a queue left stranded on
  -- a product whose waitlist is already off is cleared by the next save of
  -- anything at all on the product. A waitlist entry holds no seat and so no
  -- subscription, so every entry goes.
  IF NOT p_waitlist_enabled THEN
    DELETE FROM public.waitlist_entries
     WHERE product_id = p_id;
  END IF;

  -- Cleared means the row goes, so "no lesson material" stays the absence of a
  -- record rather than becoming a row holding NULL.
  IF v_material_url IS NULL THEN
    DELETE FROM public.product_staff_details WHERE product_id = p_id;
  ELSE
    INSERT INTO public.product_staff_details (product_id, material_url)
    VALUES (p_id, v_material_url)
    ON CONFLICT (product_id) DO UPDATE
      SET material_url = EXCLUDED.material_url;
  END IF;

  -- product_translations — UPSERT new set, then DELETE leftovers (the
  -- "≥1 row remains" trigger passes because the new rows are already in
  -- place before any delete fires).
  v_locales := ARRAY[]::TEXT[];

  FOR v_translation IN SELECT * FROM jsonb_array_elements(p_translations)
  LOOP
    INSERT INTO public.product_translations (
      product_id, locale, name, short_description, long_description,
      voice_join_instructions
    )
    VALUES (
      p_id,
      v_translation->>'locale',
      v_translation->>'name',
      COALESCE(v_translation->>'short_description', ''),
      v_translation->>'long_description',
      v_translation->>'voice_join_instructions'
    )
    ON CONFLICT (product_id, locale) DO UPDATE SET
      name              = EXCLUDED.name,
      short_description = EXCLUDED.short_description,
      long_description  = EXCLUDED.long_description,
      voice_join_instructions = EXCLUDED.voice_join_instructions,
      updated_at        = NOW();

    v_locales := array_append(v_locales, v_translation->>'locale');
  END LOOP;

  DELETE FROM public.product_translations
  WHERE product_id = p_id
    AND locale <> ALL (v_locales);

  -- The join instructions are written per locale on the translations,
  -- and belong to the no-room mode alone. A rule across two tables cannot
  -- be a CHECK, so it is enforced here, once the translations are in
  -- place: no room needs instructions in at least one language, and any
  -- other mode carries none.
  IF p_voice_room_mode = 'none' AND NOT EXISTS (
    SELECT 1 FROM public.product_translations
     WHERE product_id = p_id
       AND voice_join_instructions IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'A product with no voice room needs join instructions in at least one language'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_voice_room_mode <> 'none' AND EXISTS (
    SELECT 1 FROM public.product_translations
     WHERE product_id = p_id
       AND voice_join_instructions IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Join instructions belong only to a product with no voice room'
      USING ERRCODE = 'check_violation';
  END IF;

  -- schedule_slots — replace only what changed: a slot the new set no longer
  -- holds, compared on its weekday, start time and length, is deleted, and a
  -- slot of the new set the product does not have yet is inserted. A save that
  -- keeps the schedule writes no slot at all, which matters because a slot
  -- written or deleted files in the Klaviyo outbox every parent who ever held
  -- a seat on the product. Nothing references a slot's id, so a changed slot
  -- is safely a new row. When every slot changes, the product is without a
  -- slot only between these two statements; the constraint trigger that
  -- refuses a slotless product waits for commit, by which time the new set
  -- is in.
  DELETE FROM public.schedule_slots ss
   WHERE ss.product_id = p_id
     AND NOT EXISTS (
           SELECT 1
             FROM jsonb_array_elements(p_schedule_slots) AS n(slot)
            WHERE (n.slot->>'weekday')::SMALLINT         = ss.weekday
              AND (n.slot->>'start_time')::TIME          = ss.start_time
              AND (n.slot->>'duration_minutes')::INTEGER = ss.duration_minutes
         );

  INSERT INTO public.schedule_slots (
    product_id, weekday, start_time, duration_minutes
  )
  SELECT p_id, n.weekday, n.start_time, n.duration_minutes
    FROM (
      SELECT (e.slot->>'weekday')::SMALLINT         AS weekday,
             (e.slot->>'start_time')::TIME          AS start_time,
             (e.slot->>'duration_minutes')::INTEGER AS duration_minutes
        FROM jsonb_array_elements(p_schedule_slots) AS e(slot)
    ) AS n
   WHERE NOT EXISTS (
           SELECT 1
             FROM public.schedule_slots ss
            WHERE ss.product_id       = p_id
              AND ss.weekday          = n.weekday
              AND ss.start_time       = n.start_time
              AND ss.duration_minutes = n.duration_minutes
         );

  -- product_prices — wipe and replace.
  DELETE FROM public.product_prices WHERE product_id = p_id;

  IF p_prices IS NOT NULL THEN
    FOR v_price IN SELECT * FROM jsonb_array_elements(p_prices)
    LOOP
      INSERT INTO public.product_prices (
        product_id, currency, price_cents
      )
      VALUES (
        p_id,
        v_price->>'currency',
        (v_price->>'price_cents')::INTEGER
      );
    END LOOP;
  END IF;

  -- product_required_consents — wipe and replace, through the join
  -- table's single guarded writer. NULL clears the set, which is the only
  -- expressible way to clear one and is why the wire schema demands the field
  -- on every update. Existing consent_acceptances are untouched: dropping a
  -- requirement changes what FUTURE enrolments must agree to and says nothing
  -- about what past ones did agree to.
  PERFORM public.set_product_required_consents(p_id, p_required_consent_slugs);

  -- The holiday calendars the club follows — replaced through that join
  -- table's single guarded writer. NULL clears the set, the consents' shape
  -- exactly, so the wire schema demands the field on every update.
  -- Through the writer's body rather than its guarded entry point, which
  -- would refuse a stranded booking on its own, after this function's slots
  -- and term have changed and so too late to tell which sessions had run.
  PERFORM public.replace_product_holiday_calendars(p_id, p_holiday_calendar_ids);

  -- Last, once the slots, term and calendars are all in place: a change
  -- that takes a booked date away is refused whole.
  PERFORM public.refuse_trial_bookings_off_plan(ARRAY[p_id], v_already_run);

  RETURN p_id;
END;
$$;

COMMENT ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) IS 'Admin-gated product edit: parent row plus replacement of translations, schedule slots, prices, the staff-only material link and the set of consent documents enrolling on it requires, under the product gate lock. It also DELETES the product''s waitlist whenever the saved waitlist_enabled is false — the flag goes off by unticking it or by uncapping, and the groups panel draws its waitlist column only while it is on, so a surviving queue would be invisible to every affordance that could work it. Deletion rather than promotion: promoting would grant seats with no subscription behind them, while the edit itself opens seats, so a dropped family can simply sign up again. It is silent by owner decision — no confirmation, warning or email — and keyed to the flag''s value rather than to it changing, so a queue left stranded on a product whose waitlist is already off is cleared by the next save. A waitlist entry holds no seat and no subscription, so every entry goes. SECURITY DEFINER — waitlist_entries grants authenticated no writes, so the delete cannot run as the caller; the assert_admin() first statement is what authorizes the whole function. It assigns for_gamers/for_parents, which are non-defaulted parameters precisely because this statement assigns every editable column on every call. It also assigns tag, whose parameter IS defaulted — null is a legal tag and no CHECK backstops it, so omission is the only expressible way to clear one, and the required-nullable wire schema is what keeps that deliberate. It assigns region_lock_country the same way, and that column is deliberately editable on a live product: the lock gates future enrolments only, is never re-run against a seat already held, and is enforced in the UI alone because a family''s location is self-attested. start_date is one of two things omission CANNOT clear: it is NOT NULL, so an omitting caller is refused by the column rather than quietly blanking the date on a live product. The schedule slots are the other: p_schedule_slots is defaulted only because Postgres allows no required argument after a defaulted one, and NULL or an empty array is refused before anything is written, because every product keeps at least one weekly slot. Only the slots that changed are replaced, compared on weekday, start time and length: a slot the new set no longer holds is deleted and one it adds is inserted, so a save that keeps the schedule writes no slot, and files no parent in the Klaviyo outbox, which every slot written or deleted does. It happens inside this one transaction, and the deferred constraint trigger that holds the rule checks at commit, so it sees the new set and never the moment between. It does NOT assign image_path and takes no p_image_path: that column is derived from image_id by trg_products_apply_image_path on this very UPDATE, so an assignment here would be overwritten a moment later. p_spoken_language_code is public.spoken_language, an enum rather than a text key into a reference table. p_required_consent_slugs replaces the requirement set through set_product_required_consents — NULL clears it, and past acceptances are never touched, because dropping a requirement changes what future enrolments must agree to and says nothing about what past ones did. It assigns requires_gamer_creations, whose parameter defaults FALSE rather than null because the column is NOT NULL — so an omitting caller unflags the product, the same "omission clears it" semantics tag has, kept deliberate by the required wire field. It assigns invoice_customer_id, the FENNOA CUSTOMER a municipality club is invoiced to — tag''s shape exactly, a defaulted parameter whose omission clears the link, kept deliberate by a required-nullable wire field, and editable for the club''s whole life because who buys a club can change between terms. It is per club and never derived from a location, and chk_products_invoice_customer_only_for_muni refuses one on any other product type. p_holiday_calendar_ids replaces the set of holiday calendars the club follows through replace_product_holiday_calendars, the body of set_product_holiday_calendars without its own refusal — NULL clears it, the shape p_required_consent_slugs has, kept deliberate by a required wire field. The plan follows at once, past months included. It assigns voice_room_mode and external_voice_url on every call: the mode''s parameter defaults to ''sogverse'' and the link''s to null, so an omitting caller resets the product to a Sogverse room with no link, the same "omission clears it" semantics tag has, kept deliberate by required wire fields. Each translation''s voice_join_instructions is replaced with the rest of the translation, and once the set is in place the function refuses mode none with instructions in no translation, and instructions on any translation under another mode — a rule across two tables, so it lives here rather than in a CHECK. It assigns delivery_mode from p_delivery_mode, which is non-defaulted because the column has no resting state for an omitting caller to fall back on; the CHECKs and validate_products_location hold the location and voice-room rules that follow from the mode. It assigns soft_min_age and soft_max_age beside the ages on every call, and the required wire fields are what keep clearing one deliberate. p_soft_min_age and p_soft_max_age are the soft limits beyond the age range, defaulted to NULL like the ages themselves, so omission is how a hard end reaches the column; the CHECKs on products keep each strictly outside its end of the range and refuse one without that end. They are a note to a parent and nothing more: no function refuses a seat on them, or on the range. Last of all it refuses, with P0037 naming the dates, a change that would take away the date of a booking held on a product selling seats by session (refuse_trial_bookings_off_plan) — a slot, term or calendar edit; a slot moved to another time of the same day keeps the date and carries its bookings over — so the admin cancels those bookings first; the dates whose sessions had already run when it began (trial_dates_already_run, read before anything changes) are named apart.';

REVOKE ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) TO authenticated;
GRANT ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) TO service_role;

COMMENT ON TRIGGER trg_schedule_slots_keep_a_session_planned ON public.schedule_slots IS 'Refuses, at commit, a transaction that deletes a product''s slot, moves it to another weekday or another product, and leaves the product it left planning no session (with an end date) or with no slot (without one), unless the product itself is deleted in the same transaction. Deferred, so a replacement of slots (update_product deletes the ones a save drops before it inserts the ones it adds) passes when the new set plans a session by commit.';

CREATE TRIGGER product_holiday_calendars_klaviyo_written AFTER INSERT OR DELETE ON public.product_holiday_calendars FOR EACH ROW EXECUTE FUNCTION public.klaviyo_product_changed();

-- A break moves sessions out of the plan of every club following its calendar.
CREATE FUNCTION public.klaviyo_holiday_break_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_calendar_ids uuid[] := '{}';
  v_product_id   uuid;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    v_calendar_ids := v_calendar_ids || OLD.calendar_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    v_calendar_ids := v_calendar_ids || NEW.calendar_id;
  END IF;

  FOR v_product_id IN
    SELECT DISTINCT phc.product_id
      FROM public.product_holiday_calendars phc
     WHERE phc.calendar_id = ANY (v_calendar_ids)
  LOOP
    PERFORM public.enqueue_klaviyo_parents_of_product(v_product_id);
  END LOOP;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_holiday_break_changed() IS 'Trigger on holiday_breaks, after an insert, a delete, or a change of its calendar or dates: files in the Klaviyo profile outbox every parent paying for a seat, live or ended, or holding a waitlist entry, on a club following the break''s calendar — both calendars, for a break moved from one to another — because a break changes the club''s plan, which a seat record''s first session is read from. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_holiday_break_changed() FROM PUBLIC;

CREATE TRIGGER holiday_breaks_klaviyo_written AFTER INSERT OR DELETE ON public.holiday_breaks FOR EACH ROW EXECUTE FUNCTION public.klaviyo_holiday_break_changed();

CREATE TRIGGER holiday_breaks_klaviyo_changed AFTER UPDATE OF calendar_id, start_date, end_date ON public.holiday_breaks FOR EACH ROW WHEN (((old.calendar_id IS DISTINCT FROM new.calendar_id) OR (old.start_date IS DISTINCT FROM new.start_date) OR (old.end_date IS DISTINCT FROM new.end_date))) EXECUTE FUNCTION public.klaviyo_holiday_break_changed();

-- A session cancelled or restored for a group changes the first session of
-- every seat on that session's register, the only seats it is cancelled for,
-- and whether a place waiting in that date's line is open.
CREATE FUNCTION public.klaviyo_session_cancellation_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_group_id     uuid;
  v_session_date date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_group_id     := OLD.group_id;
    v_session_date := OLD.session_date;
  ELSE
    v_group_id     := NEW.group_id;
    v_session_date := NEW.session_date;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY(
    SELECT s.customer_id
      FROM public.group_placements_during(
             v_group_id,
             public.group_session_starts_at(v_group_id, v_session_date),
             public.group_session_ends_at(v_group_id, v_session_date)
           ) r
      JOIN public.seats s ON s.id = r.seat_id
    UNION
    SELECT w.customer_id
      FROM public.waitlist_entries w
      JOIN public.product_groups g ON g.product_id = w.product_id
     WHERE g.id = v_group_id
       AND w.session_date = v_session_date
  ));
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_session_cancellation_changed() IS 'Trigger on session_cancellations, after an insert or a delete: files in the Klaviyo profile outbox the parent of every seat placed in the group during the cancelled session (group_placements_during over group_session_starts_at and group_session_ends_at), whatever became of the seat since, because a seat record''s first session skips a session cancelled for a group the seat was placed in during it; and the parent of every place waiting in the line for that date on the group''s product, because a cancelled date''s place is no longer open and the profile counts only open places. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_session_cancellation_changed() FROM PUBLIC;

CREATE TRIGGER session_cancellations_klaviyo AFTER INSERT OR DELETE ON public.session_cancellations FOR EACH ROW EXECUTE FUNCTION public.klaviyo_session_cancellation_changed();

-- A placement starting, ending or regrouping changes whether its seat is
-- placed and which sessions' cancellations its first session skips. A placement
-- deleted with its group leaves the seat unplaced; one deleted with its seat
-- finds no seat, and the seat's own delete files the parent.
CREATE FUNCTION public.klaviyo_seat_placement_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_seat_id := OLD.seat_id;
  ELSE
    v_seat_id := NEW.seat_id;
  END IF;

  PERFORM public.enqueue_klaviyo_profiles(ARRAY(
    SELECT s.customer_id FROM public.seats s WHERE s.id = v_seat_id
  ));
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_seat_placement_changed() IS 'Trigger on seat_placements, after an insert, a delete, or a change of its group or bounds: files the parent paying for the placement''s seat in the Klaviyo profile outbox, because a seat record says whether the seat is placed now and its first session skips a session cancelled for the group the placement held during it. A placement deleted with its seat files nobody here; the seat''s delete files the parent. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_seat_placement_changed() FROM PUBLIC;

CREATE TRIGGER seat_placements_klaviyo_written AFTER INSERT OR DELETE ON public.seat_placements FOR EACH ROW EXECUTE FUNCTION public.klaviyo_seat_placement_changed();

CREATE TRIGGER seat_placements_klaviyo_changed AFTER UPDATE OF group_id, started_at, ended_at ON public.seat_placements FOR EACH ROW WHEN (((old.group_id IS DISTINCT FROM new.group_id) OR (old.started_at IS DISTINCT FROM new.started_at) OR (old.ended_at IS DISTINCT FROM new.ended_at))) EXECUTE FUNCTION public.klaviyo_seat_placement_changed();

-- A gamer's first name is on their parents' seat records now. A gamer's
-- profiles row carries it, so the gamer facts trigger takes the profile's id
-- there and the gamer row's user_id everywhere else.
CREATE OR REPLACE FUNCTION public.klaviyo_gamer_fact_changed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF TG_TABLE_NAME = 'profiles' THEN
    PERFORM public.enqueue_klaviyo_parents_of_gamer(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM public.enqueue_klaviyo_parents_of_gamer(OLD.user_id);
  ELSE
    PERFORM public.enqueue_klaviyo_parents_of_gamer(NEW.user_id);
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.klaviyo_gamer_fact_changed() IS 'Trigger on gamer_profiles (gender and birth year), minecraft_accounts and roblox_accounts (a game linked or unlinked), and profiles (a gamer''s first name, which their seat records carry): files each of the gamer''s parents in the Klaviyo profile outbox. Granted to nobody.';

REVOKE ALL ON FUNCTION public.klaviyo_gamer_fact_changed() FROM PUBLIC;

CREATE TRIGGER profiles_klaviyo_gamer_renamed AFTER UPDATE OF first_name ON public.profiles FOR EACH ROW WHEN (((new.role = 'gamer'::public.user_role) AND (old.first_name IS DISTINCT FROM new.first_name))) EXECUTE FUNCTION public.klaviyo_gamer_fact_changed();

-- ---------------------------------------------------------------------------
-- 4. The SV Seat records the sync has written
-- ---------------------------------------------------------------------------

CREATE TABLE public.klaviyo_seat_records (
    seat_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    document_hash text NOT NULL,
    sent_at timestamp with time zone NOT NULL,
    deleted_at timestamp with time zone,
    CONSTRAINT klaviyo_seat_records_pkey PRIMARY KEY (seat_id)
);

CREATE INDEX klaviyo_seat_records_customer_id_idx ON public.klaviyo_seat_records USING btree (customer_id);

CREATE INDEX klaviyo_seat_records_participant_id_idx ON public.klaviyo_seat_records USING btree (participant_id);

COMMENT ON TABLE public.klaviyo_seat_records IS 'One row per SV Seat record the Klaviyo sync has written: a Klaviyo custom object record per seat a parent has ever had, its record id the seat''s id, linked to the parent''s Klaviyo profile. Two jobs. The sync compares a seat record''s content with the hash it last sent and writes the record only when it changed, because a rewrite can start a Klaviyo flow again. And it is the inventory of seat data held in Klaviyo, which has no way to list a profile''s object records, so an erasure reads here which records to delete in Klaviyo by hand — by the parent, or by the gamer who held the seat — and the sync reads here which records of a parent still there name a seat that no longer exists — a trial booking deleted before its session — asks Klaviyo to delete those records, and stamps their rows deleted_at rather than deleting them. NO foreign keys, on purpose: a row must outlive the seat and the parent it names, since it is what says which Klaviyo records may hold their data. A row lives until an erasure deletes the record it names in Klaviyo and then the row. Service role only; RLS on with no policy.';

COMMENT ON COLUMN public.klaviyo_seat_records.seat_id IS 'The seat, which is also the SV Seat record''s id in Klaviyo. Not a foreign key: the row outlives the seat.';

COMMENT ON COLUMN public.klaviyo_seat_records.customer_id IS 'The parent whose Klaviyo profile the record is linked to: the seat''s paying customer. Not a foreign key: the row outlives the parent, and an erasure finds the parent''s records by it.';

COMMENT ON COLUMN public.klaviyo_seat_records.participant_id IS 'Who held the seat: the gamer, or the parent on their own seat. Not a foreign key: the row outlives them. Never sent to Klaviyo; an erasure finds by it the records of an erased gamer whose seat a parent who stays paid for, a seat already deleted included.';

COMMENT ON COLUMN public.klaviyo_seat_records.document_hash IS 'A hash of the record''s content as it was last written to Klaviyo; the sync writes the record again only when the content it would send hashes differently.';

COMMENT ON COLUMN public.klaviyo_seat_records.sent_at IS 'When the record was last written to Klaviyo.';

COMMENT ON COLUMN public.klaviyo_seat_records.deleted_at IS 'Set when the sync asked Klaviyo to delete the record because its seat no longer exists; null while the record stands for a seat. Klaviyo deletes it later than it accepts the job, so an earlier write of the record landing after the delete can bring it back: the row is kept so that an erasure still deletes the record by its id should it reappear. The sync neither sends nor deletes a stamped row''s record again; a write of the record after the stamp — a drain sending from a snapshot read before the seat went — sets it back to null, so the parent''s next sync deletes the record again.';

ALTER TABLE public.klaviyo_seat_records ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.klaviyo_seat_records TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Events still waiting get the new facts
-- ---------------------------------------------------------------------------

-- An event filed before this migration and not yet sent (due, backing off or
-- parked) has the facts its kind had then, which the sync's contract no longer
-- accepts. Each gains the facts the triggers above now file, derived from its
-- source row as they derive them. A key the row already holds is kept, so a
-- row the new triggers filed is left as it is. account_created is untouched.

-- enrolled and cancelled: the seat is the source row, so seat_id is always
-- known. A seat deleted since — erased, or a trial booking cancelled, moved or
-- demoted before its session — leaves gamer_first_name null, which the
-- contract admits.
UPDATE public.klaviyo_event_outbox o
   SET facts = jsonb_build_object(
                 'seat_id',          o.source_id,
                 'gamer_first_name', (SELECT public.klaviyo_seat_holder_facts(s.participant_id, s.customer_id)
                                               -> 'gamer_first_name'
                                        FROM public.seats s
                                       WHERE s.id = o.source_id)
               ) || o.facts
 WHERE o.kind IN ('enrolled'::public.klaviyo_event_kind, 'cancelled'::public.klaviyo_event_kind);

-- session: the seat that put the participant on the session's register, read
-- as klaviyo_attendance_marked reads it.
UPDATE public.klaviyo_event_outbox o
   SET facts = jsonb_build_object(
                 'seat_id',          d.seat_id,
                 'gamer_first_name', public.klaviyo_seat_holder_facts(d.participant_id, o.customer_id)
                                       -> 'gamer_first_name'
               ) || o.facts
  FROM (
    SELECT o2.id AS event_id, sa.participant_id, seat.id AS seat_id
      FROM public.klaviyo_event_outbox o2
      JOIN public.session_attendance sa ON sa.id = o2.source_id
      JOIN public.group_sessions gs ON gs.id = sa.session_id
      CROSS JOIN LATERAL (
        SELECT s.id
          FROM public.group_placements_during(
                 gs.group_id,
                 public.group_session_starts_at(gs.group_id, gs.session_date),
                 public.group_session_ends_at(gs.group_id, gs.session_date)
               ) r
          JOIN public.seats s ON s.id = r.seat_id
         WHERE r.participant_id = sa.participant_id
         ORDER BY s.started_at DESC, s.id
         LIMIT 1
      ) seat
     WHERE o2.kind = 'session'::public.klaviyo_event_kind
  ) d
 WHERE d.event_id = o.id;

-- These predate the seat_id a session event must carry, and their source is
-- gone: the attendance mark was set back to unmarked (which deletes it), or
-- the seat that put the participant on the register no longer exists. With
-- no seat to name there is nothing the contract can accept. A deleted mark
-- sends nothing by design; the notice puts what was dropped in the log.
DO $$
DECLARE
  v_dropped text;
BEGIN
  SELECT string_agg(format('%s %s', e.kind, e.id), ', ' ORDER BY e.id)
    INTO v_dropped
    FROM public.klaviyo_event_outbox e
   WHERE e.kind = 'session'::public.klaviyo_event_kind
     AND NOT e.facts ? 'seat_id';
  IF v_dropped IS NOT NULL THEN
    RAISE NOTICE 'Deleting waiting Klaviyo session events with no seat to name: %', v_dropped;
  END IF;
END;
$$;

DELETE FROM public.klaviyo_event_outbox
 WHERE kind = 'session'::public.klaviyo_event_kind
   AND NOT facts ? 'seat_id';

-- waitlisted and seat_offered: who is in line, read off the waitlist entry,
-- and no seat.
UPDATE public.klaviyo_event_outbox o
   SET facts = public.klaviyo_seat_holder_facts(w.participant_id, w.customer_id)
               || jsonb_build_object('seat_id', NULL)
               || o.facts
  FROM public.waitlist_entries w
 WHERE w.id = o.source_id
   AND o.kind IN ('waitlisted'::public.klaviyo_event_kind, 'seat_offered'::public.klaviyo_event_kind);

-- An entry that left the line (promoted, accepted, declined, left or removed)
-- is deleted, but a waitlist join's SV Waitlisted carries the booking's
-- marketing yes, so its event is recovered rather than dropped: the person in
-- line is the participant of the booking that is the join itself, which
-- klaviyo_waitlist_entry_changed recognises as the parent's booking on the
-- product settled at the entry's waitlisted_at. That instant is the
-- waitlisted event's occurred_at; a seat_offered event borrows it from its
-- entry's waitlisted event when that is still waiting too. Only a booking
-- that is the one such match is taken: two would leave who was in line open.
-- An entry a demotion filed has no booking settled at that instant, and
-- carries no marketing answer either.
UPDATE public.klaviyo_event_outbox o
   SET facts = public.klaviyo_seat_holder_facts(b.participant_id, b.customer_id)
               || jsonb_build_object('seat_id', NULL)
               || o.facts
  FROM public.bookings b
 WHERE o.kind IN ('waitlisted'::public.klaviyo_event_kind, 'seat_offered'::public.klaviyo_event_kind)
   AND NOT o.facts ? 'seat_holder'
   AND b.id = (
         SELECT (array_agg(b2.id))[1]
           FROM public.bookings b2
          WHERE b2.customer_id = o.customer_id
            AND b2.product_id = o.product_id
            AND b2.settled_at = CASE
                                  WHEN o.kind = 'waitlisted'::public.klaviyo_event_kind
                                  THEN o.occurred_at
                                  ELSE (SELECT w.occurred_at
                                          FROM public.klaviyo_event_outbox w
                                         WHERE w.kind = 'waitlisted'::public.klaviyo_event_kind
                                           AND w.source_id = o.source_id)
                                END
         HAVING count(*) = 1
       );

-- What is still underivable predates the seat holder a waitlist event must
-- carry with nothing left to read it from, so the contract cannot accept it.
-- The notice puts each in the log, and how many carried a marketing yes,
-- since that consent is lost with them.
DO $$
DECLARE
  v_dropped text;
  v_opted_in integer;
BEGIN
  SELECT string_agg(format('%s %s', e.kind, e.id), ', ' ORDER BY e.kind, e.id),
         count(*) FILTER (WHERE e.facts -> 'marketing_opt_in' = 'true'::jsonb)
    INTO v_dropped, v_opted_in
    FROM public.klaviyo_event_outbox e
   WHERE e.kind IN ('waitlisted'::public.klaviyo_event_kind, 'seat_offered'::public.klaviyo_event_kind)
     AND NOT e.facts ? 'seat_holder';
  IF v_dropped IS NOT NULL THEN
    RAISE NOTICE 'Deleting waiting Klaviyo waitlist events whose person in line cannot be read (% with marketing_opt_in true): %',
      v_opted_in, v_dropped;
  END IF;
END;
$$;

DELETE FROM public.klaviyo_event_outbox
 WHERE kind IN ('waitlisted'::public.klaviyo_event_kind, 'seat_offered'::public.klaviyo_event_kind)
   AND NOT facts ? 'seat_holder';

DO $$
DECLARE
  v_offenders text;
BEGIN
  SELECT string_agg(format('%s %s', e.kind, e.id), ', ' ORDER BY e.kind, e.id)
    INTO v_offenders
    FROM public.klaviyo_event_outbox e
   WHERE e.kind <> 'account_created'::public.klaviyo_event_kind
     AND NOT e.facts ?& ARRAY['seat_holder', 'gamer_first_name', 'gamer_birth_year',
                              'gamer_gender', 'seat_id'];
  IF v_offenders IS NOT NULL THEN
    RAISE EXCEPTION 'Klaviyo events waiting without the seat facts: %', v_offenders;
  END IF;
END;
$$;
