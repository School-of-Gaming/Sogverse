-- A product sells its seats either open-ended, from the moment a seat is
-- written until somebody ends it (a club, a camp, an event), or by session: a
-- seat is one date of the product, the product-local day of the one session it
-- was booked for (a trial). sells_seats_by_session is the one place the type
-- maps to that shape, so every rule about the shape asks it rather than naming
-- a type; the app carries a mirror of the map, which a DB test holds equal.
--
-- A dated seat carries its date (seats.session_date), and its period is that
-- date's product-local day: from the day's start, or from the moment it was
-- written when it is written on its own date, to the day's end. A whole day,
-- not the session's own instants, so the session's time of day can be edited
-- under a booking without moving it, and the seat is in its group all day.
--
-- A trial is run like a consumer club: open-ended, following holiday
-- calendars, and needing the gedu qualifications a consumer club needs. It is
-- free, which the schema holds rather than the form, so a state the admin UI
-- cannot produce fails loudly here. It keeps no waitlist yet: the waitlist is
-- per product, and a dated seat's place in line would be per date.

-- ---------------------------------------------------------------------------
-- The shape map.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.sells_seats_by_session(p_product_type public.product_type) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT p_product_type = 'trial'::public.product_type;
$$;

COMMENT ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) IS 'Whether a product of this type sells its seats by session — a seat is one date of the product, the product-local day of the session it was booked for, and carries that date in seats.session_date — rather than open-ended from the moment it is written. True for a trial alone. The one place in the database a type maps to a seat shape: every rule about the shape asks this rather than naming a type, and the app''s mirror of the map (src/lib/products/seat-shape.ts) is held equal to it by a DB test sweeping every product type. A pure function of its argument, reading no table, so it answers every caller identically, anon included.';

REVOKE ALL ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) TO anon;
GRANT EXECUTE ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sells_seats_by_session(p_product_type public.product_type) TO service_role;

-- ---------------------------------------------------------------------------
-- The product rules.
-- ---------------------------------------------------------------------------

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
  ADD CONSTRAINT chk_products_dated_seats_have_no_waitlist CHECK (
    NOT public.sells_seats_by_session(product_type) OR NOT waitlist_enabled
  );

COMMENT ON CONSTRAINT chk_products_dated_seats_have_no_waitlist ON public.products IS
  'A product selling seats by session keeps no waitlist: the waitlist is one line per product, and a dated seat''s line would be per date, so join_waitlist refuses such a product as it refuses any product whose waitlist is off.';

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

-- ---------------------------------------------------------------------------
-- The session a date names, and the day a dated seat holds.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone)
    LANGUAGE plpgsql STABLE
    SET search_path TO ''
    AS $$
BEGIN
  SELECT pl.starts_at, pl.ends_at
    INTO starts_at, ends_at
    FROM public.planned_session_dates(p_product_id, p_session_date, p_session_date) pl
   ORDER BY pl.starts_at
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'product % has no session planned on %', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the start and end instants of the session a product plans on a date (planned_session_dates: the schedule inside the term, less the holiday breaks). A date the plan holds no session on is refused with check_violation. The session a dated seat on that date was booked for: when it starts and ends decides whether it can still be booked, cancelled or removed. Granted to service_role alone: the SECURITY DEFINER seat writers call it, and the delete guard asks it as whoever deletes a seat.';

REVOKE ALL ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.planned_session_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) TO service_role;

CREATE FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone)
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT p_session_date::timestamp AT TIME ZONE p.timezone,
         (p_session_date + 1)::timestamp AT TIME ZONE p.timezone
    FROM public.products p
   WHERE p.id = p_product_id;
$$;

COMMENT ON FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the product-local day a date names, as instants: from its midnight in the product''s zone to the next. A dated seat ends at the day''s end and starts at its start, or at the moment it was written when that is on the day itself; capacity on a date is the held seats overlapping its day (count_held_seats). Granted to nobody: the seat writers and readers call it.';

