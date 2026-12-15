--
-- Name: refuse_closed_date(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_closed_date(p_product_id uuid, p_session_date date) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- The date as the product lists it: the plan holds a session on it, or
  -- planned_session_period refuses it.
  PERFORM public.planned_session_period(p_product_id, p_session_date);
  -- The clock, not now(): the caller holds the product lock, and its now()
  -- predates it. Booking closes when the date's own session ends, or when
  -- its day does if the session runs past midnight: a seat holds the day
  -- alone, so one written after it would be refused by validate_dated_seat.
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
-- Name: FUNCTION refuse_closed_date(p_product_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refuse_closed_date(p_product_id uuid, p_session_date date) IS 'Internal: refuses, with check_violation, a date of a product selling seats by session that can no longer be booked or waited for: one the plan holds no session on (planned_session_period; the date as the product lists it, never one derived from a viewer''s zone), one whose booking has closed by the clock (dated_booking_closes_at: the date''s own session''s end, so one under way still passes, or the end of its product-local day when the session runs past midnight), refused as a session that has already ended, and one every group cancelled (product_session_is_cancelled) — the three waitlist_entry_is_open reads an entry open by. The one statement of these refusals: the booking route (trial-booking-refusal.ts) and the admin routes (dated-seat-refusal.ts) match their messages, so a rewording rewords the patterns there. Asked under the product lock by bookable_dated_seat, for every booking of a date and every family''s place in a date''s line, and by demote_to_waitlist, admin_move_waitlist_entry and admin_add_to_waitlist, for the place in line an admin files. Granted to nobody: the SECURITY DEFINER writers call it.';


--
-- Name: FUNCTION refuse_closed_date(p_product_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refuse_closed_date(p_product_id uuid, p_session_date date) FROM PUBLIC;


