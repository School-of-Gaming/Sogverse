--
-- Name: waitlist_entry_is_open(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- A date's entry waits while the date can still be booked
  -- (dated_booking_closes_at) and some group still runs its session; a date
  -- the plan no longer holds names no session, and its entry waits for
  -- nothing.
  SELECT p_session_date IS NULL
      OR (
           COALESCE(
             public.dated_booking_closes_at(p_product_id, p_session_date) > clock_timestamp(),
             false
           )
           AND NOT public.product_session_is_cancelled(p_product_id, p_session_date)
         );
$$;


--
-- Name: FUNCTION waitlist_entry_is_open(p_product_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) IS 'Whether a waitlist entry on a product, waiting for p_session_date, is still waiting for something: always, for an entry with no date, which waits for any seat of its product; for a date''s entry, while booking the date has not closed by the clock (dated_booking_closes_at: the end of the session the plan holds on that date, or of its product-local day when the session runs past midnight), and not while every group has the date cancelled (product_session_is_cancelled), which booking and accepting or promoting it refuse — an entry on it reads dead, and a restore brings it back to the line —, and never once the plan holds none there. A dead entry holds no place in line: every reader of the line asks this, and the participant''s next join or booking deletes it (drop_dead_waitlist_entry). Asked of the clock, as is_held_seat is, because the writers asking it hold the product lock and their now() predates it; VOLATILE because it reads the clock. SECURITY INVOKER over dated_booking_closes_at, catalogue facts every caller reads alike, and product_session_is_cancelled, one boolean about the date, and the two values it is handed, so it says nothing about an entry. Reachable by authenticated because the is_open computed field runs as its caller and asks it.';


--
-- Name: FUNCTION waitlist_entry_is_open(p_product_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) TO service_role;


