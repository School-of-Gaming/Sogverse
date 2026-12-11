-- A booked date stays in the plan. A dated seat is one date of its product,
-- written at booking. Four admin edits could take that date's session away
-- underneath it: the product's schedule or term; a cancellation of the
-- session; a holiday calendar attached to the product; and an edit of a
-- calendar's breaks. Each refuses, with one SQLSTATE (P0037) naming the dates
-- it would strand, while any held dated seat's date is no longer a planned,
-- running session — so the admin cancels those bookings first, and nothing is
-- fixed up silently. A dated seat holds its day to midnight, so on the evening
-- after today's session a booking for it still holds the date, and no
-- cancellation can free it: the refusal names such a date apart, as one whose
-- session has already run, and the change waits for the next day. Whether a
-- date's session has run is read before the writer changes anything, while
-- the plan still holds it. A change of the session's time of day keeps its
-- date, so it carries the bookings over. Clubs, camps and events are not
-- checked: their seats carry no date.

-- ---------------------------------------------------------------------------
-- The one question: the held dates no longer in the plan.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.trial_bookings_off_plan(p_product_id uuid) RETURNS date[]
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT COALESCE(array_agg(DISTINCT s.session_date ORDER BY s.session_date), '{}'::date[])
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND s.session_date IS NOT NULL
     AND public.is_held_seat(s.ended_at)
     AND NOT (
           -- The plan still holds a session on the date, at whatever time.
           EXISTS (
             SELECT 1
               FROM public.planned_session_dates(s.product_id, s.session_date, s.session_date)
           )
           -- Not every group cancelled it, as a booking in the inbox reads it.
       AND NOT public.product_session_is_cancelled(s.product_id, s.session_date)
           -- And the group the seat is placed in did not cancel it.
       AND NOT EXISTS (
             SELECT 1
               FROM public.seat_placements sp
              WHERE sp.seat_id = s.id
                AND public.is_held_placement(sp.ended_at)
                AND public.group_session_is_cancelled(sp.group_id, s.session_date)
           )
         );
$$;

COMMENT ON FUNCTION public.trial_bookings_off_plan(p_product_id uuid) IS 'Internal: the dates, ascending and each once, of the dated seats on a product (seats.session_date) that hold their place (is_held_seat) while their date is no longer a planned, running session: the plan (planned_session_dates, which leaves out holidays) holds no session on it, every group cancelled it, or the group the seat is placed in cancelled it. A session moved to another time of the same day keeps its date, so its bookings are not off the plan. Empty for any product whose seats carry no date. Read by refuse_trial_bookings_off_plan at the end of each writer that can move or remove a session. VOLATILE because is_held_seat reads the clock. Granted to nobody.';

REVOKE ALL ON FUNCTION public.trial_bookings_off_plan(p_product_id uuid) FROM PUBLIC;

CREATE FUNCTION public.trial_dates_already_run(p_product_ids uuid[]) RETURNS date[]
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- A seat holding its place that holds no booking up is a dated seat whose
  -- session has ended while its day runs on: today's, after it ran.
  SELECT COALESCE(array_agg(DISTINCT s.session_date ORDER BY s.session_date), '{}'::date[])
    FROM public.seats s
   WHERE s.product_id = ANY (p_product_ids)
     AND s.session_date IS NOT NULL
     AND public.is_held_seat(s.ended_at)
     AND NOT public.holds_booking_up(s.product_id, s.session_date, s.ended_at);
$$;

COMMENT ON FUNCTION public.trial_dates_already_run(p_product_ids uuid[]) IS 'Internal: the dates, ascending and each once, of the dated seats on the products named that hold their place (is_held_seat) while their session has ended (holds_booking_up asks the plan): bookings no cancellation can free, which hold their day until midnight. Read by each writer that can move or remove a session before it changes anything, while the plan still holds those sessions, and handed to refuse_trial_bookings_off_plan, which names those dates apart. VOLATILE because it reads the clock. Granted to nobody.';

REVOKE ALL ON FUNCTION public.trial_dates_already_run(p_product_ids uuid[]) FROM PUBLIC;

CREATE FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_dates    date[];
  v_upcoming date[];
  v_run      date[];
