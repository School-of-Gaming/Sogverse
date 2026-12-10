-- A product with an end date takes bookings until its last planned session
-- ends, whatever its type, and an open-ended club never closes; a product with
-- an end date that plans no session is impossible, and the database enforces
-- it (owner rulings, 2026-12-10).
--
-- The rule had been the product's lifecycle: a signup was accepted while
-- effective_status was pending or running. Those are calendar dates in the
-- product's zone, so an event stayed bookable until local midnight on its day,
-- hours after it had ended. effective_status stays the lifecycle its other
-- readers ask about.
--
-- 1. Every product plans a session. A product with an end date that plans none
--    at all, holidays left out, is a schedule nobody meant: an event whose one
--    slot is not on its date's weekday, a camp whose slots miss every day of
--    its term, a dated club whose every meeting falls in a holiday break it
--    follows. ensure_product_has_a_schedule_slot and its two deferred
--    constraint triggers give way to ensure_product_plans_a_session and four,
--    one on every table a write to which can empty a plan: products (insert,
--    or a change of start_date or end_date), schedule_slots (delete, or a
--    change of product_id or weekday), product_holiday_calendars (a club
--    starting to follow a calendar) and holiday_breaks (a break inserted, or
--    its dates or calendar changed, which checks every club following that
--    calendar whose term the break reaches). A slot inserted, a break deleted
--    or shortened and a calendar given up only add sessions, so none of them
--    fires. An open-ended club keeps the rule it had: at least one schedule
--    slot.
--
-- 2. The booking window is one function, booking_closes_at, a computed field on
--    products so the shop selects it beside the product's own columns. Since
--    a product with an end date always plans a session, it is NULL only for an
--    open-ended club. Both doors a family signs up through ask it:
--    create_booking in place of the lifecycle, and join_waitlist, which had no
--    window at all. seat_offer_deadline asks it too, so an offer lapses when
--    booking closes on every dated product, a club included, rather than on
--    camps and events alone. confirm_booking is not gated: a Checkout started
--    before the close and paid after it is honoured, since refusing it would
--    take the money and leave a refund to be done by hand. Only its comment
--    changes, to say so.
--
-- 3. Constraint triggers judge the rows a transaction writes, never the rows
--    already there, and a dated product planning no session would read as
--    bookable for ever. So the migration refuses to apply over any product that
--    already breaks the rule, which makes it hold for every row.

-- ---------------------------------------------------------------------------
-- 1. Every product plans a session
-- ---------------------------------------------------------------------------

DROP TRIGGER trg_products_require_a_schedule_slot ON public.products;
DROP TRIGGER trg_schedule_slots_keep_one_per_product ON public.schedule_slots;
DROP FUNCTION public.ensure_product_has_a_schedule_slot();

CREATE FUNCTION public.ensure_product_plans_a_session() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_ids uuid[];
  v_product     public.products;
  v_name        text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'products' THEN
      v_product_ids := ARRAY[NEW.id];
    WHEN 'schedule_slots' THEN
      v_product_ids := ARRAY[OLD.product_id];
    WHEN 'product_holiday_calendars' THEN
      v_product_ids := ARRAY[NEW.product_id];
    WHEN 'holiday_breaks' THEN
      -- Lock the calendar before reading who follows it, for a break written
      -- by anything but update_holiday_calendar, which holds the lock from
      -- its first statement, or create_holiday_calendar, whose calendar
      -- nobody can follow before it commits. A club starting to follow it
      -- meanwhile takes a key-share lock on this row through its foreign key,
      -- so either that follow committed first and is read below, or it waits
      -- for this transaction and its own check sees this break. The locks
      -- here are always taken calendar first, then products in id order.
      PERFORM 1 FROM public.holiday_calendars WHERE id = NEW.calendar_id FOR UPDATE;
      SELECT array_agg(phc.product_id)
        INTO v_product_ids
        FROM public.product_holiday_calendars phc
       WHERE phc.calendar_id = NEW.calendar_id;
  END CASE;

  -- Lock each product before reading its plan, in id order. Two transactions
  -- each emptying a product a different way — one deleting a slot, the other
  -- adding a break or moving the term — would otherwise each read the plan
  -- without the other's change and both commit; with the lock the second waits
  -- for the first to commit, and its reads below, fresh statements under READ
  -- COMMITTED, see what the first wrote. Locking a row this transaction
  -- already holds (its own new product, update_product's gate lock) is a
  -- no-op. A product deleted in the same transaction is not found and needs
  -- nothing, its slots and follows cascading with it.
  FOR v_product IN
    SELECT p.*
      FROM public.products p
     WHERE p.id = ANY (v_product_ids)
     ORDER BY p.id
       FOR UPDATE
  LOOP
    IF v_product.end_date IS NULL THEN
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.schedule_slots s WHERE s.product_id = v_product.id
      );
    ELSE
      -- A break outside a follower's term cannot take a session from it. NEW
      -- is read only inside a branch for its own table, since another table's
      -- row has no such field.
      IF TG_TABLE_NAME = 'holiday_breaks' THEN
        CONTINUE WHEN NEW.end_date < v_product.start_date
                   OR NEW.start_date > v_product.end_date;
      END IF;

      CONTINUE WHEN EXISTS (
        SELECT 1
          FROM public.planned_session_dates(v_product.id, v_product.start_date, v_product.end_date)
      );
    END IF;

    -- The refusal reaches an admin verbatim, in the product form or the
    -- holiday calendar editor, so it names the product as they know it: its
    -- English name, or failing that the name in the first of its locales.
    -- The translations create_product writes after the product row are there
    -- by now, at commit.
    SELECT pt.name
      INTO v_name
      FROM public.product_translations pt
     WHERE pt.product_id = v_product.id
     ORDER BY pt.locale <> 'en', pt.locale
     LIMIT 1;

    IF v_product.end_date IS NULL THEN
      RAISE EXCEPTION '"%" has no schedule slot: a club with no end date needs at least one',
                      v_name
        USING ERRCODE = 'check_violation';
    END IF;
    IF TG_TABLE_NAME = 'holiday_breaks' THEN
      RAISE EXCEPTION 'The holiday break from % to % would leave "%" with no session from % to %: a product with an end date needs at least one',
                      NEW.start_date, NEW.end_date, v_name,
                      v_product.start_date, v_product.end_date
        USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION '"%" plans no session from % to %: a product with an end date needs a schedule slot on a weekday its dates reach, outside the holiday breaks it follows',
                    v_name, v_product.start_date, v_product.end_date
      USING ERRCODE = 'check_violation';
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.ensure_product_plans_a_session() IS 'The body of the four deferred constraint triggers that keep every product planning a session: one with an end date plans at least one in its term (planned_session_dates over start_date to end_date is not empty, holiday breaks left out), and an open-ended club has at least one schedule slot. It runs at commit, once for each row event its triggers queued, and refuses the commit with check_violation naming the product by its English name (else its name in the first of its locales), and for a holiday break the break, when a product still existing breaks the rule. Triggered from products (insert, or start_date or end_date written), schedule_slots (delete, or product_id or weekday written: the product the slot left), product_holiday_calendars (insert or update: the following product) and holiday_breaks (insert, or calendar_id, start_date or end_date written: every product following the calendar whose term the break reaches, so a save in a calendar many clubs follow checks each of those once per break row written). Before reading a plan it locks the product row FOR UPDATE, in id order, and for a break it first locks the calendar row, so two transactions emptying one product by different writes run their checks one after the other and the second is refused. Its locks are always taken calendar first, then products in id order. The calendar lock orders a break against a club starting to follow that calendar, whose foreign-key check takes a key-share lock on the calendar row; it matters only for a break written outside update_holiday_calendar, which holds the calendar from its first statement, and create_holiday_calendar, whose calendar nobody can follow before it commits. No DB test covers the races, because the suite reaches the database through REST, which cannot hold two transactions open at once. SECURITY DEFINER because the committing role may have no UPDATE right on products or holiday_calendars to take those locks with, and so that the plan read sees every slot, follow and break rather than the ones that role''s read policies admit.';

