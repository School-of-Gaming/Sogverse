--
-- Name: create_session_product_group(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_session_product_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Named as the admin groups panel names a product's first group by
  -- default, in English: the database has no reader's language to name it
  -- in, and an admin may rename it.
  INSERT INTO public.product_groups (product_id, name)
  VALUES (NEW.id, 'Group A');
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION create_session_product_group(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_session_product_group() IS 'The body of trg_products_create_session_group: writes the one group of a product that sells seats by session (sells_seats_by_session), in the transaction that inserts the product, named "Group A" — the admin groups panel''s default name for a product''s first group, in English, since the database has no reader''s language; an admin may rename it. Such a product has exactly one group, created with it and never added to or taken away: its sessions, not groups, divide its gamers, and the group carries the gedu staffing, the voice room and the group page. Being a trigger, it holds for every writer of a product — create_product, a seed, a fixture — and create_product, which runs as the admin and holds no write on product_groups, needs no door of its own to it. SECURITY DEFINER for that reason.';


--
-- Name: FUNCTION create_session_product_group(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_session_product_group() FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_session_product_group() TO service_role;