BEGIN
  -- The product gate lock every seat writer takes, in id order: a booking in
  -- flight either commits before this read and is counted, or queues behind
  -- this writer and reads the plan it leaves.
  PERFORM 1
     FROM public.products p
    WHERE p.id = ANY (p_product_ids)
      AND public.sells_seats_by_session(p.product_type)
    ORDER BY p.id
      FOR UPDATE;

  SELECT COALESCE(array_agg(DISTINCT d ORDER BY d), '{}'::date[])
    INTO v_dates
    FROM public.products p
   CROSS JOIN LATERAL unnest(public.trial_bookings_off_plan(p.id)) AS d
   WHERE p.id = ANY (p_product_ids)
     AND public.sells_seats_by_session(p.product_type);

  IF cardinality(v_dates) > 0 THEN
    -- Two lists, so the admin is told which bookings to cancel and which
    -- dates only the next day frees.
    SELECT COALESCE(array_agg(d ORDER BY d) FILTER (WHERE d <> ALL (p_already_run)), '{}'::date[]),
           COALESCE(array_agg(d ORDER BY d) FILTER (WHERE d = ANY (p_already_run)), '{}'::date[])
      INTO v_upcoming, v_run
      FROM unnest(v_dates) AS d;
    RAISE EXCEPTION 'This change would take away booked trial dates: upcoming [%], already run [%]; cancel the upcoming bookings first, and make the change after the day of those already run',
      array_to_string(v_upcoming, ', '), array_to_string(v_run, ', ')
      USING ERRCODE = 'P0037';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]) IS 'Internal: the refusal every writer that can move or remove a session asks last, inside its own transaction — update_product (schedule slots, term, calendars), set_product_holiday_calendars, cancel_session and update_holiday_calendar. Takes the product gate lock on each product among p_product_ids that sells seats by session, in id order, then collects their held dated seats'' dates that are off the plan (trial_bookings_off_plan) and, when there are any, raises P0037 naming them in two lists, each YYYY-MM-DD joined by commas and either possibly empty: upcoming, the bookings the admin cancels first, and already run, those among p_already_run — the dates whose sessions had run when the writer began (trial_dates_already_run), which hold their day until midnight and which no cancellation can free. The whole change rolls back; nothing is fixed up silently. The message is parsed by trial-bookings-off-plan.ts, so a rewording rewords the pattern there. Products whose seats carry no date are skipped. Granted to nobody.';

REVOKE ALL ON FUNCTION public.refuse_trial_bookings_off_plan(p_product_ids uuid[], p_already_run date[]) FROM PUBLIC;

-- ---------------------------------------------------------------------------
-- The writers that can move or remove a session ask it last.
-- ---------------------------------------------------------------------------

-- The body of the holiday calendars' guarded writer, so update_product can
-- replace a product's calendars among its other changes and refuse once, at
-- its end, knowing which sessions had run before any of them.
CREATE FUNCTION public.replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
BEGIN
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

COMMENT ON FUNCTION public.replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) IS 'Internal: the body of set_product_holiday_calendars, its writer of product_holiday_calendars, without its guard or its refusal. NULL and an empty array both mean "follows none". A non-empty set on a product that is neither a club (consumer_club or municipality_club) nor a trial is refused with check_violation, and on a product that does not exist with no_data_found; an unknown calendar is refused by the foreign key. A NULL element is refused with check_violation, and the replacing DELETE is a two-valued NOT EXISTS, as in set_product_required_consents. Called by set_product_holiday_calendars, and by update_product among its other changes, which refuses a stranded booking once at its end. Granted to nobody.';