REVOKE ALL ON FUNCTION public.ensure_product_plans_a_session() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ensure_product_plans_a_session() TO service_role;

CREATE CONSTRAINT TRIGGER trg_products_keep_a_session_planned
  AFTER INSERT OR UPDATE OF start_date, end_date ON public.products
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ensure_product_plans_a_session();

COMMENT ON TRIGGER trg_products_keep_a_session_planned ON public.products IS 'Refuses, at commit, a transaction that inserts a product, or moves its dates, and leaves it planning no session (with an end date) or with no schedule slot (without one). Deferred, because the slots and the holiday calendars it follows are written after the product they point at.';

CREATE CONSTRAINT TRIGGER trg_schedule_slots_keep_a_session_planned
  AFTER DELETE OR UPDATE OF product_id, weekday ON public.schedule_slots
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ensure_product_plans_a_session();

COMMENT ON TRIGGER trg_schedule_slots_keep_a_session_planned ON public.schedule_slots IS 'Refuses, at commit, a transaction that deletes a product''s slot, moves it to another weekday or another product, and leaves the product it left planning no session (with an end date) or with no slot (without one), unless the product itself is deleted in the same transaction. Deferred, so a wipe-and-replace of the whole set (update_product) passes when the new set plans a session by commit.';

CREATE CONSTRAINT TRIGGER trg_product_holiday_calendars_keep_a_session_planned
  AFTER INSERT OR UPDATE ON public.product_holiday_calendars
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ensure_product_plans_a_session();

COMMENT ON TRIGGER trg_product_holiday_calendars_keep_a_session_planned ON public.product_holiday_calendars IS 'Refuses, at commit, a transaction in which a club with an end date starts following a holiday calendar whose breaks leave it planning no session.';

CREATE CONSTRAINT TRIGGER trg_holiday_breaks_keep_a_session_planned
  AFTER INSERT OR UPDATE OF calendar_id, start_date, end_date ON public.holiday_breaks
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.ensure_product_plans_a_session();

COMMENT ON TRIGGER trg_holiday_breaks_keep_a_session_planned ON public.holiday_breaks IS 'Refuses, at commit, a transaction that adds a holiday break, or moves one, so that a club with an end date following its calendar plans no session; the refusal names the break and the club.';

-- ---------------------------------------------------------------------------
-- 2. Booking closes when the last planned session ends
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.booking_closes_at(public.products) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT CASE
           -- An open-ended club never closes: a decision, not a NULL bound
           -- happening to plan nothing.
           WHEN ($1).end_date IS NULL THEN NULL
           -- When its last planned session ends, so one under way can still be
           -- booked.
           ELSE (SELECT max(planned.ends_at)
                   FROM public.planned_session_dates(($1).id, ($1).start_date, ($1).end_date) AS planned)
         END;
$$;

COMMENT ON FUNCTION public.booking_closes_at(public.products) IS 'The instant this product stops taking bookings, as a computed field: the shop selects booking_closes_at beside the product''s columns, and create_booking and join_waitlist refuse a family''s signup once it has passed. A product is bookable while this is NULL or now() is before it. Every type alike closes when its last planned session ends (the latest ends_at of planned_session_dates over its term, holidays left out), so one can be booked while its last session is under way, and one whose last session is over is closed though effective_status says running until its end date is over in its own zone. A product with an end date always plans a session, which ensure_product_plans_a_session holds at every write, so this is NULL only for an open-ended club, which never closes. Derived on every read, never stored, so a changed slot, term or holiday break moves it at once. SECURITY INVOKER over products, schedule_slots and product_holiday_breaks through planned_session_dates, which every caller, anon included, reads alike, and otherwise decides from the row it is handed — so it answers every caller identically.';

REVOKE ALL ON FUNCTION public.booking_closes_at(public.products) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.booking_closes_at(public.products) TO anon;
GRANT EXECUTE ON FUNCTION public.booking_closes_at(public.products) TO authenticated;
GRANT EXECUTE ON FUNCTION public.booking_closes_at(public.products) TO service_role;