REVOKE ALL ON FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.dated_seat_period(p_product_id uuid, p_session_date date, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) TO service_role;

CREATE FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.product_groups g WHERE g.product_id = p_product_id
         )
     AND NOT EXISTS (
           SELECT 1
             FROM public.product_groups g
            WHERE g.product_id = p_product_id
              AND NOT public.group_session_is_cancelled(g.id, p_session_date)
         );
$$;

COMMENT ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) IS 'Internal: whether a product''s session on a date is not running for anybody — the product has groups and every one of them has it cancelled or on a holiday (group_session_is_cancelled). A date only some groups cancelled still runs for the rest, as the admin dashboard reads it. A date cancelled this way cannot be booked. Not granted to `authenticated`.';

REVOKE ALL ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) TO service_role;

-- ---------------------------------------------------------------------------
-- A dated seat carries its date.
-- ---------------------------------------------------------------------------

ALTER TABLE public.seats ADD COLUMN session_date date;

COMMENT ON COLUMN public.seats.session_date IS 'The date this seat is for, on a product that sells seats by session (sells_seats_by_session): the product-local calendar date that keys a session everywhere else. Set exactly on those products'' seats, and never moved (validate_dated_seat). The seat''s period is that date''s product-local day (dated_seat_period): from its start, or from the moment the seat was written when that was on the day itself, to its end. NULL on every other seat, which is open-ended from the moment it was written.';

CREATE INDEX idx_seats_product_session_date ON public.seats USING btree (product_id, session_date) WHERE (session_date IS NOT NULL);

CREATE FUNCTION public.validate_dated_seat() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
  v_day_starts   timestamptz;
  v_day_ends     timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.session_date IS DISTINCT FROM OLD.session_date THEN
      RAISE EXCEPTION 'a seat''s date does not move (seat %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  -- A product that does not exist is the foreign key's to refuse.
  SELECT p.product_type INTO v_product_type
    FROM public.products p
   WHERE p.id = NEW.product_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF public.sells_seats_by_session(v_product_type) <> (NEW.session_date IS NOT NULL) THEN
    RAISE EXCEPTION 'a seat on product % carries a date exactly when the product sells seats by session', NEW.product_id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.session_date IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT d.starts_at, d.ends_at INTO v_day_starts, v_day_ends
    FROM public.dated_seat_period(NEW.product_id, NEW.session_date) d;
  IF NEW.started_at < v_day_starts
     OR NEW.started_at >= v_day_ends
     OR NEW.ended_at IS DISTINCT FROM v_day_ends THEN
    RAISE EXCEPTION 'a seat for % on product % runs inside that day and to its end, [%, %)',
      NEW.session_date, NEW.product_id, v_day_starts, v_day_ends
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.planned_session_dates(NEW.product_id, NEW.session_date, NEW.session_date)
  ) THEN
    RAISE EXCEPTION 'product % has no session planned on %', NEW.product_id, NEW.session_date
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_dated_seat() IS 'Trigger on seats, before an insert or a write of session_date: a seat carries a date exactly when its product sells seats by session (sells_seats_by_session), and a dated seat is written for one day — it starts inside the date''s product-local day (dated_seat_period), ends at that day''s end, and the plan (planned_session_dates) holds a session on the date. A seat''s date never moves. Refused with check_violation. Later the end may be brought forward like any seat''s (validate_seat_periods), and an edit of the plan that would take a booked date away is refused by refuse_trial_bookings_off_plan. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_dated_seat() FROM PUBLIC;

CREATE TRIGGER trg_seats_validate_dated_seat
  BEFORE INSERT OR UPDATE OF session_date ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.validate_dated_seat();

-- ---------------------------------------------------------------------------
-- The booking records the date it asks for, and its cancellation.
-- ---------------------------------------------------------------------------