REVOKE ALL ON FUNCTION public.replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer DEFAULT NULL::integer, p_max_age integer DEFAULT NULL::integer, p_is_visible boolean DEFAULT false, p_waitlist_enabled boolean DEFAULT true, p_location_id uuid DEFAULT NULL::uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_seat_count integer DEFAULT NULL::integer, p_schedule_slots jsonb DEFAULT NULL::jsonb, p_prices jsonb DEFAULT NULL::jsonb, p_primary_gedu_fee_cents integer DEFAULT NULL::integer, p_assistant_gedu_fee_cents integer DEFAULT NULL::integer, p_municipality_fee_cents integer DEFAULT NULL::integer, p_material_url text DEFAULT NULL::text, p_tag public.product_tag DEFAULT NULL::public.product_tag, p_region_lock_country text DEFAULT NULL::text, p_required_consent_slugs text[] DEFAULT NULL::text[], p_requires_gamer_creations boolean DEFAULT false, p_invoice_customer_id uuid DEFAULT NULL::uuid, p_holiday_calendar_ids uuid[] DEFAULT NULL::uuid[], p_voice_room_mode public.voice_room_mode DEFAULT 'sogverse'::public.voice_room_mode, p_external_voice_url text DEFAULT NULL::text, p_soft_min_age integer DEFAULT NULL::integer, p_soft_max_age integer DEFAULT NULL::integer) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_slot          JSONB;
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

  -- schedule_slots — wipe and replace. The product is without a slot only
  -- between these two statements; the constraint trigger that refuses a
  -- slotless product waits for commit, by which time the new set is in.
  DELETE FROM public.schedule_slots WHERE product_id = p_id;

  FOR v_slot IN SELECT * FROM jsonb_array_elements(p_schedule_slots)
  LOOP
    INSERT INTO public.schedule_slots (
      product_id, weekday, start_time, duration_minutes
    )
    VALUES (
      p_id,
      (v_slot->>'weekday')::SMALLINT,
      (v_slot->>'start_time')::TIME,
      (v_slot->>'duration_minutes')::INTEGER
    );
  END LOOP;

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

COMMENT ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) IS 'Admin-gated product edit: parent row plus wipe-and-replace of translations, schedule slots, prices, the staff-only material link and the set of consent documents enrolling on it requires, under the product gate lock. It also DELETES the product''s waitlist whenever the saved waitlist_enabled is false — the flag goes off by unticking it or by uncapping, and the groups panel draws its waitlist column only while it is on, so a surviving queue would be invisible to every affordance that could work it. Deletion rather than promotion: promoting would grant seats with no subscription behind them, while the edit itself opens seats, so a dropped family can simply sign up again. It is silent by owner decision — no confirmation, warning or email — and keyed to the flag''s value rather than to it changing, so a queue left stranded on a product whose waitlist is already off is cleared by the next save. A waitlist entry holds no seat and no subscription, so every entry goes. SECURITY DEFINER — waitlist_entries grants authenticated no writes, so the delete cannot run as the caller; the assert_admin() first statement is what authorizes the whole function. It assigns for_gamers/for_parents, which are non-defaulted parameters precisely because this statement assigns every editable column on every call. It also assigns tag, whose parameter IS defaulted — null is a legal tag and no CHECK backstops it, so omission is the only expressible way to clear one, and the required-nullable wire schema is what keeps that deliberate. It assigns region_lock_country the same way, and that column is deliberately editable on a live product: the lock gates future enrolments only, is never re-run against a seat already held, and is enforced in the UI alone because a family''s location is self-attested. start_date is one of two things omission CANNOT clear: it is NOT NULL, so an omitting caller is refused by the column rather than quietly blanking the date on a live product. The schedule slots are the other: p_schedule_slots is defaulted only because Postgres allows no required argument after a defaulted one, and NULL or an empty array is refused before anything is written, because every product keeps at least one weekly slot. The slots are wiped and replaced inside this one transaction, and the deferred constraint trigger that holds the rule checks at commit, so it sees the new set and never the moment between. It does NOT assign image_path and takes no p_image_path: that column is derived from image_id by trg_products_apply_image_path on this very UPDATE, so an assignment here would be overwritten a moment later. p_spoken_language_code is public.spoken_language, an enum rather than a text key into a reference table. p_required_consent_slugs replaces the requirement set through set_product_required_consents — NULL clears it, and past acceptances are never touched, because dropping a requirement changes what future enrolments must agree to and says nothing about what past ones did. It assigns requires_gamer_creations, whose parameter defaults FALSE rather than null because the column is NOT NULL — so an omitting caller unflags the product, the same "omission clears it" semantics tag has, kept deliberate by the required wire field. It assigns invoice_customer_id, the FENNOA CUSTOMER a municipality club is invoiced to — tag''s shape exactly, a defaulted parameter whose omission clears the link, kept deliberate by a required-nullable wire field, and editable for the club''s whole life because who buys a club can change between terms. It is per club and never derived from a location, and chk_products_invoice_customer_only_for_muni refuses one on any other product type. p_holiday_calendar_ids replaces the set of holiday calendars the club follows through replace_product_holiday_calendars, the body of set_product_holiday_calendars without its own refusal — NULL clears it, the shape p_required_consent_slugs has, kept deliberate by a required wire field. The plan follows at once, past months included. It assigns voice_room_mode and external_voice_url on every call: the mode''s parameter defaults to ''sogverse'' and the link''s to null, so an omitting caller resets the product to a Sogverse room with no link, the same "omission clears it" semantics tag has, kept deliberate by required wire fields. Each translation''s voice_join_instructions is replaced with the rest of the translation, and once the set is in place the function refuses mode none with instructions in no translation, and instructions on any translation under another mode — a rule across two tables, so it lives here rather than in a CHECK. It assigns delivery_mode from p_delivery_mode, which is non-defaulted because the column has no resting state for an omitting caller to fall back on; the CHECKs and validate_products_location hold the location and voice-room rules that follow from the mode. It assigns soft_min_age and soft_max_age beside the ages on every call, and the required wire fields are what keep clearing one deliberate. p_soft_min_age and p_soft_max_age are the soft limits beyond the age range, defaulted to NULL like the ages themselves, so omission is how a hard end reaches the column; the CHECKs on products keep each strictly outside its end of the range and refuse one without that end. They are a note to a parent and nothing more: no function refuses a seat on them, or on the range. Last of all it refuses, with P0037 naming the dates, a change that would take away the date of a booking held on a product selling seats by session (refuse_trial_bookings_off_plan) — a slot, term or calendar edit; a slot moved to another time of the same day keeps the date and carries its bookings over — so the admin cancels those bookings first; the dates whose sessions had already run when it began (trial_dates_already_run, read before anything changes) are named apart.';