-- A seat offer lapses when booking closes, if that comes before its five days:
-- seat_offer_deadline now asks booking_closes_at rather than restating the
-- window for camps and events, so a dated club's offers follow it too. Only an
-- open-ended club keeps the plain five days. Signature, volatility and grants
-- are as they were.

CREATE OR REPLACE FUNCTION public.seat_offer_deadline(public.waitlist_entries) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  -- LEAST skips a NULL argument, so an open-ended club, whose booking never
  -- closes, keeps the plain five days.
  SELECT LEAST(
           ($1).seat_offer_sent_at + interval '5 days',
           (SELECT public.booking_closes_at(p)
              FROM public.products p
             WHERE p.id = ($1).product_id)
         )
   WHERE ($1).seat_offer_sent_at IS NOT NULL;
$$;

COMMENT ON FUNCTION public.seat_offer_deadline(public.waitlist_entries) IS 'The instant this entry''s seat offer lapses, and the only definition of it: an offer is live while seat_offer_deadline(entry) > now(), and every reader of an offer''s standing — the send, the answer, the expiry claim, the admin dashboard, the groups panel and the family''s own My SOG read — asks this function. NULL when no offer was sent. Otherwise five days after seat_offer_sent_at, cut short to the moment the product stops taking bookings, booking_closes_at: a product with an end date, whatever its type, can be booked until its last planned session ends, while it is running included, and an offer is never stricter than the shop nor outlasts it. An offer on a product whose last session is already over therefore lapses the moment it is sent, since its last session ended before the stamp. An open-ended club never closes, so its offers keep the five days: it runs on, and a place on it is still worth taking. Group cancellations are not consulted: the plan alone decides. A computed field on waitlist_entries, SECURITY INVOKER: it decides from the row the caller''s own RLS handed it and from catalogue facts (products, schedule_slots, holiday breaks) every caller, anon included, reads alike, so it says nothing about an entry the caller could not already see.';

COMMENT ON COLUMN public.waitlist_entries.seat_offer_sent_at IS 'When a seat offer was last sent to this entry, truncated to milliseconds. NULL on an entry never offered a seat. The offer is LIVE while seat_offer_deadline(entry) > now(), the one definition of when it lapses: five days after this stamp, or sooner when the product''s booking closes first. The millisecond truncation is load-bearing rather than cosmetic — the emailed token is signed over this exact instant and compared back through JavaScript, whose Date cannot represent microseconds.';

-- The two offer writers name the deadline in their comments; only those
-- change. CREATE OR REPLACE keeps their privileges as they were.

CREATE OR REPLACE FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product        public.products;
  v_product_id     uuid;
  v_entry          public.waitlist_entries;
  v_deadline       timestamptz;
  v_group_count    integer;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Waitlist entry not found' USING ERRCODE = 'P0002';
  END IF;

  -- The product gate lock, the same one every other waitlist transition takes.
  -- It serializes two admins pressing Invite on the same entry at once, which
  -- is what makes the live-offer test below decide the replay rather than
  -- racing.
  SELECT * INTO v_product FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- Re-read under the lock: a promotion or a leave can land between the two.
  -- The entry having gone is not an error: the admin is looking at a snapshot,
  -- and the panel refetches rather than arguing.
  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A seat offer says "come and join us", with no invoice attached and nothing
  -- for the family to agree to beyond turning up. On a paid product that
  -- sentence would be false — accepting would seat them with no subscription
  -- behind the seat — so the offer exists only where a seat costs the family
  -- nothing: free products, and the municipality clubs we invoice the
  -- municipality for.
  --
  -- Asked through `public.is_no_charge` rather than spelled out as an IN-list,
  -- so the two-versus-paid question has ONE spelling in this database:
  -- widening the no-charge set must not leave this gate behind. None of the
  -- other seat-offer functions needs the helper (`respond_seat_offer`
  -- deliberately never reads billing mode at all, and the dashboard's
  -- live-offer read asks about offers, not about price).
  IF NOT public.is_no_charge(v_product.billing_mode) THEN
    RAISE EXCEPTION 'seat offers are only made on no-charge products'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Accepting has to place the child somewhere, and the family is never asked
  -- to choose. One group is the only arrangement where the answer is
  -- unambiguous, so it is the only arrangement that may be offered — an admin
  -- with two groups makes the placement decision themselves, by dragging.
  SELECT count(*) INTO v_group_count
    FROM public.product_groups
   WHERE product_id = v_product_id;
  IF v_group_count <> 1 THEN
    RAISE EXCEPTION 'product % has % groups; a seat offer needs exactly one',
                    v_product_id, v_group_count
      USING ERRCODE = 'check_violation';
  END IF;

  -- A live offer already stands. Answer with the stamp that is actually on the
  -- entry and flag the replay: `idempotent` is the only thing telling a
  -- double-click apart from a first send, and the mail keys on it — exactly the
  -- signal `join_waitlist` returns for the same reason. Note what it does NOT
  -- do: it does not refresh the deadline. A family looking at a mail with a
  -- date on it must not have that date moved under them by an admin pressing a
  -- button twice. Live means seat_offer_deadline, the one definition.
  v_deadline := public.seat_offer_deadline(v_entry);
  IF v_deadline > now() THEN
    RETURN jsonb_build_object(
      'kind',              'offered',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id,
      'customer_id',       v_entry.customer_id,
      'participant_id',    v_entry.participant_id,
      'sent_at',           v_entry.seat_offer_sent_at,
      'deadline',          v_deadline,
      'idempotent',        TRUE
    );
  END IF;

  -- No offer, or an expired one. An expired offer is re-offerable outright: the
  -- family did not answer, the seat is still open, and asking again is the
  -- whole point. The old notification stamp goes with it, so a second silence
  -- notifies staff a second time.
  --
  -- date_trunc('milliseconds', …): the token is signed over this instant and
  -- compared back through a JavaScript Date, which cannot hold microseconds.
  UPDATE public.waitlist_entries
     SET seat_offer_sent_at             = date_trunc('milliseconds', now()),
         seat_offer_expiry_notified_at  = NULL
   WHERE id = p_waitlist_entry_id
  RETURNING * INTO v_entry;

  -- An offer is never born lapsed. A product whose last planned session has
  -- ended has nothing to invite a family to, and its deadline is already past;
  -- the raise rolls the stamp back with it, so the entry is left exactly as it
  -- was.
  v_deadline := public.seat_offer_deadline(v_entry);
  IF v_deadline <= now() THEN
    RAISE EXCEPTION 'product % has no session left to offer a seat on', v_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN jsonb_build_object(
    'kind',              'offered',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id',        v_product_id,
    'customer_id',       v_entry.customer_id,
    'participant_id',    v_entry.participant_id,
    'sent_at',           v_entry.seat_offer_sent_at,
    'deadline',          v_deadline,
    'idempotent',        FALSE
  );
