--
-- Name: note_seat_pause_change(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.note_seat_pause_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_seat_id := OLD.seat_id;
  ELSE
    v_seat_id := NEW.seat_id;
  END IF;
  -- A pause deleted with its seat finds no seat, and the seat's own delete
  -- has stamped the product already; so has a product being deleted.
  INSERT INTO public.product_seat_changes (product_id, changed_at)
  SELECT p.id, clock_timestamp()
    FROM public.seats s
    JOIN public.products p ON p.id = s.product_id
   WHERE s.id = v_seat_id
  ON CONFLICT (product_id) DO UPDATE SET changed_at = EXCLUDED.changed_at;
  RETURN NULL;
END;
$$;


--
-- Name: FUNCTION note_seat_pause_change(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.note_seat_pause_change() IS 'Trigger on seat_pauses (insert, update, delete): stamps the product_seat_changes row of the pause''s seat''s product with the clock, as note_product_seat_change does for a seat, so a view subscribed to the product''s stamp reads its roster again when a participant pauses or resumes. Writes nothing when the seat or its product is gone. Granted to nobody.';


--
-- Name: FUNCTION note_seat_pause_change(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.note_seat_pause_change() FROM PUBLIC;


