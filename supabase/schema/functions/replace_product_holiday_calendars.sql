--
-- Name: replace_product_holiday_calendars(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) IS 'Internal: the body of set_product_holiday_calendars, its writer of product_holiday_calendars, without its guard or its refusal. NULL and an empty array both mean "follows none". A non-empty set on a product that is neither a club (consumer_club or municipality_club) nor a trial is refused with check_violation, and on a product that does not exist with no_data_found; an unknown calendar is refused by the foreign key. A NULL element is refused with check_violation, and the replacing DELETE is a two-valued NOT EXISTS, as in set_product_required_consents. Called by set_product_holiday_calendars, and by update_product among its other changes, which refuses a stranded booking once at its end. Granted to nobody.';


--
-- Name: FUNCTION replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.replace_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) FROM PUBLIC;


