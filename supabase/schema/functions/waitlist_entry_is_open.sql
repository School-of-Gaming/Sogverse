--
-- Name: waitlist_entry_is_open(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  -- The session a date names is the plan's first on it, as
  -- planned_session_period reads it; a date the plan no longer holds names
  -- none, and its entry waits for nothing.
  SELECT p_session_date IS NULL
      OR COALESCE((
           SELECT pl.ends_at > clock_timestamp()
             FROM public.planned_session_dates(p_product_id, p_session_date, p_session_date) pl
            ORDER BY pl.starts_at
            LIMIT 1
         ), false);
$$;


--
-- Name: FUNCTION waitlist_entry_is_open(p_product_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) IS 'Whether a waitlist entry on a product, waiting for p_session_date, is still waiting for something: always, for an entry with no date, which waits for any seat of its product; for a date''s entry, while the session the plan holds on that date has not ended by the clock, and never once the plan holds none there. A dead entry holds no place in line: every reader of the line asks this, and the participant''s next join or booking deletes it (drop_dead_waitlist_entry). Asked of the clock, as is_held_seat is, because the writers asking it hold the product lock and their now() predates it; VOLATILE because it reads the clock. SECURITY INVOKER over planned_session_dates, catalogue facts every caller reads alike, and the two values it is handed, so it says nothing about an entry. Reachable by authenticated because the is_open computed field runs as its caller and asks it.';


--
-- Name: FUNCTION waitlist_entry_is_open(p_product_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) TO authenticated;
GRANT ALL ON FUNCTION public.waitlist_entry_is_open(p_product_id uuid, p_session_date date) TO service_role;


