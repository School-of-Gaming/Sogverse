-- A trial is run like a consumer club: open-ended, following holiday
-- calendars, and needing the gedu qualifications a consumer club needs. It is
-- free and keeps no waitlist, which the schema holds rather than the form, so a
-- state the admin UI cannot produce fails loudly here.

-- Open-ended like a consumer club: a trial has no end date to keep.
ALTER TABLE public.products
  DROP CONSTRAINT chk_products_non_consumer_has_end_date;
ALTER TABLE public.products
  ADD CONSTRAINT chk_products_non_consumer_has_end_date CHECK (
    product_type IN ('consumer_club'::public.product_type, 'trial'::public.product_type)
    OR end_date IS NOT NULL
  );

COMMENT ON CONSTRAINT chk_products_non_consumer_has_end_date ON public.products IS
  'Only a consumer club and a trial may run open-ended; every other type has an end date.';

ALTER TABLE public.products
  ADD CONSTRAINT chk_products_trial_is_free CHECK (
    product_type <> 'trial'::public.product_type OR billing_mode = 'free'::public.billing_mode
  );

COMMENT ON CONSTRAINT chk_products_trial_is_free ON public.products IS
  'A trial charges nothing: only free trials are supported, so their booking settles in the transaction that makes it. billing_mode stays a column of its own on a trial because paid trials may come; this constraint is dropped when they do.';

ALTER TABLE public.products
  ADD CONSTRAINT chk_products_trial_has_no_waitlist CHECK (
    product_type <> 'trial'::public.product_type OR NOT waitlist_enabled
  );

COMMENT ON CONSTRAINT chk_products_trial_has_no_waitlist ON public.products IS
  'A trial keeps no waitlist: a gamer books one session of it, and a full session is answered by choosing another date, so join_waitlist refuses a trial as it refuses any product whose waitlist is off.';

-- The qualifications: a trial is run by the gedus who run consumer products.
CREATE OR REPLACE FUNCTION public.product_required_qualifications(p_product_type public.product_type, p_tag public.product_tag DEFAULT NULL::public.product_tag) RETURNS public.gedu_qualification[]
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN p_tag = 'neuroinclusive'::public.product_tag
      THEN 'neuroinclusive'::public.gedu_qualification END,
    CASE WHEN p_product_type IN (
           'consumer_club'::public.product_type,
           'camp'::public.product_type,
           'event'::public.product_type,
           'trial'::public.product_type
         )
      THEN 'consumer_products'::public.gedu_qualification END
  ], NULL);
$$;

COMMENT ON FUNCTION public.product_required_qualifications(p_product_type public.product_type, p_tag public.product_tag) IS 'Internal: the gedu qualifications a product requires of whoever runs a session of it, in the enum''s declared order — neuroinclusive when the product is tagged neuroinclusive, consumer_products when it is a consumer_club, camp, event or trial (everything but municipality_club). Empty when it requires nothing. p_tag defaults to NULL, an untagged product, which is how a Data API caller asks about one. The one statement of that mapping in the database; the app carries a mirror of it, and a DB test enumerating every product type and tag holds the two in agreement. Not granted to `authenticated`.';

-- The holiday calendars: a trial follows them like a club, since its sessions
-- come from the same weekly schedule.
CREATE OR REPLACE FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
BEGIN
  PERFORM public.assert_admin();
  -- A NULL element is refused for the reason set_product_required_consents
  -- refuses one: the replacing DELETE below would otherwise quietly become a
  -- merge. NULL as the whole array means "follows none".
  IF EXISTS (SELECT 1 FROM unnest(p_calendar_ids) AS c WHERE c IS NULL) THEN
    RAISE EXCEPTION
      'the holiday calendar list contains a NULL entry, which is not a calendar'
      USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(cardinality(p_calendar_ids), 0) > 0 THEN
    SELECT p.product_type INTO v_product_type
      FROM public.products p
     WHERE p.id = p_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Product not found'
        USING ERRCODE = 'no_data_found';
    END IF;
    IF v_product_type NOT IN ('consumer_club', 'municipality_club', 'trial') THEN
      RAISE EXCEPTION 'Only a club or a trial follows holiday calendars — a camp or an event keeps its own dates'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  DELETE FROM public.product_holiday_calendars phc
   WHERE phc.product_id = p_product_id
     AND NOT EXISTS (
           SELECT 1
             FROM unnest(COALESCE(p_calendar_ids, ARRAY[]::uuid[])) AS c
            WHERE c = phc.calendar_id
         );
  -- An unknown calendar is refused by the foreign key.
  IF COALESCE(cardinality(p_calendar_ids), 0) > 0 THEN
    INSERT INTO public.product_holiday_calendars (product_id, calendar_id)
    SELECT p_product_id, c
      FROM unnest(p_calendar_ids) AS c
    ON CONFLICT (product_id, calendar_id) DO NOTHING;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) IS 'Replace the set of holiday calendars a club or a trial follows, admin-only and guard-first on assert_admin. The only writer of product_holiday_calendars — no Data API role holds a write grant — and what create_product and update_product both call. NULL and an empty array both mean "follows none", which is how the set is cleared. A non-empty set on a product that is neither a club (consumer_club or municipality_club) nor a trial is refused with check_violation, and on a product that does not exist with no_data_found; an unknown calendar is refused by the foreign key. A NULL element is refused with check_violation, and the replacing DELETE is a two-valued NOT EXISTS, as in set_product_required_consents.';