REVOKE ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) TO authenticated;
GRANT ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) TO service_role;

CREATE OR REPLACE FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_already_run date[];
BEGIN
  PERFORM public.assert_admin();
  -- Read before the calendars change, while the plan still holds the
  -- sessions.
  v_already_run := public.trial_dates_already_run(ARRAY[p_product_id]);
  PERFORM public.replace_product_holiday_calendars(p_product_id, p_calendar_ids);
  -- A break that withdraws a booked trial session refuses the attachment.
  PERFORM public.refuse_trial_bookings_off_plan(ARRAY[p_product_id], v_already_run);
END;
$$;

COMMENT ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) IS 'Replace the set of holiday calendars a club or a trial follows, admin-only and guard-first on assert_admin. The guarded writer of product_holiday_calendars — no Data API role holds a write grant — and what create_product calls; its body is replace_product_holiday_calendars, which update_product calls directly among its other changes. NULL and an empty array both mean "follows none", which is how the set is cleared. A non-empty set on a product that is neither a club (consumer_club or municipality_club) nor a trial is refused with check_violation, and on a product that does not exist with no_data_found; an unknown calendar is refused by the foreign key. A NULL element is refused with check_violation, and the replacing DELETE is a two-valued NOT EXISTS, as in set_product_required_consents. On a product selling seats by session it refuses with P0037, naming the dates, a set whose breaks would withdraw the date of a booking held there (refuse_trial_bookings_off_plan), the dates whose sessions had already run named apart (trial_dates_already_run, read before the set changes).';

REVOKE ALL ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_caller      uuid := (SELECT auth.uid());
  v_reason      text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_row         public.session_cancellations;
  v_product_id  uuid;
  v_already_run date[];
BEGIN
  PERFORM public.assert_admin();

  IF p_group_id IS NULL OR p_session_date IS NULL THEN
    RAISE EXCEPTION 'cancel_session needs a group and a date'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT g.product_id INTO v_product_id
    FROM public.product_groups g
   WHERE g.id = p_group_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Group not found' USING ERRCODE = 'P0002';
  END IF;

  -- Read before the cancellation is written, while the session still runs.
  v_already_run := public.trial_dates_already_run(ARRAY[v_product_id]);

  -- The date must be a session: one the schedule projects, or one holding a
  -- stored record — exactly the dates group_session_is_cancelled can answer
  -- true for, so a cancellation written here is never born inert. The record
  -- arm is what lets an admin re-word the reason on a cancelled record whose
  -- slot has since been removed, and call off a record the schedule no longer
  -- projects. There is deliberately no visible horizon: an admin calling off a
  -- session months ahead inside the term (a holiday, a closed venue) is the
  -- ordinary case, and a past session is cancellable too.
  IF NOT (
       public.group_session_date_is_scheduled(p_group_id, p_session_date)
       OR EXISTS (
            SELECT 1
              FROM public.group_sessions s
             WHERE s.group_id     = p_group_id
               AND s.session_date = p_session_date
          )
     ) THEN
    RAISE EXCEPTION 'No scheduled session on % for this group', p_session_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- The lock every session write takes, so a write in flight either lands
  -- before this cancellation or is refused after it. A stored record on the
  -- date is no bar: the admin's word wins, and the record is kept, frozen and
  -- hidden until a restore.
  PERFORM public.lock_group_session_key(p_group_id, p_session_date);

  -- Cancelling a cancelled session re-words it: the reason is replaced and the
  -- stamp moves to this admin, so the record names who wrote the reason shown.
  INSERT INTO public.session_cancellations
    (group_id, session_date, reason, cancelled_by)
  VALUES (p_group_id, p_session_date, v_reason, v_caller)
  ON CONFLICT (group_id, session_date) DO UPDATE
    SET reason       = EXCLUDED.reason,
        cancelled_by = EXCLUDED.cancelled_by,
        cancelled_at = now()
  RETURNING * INTO v_row;

  -- A trial session with bookings is not called off under them.
  PERFORM public.refuse_trial_bookings_off_plan(ARRAY[v_product_id], v_already_run);

  RETURN public.session_cancellation_document(v_row, true)
         || jsonb_build_object('group_id', v_row.group_id);
