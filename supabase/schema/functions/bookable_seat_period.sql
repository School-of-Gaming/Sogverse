--
-- Name: bookable_seat_period(uuid, uuid, date, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) RETURNS record
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_product_type public.product_type;
BEGIN
  SELECT p.product_type INTO v_product_type
    FROM public.products p
   WHERE p.id = p_product_id;
  -- Any product but a trial: the seat starts now and stays open, and there is
  -- no session to choose.
  IF v_product_type <> 'trial' THEN
    IF p_session_date IS NOT NULL THEN
      RAISE EXCEPTION 'product % is not a trial, so a booking names no session', p_product_id
        USING ERRCODE = 'check_violation';
    END IF;
    starts_at := now();
    ends_at := NULL;
    RETURN;
  END IF;
  IF p_session_date IS NULL THEN
    RAISE EXCEPTION 'a booking of trial % names the session it is for', p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT sp.starts_at, sp.ends_at INTO starts_at, ends_at
    FROM public.planned_session_period(p_product_id, p_session_date) sp;
  -- The clock, not now(): the caller holds the product lock, and its now()
  -- predates it.
  IF starts_at <= clock_timestamp() THEN
    RAISE EXCEPTION 'the session of trial % on % has already started', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF p_until IS NOT NULL AND starts_at > p_until THEN
    RAISE EXCEPTION 'the session of trial % on % is beyond the booking horizon', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  IF public.product_session_is_cancelled(p_product_id, p_session_date) THEN
    RAISE EXCEPTION 'the session of trial % on % is cancelled', p_product_id, p_session_date
      USING ERRCODE = 'check_violation';
  END IF;
  -- One upcoming session at a time: a seat that still holds its place is a
  -- session booked and not yet over.
  IF EXISTS (
    SELECT 1 FROM public.seats s
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND public.is_held_seat(s.ended_at)
  ) THEN
    RAISE EXCEPTION 'participant % already holds a session of trial %', p_participant_id, p_product_id
      USING ERRCODE = 'unique_violation';
  END IF;
  -- Once per participant: marked present at a session of the trial. A mark is
  -- written only for somebody on the session's register, from its start, so a
  -- present mark is a session they held a seat for and came to. An absent mark,
  -- or none, costs nothing.
  IF EXISTS (
    SELECT 1
      FROM public.session_attendance a
      JOIN public.group_sessions gs ON gs.id = a.session_id
      JOIN public.product_groups g ON g.id = gs.group_id
     WHERE g.product_id = p_product_id
       AND a.participant_id = p_participant_id
       AND a.status = 'present'
  ) THEN
    RAISE EXCEPTION 'participant % has already attended trial %', p_participant_id, p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
  -- The last session settled first: a seat on the trial whose session ran its
  -- course, placed in a group that ran it, with no mark for the participant on
  -- that date yet. Until a gedu marks them absent they would look booked into
  -- two sessions. A seat never placed was on no register, so no mark can come
  -- for it, and a session its group cancelled takes none; neither holds them.
  IF EXISTS (
    SELECT 1
      FROM public.seats s
      JOIN public.products p ON p.id = s.product_id
     CROSS JOIN LATERAL (
           SELECT (s.started_at AT TIME ZONE p.timezone)::date AS session_date
           ) AS d
     WHERE s.product_id = p_product_id
       AND s.participant_id = p_participant_id
       AND s.end_cause = 'session_over'
       AND NOT public.is_held_seat(s.ended_at)
       AND EXISTS (
             SELECT 1
               FROM public.seat_placements sp
              WHERE sp.seat_id = s.id
                AND NOT public.group_session_is_cancelled(sp.group_id, d.session_date)
           )
       AND NOT EXISTS (
             SELECT 1
               FROM public.session_attendance a
               JOIN public.group_sessions gs ON gs.id = a.session_id
               JOIN public.product_groups g ON g.id = gs.group_id
              WHERE g.product_id = p_product_id
                AND gs.session_date = d.session_date
                AND a.participant_id = p_participant_id
           )
  ) THEN
    RAISE EXCEPTION 'participant % has an earlier session of trial % with no attendance mark yet', p_participant_id, p_product_id
      USING ERRCODE = 'check_violation';
  END IF;
END;
$$;


--
-- Name: FUNCTION bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) IS 'Internal: the period a new seat for this participant on this product would hold, after refusing what a booking may not ask for. Any product but a trial: now() and open-ended, and a session date is refused. A trial: the session the date names, required, from planned_session_period, refused (check_violation) when the plan holds none, when it has started by the clock, when it starts after p_until (the family''s booking horizon; NULL for an admin, who has none), when every group of the product cancelled it, when the participant was marked present at a session of the trial — a trial is tried once, and a cancellation or an absence costs nothing — or when the participant has an earlier session of the trial behind them, placed in a group that did not cancel it, with no attendance mark for them on its date yet: they book again once it is marked. A participant whose trial seat still holds its place is refused with unique_violation: one upcoming session at a time. The caller holds the product lock. Granted to nobody: the SECURITY DEFINER seat writers call it.';


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: FUNCTION bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.bookable_seat_period(p_product_id uuid, p_participant_id uuid, p_session_date date, p_until timestamp with time zone, OUT starts_at timestamp with time zone, OUT ends_at timestamp with time zone) FROM PUBLIC;


