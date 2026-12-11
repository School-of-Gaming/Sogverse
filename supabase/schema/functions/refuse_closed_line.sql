--
-- Name: refuse_closed_line(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_closed_line(p_product_id uuid, p_session_date date) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- The gates bookable_dated_seat opens with, the three waitlist_entry_is_open
  -- reads an entry as open by: the plan holds the date (planned_session_period
  -- refuses one it does not), booking it has not closed, and not every group
  -- cancelled it.
  PERFORM public.planned_session_period(p_product_id, p_session_date);
  -- The clock, not now(): the caller holds the product lock, and its now()
  -- predates it.
  IF public.dated_booking_closes_at(p_product_id, p_session_date) <= clock_timestamp() THEN
    RAISE EXCEPTION 'the session of trial % on % has already ended', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.product_session_is_cancelled(p_product_id, p_session_date) THEN
    RAISE EXCEPTION 'the session of trial % on % is cancelled', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;


--
-- Name: FUNCTION refuse_closed_line(p_product_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refuse_closed_line(p_product_id uuid, p_session_date date) IS 'Internal: refuses, with check_violation, a date of a product selling seats by session that an admin cannot put a place in line for — one the plan holds no session on (planned_session_period), whose booking has closed by the clock (dated_booking_closes_at), or that every group cancelled (product_session_is_cancelled): a date a family could not wait for, as waitlist_entry_is_open reads an entry dead on it. Its refusals share their wording with bookable_dated_seat''s, which the admin routes translate. Asked under the product lock by demote_to_waitlist and admin_move_waitlist_entry. Granted to nobody.';


--
-- Name: FUNCTION refuse_closed_line(p_product_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refuse_closed_line(p_product_id uuid, p_session_date date) FROM PUBLIC;


