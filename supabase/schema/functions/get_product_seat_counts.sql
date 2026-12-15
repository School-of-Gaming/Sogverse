--
-- Name: get_product_seat_counts(uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) RETURNS TABLE(product_id uuid, held_count integer, waitlist_count integer)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         public.count_held_seats(p.id, now(), NULL),
         (SELECT COUNT(*)::integer
            FROM public.waitlist_entries w
           WHERE w.product_id = p.id
             AND public.waitlist_entry_is_open(w.product_id, w.session_date))
    FROM public.products p
   WHERE p.id = ANY (p_product_ids)
   ORDER BY p.id;
$$;


--
-- Name: FUNCTION get_product_seat_counts(p_product_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) IS 'Per product asked for that exists: held_count, the seats holding their place now (count_held_seats from now, open-ended — every seat that holds its place), the number a club''s seat cap is measured against and the parent-facing counter shows; and waitlist_count, its open waitlist entries (waitlist_entry_is_open). On a product that sells seats by session held_count is every date still held and waitlist_count every date''s line together, which no cap is measured against; its per-date counts are get_session_seat_counts. SECURITY DEFINER because it is an aggregate over other families'' seats and entries, which no caller may read: it hands back the two numbers alone, identical for every caller, anon included, as the public rollup it replaces did. A live view subscribes to product_seat_changes and reads this again.';


--
-- Name: FUNCTION get_product_seat_counts(p_product_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO anon;
GRANT ALL ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO service_role;