END;
$$;

COMMENT ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) IS 'An admin cancels one session — a (group, date) the current schedule projects or that holds a stored record, past or future, with no visible-horizon bound; those are exactly the dates on which group_session_is_cancelled can hold, so no cancellation is written inert. The optional reason is trimmed and nulled when blank. A date that already holds a record (report, note, photo or attendance) is cancelled all the same: the admin''s word wins, nothing is deleted, and the record stays frozen and hidden until a restore. Taken under the (group, date) advisory lock every session write also takes. Cancelling an already-cancelled session is an UPSERT: the reason is replaced and cancelled_by / cancelled_at move to the caller. Returns the cancellation document with every admin field, plus group_id. Admin-only, guard-first. On a product selling seats by session it refuses with P0037, naming the date, while bookings are held for it (refuse_trial_bookings_off_plan): the admin cancels them first, or, when its session had already run as the call began (trial_dates_already_run), waits for the next day.';

REVOKE ALL ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) TO service_role;

CREATE OR REPLACE FUNCTION public.update_holiday_calendar(p_id uuid, p_name text, p_breaks jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_products    uuid[];
  v_already_run date[];
BEGIN
  PERFORM public.assert_admin();

  -- Two saves of one calendar serialize here, so each validates the breaks
  -- the other left rather than the ones it read before.
  PERFORM 1 FROM public.holiday_calendars WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Holiday calendar not found'
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The products following the calendar, and the dates whose sessions have
  -- run there, read before the breaks change.
  v_products := ARRAY(
    SELECT phc.product_id
      FROM public.product_holiday_calendars phc
     WHERE phc.calendar_id = p_id
  );
  v_already_run := public.trial_dates_already_run(v_products);

  PERFORM public.save_holiday_calendar(p_id, p_name, p_breaks);

  -- Every trial following the calendar keeps its booked sessions.
  PERFORM public.refuse_trial_bookings_off_plan(v_products, v_already_run);
END;
$$;

COMMENT ON FUNCTION public.update_holiday_calendar(p_id uuid, p_name text, p_breaks jsonb) IS 'Admin-gated save of a holiday calendar whole: its name and every break it holds afterwards. A break with an id is that stored break, edited (its dates only when they changed); one without is new; a stored break the payload leaves out is deleted; each break''s names are replaced. An id belonging to another calendar is refused. The edit is live: every club following the calendar gains or loses the dates at once, in past months as in future ones, and whatever is stored on a date that becomes a holiday counts as not running until the date stops being one. Locks the calendar row, so concurrent saves serialize. An id no calendar has raises no_data_found. SECURITY DEFINER, guard-first on assert_admin(), not STRICT; the validation and the write are save_holiday_calendar''s. It refuses with P0037, naming the dates, an edit whose breaks would withdraw the date of a booking held on any product selling seats by session following the calendar (refuse_trial_bookings_off_plan), the dates whose sessions had already run named apart (trial_dates_already_run, read before the breaks change).';

REVOKE ALL ON FUNCTION public.update_holiday_calendar(p_id uuid, p_name text, p_breaks jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_holiday_calendar(p_id uuid, p_name text, p_breaks jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.update_holiday_calendar(p_id uuid, p_name text, p_breaks jsonb) TO service_role;
