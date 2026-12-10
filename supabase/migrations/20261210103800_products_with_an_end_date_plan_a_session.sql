-- Every product with an end date plans at least one session (owner ruling,
-- 2026-12-10).
--
-- A product with an end date that plans no session at all, holidays left out,
-- is a schedule nobody meant: an event whose one slot is not on its date's
-- weekday, a camp whose slots miss every day of its term, a dated club whose
-- every meeting falls in a holiday break it follows. booking_closes_at had to
-- fall back to the end of the end date for one. The database now refuses the
-- state instead, so nothing reading the plan handles it. An open-ended club
-- keeps the rule it had: at least one schedule slot.
--
-- WHAT THIS CHANGES
--
-- 1. ensure_product_has_a_schedule_slot and its two deferred constraint
--    triggers give way to ensure_product_plans_a_session and four, one on every
--    table a write to which can empty a plan: products (insert, or a change of
--    start_date or end_date), schedule_slots (delete, or a change of product_id
--    or weekday), product_holiday_calendars (a club starting to follow a
--    calendar) and holiday_breaks (a break inserted, or its dates or calendar
--    changed, which checks every club following that calendar whose term the
--    break reaches). A slot inserted, a break deleted or shortened and a
--    calendar given up only add sessions, so none of them fires.
-- 2. booking_closes_at loses its fallback: a dated product closes when its last
--    planned session ends, and only an open-ended club answers NULL.
--
-- Constraint triggers judge the rows a transaction writes, never the rows
-- already there, so a product that violates the rule today keeps doing so until
-- it is next written, when the write is refused until its schedule is fixed.

-- ---------------------------------------------------------------------------
-- 1. The rule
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
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'products' THEN
      v_product_ids := ARRAY[NEW.id];
    WHEN 'schedule_slots' THEN
      v_product_ids := ARRAY[OLD.product_id];
    WHEN 'product_holiday_calendars' THEN
      v_product_ids := ARRAY[NEW.product_id];
    WHEN 'holiday_breaks' THEN
      -- Lock the calendar before reading who follows it. A club starting to
      -- follow it meanwhile takes a key-share lock on this row through its
      -- foreign key, so either that follow committed first and is read below,
      -- or it waits for this transaction and its own check sees this break.
      -- A no-op under update_holiday_calendar, which already holds the lock.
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
      RAISE EXCEPTION 'Product % has no schedule slot: a club with no end date needs at least one',
                      v_product.id
        USING ERRCODE = 'check_violation';
    END IF;

    -- A break outside a follower's term cannot take a session from it. NEW is
    -- read only inside a branch for its own table, since another table's row
    -- has no such field.
    IF TG_TABLE_NAME = 'holiday_breaks' THEN
      CONTINUE WHEN NEW.end_date < v_product.start_date
                 OR NEW.start_date > v_product.end_date;
    END IF;

    CONTINUE WHEN EXISTS (
      SELECT 1
        FROM public.planned_session_dates(v_product.id, v_product.start_date, v_product.end_date)
    );

    IF TG_TABLE_NAME = 'holiday_breaks' THEN
      RAISE EXCEPTION 'The holiday break from % to % would leave product % with no session from % to %: a product with an end date needs at least one',
                      NEW.start_date, NEW.end_date, v_product.id,
                      v_product.start_date, v_product.end_date
        USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'Product % plans no session from % to %: a product with an end date needs a schedule slot on a weekday its dates reach, outside the holiday breaks it follows',
                    v_product.id, v_product.start_date, v_product.end_date
      USING ERRCODE = 'check_violation';
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.ensure_product_plans_a_session() IS 'The body of the four deferred constraint triggers that keep every product planning a session: one with an end date plans at least one in its term (planned_session_dates over start_date to end_date is not empty, holiday breaks left out), and an open-ended club has at least one schedule slot. It runs at commit, once for each row event its triggers queued, and refuses the commit with check_violation naming the product, and for a holiday break the break, when a product still existing breaks the rule. Triggered from products (insert, or start_date or end_date written), schedule_slots (delete, or product_id or weekday written: the product the slot left), product_holiday_calendars (insert or update: the following product) and holiday_breaks (insert, or calendar_id, start_date or end_date written: every product following the calendar whose term the break reaches, so a save in a calendar many clubs follow checks each of those once per break row written). Before reading a plan it locks the product row FOR UPDATE, in id order, and for a break it first locks the calendar row, so two transactions emptying one product by different writes run their checks one after the other and the second is refused; the price is that an admin saving a calendar and another saving a club that follows it at the same instant can deadlock, and Postgres aborts one of them. No DB test covers the races, because the suite reaches the database through REST, which cannot hold two transactions open at once. Rows already in the table are not judged until they are next written. SECURITY DEFINER because the committing role may have no UPDATE right on products or holiday_calendars to take those locks with, and so that the plan read sees every slot, follow and break rather than the ones that role''s read policies admit.';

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
-- 2. The booking window, without its fallback
-- ---------------------------------------------------------------------------
-- CREATE OR REPLACE keeps its privileges as they were.

CREATE OR REPLACE FUNCTION public.booking_closes_at(public.products) RETURNS timestamp with time zone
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
