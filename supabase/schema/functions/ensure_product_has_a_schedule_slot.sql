--
-- Name: ensure_product_has_a_schedule_slot(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ensure_product_has_a_schedule_slot() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'products' THEN
    v_product_id := NEW.id;
  ELSE
    v_product_id := OLD.product_id;
  END IF;

  -- The product is gone by commit, its slots cascading with it: nothing to hold.
  IF NOT EXISTS (
    SELECT 1 FROM public.products WHERE id = v_product_id
  ) THEN
    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.schedule_slots WHERE product_id = v_product_id
  ) THEN
    RETURN NULL;
  END IF;

  RAISE EXCEPTION 'Product % has no schedule slot: every product needs at least one', v_product_id
    USING ERRCODE = 'check_violation';
END;
$$;


--
-- Name: FUNCTION ensure_product_has_a_schedule_slot(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.ensure_product_has_a_schedule_slot() IS 'The body of the two deferred constraint triggers that keep every product with at least one schedule_slots row. It runs at commit, once for each product inserted and for each slot deleted or moved to another product in the transaction, and refuses the commit (check_violation, naming the product) when that product still exists and has no slot. A product deleted in the same transaction passes, since its slots cascade with it. SECURITY DEFINER so that the check counts every slot whichever role commits, rather than the slots that role''s policies let it read.';


--
-- Name: FUNCTION ensure_product_has_a_schedule_slot(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ensure_product_has_a_schedule_slot() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_product_has_a_schedule_slot() TO service_role;