END;
$$;

COMMENT ON FUNCTION public.send_seat_offer(p_waitlist_entry_id uuid) IS 'Offer an open seat to one waitlist entry, under the product gate lock. Refuses anything but a no-charge product (free or external_contract) and anything but exactly one group — accepting has to place the child, and the family is never asked to choose. Stamps the entry''s seat_offer_sent_at with now() truncated to MILLISECONDS, which is load-bearing: the emailed token is signed over the entry id and that exact instant and compared back through a JavaScript Date, which cannot hold microseconds. Returns kind=offered with waitlist_entry_id, product_id, customer_id, participant_id, the stored stamp as sent_at (never the caller''s idea of it) deadline — the instant the offer lapses, from seat_offer_deadline: five days after sent_at, or sooner when the product''s booking closes first — and idempotent — false only on the call that wrote a stamp, true when a LIVE offer (seat_offer_deadline > now()) was already standing. The mail keys on idempotent = false, the same signal join_waitlist returns for the same reason; a replay deliberately does not refresh the deadline, because a family reading a date in their inbox must not have it moved. An EXPIRED offer is re-offerable and clears the old expiry-notification stamp with it. An offer is never born lapsed: on a product whose last planned session has ended, it raises check_violation, which rolls the stamp back and leaves the entry as it was. An entry that does not exist raises P0002; one that went between the first read and the lock answers kind=noop. No EXECUTE grant to authenticated: the admin route calls it through the service-role client, having established the admin''s identity itself.';

CREATE OR REPLACE FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamp with time zone, p_accept boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id        uuid;
  v_locked_product_id uuid;
  v_entry             public.waitlist_entries;
  v_group_id          uuid;
  v_group_count       integer;
  v_within_window     boolean;
  v_seat_id           uuid;
  v_enrollment_id     uuid;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The same gate lock, so an admin drag-promoting this very entry and a
  -- parent pressing Accept cannot both write it. The id is selected rather than
  -- any column of interest because the lock is the whole point of the
  -- statement: there is no stored status to carry back, the product's
  -- lifecycle being derived from dates nobody is racing us to write.
  SELECT id INTO v_locked_product_id
    FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- THE ONE FACT AN HONOURED INVITE ALWAYS REQUIRES: the product still exists.
  -- Everything else about the offer is grandfathered — the terms it went out
  -- on survive an admin's edit, because we asked and they said yes. The
  -- product's own existence is not one of those terms: an invitation to
  -- something that is gone is an invitation to nothing.
  --
  -- NOT FOUND is reachable even though the entry was found a statement ago:
  -- waitlist_entries.product_id cascades on delete, so a product dropped
  -- between the two takes the entry with it and this lock finds nothing.
  --
  -- It answers `stale`, which is the outcome every other "this is no longer
  -- open" case already produces — deliberately not a new kind. THIS IS ALSO THE
  -- ONE REFUSAL THAT STAYS GENERIC ALL THE WAY OUT. A `stale` answer is re-read
  -- against the entry by the caller, and every shape that means the offer was
  -- consumed — accepted, promoted, declined, withdrawn, superseded — resolves
  -- to `used`. An entry still holding this exact offer inside its window cannot
  -- be any of those, so it is this guard that refused, and it resolves to the
  -- generic `invalid` instead.
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'stale');
  END IF;

  -- The whole entry, the notified stamp included, is read HERE: the DELETE
  -- below takes it with it, and after that nothing can tell whether staff were
  -- ever told this offer went unanswered. The read is deliberately unlocked
  -- against a concurrent sweep; the worst case is one duplicate staff mail.
  SELECT * INTO v_entry
    FROM public.waitlist_entries
   WHERE id = p_waitlist_entry_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The compare-and-swap, and the whole of this feature's replay protection.
  -- Every way an offer ends moves this value: accepting and declining delete
  -- the entry, re-offering replaces the stamp. So a link, a stale tab and a
  -- second click all fail here rather than in a revocation table that does not
  -- exist. `IS DISTINCT FROM` because a NULL stamp must compare unequal to
  -- everything rather than swallow the test three-valued.
  IF v_entry.seat_offer_sent_at IS NULL
     OR v_entry.seat_offer_sent_at IS DISTINCT FROM p_offer_sent_at THEN
    RETURN jsonb_build_object('kind', 'stale');
  END IF;

  -- The window is enforced HERE and not only in the token, because the in-app
  -- path carries no token at all: a parent pressing Accept on their My SOG card
  -- names an entry and nothing else.
  --
  -- THE WINDOW BINDS ACCEPT AND NOTHING ELSE, AND THAT ASYMMETRY IS THE POINT
  --
  -- The deadline exists to stop a seat being claimed after we have given up
  -- waiting and offered it to somebody else. Nothing about that reasoning
  -- reaches a DECLINE: a family saying "we cannot come" is giving something
  -- back, and there is no hour of the day when we would rather not know. A
  -- refusal there would be the database insisting a family keep a place they
  -- have just told us they do not want, purely because they answered late.
  --
  -- So the window is read once into a flag and tested only on the accept side.
  -- The flag rides back on the DECLINE result because the ROUTE has to tell an
  -- answer that beat the deadline from one that did not, even though the family
  -- does not. It is computed here rather than by the caller because this
  -- transaction is the only place the stamp and the clock are read together
  -- under the lock. The deadline is seat_offer_deadline, the one definition:
  -- five days, or sooner when the product's booking closes first.
  v_within_window := public.seat_offer_deadline(v_entry) > now();

  IF p_accept AND NOT v_within_window THEN
    RETURN jsonb_build_object(
      'kind',              'expired',
      'waitlist_entry_id', p_waitlist_entry_id,
      'product_id',        v_product_id
    );
  END IF;

  -- Either answer takes the entry out of the line, which is a place given up
  -- on decline and a seat taken on accept — and the entry goes before a seat
  -- can start, since no seat starts beside an entry.
  DELETE FROM public.waitlist_entries WHERE id = p_waitlist_entry_id;

  IF p_accept THEN
    -- The single group, resolved again at answer time rather than trusted from
    -- send time: an admin may have added or removed one while the family was
    -- deciding. If the answer is no longer unambiguous the seat is STILL
    -- granted and simply lands unassigned — we asked, they said yes, and a
    -- placement question is ours to sort out, not a reason to refuse them.
    SELECT count(*) INTO v_group_count
      FROM public.product_groups
     WHERE product_id = v_product_id;

    IF v_group_count = 1 THEN
      SELECT id INTO v_group_id
        FROM public.product_groups
       WHERE product_id = v_product_id;
    END IF;

    -- No seat-count gate, deliberately — the same capacity override
    -- promote_from_waitlist makes, with a stronger claim behind it: this seat
    -- was offered by name and accepted. A product that refilled in the meantime
    -- goes one over rather than taking back an invitation. The entry's customer
    -- accepted, so they started the seat, which carries the entry's booking.
    SELECT st.seat_id, st.enrollment_id INTO v_seat_id, v_enrollment_id
      FROM public.start_seat(
        v_product_id, v_entry.participant_id, v_entry.customer_id,
        v_entry.booking_id, 'seat_offer_accepted', v_entry.customer_id, v_group_id
      ) st;

    RETURN jsonb_build_object(
      'kind',              'accepted',
      'waitlist_entry_id', p_waitlist_entry_id,
      'seat_id',           v_seat_id,
      'enrollment_id',     v_enrollment_id,
      'product_id',        v_product_id,
      'group_id',          v_group_id,
      'customer_id',       v_entry.customer_id,
      'participant_id',    v_entry.participant_id
    );
  END IF;

  -- Declining gives up the place in line, exactly as leave_my_waitlist_spot
  -- does — a family who cannot come has no queue position to keep warm, and the
  -- staff mail this triggers is what turns their answer into the next family's
  -- invitation. Reachable after the window has closed as well as inside it,
  -- which is the whole of the asymmetry above. The two flags tell the caller
  -- which of the two it just did AND whether anybody has already been told this
  -- offer lapsed — and after the DELETE neither question has an answer left
  -- anywhere, because the entry that held both is gone.
  RETURN jsonb_build_object(
    'kind',              'declined',
    'waitlist_entry_id', p_waitlist_entry_id,
    'product_id',        v_product_id,
    'customer_id',       v_entry.customer_id,
    'participant_id',    v_entry.participant_id,
    'within_window',     v_within_window,
    'already_notified',  v_entry.seat_offer_expiry_notified_at IS NOT NULL
  );
