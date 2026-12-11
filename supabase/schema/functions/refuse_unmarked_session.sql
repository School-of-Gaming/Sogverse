--
-- Name: refuse_unmarked_session(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refuse_unmarked_session(p_product_id uuid, p_participant_id uuid) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- A dated seat whose session ran its course with the participant on its
  -- register — a placement of the seat overlapping the session of a group
  -- that ran it, the rule record_attendance marks by — and no mark for them
  -- on that date yet.
  -- Until a gedu marks them they would look booked into two sessions. A seat
  -- on no register, never placed or regrouped out before its session, can
  -- take no mark, and a session its group cancelled takes none; a seat an
  -- admin removed ended with a cause of its own. None of them holds them.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND s.session_date IS NOT NULL
       AND s.end_cause = 'session_over'
       AND EXISTS (
             SELECT 1
               FROM public.planned_session_dates(s.product_id, s.session_date, s.session_date) pl
              WHERE pl.ends_at <= clock_timestamp()
           )
       AND EXISTS (
             SELECT 1
               FROM public.product_groups g
              CROSS JOIN LATERAL public.group_placements_during(
                      g.id,
                      public.group_session_starts_at(g.id, s.session_date),
                      public.group_session_ends_at(g.id, s.session_date)
                    ) r
              WHERE g.product_id = p_product_id
                AND r.seat_id = s.id
                AND NOT public.group_session_is_cancelled(g.id, s.session_date)
           )
       AND NOT EXISTS (
             SELECT 1
               FROM public.session_attendance a
               JOIN public.group_sessions gs ON gs.id = a.session_id
               JOIN public.product_groups g ON g.id = gs.group_id
              WHERE g.product_id = p_product_id
                AND gs.session_date = s.session_date
                AND a.participant_id = p_participant_id
           )
  ) THEN
    RAISE EXCEPTION 'participant % has an earlier session of trial % with no attendance mark yet', p_participant_id, p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;


--
-- Name: FUNCTION refuse_unmarked_session(p_product_id uuid, p_participant_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.refuse_unmarked_session(p_product_id uuid, p_participant_id uuid) IS 'Internal: refuses, with check_violation, a participant whose last session of a product selling seats by session is not settled: a dated seat of theirs whose session ran its course by the clock with them on its register — a placement of the seat overlapping the session (group_placements_during over group_session_starts_at and group_session_ends_at) of a group that did not cancel it — and no attendance mark for them on its date yet. Until a gedu marks them they would look booked into two sessions, so they book or wait again once it is marked. A seat on no register, never placed or regrouped out before its session, can take no mark and holds nothing, nor does a session its group cancelled; a seat an admin removed ended with a cause of its own. Admins are held to it too: bookable_dated_seat asks it of every booking of a date and every family''s place in a date''s line, and admin_add_to_waitlist of the place an admin files. The booking route (trial-booking-refusal.ts) and the admin routes (dated-seat-refusal.ts) match its message. The caller holds the product lock. Granted to nobody: the SECURITY DEFINER writers call it.';


--
-- Name: FUNCTION refuse_unmarked_session(p_product_id uuid, p_participant_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.refuse_unmarked_session(p_product_id uuid, p_participant_id uuid) FROM PUBLIC;


