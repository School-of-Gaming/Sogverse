--
-- Name: ensure_session_product_has_one_group(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ensure_session_product_has_one_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_ids uuid[];
  v_product     public.products;
  v_groups      integer;
  v_name        text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'products' THEN
      v_product_ids := ARRAY[NEW.id];
    WHEN 'product_groups' THEN
      -- The product a group joined and the one it left: an insert has no OLD
      -- row, and a delete no NEW one.
      CASE TG_OP
        WHEN 'INSERT' THEN v_product_ids := ARRAY[NEW.product_id];
        WHEN 'DELETE' THEN v_product_ids := ARRAY[OLD.product_id];
        ELSE v_product_ids := ARRAY[OLD.product_id, NEW.product_id];
      END CASE;
  END CASE;

  -- Lock each product before counting its groups, in id order, the lock
  -- apply_group_changes takes first, so two transactions each changing one
  -- product's groups count one after the other. A product deleted in the same
  -- transaction is not found and needs nothing, its groups cascading with it.
  FOR v_product IN
    SELECT p.*
      FROM public.products p
     WHERE p.id = ANY (v_product_ids)
       AND public.sells_seats_by_session(p.product_type)
     ORDER BY p.id
       FOR UPDATE
  LOOP
    SELECT count(*)
      INTO v_groups
      FROM public.product_groups g
     WHERE g.product_id = v_product.id;
    CONTINUE WHEN v_groups = 1;

    -- Named as the admin knows it: its English name, or failing that the name
    -- in the first of its locales.
    SELECT pt.name
      INTO v_name
      FROM public.product_translations pt
     WHERE pt.product_id = v_product.id
     ORDER BY pt.locale <> 'en', pt.locale
     LIMIT 1;

    RAISE EXCEPTION '"%" would have % groups: a % has exactly one, created with it, and its sessions divide its gamers',
                    v_name, v_groups, v_product.product_type
      USING ERRCODE = 'check_violation';
  END LOOP;

  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION ensure_session_product_has_one_group(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.ensure_session_product_has_one_group() IS 'The body of the two deferred constraint triggers that keep a product selling seats by session (sells_seats_by_session) at exactly one group: trg_products_keep_one_session_group (insert, or product_type written, on such a product) and trg_product_groups_keep_one_session_group (insert, delete, or product_id written: the product the group joined and the one it left). It runs at commit, once per queued row event, and refuses the commit with check_violation, naming the product by its English name (else its name in the first of its locales) and the count, when such a product still existing has any number of groups but one. The rule is intentional, not a gap: such a product is born with its group (create_session_product_group), its sessions rather than groups divide its gamers — the admin page shows a sessions board there instead of a groups panel — and the group carries the gedu staffing, the voice room and the group page, so every dated seat is placed in it as it starts (start_seat). apply_group_changes refuses adding or deleting a group there by name; this holds the rule for every other writer, the admin''s own Data API grant on product_groups included. A product deleted in the transaction is skipped, so its groups'' cascade is no violation. It locks each product FOR UPDATE in id order before counting, the lock the group editor takes first. SECURITY DEFINER because the committing role may hold no UPDATE right on products to take that lock with, and so that the count sees every group rather than those the role''s read policies admit.';


--
-- Name: FUNCTION ensure_session_product_has_one_group(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.ensure_session_product_has_one_group() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_session_product_has_one_group() TO service_role;


