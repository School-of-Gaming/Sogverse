--
-- Name: klaviyo_product_changed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.klaviyo_product_changed() RETURNS trigger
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


--
-- Name: FUNCTION klaviyo_product_changed(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.klaviyo_product_changed() IS 'Trigger on products (topic, type, billing mode, delivery mode, spoken language, location, dates, zone), product_translations (a name written, changed or removed), schedule_slots (a slot added, removed or changed) and product_holiday_calendars (a calendar followed or given up): files in the Klaviyo profile outbox every parent paying for a seat on the product, live or ended, or holding a waitlist entry on it — both products, for a row moved from one to another. The last two change the product''s plan, which a seat record''s first session is read from. Granted to nobody.';


--
-- Name: FUNCTION klaviyo_product_changed(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.klaviyo_product_changed() FROM PUBLIC;