END;
$$;

COMMENT ON FUNCTION public.respond_seat_offer(p_waitlist_entry_id uuid, p_offer_sent_at timestamp with time zone, p_accept boolean) IS 'A family''s answer to a seat offer on a waitlist entry, under the product gate lock. Compare-and-swap on p_offer_sent_at against the entry''s stored stamp: every way an offer ends moves that value or takes the entry away, so a used link, a stale tab and a superseded offer all come back ''stale'' (or ''not_found'' once the entry is gone) with no revocation table anywhere. The window — live while seat_offer_deadline(entry) > now(): five days, or sooner when the product''s booking closes first — is re-checked here rather than trusted from the token, because the in-app path (a parent pressing Accept in My SOG) carries no token. THE WINDOW BINDS ACCEPT ALONE; an accept after it answers kind=expired with waitlist_entry_id and product_id and writes nothing. A DECLINE succeeds for as long as the entry exists, late or not: the deadline is there to stop a seat being claimed after we have offered it elsewhere, and none of that reasoning reaches a family giving a place back. THE DECLINED RESULT CARRIES TWO FLAGS AND THEY ANSWER DIFFERENT QUESTIONS. within_window says the answer beat the deadline. already_notified says seat_offer_expiry_notified_at was set when we read it — read before the DELETE, because the DELETE takes the column with it. The caller mails on within_window OR NOT already_notified, which skips the mail only where the no-response mail demonstrably went: expiry here is OBSERVED rather than scheduled, so an offer nobody looked at between its deadline and a late answer was never reported. The already_notified read is deliberately not locked against a concurrent sweep, so the worst case is one duplicate staff mail, which is the recoverable direction. THE PRODUCT IS RE-CHECKED BY ID ON THE LOCK: a MISSING product answers ''stale'' and grants nothing. That is the boundary of this function''s grandfathering — the TERMS the offer went out on survive an admin''s edit (the billing mode is deliberately not re-read), but the product''s own existence is not a term. That guard is also the one refusal that stays generic all the way out to the reader: every other ''stale'' resolves to ''used'' when the caller re-reads the entry, and only an entry still holding this exact live offer resolves to ''invalid''. ACCEPT deletes the entry and starts the seat through start_seat — cause seat_offer_accepted, started_by the entry''s customer, carrying the entry''s booking, in the participant''s enrollment (created if it is their first) — placed in the product''s single group, resolved again at answer time; if the product no longer has exactly one group the seat is still granted and lands unassigned. It answers kind=accepted with waitlist_entry_id, seat_id, enrollment_id, product_id, group_id, customer_id and participant_id. There is no seat-count gate, deliberately: the same capacity override promote_from_waitlist makes, with a stronger claim behind it. DECLINE deletes the entry, matching leave_my_waitlist_spot, and answers kind=declined with waitlist_entry_id, product_id, customer_id, participant_id and the two flags, because none of it can be read afterwards. No EXECUTE grant to authenticated: the public landing route has no session to guard on — the signed token is the authorization — and the in-app route establishes the parent''s ownership before calling.';

