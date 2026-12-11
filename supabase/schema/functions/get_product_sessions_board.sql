--
-- Name: get_product_sessions_board(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer DEFAULT 0) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_count integer;
  v_sessions   jsonb;
BEGIN
  PERFORM public.assert_admin();

  SELECT seat_count INTO v_seat_count
    FROM public.products
   WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- One document per date an admin can book (get_session_seat_counts: every
  -- planned session that has not ended, to the booking horizon and the weeks
  -- past it asked for), with the counts it already carries. A product that
  -- does not sell seats by session lists none.
  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'session_date',   sc.session_date,
             'starts_at',      sc.starts_at,
             'ends_at',        sc.ends_at,
             'seat_count',     v_seat_count,
             'cancelled',      sc.cancelled,
             'held_count',     sc.held_count,
             'waitlist_count', sc.waitlist_count,
             -- The open offers standing on the date's line: an admin reads them
             -- beside the free seats, as the dashboard does.
             'live_offer_count', (
               SELECT count(*)::integer
                 FROM public.waitlist_entries po
                WHERE po.product_id = p_product_id
                  AND po.session_date = sc.session_date
                  AND public.waitlist_entry_is_open(po.product_id, po.session_date)
                  AND po.seat_offer_sent_at IS NOT NULL
                  AND public.seat_offer_deadline(po) > now()
             ),
             -- Who is booked: the seats held on the date (is_held_seat), the
             -- seats its held_count counts, each with the person the groups
             -- panel draws and the group it is placed in now, if any.
             'register', COALESCE((
               SELECT jsonb_agg(
                        public.group_panel_person_document(s.participant_id, s.customer_id)
                        || jsonb_build_object(
                             'seat_id',         s.id,
                             'enrollment_id',   s.enrollment_id,
                             'seat_started_at', s.started_at,
                             'start_cause',     s.start_cause,
                             'group_id', (
                               SELECT sp.group_id
                                 FROM public.seat_placements sp
                                WHERE sp.seat_id = s.id
                                  AND public.is_held_placement(sp.ended_at)
                                ORDER BY sp.started_at DESC
                                LIMIT 1
                             )
                           )
                        ORDER BY s.created_at, s.id
                      )
                 FROM public.seats s
                WHERE s.product_id = p_product_id
                  AND s.session_date = sc.session_date
                  AND public.is_held_seat(s.ended_at)
             ), '[]'::jsonb),
             -- Who waits: the date's open line in its order, each with its
             -- place in it and the offer it holds.
             'waitlist', COALESCE((
               SELECT jsonb_agg(
                        public.group_panel_person_document(w.participant_id, w.customer_id)
                        || jsonb_build_object(
                             'waitlist_entry_id',             w.id,
                             'session_date',                  w.session_date,
                             'waitlisted_at',                 w.waitlisted_at,
                             'waitlist_position',             public.waitlist_position(w.id),
                             'seat_offer_sent_at',            w.seat_offer_sent_at,
                             'seat_offer_expiry_notified_at', w.seat_offer_expiry_notified_at,
                             'seat_offer_deadline',           public.seat_offer_deadline(w)
                           )
                        ORDER BY w.waitlisted_at, w.id
                      )
                 FROM public.waitlist_entries w
                WHERE w.product_id = p_product_id
                  AND w.session_date = sc.session_date
                  AND public.waitlist_entry_is_open(w.product_id, w.session_date)
             ), '[]'::jsonb)
           )
           ORDER BY sc.starts_at
         ), '[]'::jsonb)
    INTO v_sessions
    FROM public.get_session_seat_counts(p_product_id, p_weeks_past_horizon) sc;

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'sessions',   v_sessions
  );
END;
$$;


--
-- Name: FUNCTION get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) IS 'Admin-gated read behind the sessions board of a product selling seats by session: {product_id, sessions}, one document per date an admin can book — every planned session that has not ended, to the booking horizon and p_weeks_past_horizon weeks past it (get_session_seat_counts) — soonest first, and none for any other product. Each carries session_date, starts_at, ends_at, seat_count (the product''s cap, which is per date), cancelled (every group has it off), held_count, waitlist_count, live_offer_count (open entries of the date holding an offer still live, seat_offer_deadline), its register — the seats held on the date (is_held_seat), in the order they were written, each the groups panel''s person document (group_panel_person_document) with seat_id, enrollment_id, seat_started_at, start_cause and group_id, the group its placement holding a place is in, NULL in the unassigned inbox — and its waitlist — the date''s open entries (waitlist_entry_is_open) in line order, each the same person document with waitlist_entry_id, session_date, waitlisted_at, waitlist_position (waitlist_position), seat_offer_sent_at, seat_offer_expiry_notified_at and seat_offer_deadline. An unknown product raises P0002. SECURITY DEFINER because the seats, entries and people of every family on the product are not an admin''s to read row by row through this one call otherwise; the assert_admin() first statement is what authorizes it.';


--
-- Name: FUNCTION get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT ALL ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;


