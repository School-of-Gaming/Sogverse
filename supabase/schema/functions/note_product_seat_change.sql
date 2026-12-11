--
-- Name: note_product_seat_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.note_product_seat_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_product_id := OLD.product_id;
  ELSE
    v_product_id := NEW.product_id;
  END IF;
  -- A product being deleted takes its seats and entries with it, and its own
  -- row is already gone by the time theirs are: there is nobody left to tell.
  INSERT INTO public.product_seat_changes (product_id, changed_at)
  SELECT p.id, clock_timestamp()
    FROM public.products p
   WHERE p.id = v_product_id
  ON CONFLICT (product_id) DO UPDATE SET changed_at = EXCLUDED.changed_at;
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION note_product_seat_change(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.note_product_seat_change() IS 'Trigger on seats (insert, an end, a delete) and waitlist_entries (insert, delete): stamps the product''s product_seat_changes row with the clock, so the parent-facing counter hears that the counts may have changed. Writes nothing for a product that is being deleted. Granted to nobody.';


--
-- Name: FUNCTION note_product_seat_change(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.note_product_seat_change() FROM PUBLIC;