-- The signup door: the window replaces the lifecycle gate. Otherwise unchanged;
-- CREATE OR REPLACE keeps its privileges as they were.

CREATE OR REPLACE FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product               public.products;
  v_closes_at             TIMESTAMPTZ;
  v_seats_taken           INTEGER;
  v_is_parent             BOOLEAN;
  v_booking_id            UUID;
  v_open_sessions         JSONB;
  v_confirmed             JSONB;
BEGIN
  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- WHO IS IN THE SEAT, and whether this product admits them.
  --
  -- Plain `=`, deliberately not `IS NOT DISTINCT FROM`: two NULL ids are not a
  -- self seat, they are a caller with nothing to say, and the NULL comparison
  -- drops them into the ELSE branch where the parent-link check refuses them.
  -- Fail-closed falls out of the operator rather than out of a guard somewhere
  -- above.
  IF p_participant_id = p_customer_id THEN
    -- The adult's own seat. This function has no auth.uid() (service_role
    -- only), so "self" can only mean participant = the customer the route
    -- pinned to the session user — which is the same footing the parent-link
    -- check has always stood on.
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    -- Somebody else's seat. The parent-link requirement is what keeps "a
    -- parent can never enroll another adult" true: an unlinked adult fails here
    -- exactly as an unlinked child does.
    SELECT EXISTS (
      SELECT 1 FROM public.parent_gamer
      WHERE parent_id = p_customer_id AND gamer_id = p_participant_id
    ) INTO v_is_parent;
    IF NOT v_is_parent THEN
      RAISE EXCEPTION 'customer % is not the parent of gamer %', p_customer_id, p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;

    IF NOT v_product.for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- The booking window, booking_closes_at: open until the product's last
  -- session ends, and for ever on an open-ended club.
  v_closes_at := public.booking_closes_at(v_product);
  IF v_closes_at IS NOT NULL AND now() >= v_closes_at THEN
    RAISE EXCEPTION 'product is not accepting signups: booking has closed'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_product.registration_opens_at IS NOT NULL
     AND v_product.registration_opens_at > NOW() THEN
    RAISE EXCEPTION 'registration has not yet opened'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_currency NOT IN ('eur', 'gbp', 'usd') THEN
    RAISE EXCEPTION 'unsupported currency: %', p_currency
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_purchase_shape NOT IN (
    'subscription_monthly', 'single_payment', 'free', 'external'
  ) THEN
    RAISE EXCEPTION 'unsupported purchase shape: %', p_purchase_shape
      USING ERRCODE = 'check_violation';
  END IF;

  -- The already-enrolled gate. It has to refuse exactly what confirm_booking
  -- conflicts on — a seat that holds its place, or a place in line — or a
  -- signup can pass here, take the parent's money, and then be refused at
  -- confirmation with nothing to show for it.
  IF EXISTS (
    SELECT 1 FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND public.is_held_seat(s.ended_at)
  ) THEN
    RAISE EXCEPTION 'gamer % already holds a seat on this product', p_participant_id
      USING ERRCODE = 'unique_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.waitlist_entries w
     WHERE w.product_id = p_product_id
       AND w.participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'gamer % is already on this product''s waitlist', p_participant_id
      USING ERRCODE = 'unique_violation';
  END IF;

  -- Seat-count gate, for every shape, so an explicit cap on a no-charge product
  -- (the schema permits it, incl. municipality clubs) is honored. A parent's own
  -- seat counts here like anybody else's: the cap is on seats, not on children.
  IF v_product.seat_count IS NOT NULL THEN
    v_seats_taken := public.count_held_seats(p_product_id);
    IF v_seats_taken >= v_product.seat_count THEN
      RETURN jsonb_build_object('kind', 'full');
    END IF;
  END IF;

  -- THE ENROLMENT CONDITIONS. Every gate above has passed and a seat is
  -- available, so this signup is one the platform will accept — which is
  -- precisely when the product's required consents bind. Raises check_violation
  -- naming any document the caller did not agree to; otherwise writes one
  -- acceptance row per required document at that document's current version.
  -- Runs for EVERY purchase shape, the paid ones included: the parent agreed
  -- here, so the record belongs here. A no-op for the overwhelming majority of
  -- products, which require nothing.
  --
  -- The customer is BOTH the agreeing party and the actor on this path:
  -- a parent enrolling their own child ticked the boxes themselves, which is
  -- exactly what distinguishes these rows from the ones an admin writes through
  -- admin_enroll_participant.
  PERFORM public.record_required_consents(
    p_product_id, p_customer_id, p_participant_id, p_customer_id,
    p_consented_documents
  );

  IF p_purchase_shape = 'free' AND v_product.billing_mode <> 'free' THEN
    RAISE EXCEPTION 'product is not free'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Municipality clubs are invoiced off-platform: no Stripe, nothing to confirm
  -- later. Gated on billing_mode so a paid product can never be registered
  -- without payment.
  IF p_purchase_shape = 'external' AND v_product.billing_mode <> 'external_contract' THEN
    RAISE EXCEPTION 'product is not externally contracted'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Read before the new booking exists, so these are the OTHER bookings' Sessions.
  -- By (product, participant): a second guardian booking the same child counts.
  SELECT COALESCE(jsonb_agg(b.stripe_checkout_session_id), '[]'::jsonb)
    INTO v_open_sessions
    FROM public.bookings b
    WHERE b.product_id = p_product_id
      AND b.participant_id = p_participant_id
      AND b.status = 'pending'
      AND b.stripe_checkout_session_id IS NOT NULL
      AND b.checkout_closes_at > now();

  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, purchase_shape, currency,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    school_of_gaming_marketing_opt_in
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, p_purchase_shape, p_currency,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in
  )
  RETURNING id INTO v_booking_id;

  IF p_purchase_shape IN ('free', 'external') THEN
    v_confirmed := public.confirm_booking(v_booking_id);
    RETURN jsonb_build_object(
      'kind', CASE p_purchase_shape WHEN 'free' THEN 'free_active' ELSE 'external_active' END,
      'seat_id', v_confirmed->'seat_id',
      'enrollment_id', v_confirmed->'enrollment_id'
    );
  END IF;

  -- Paid shapes. The booking waits for the money and holds no seat. The caller
  -- expires the open Sessions listed here and creates the new one.
  RETURN jsonb_build_object(
    'kind', 'pending',
    'booking_id', v_booking_id,
    'open_checkout_sessions', v_open_sessions
  );
