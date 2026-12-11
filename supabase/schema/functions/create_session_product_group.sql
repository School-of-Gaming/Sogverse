--
-- Name: create_session_product_group(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_session_product_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Unnamed: the product's only group shows no group name, and an admin may
  -- name it.
  INSERT INTO public.product_groups (product_id)
  VALUES (NEW.id);
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION create_session_product_group(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_session_product_group() IS 'The body of trg_products_create_session_group: writes the one group of a product that sells seats by session (sells_seats_by_session), in the transaction that inserts the product, unnamed — a product''s only group shows no group name — and an admin may name it. Such a product has exactly one group, created with it and never added to or taken away: its sessions, not groups, divide its gamers, and the group carries the gedu staffing, the voice room and the group page. Being a trigger, it holds for every writer of a product — create_product, a seed, a fixture — and create_product, which runs as the admin and holds no write on product_groups, needs no door of its own to it. SECURITY DEFINER for that reason.';


--
-- Name: FUNCTION create_session_product_group(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_session_product_group() FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_session_product_group() TO service_role;


