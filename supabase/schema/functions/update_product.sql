--
-- Name: update_product(uuid, public.billing_mode, jsonb, public.product_topic, public.spoken_language, public.delivery_mode, text, timestamp with time zone, boolean, boolean, integer, integer, boolean, boolean, uuid, date, date, integer, jsonb, jsonb, integer, integer, integer, text, public.product_tag, text, text[], boolean, uuid, uuid[], public.voice_room_mode, text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer DEFAULT NULL::integer, p_max_age integer DEFAULT NULL::integer, p_is_visible boolean DEFAULT false, p_waitlist_enabled boolean DEFAULT true, p_location_id uuid DEFAULT NULL::uuid, p_start_date date DEFAULT NULL::date, p_end_date date DEFAULT NULL::date, p_seat_count integer DEFAULT NULL::integer, p_schedule_slots jsonb DEFAULT NULL::jsonb, p_prices jsonb DEFAULT NULL::jsonb, p_primary_gedu_fee_cents integer DEFAULT NULL::integer, p_assistant_gedu_fee_cents integer DEFAULT NULL::integer, p_municipality_fee_cents integer DEFAULT NULL::integer, p_material_url text DEFAULT NULL::text, p_tag public.product_tag DEFAULT NULL::public.product_tag, p_region_lock_country text DEFAULT NULL::text, p_required_consent_slugs text[] DEFAULT NULL::text[], p_requires_gamer_creations boolean DEFAULT false, p_invoice_customer_id uuid DEFAULT NULL::uuid, p_holiday_calendar_ids uuid[] DEFAULT NULL::uuid[], p_voice_room_mode public.voice_room_mode DEFAULT 'sogverse'::public.voice_room_mode, p_external_voice_url text DEFAULT NULL::text, p_soft_min_age integer DEFAULT NULL::integer, p_soft_max_age integer DEFAULT NULL::integer) RETURNS uuid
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


--
-- Name: FUNCTION update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) IS 'Admin-gated product edit: parent row plus replacement of translations, schedule slots, prices, the staff-only material link and the set of consent documents enrolling on it requires, under the product gate lock. It also DELETES the product''s waitlist whenever the saved waitlist_enabled is false — the flag goes off by unticking it or by uncapping, and the groups panel draws its waitlist column only while it is on, so a surviving queue would be invisible to every affordance that could work it. Deletion rather than promotion: promoting would grant seats with no subscription behind them, while the edit itself opens seats, so a dropped family can simply sign up again. It is silent by owner decision — no confirmation, warning or email — and keyed to the flag''s value rather than to it changing, so a queue left stranded on a product whose waitlist is already off is cleared by the next save. A waitlist entry holds no seat and no subscription, so every entry goes. SECURITY DEFINER — waitlist_entries grants authenticated no writes, so the delete cannot run as the caller; the assert_admin() first statement is what authorizes the whole function. It assigns for_gamers/for_parents, which are non-defaulted parameters precisely because this statement assigns every editable column on every call. It also assigns tag, whose parameter IS defaulted — null is a legal tag and no CHECK backstops it, so omission is the only expressible way to clear one, and the required-nullable wire schema is what keeps that deliberate. It assigns region_lock_country the same way, and that column is deliberately editable on a live product: the lock gates future enrolments only, is never re-run against a seat already held, and is enforced in the UI alone because a family''s location is self-attested. start_date is one of two things omission CANNOT clear: it is NOT NULL, so an omitting caller is refused by the column rather than quietly blanking the date on a live product. The schedule slots are the other: p_schedule_slots is defaulted only because Postgres allows no required argument after a defaulted one, and NULL or an empty array is refused before anything is written, because every product keeps at least one weekly slot. Only the slots that changed are replaced, compared on weekday, start time and length: a slot the new set no longer holds is deleted and one it adds is inserted, so a save that keeps the schedule writes no slot, and files no parent in the Klaviyo outbox, which every slot written or deleted does. It happens inside this one transaction, and the deferred constraint trigger that holds the rule checks at commit, so it sees the new set and never the moment between. It does NOT assign image_path and takes no p_image_path: that column is derived from image_id by trg_products_apply_image_path on this very UPDATE, so an assignment here would be overwritten a moment later. p_spoken_language_code is public.spoken_language, an enum rather than a text key into a reference table. p_required_consent_slugs replaces the requirement set through set_product_required_consents — NULL clears it, and past acceptances are never touched, because dropping a requirement changes what future enrolments must agree to and says nothing about what past ones did. It assigns requires_gamer_creations, whose parameter defaults FALSE rather than null because the column is NOT NULL — so an omitting caller unflags the product, the same "omission clears it" semantics tag has, kept deliberate by the required wire field. It assigns invoice_customer_id, the FENNOA CUSTOMER a municipality club is invoiced to — tag''s shape exactly, a defaulted parameter whose omission clears the link, kept deliberate by a required-nullable wire field, and editable for the club''s whole life because who buys a club can change between terms. It is per club and never derived from a location, and chk_products_invoice_customer_only_for_muni refuses one on any other product type. p_holiday_calendar_ids replaces the set of holiday calendars the club follows through replace_product_holiday_calendars, the body of set_product_holiday_calendars without its own refusal — NULL clears it, the shape p_required_consent_slugs has, kept deliberate by a required wire field. The plan follows at once, past months included. It assigns voice_room_mode and external_voice_url on every call: the mode''s parameter defaults to ''sogverse'' and the link''s to null, so an omitting caller resets the product to a Sogverse room with no link, the same "omission clears it" semantics tag has, kept deliberate by required wire fields. Each translation''s voice_join_instructions is replaced with the rest of the translation, and once the set is in place the function refuses mode none with instructions in no translation, and instructions on any translation under another mode — a rule across two tables, so it lives here rather than in a CHECK. It assigns delivery_mode from p_delivery_mode, which is non-defaulted because the column has no resting state for an omitting caller to fall back on; the CHECKs and validate_products_location hold the location and voice-room rules that follow from the mode. It assigns soft_min_age and soft_max_age beside the ages on every call, and the required wire fields are what keep clearing one deliberate. p_soft_min_age and p_soft_max_age are the soft limits beyond the age range, defaulted to NULL like the ages themselves, so omission is how a hard end reaches the column; the CHECKs on products keep each strictly outside its end of the range and refuse one without that end. They are a note to a parent and nothing more: no function refuses a seat on them, or on the range. Last of all it refuses, with P0037 naming the dates, a change that would take away the date of a booking held on a product selling seats by session (refuse_trial_bookings_off_plan) — a slot, term or calendar edit; a slot moved to another time of the same day keeps the date and carries its bookings over — so the admin cancels those bookings first; the dates whose sessions had already run when it began (trial_dates_already_run, read before anything changes) are named apart.';


--
-- Name: FUNCTION update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) TO authenticated;
GRANT ALL ON FUNCTION public.update_product(p_id uuid, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) TO service_role;