END;
$$;

COMMENT ON FUNCTION public.create_booking(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_purchase_shape text, p_currency text, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) IS 'The family self-enrollment gate: validates one signup against the product (audience, the booking window booking_closes_at, registration opening, currency, purchase shape, a seat that holds its place or a waitlist entry already there, seat cap), records the required consents and writes the booking with the parent''s UTM tag and School of Gaming answer. Free and external bookings are settled in the same transaction and return kind=free_active or kind=external_active with the seat_id and enrollment_id confirm_booking started. Paid shapes return kind=pending with booking_id and open_checkout_sessions, the session ids of any other pending booking for this product and participant whose Session is still open, for the route to expire; the seat waits for the Stripe webhook to call confirm_booking, and a pending booking holds no seat. A full product (count_held_seats at the cap) returns kind=full before any of it, because nobody enrolled. Holds the product row FOR UPDATE from its first statement, which is what makes the seat-cap count race-free against a concurrent signup. record_required_consents runs for EVERY purchase shape, because the parent agreed here, and an acceptance behind an abandoned Checkout is a harmless true statement; it names p_customer_id as accepted_by as well as customer, which tells these rows apart from the ones admin_enroll_participant writes. service_role only: this function has no auth.uid() and trusts the calling route to have pinned p_customer_id to the session user, and to pass the UTM tag only under marketing cookie consent.';

-- The queue door: the same window, after the waitlist check. Otherwise
-- unchanged; CREATE OR REPLACE keeps its privileges as they were.

CREATE OR REPLACE FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[] DEFAULT NULL::text[], p_utm_source text DEFAULT NULL::text, p_utm_medium text DEFAULT NULL::text, p_utm_campaign text DEFAULT NULL::text, p_utm_content text DEFAULT NULL::text, p_utm_term text DEFAULT NULL::text, p_school_of_gaming_marketing_opt_in boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product           public.products;
  v_entry_id          UUID;
  v_entry_ts          TIMESTAMPTZ;
  v_seat_id           UUID;
  v_position          INTEGER;
  v_booking_id        UUID;
  v_is_parent         BOOLEAN;
  v_closes_at         TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_product FROM public.products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Same audience gate as create_booking, and for the same reason: a
  -- queue is a promise of a seat, so it has to refuse exactly the seats the
  -- signup path would. See that function for why `=` rather than
  -- `IS NOT DISTINCT FROM`, and for why the parent-link arm is what keeps a
  -- parent from enrolling another adult.
  IF p_participant_id = p_customer_id THEN
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.parent_gamer
      WHERE parent_id = p_customer_id AND gamer_id = p_participant_id
    ) INTO v_is_parent;
    IF NOT v_is_parent THEN
      RAISE EXCEPTION 'customer % is not the parent of gamer %', p_customer_id, p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;

    IF NOT v_product.for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NOT v_product.waitlist_enabled THEN
    RAISE EXCEPTION 'waitlist is not enabled for this product'
      USING ERRCODE = 'check_violation';
  END IF;

  -- The booking window create_booking enforces: a place in line is a promise
  -- of a seat, so it closes when signing up does.
  v_closes_at := public.booking_closes_at(v_product);
  IF v_closes_at IS NOT NULL AND now() >= v_closes_at THEN
    RAISE EXCEPTION 'product is not accepting signups: booking has closed'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Idempotency: a place already in line, or a seat held now, is returned
  -- as-is, flagged so the caller can tell this apart from the INSERT below. An
  -- ended seat is history and does not count.
  SELECT id, waitlisted_at INTO v_entry_id, v_entry_ts
    FROM public.waitlist_entries
   WHERE product_id = p_product_id
     AND participant_id = p_participant_id;
  IF FOUND THEN
    SELECT COUNT(*) INTO v_position
      FROM public.waitlist_entries
     WHERE product_id = p_product_id
       AND (waitlisted_at < v_entry_ts
            OR (waitlisted_at = v_entry_ts AND id <= v_entry_id));
    RETURN jsonb_build_object(
      'waitlist_entry_id', v_entry_id,
      'seat_id', NULL,
      'waitlist_position', v_position,
      'status', 'waitlisted',
      'idempotent', TRUE
    );
  END IF;

  -- A seat that holds its place, as the gate in create_booking reads it: a seat
  -- started while this call queued on the lock counts.
  SELECT s.id INTO v_seat_id
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.participant_id = p_participant_id
     AND public.is_held_seat(s.ended_at);
  IF FOUND THEN
    -- Already holds a seat — not on the waitlist.
    RETURN jsonb_build_object(
      'waitlist_entry_id', NULL,
      'seat_id', v_seat_id,
      'waitlist_position', 0,
      'status', 'active',
      'idempotent', TRUE
    );
  END IF;

  -- THE ENROLMENT CONDITIONS, below the idempotency return so a replay
  -- records nothing: the same enrolment agreed once. Raises check_violation
  -- naming any required document the caller did not agree to; otherwise writes
  -- one acceptance row per required document at its current version. Joining a
  -- queue IS the enrolment moment on this path — meeting the conditions for the
  -- first time at promotion would ask a family to agree at the moment they are
  -- least able to decline.
  --
  -- The customer is both the agreeing party and the actor, for the
  -- reason create_booking states.
  PERFORM public.record_required_consents(
    p_product_id, p_customer_id, p_participant_id, p_customer_id,
    p_consented_documents
  );

  -- Stamp the join time; order is derived from it, never stored as a rank.
  -- clock_timestamp(), NOT now(): now() is transaction_timestamp() (frozen at
  -- transaction start), so concurrent joins serialized on the gate lock can
  -- carry equal/inverted stamps and both compute rank 1. clock_timestamp()
  -- reads the wall clock at this statement — which runs under the lock, after
  -- the prior joiner committed — so stamps are monotonic with real join order.
  v_entry_ts := clock_timestamp();

  -- The request and its answers. Settled from the start, because there is no
  -- money to wait for, and with no purchase shape or currency for the same
  -- reason, which is what keeps it from reading as a payment marker.
  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, status, settled_at,
    utm_source, utm_medium, utm_campaign, utm_content, utm_term,
    school_of_gaming_marketing_opt_in
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, 'settled', v_entry_ts,
    p_utm_source, p_utm_medium, p_utm_campaign, p_utm_content, p_utm_term,
    p_school_of_gaming_marketing_opt_in
  )
  RETURNING id INTO v_booking_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, waitlisted_at, booking_id
  ) VALUES (
    p_product_id, p_participant_id, p_customer_id, v_entry_ts, v_booking_id
  )
  RETURNING id INTO v_entry_id;

  SELECT COUNT(*) INTO v_position
    FROM public.waitlist_entries
   WHERE product_id = p_product_id
     AND (waitlisted_at < v_entry_ts
          OR (waitlisted_at = v_entry_ts AND id <= v_entry_id));

  -- The one call that wrote a row. Everything that must happen exactly once per
  -- place in line keys on this.
  RETURN jsonb_build_object(
    'waitlist_entry_id', v_entry_id,
    'seat_id', NULL,
    'waitlist_position', v_position,
    'status', 'waitlisted',
    'idempotent', FALSE
  );
