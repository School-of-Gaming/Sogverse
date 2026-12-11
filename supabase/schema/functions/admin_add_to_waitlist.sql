--
-- Name: admin_add_to_waitlist(uuid, uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product          public.products;
  v_participant_role public.user_role;
  v_customer_id      uuid;
  v_required_slugs   text[];
  v_entry_ts         timestamptz;
  v_booking_id       uuid;
  v_entry_id         uuid;
BEGIN
  PERFORM public.assert_admin();

  -- The product gate lock, as every writer of the line takes it.
  SELECT * INTO v_product
    FROM public.products
   WHERE id = p_product_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % does not exist', p_product_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- The customer, derived as admin_enroll_participant derives it and refused
  -- in its words: an adult waits on their own account, a child through the
  -- oldest parent link.
  SELECT role INTO v_participant_role
    FROM public.profiles WHERE id = p_participant_id;
  IF v_participant_role = 'customer' THEN
    IF NOT v_product.for_parents THEN
      RAISE EXCEPTION 'product % is not open to parents', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
    v_customer_id := p_participant_id;
  ELSE
    SELECT parent_id INTO v_customer_id
      FROM public.parent_gamer
     WHERE gamer_id = p_participant_id
     ORDER BY created_at ASC
     LIMIT 1;
    IF v_customer_id IS NULL THEN
      RAISE EXCEPTION 'gamer % has no linked parent', p_participant_id
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT v_product.for_gamers THEN
      RAISE EXCEPTION 'product % is not open to gamers', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- One line per date, on the products that keep one.
  IF NOT public.sells_seats_by_session(v_product.product_type) THEN
    RAISE EXCEPTION 'product % does not sell seats by session, so an admin adds nobody to a date''s line of it', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT v_product.waitlist_enabled THEN
    RAISE EXCEPTION 'waitlist is not enabled for this product'
      USING ERRCODE = 'check_violation';
  END IF;

  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a place in the line of trial % names the session it waits for', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;

  -- A date a family could wait for: on the plan, booking it not closed, not
  -- cancelled by every group. A family's own limits — the booking horizon,
  -- the once-per-trial rule, and a line only for a full date — an admin
  -- overrides, as their booking of a date overrides them.
  PERFORM public.refuse_closed_date(p_product_id, p_session_date);

  -- A seat whose session has ended holds no booking up and ends here, and a
  -- place whose date can no longer be had gives way, before the gamer's
  -- current places are read.
  PERFORM public.end_passed_dated_seat(p_product_id, p_participant_id);
  PERFORM public.drop_dead_waitlist_entry(p_product_id, p_participant_id);

  -- A gamer holds a booking or one place in line, never both.
  IF EXISTS (
    SELECT 1 FROM public.waitlist_entries
     WHERE product_id = p_product_id
       AND participant_id = p_participant_id
  ) THEN
    RAISE EXCEPTION 'participant % is already waiting for a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  IF public.upcoming_seat_id(p_product_id, p_participant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'participant % already holds a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  -- The last session settled first, as an admin's booking of a date is held
  -- to it: until a gedu marks it, the gamer would look booked into two.
  PERFORM public.refuse_unmarked_session(p_product_id, p_participant_id);

  -- Back of the line: clock_timestamp() under the gate lock, the rule for
  -- every cross-transaction ordering key. The request is the admin's, settled
  -- at the same instant, with no purchase, visit or marketing answer behind
  -- it, as an admin's booking of a date is.
  v_entry_ts := clock_timestamp();

  INSERT INTO public.bookings (
    product_id, participant_id, customer_id, status, settled_at, session_date
  ) VALUES (
    p_product_id, p_participant_id, v_customer_id, 'settled', v_entry_ts, p_session_date
  )
  RETURNING id INTO v_booking_id;

  INSERT INTO public.waitlist_entries (
    product_id, participant_id, customer_id, waitlisted_at, booking_id,
    session_date
  ) VALUES (
    p_product_id, p_participant_id, v_customer_id, v_entry_ts, v_booking_id,
    p_session_date
  )
  RETURNING id INTO v_entry_id;

  -- The enrolment conditions bind to the place as they bind to a family's
  -- join, supplied on the family's behalf with the admin as the actor, as an
  -- admin's enrolment supplies them.
  SELECT array_agg(prc.document_slug ORDER BY prc.document_slug)
    INTO v_required_slugs
    FROM public.product_required_consents prc
   WHERE prc.product_id = p_product_id;
  PERFORM public.record_required_consents(
    p_product_id, v_customer_id, p_participant_id, (SELECT auth.uid()),
    v_required_slugs
  );

  RETURN jsonb_build_object(
    'kind',              'waitlisted',
    'waitlist_entry_id', v_entry_id,
    'customer_id',       v_customer_id,
    'waitlist_position', public.waitlist_position(v_entry_id)
  );
END;
$$;


--
-- Name: FUNCTION admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) IS 'Admin-gated: puts a participant at the back of one date''s line on a product selling seats by session, under the product gate lock, with no mail. The customer is derived as admin_enroll_participant derives it, refused in its words: a customer profile waits on their own account and needs for_parents, anyone else through the oldest parent link and needs for_gamers, and a gamer with no parent is refused. Refused with check_violation: a product that does not sell seats by session, a waitlist that is off, a missing date, and a date a family could not wait for (refuse_closed_date: on the plan, booking it not closed, not cancelled by every group). A family''s own limits are overridden, as an admin''s booking overrides them: no booking horizon, no once-per-trial rule, and the date need not be full. A passed dated seat of the participant ends (end_passed_dated_seat) and a dead place gives way (drop_dead_waitlist_entry) first; then a participant already waiting on the product, or holding a date whose session has not ended (upcoming_seat_id), is refused with unique_violation, and one whose last session ran with them on its register and is not marked yet (refuse_unmarked_session) with check_violation, as an admin''s booking of a date is. Writes a settled booking for the date, with no purchase shape, UTM tag or marketing answer, and the entry carrying it, both stamped with one clock_timestamp(); Klaviyo hears the entry''s waitlisted event with the session''s start and no marketing answer. The product''s required consents are recorded on the family''s behalf with the admin as accepted_by, as admin_enroll_participant records them. Answers kind=waitlisted with waitlist_entry_id, customer_id and waitlist_position.';


--
-- Name: FUNCTION admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.admin_add_to_waitlist(p_product_id uuid, p_participant_id uuid, p_session_date date) TO service_role;


