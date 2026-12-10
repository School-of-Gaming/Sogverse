--
-- Name: product_session_is_cancelled(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.product_groups g WHERE g.product_id = p_product_id
         )
     AND NOT EXISTS (
           SELECT 1
             FROM public.product_groups g
            WHERE g.product_id = p_product_id
              AND NOT public.group_session_is_cancelled(g.id, p_session_date)
         );
$$;


--
-- Name: FUNCTION product_session_is_cancelled(p_product_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) IS 'Whether a product''s session on a date is not running for anybody — the product has groups and every one of them has it cancelled or on a holiday (group_session_is_cancelled). A date only some groups cancelled still runs for the rest, as the admin dashboard reads it. A date cancelled this way cannot be booked, and a place in its line waits for nothing (waitlist_entry_is_open). SECURITY DEFINER because the cancellations are staff rows: it hands back one boolean about a product''s date, the flag get_session_seat_counts already hands anon as `cancelled`, and nothing of who cancelled or why — identical for every caller. Reachable by authenticated because the is_open computed field on waitlist entries runs as its caller and asks it.';


--
-- Name: FUNCTION product_session_is_cancelled(p_product_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.product_session_is_cancelled(p_product_id uuid, p_session_date date) TO service_role;


