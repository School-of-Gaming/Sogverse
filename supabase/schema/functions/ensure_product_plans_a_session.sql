--
-- Name: ensure_product_plans_a_session(); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION ensure_product_plans_a_session(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.ensure_product_plans_a_session() IS 'The body of the four deferred constraint triggers that keep every product planning a session: one with an end date plans at least one in its term (planned_session_dates over start_date to end_date is not empty, holiday breaks left out), and an open-ended club has at least one schedule slot. It runs at commit, once for each row event its triggers queued, and refuses the commit with check_violation naming the product by its English name (else its name in the first of its locales), and for a holiday break the break, when a product still existing breaks the rule. Triggered from products (insert, or start_date or end_date written), schedule_slots (delete, or product_id or weekday written: the product the slot left), product_holiday_calendars (insert or update: the following product) and holiday_breaks (insert, or calendar_id, start_date or end_date written: every product following the calendar whose term the break reaches, so a save in a calendar many clubs follow checks each of those once per break row written). Before reading a plan it locks the product row FOR UPDATE, in id order, and for a break it first locks the calendar row, so two transactions emptying one product by different writes run their checks one after the other and the second is refused. Its locks are always taken calendar first, then products in id order. The calendar lock orders a break against a club starting to follow that calendar, whose foreign-key check takes a key-share lock on the calendar row; it matters only for a break written outside update_holiday_calendar, which holds the calendar from its first statement, and create_holiday_calendar, whose calendar nobody can follow before it commits. No DB test covers the races, because the suite reaches the database through REST, which cannot hold two transactions open at once. SECURITY DEFINER because the committing role may have no UPDATE right on products or holiday_calendars to take those locks with, and so that the plan read sees every slot, follow and break rather than the ones that role''s read policies admit.';


--
-- Name: FUNCTION ensure_product_plans_a_session(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ensure_product_plans_a_session() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_product_plans_a_session() TO service_role;


