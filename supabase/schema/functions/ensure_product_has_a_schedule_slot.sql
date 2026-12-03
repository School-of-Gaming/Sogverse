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

  -- Lock the product before counting its slots. Two transactions each deleting
  -- a different one of a product's two slots would otherwise both count the
  -- other's slot as still there and both commit; with the lock the second
  -- waits for the first to commit, and its count below, a fresh statement under
  -- READ COMMITTED, sees what the first deleted. Locking a row this
  -- transaction already holds (its own new product, update_product's gate
  -- lock) is a no-op.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- The product is gone by commit, its slots cascading with it: nothing to hold.
  IF NOT FOUND THEN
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

COMMENT ON FUNCTION public.ensure_product_has_a_schedule_slot() IS 'The body of the two deferred constraint triggers that keep every product with at least one schedule_slots row. It runs at commit, once for each product inserted and for each slot deleted or moved to another product in the transaction, and refuses the commit (check_violation, naming the product) when that product still exists and has no slot. A product deleted in the same transaction passes, since its slots cascade with it. Before counting, it locks the product row FOR UPDATE, so two transactions each deleting a different one of a product''s last two slots run their checks one after the other and the second sees the first''s delete and is refused; no DB test covers that race, because the suite reaches the database through REST, which cannot hold two transactions open at once to interleave them. SECURITY DEFINER because the committing role may have no UPDATE right on products to take that lock with, and so that the count sees every slot of the product rather than the slots that role''s read policies admit.';


--
-- Name: FUNCTION ensure_product_has_a_schedule_slot(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ensure_product_has_a_schedule_slot() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_product_has_a_schedule_slot() TO service_role;


