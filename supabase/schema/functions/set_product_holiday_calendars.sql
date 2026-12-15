--
-- Name: set_product_holiday_calendars(uuid, uuid[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_already_run date[];
BEGIN
  PERFORM public.assert_admin();
  -- Read before the calendars change, while the plan still holds the
  -- sessions.
  v_already_run := public.trial_dates_already_run(ARRAY[p_product_id]);
  PERFORM public.replace_product_holiday_calendars(p_product_id, p_calendar_ids);
  -- A break that withdraws a booked trial session refuses the attachment.
  PERFORM public.refuse_trial_bookings_off_plan(ARRAY[p_product_id], v_already_run);
END;
$$;


--
-- Name: FUNCTION set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) IS 'Replace the set of holiday calendars a club or a trial follows, admin-only and guard-first on assert_admin. The guarded writer of product_holiday_calendars — no Data API role holds a write grant — and what create_product calls; its body is replace_product_holiday_calendars, which update_product calls directly among its other changes. NULL and an empty array both mean "follows none", which is how the set is cleared. A non-empty set on a product that is neither a club (consumer_club or municipality_club) nor a trial is refused with check_violation, and on a product that does not exist with no_data_found; an unknown calendar is refused by the foreign key. A NULL element is refused with check_violation, and the replacing DELETE is a two-valued NOT EXISTS, as in set_product_required_consents. On a product selling seats by session it refuses with P0037, naming the dates, a set whose breaks would withdraw the date of a booking held there (refuse_trial_bookings_off_plan), the dates whose sessions had already run named apart (trial_dates_already_run, read before the set changes).';


--
-- Name: FUNCTION set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.set_product_holiday_calendars(p_product_id uuid, p_calendar_ids uuid[]) TO service_role;