END;
$$;

COMMENT ON FUNCTION public.join_waitlist(p_product_id uuid, p_participant_id uuid, p_customer_id uuid, p_consented_documents text[], p_utm_source text, p_utm_medium text, p_utm_campaign text, p_utm_content text, p_utm_term text, p_school_of_gaming_marketing_opt_in boolean) IS 'Waitlist engine behind join_product_waitlist: gates the audience, refuses a product with the waitlist off or whose booking window has closed (booking_closes_at, the gate create_booking applies, checked before the idempotency return so a closed product answers a replay with the refusal too), and either inserts a waitlist entry stamped with clock_timestamp() or returns what is already there — the participant''s entry, or a seat of theirs that has not ended (an ended seat is history and does not count). Returns waitlist_entry_id (NULL when a seat is held), seat_id (set only when a seat is held), waitlist_position (0 when a seat is held), status (waitlisted or active), and idempotent — false only on the call that inserted the entry, true on a call that recognised an existing one. Anything that must happen exactly once per place in line (the confirmation email) keys on idempotent=false; the flag is the only way to tell a replay apart, since both answers are otherwise identical. It takes p_consented_documents and calls record_required_consents just below the idempotency return, so joining a queue is held to the same enrolment conditions as taking a seat — a family that could queue unconsented would first meet the conditions at promotion, which is the moment they are least able to decline — and a replay records nothing, because it is the same enrolment agreed once. It names p_customer_id as the acceptance''s accepted_by as well as its customer, the parent having ticked the boxes themselves. The join''s UTM tag (p_utm_source … p_utm_term) and School of Gaming mailing answer (p_school_of_gaming_marketing_opt_in, NULL when not asked) are written onto a settled booking it inserts, with no purchase shape and no currency because no money is involved, and the entry links to it through booking_id, where the Klaviyo waitlisted and enrolled events read them; a replay writes neither. No EXECUTE grant to anyone: the guarded wrapper is the only caller.';

-- The settling door: no window, and its comment now says why.

COMMENT ON FUNCTION public.confirm_booking(p_booking_id uuid, p_checkout_session_id text) IS 'Turns a booking into a seat: the one path, called in the same transaction for a free or external booking and from the Stripe webhook for a paid one. Locks the product, then the booking. A booking already settled returns kind=settled with idempotent=true and the seat_id and enrollment_id of the seat it confirmed, both NULL if that seat has ended, and writes nothing, so a redelivered event never puts a seat back. A booking already duplicate returns kind=duplicate_payment again. A session id other than the one the booking stores raises check_violation, and that includes passing one to a booking that stores none. If the participant holds a seat on the product that holds its place (is_held_seat, not is_live_seat, because the transaction''s now() predates the lock), or has a waitlist entry there, the booking becomes duplicate and returns kind=duplicate_payment with existing_seat_id and existing_waitlist_entry_id, one of them set (both NULL on a repeat if what was there has since gone). Otherwise it starts the seat through start_seat — cause booked, started_by the booking''s customer, in the participant''s enrollment on the product, created if it is their first — placed automatically when the product charges nothing and has exactly one group, and returns kind=settled with seat_id, enrollment_id and idempotent=false. Every return carries the booking''s booking_id, customer_id, participant_id, product_id, purchase_shape and currency, so the webhook reads nothing from Stripe metadata. Deliberately audience-ungated: validation happened before the money, and an after-money recorder refusing would strand a charge with no seat. Nor does it ask the booking window, for the same reason: a Checkout started before booking_closes_at and paid after it is honoured, since create_booking checked the window when the parent committed. service_role only: it has no auth.uid() and trusts the calling route.';

-- ---------------------------------------------------------------------------
-- 3. Every product already plans a session
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_offenders text;
BEGIN
  SELECT string_agg(format('%s %L', p.id, t.name), ', ' ORDER BY p.id)
    INTO v_offenders
    FROM public.products p
    LEFT JOIN LATERAL (
      SELECT pt.name
        FROM public.product_translations pt
       WHERE pt.product_id = p.id
       ORDER BY pt.locale <> 'en', pt.locale
       LIMIT 1
    ) t ON TRUE
   WHERE CASE
           WHEN p.end_date IS NULL THEN NOT EXISTS (
             SELECT 1 FROM public.schedule_slots s WHERE s.product_id = p.id
           )
           ELSE NOT EXISTS (
             SELECT 1 FROM public.planned_session_dates(p.id, p.start_date, p.end_date)
           )
         END;

  IF v_offenders IS NOT NULL THEN
    RAISE EXCEPTION 'Products planning no session (with an end date, none in their term; without one, no schedule slot): %', v_offenders
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;