ALTER TABLE public.bookings
  ADD COLUMN session_date date,
  ADD COLUMN cancelled_at timestamp with time zone,
  ADD COLUMN cancelled_by uuid,
  ADD CONSTRAINT bookings_cancelled_by_fkey FOREIGN KEY (cancelled_by)
    REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD CONSTRAINT chk_bookings_cancelled_by_needs_cancel CHECK (
    cancelled_at IS NOT NULL OR cancelled_by IS NULL
  ),
  ADD CONSTRAINT chk_bookings_cancelled_only_settled_trial CHECK (
    cancelled_at IS NULL
    OR (status = 'settled'::public.booking_status AND session_date IS NOT NULL)
  ),
  ADD CONSTRAINT chk_bookings_admin_session_booking_has_no_answers CHECK (
    purchase_shape IS NOT NULL
    OR session_date IS NULL
    OR (utm_source IS NULL AND school_of_gaming_marketing_opt_in IS NULL)
  );

COMMENT ON TABLE public.bookings IS 'One row per request a family made for a place on a product: who, what, the purchase shape, the currency and the answers they gave. Written by create_booking and join_waitlist, and by admin_enroll_participant on a product that sells seats by session, whose every seat is booked; confirm_booking turns one into a seat. A pending booking holds no seat, because count_held_seats reads seats alone, so this is not a pre-payment hold: it blocks nothing and no job cleans one up. Abandoned is derived when read: pending AND (stripe_checkout_session_id IS NULL OR checkout_closes_at < now()). That label is for display only for the first 3 days after checkout_closes_at, because a Session that completed while the webhook was failing stays pending until Stripe redelivers it. Abandoned bookings are kept as booking history for support, and a booking goes only when its account or product does (ON DELETE CASCADE). Its status records whether the request has finished processing and says nothing about a seat: seat state lives only on seats, and nothing counts seats from this table. Read by the parent who booked; a gamer has no policy.';

COMMENT ON COLUMN public.bookings.customer_id IS 'The parent the booking is for: the one who booked, or on an admin''s enrolment on a dated product the family the admin booked for. The only reader of the row.';

COMMENT ON COLUMN public.bookings.purchase_shape IS 'subscription_monthly, single_payment, free or external. NULL exactly on a booking with no purchase in it: a waitlist join, or an admin''s enrolment on a product that sells seats by session (which alone carries a session_date with no shape, and so no UTM tag and no marketing answer, by chk_bookings_admin_session_booking_has_no_answers), and then currency is NULL too (chk_bookings_shape_iff_currency) and the booking is settled with no Checkout Session (chk_bookings_no_shape_is_settled_without_session). A paid shape is what a seat''s payment marker reads.';

COMMENT ON COLUMN public.bookings.session_date IS 'The date the booking asks for, on a product that sells seats by session: the product-local calendar date that keys a session everywhere else. Set on every booking of such a product and on no other booking — create_booking and admin_enroll_participant refuse a date for any other product and require one for these. The date requested, never moved: the date a seat holds is seats.session_date.';

COMMENT ON COLUMN public.bookings.cancelled_at IS 'When the booking of a date was cancelled, before that date''s session started; NULL on every booking that was not. Set once, by end_seat, in the transaction that deletes the seat the booking settled into: a seat whose session never started held no place anybody was taught in, so the booking is the record that it was booked and given up. Only a settled dated booking is ever cancelled (chk_bookings_cancelled_only_settled_trial). Every dated seat is booked, an admin''s enrolment included, so every cancellation is recorded.';

COMMENT ON COLUMN public.bookings.cancelled_by IS 'Who cancelled the booking: the parent, or an admin. NULL while it is not cancelled (chk_bookings_cancelled_by_needs_cancel), and once the canceller''s profile is gone (ON DELETE SET NULL).';

COMMENT ON CONSTRAINT chk_bookings_admin_session_booking_has_no_answers ON public.bookings IS 'A booking with a session_date and no purchase_shape is an admin''s enrolment on a product that sells seats by session, and carries no UTM tag (whole or absent, so utm_source stands for all five) and no School of Gaming marketing answer: those are a family''s, given on its own visit.';
