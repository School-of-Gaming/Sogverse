--
-- Name: sync_seat_pause(uuid, timestamp with time zone, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone DEFAULT NULL::timestamp with time zone, p_scheduled_for timestamp with time zone DEFAULT NULL::timestamp with time zone, p_resumes_at timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
  v_seat       public.seats;
  v_pause      public.seat_pauses;
  v_now        timestamptz;
  v_last_end   timestamptz;
  v_reported   timestamptz;
  v_start      timestamptz;
  v_resumes    timestamptz;
BEGIN
  IF p_paused_since IS NOT NULL AND p_scheduled_for IS NOT NULL THEN
    RAISE EXCEPTION 'a pause is under way or scheduled, not both (seat %)', p_seat_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
  END IF;

  -- The product before the seat: the lock order every seat writer follows,
  -- so two deliveries for one seat, or a delivery and the seat's end, run one
  -- after the other, and each reads what the other wrote.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- Every instant this writer stamps, and every "has it started" it asks, is
  -- the clock read under the lock: past every instant a writer that held the
  -- lock before it stamped, which its own now(), taken before it queued, may
  -- not be.
  v_now := clock_timestamp();

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;

  -- An ended seat's pauses ended or went with it.
  IF NOT FOUND OR NOT public.is_held_seat(v_seat.ended_at) THEN
    RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
  END IF;

  SELECT * INTO v_pause
    FROM public.seat_pauses
   WHERE seat_id = p_seat_id
     AND ended_at IS NULL;

  SELECT max(p.ended_at) INTO v_last_end
    FROM public.seat_pauses p
   WHERE p.seat_id = p_seat_id
     AND p.ended_at IS NOT NULL;

  -- No pause: one we hold that has started has just ended, and one still to
  -- start was removed, which leaves no history to keep.
  IF p_paused_since IS NULL AND p_scheduled_for IS NULL THEN
    IF v_pause.id IS NULL THEN
      RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
    END IF;
    IF v_pause.started_at <= v_now THEN
      UPDATE public.seat_pauses
         SET ended_at  = v_now,
             end_cause = 'resumed'
       WHERE id = v_pause.id;
      RETURN jsonb_build_object('kind', 'resumed', 'seat_id', p_seat_id);
    END IF;
    DELETE FROM public.seat_pauses WHERE id = v_pause.id;
    RETURN jsonb_build_object('kind', 'unscheduled', 'seat_id', p_seat_id);
  END IF;

  -- The start Stripe reports, no earlier than the seat's: a subscription
  -- paused before a club switch is paused on the new seat from that seat's
  -- start. Every planned resume this writer stores is after the start it is
  -- stored with, and one that is not is dropped, as Stripe giving none.
  v_reported := COALESCE(p_paused_since, p_scheduled_for);
  v_start := GREATEST(v_reported, v_seat.started_at);

  -- A pause we hold that has started.
  IF v_pause.id IS NOT NULL AND v_pause.started_at <= v_now THEN
    -- A pause scheduled to start later than ours: the subscription is not
    -- paused now, so ours ended — it resumed — and another was scheduled
    -- since. Ours ends before the new one is written, which starts no
    -- earlier than that end.
    IF p_scheduled_for IS NOT NULL AND v_start > v_pause.started_at THEN
      UPDATE public.seat_pauses
         SET ended_at  = v_now,
             end_cause = 'resumed'
       WHERE id = v_pause.id;
      v_start := GREATEST(v_start, v_now);
      INSERT INTO public.seat_pauses (seat_id, started_at, resumes_at)
      VALUES (p_seat_id, v_start,
              CASE WHEN p_resumes_at > v_start THEN p_resumes_at END);
      RETURN jsonb_build_object('kind', 'resumed_and_scheduled', 'seat_id', p_seat_id);
    END IF;

    -- A pause scheduled to start earlier than ours describes a schedule
    -- older than the pause we hold: stale, and nothing to take from it.
    IF p_scheduled_for IS NOT NULL AND v_start < v_pause.started_at THEN
      RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
    END IF;

    -- Paused now, or scheduled for the very start we hold — Stripe has not
    -- yet moved the subscription to paused at its own scheduled instant:
    -- either way the pause we hold. Its start stays. A report with no planned
    -- resume keeps the stored one: Stripe drops the schedule after a failed
    -- resumption payment, and the passed resume is how that failure reads.
    v_resumes := CASE WHEN p_resumes_at > v_pause.started_at THEN p_resumes_at END;
    IF v_resumes IS NULL OR v_resumes = v_pause.resumes_at THEN
      RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
    END IF;
    UPDATE public.seat_pauses
       SET resumes_at = v_resumes
     WHERE id = v_pause.id;
    RETURN jsonb_build_object('kind', 'resume_changed', 'seat_id', p_seat_id);
  END IF;

  -- None started. A report of a pause that took effect, or was to, no later
  -- than the end of the seat's last ended pause describes that pause, which
  -- we have already ended: a delivery that read Stripe before the resume,
  -- processed after one that read it after. A new pause takes effect only
  -- after the previous one ended.
  IF v_reported <= v_last_end THEN
    RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
  END IF;

  v_resumes := CASE WHEN p_resumes_at > v_start THEN p_resumes_at END;

  -- Paused now.
  IF p_paused_since IS NOT NULL THEN
    IF v_pause.id IS NOT NULL THEN
      -- A pause we hold as scheduled ahead, which Stripe says has started:
      -- Stripe's instant wins, and the stored resume stays unless one is
      -- given, while it is still after the start.
      UPDATE public.seat_pauses
         SET started_at = v_start,
             resumes_at = COALESCE(v_resumes,
                                   CASE WHEN v_pause.resumes_at > v_start
                                        THEN v_pause.resumes_at END)
       WHERE id = v_pause.id;
    ELSE
      INSERT INTO public.seat_pauses (seat_id, started_at, resumes_at)
      VALUES (p_seat_id, v_start, v_resumes);
    END IF;
    RETURN jsonb_build_object('kind', 'started', 'seat_id', p_seat_id);
  END IF;

  -- Scheduled ahead.
  IF v_pause.id IS NOT NULL THEN
    IF v_pause.started_at = v_start
       AND v_pause.resumes_at IS NOT DISTINCT FROM v_resumes THEN
      RETURN jsonb_build_object('kind', 'noop', 'seat_id', p_seat_id);
    END IF;
    UPDATE public.seat_pauses
       SET started_at = v_start,
           resumes_at = v_resumes
     WHERE id = v_pause.id;
    RETURN jsonb_build_object('kind', 'rescheduled', 'seat_id', p_seat_id);
  END IF;

  INSERT INTO public.seat_pauses (seat_id, started_at, resumes_at)
  VALUES (p_seat_id, v_start, v_resumes);
  RETURN jsonb_build_object('kind', 'scheduled', 'seat_id', p_seat_id);
END;
$$;


--
-- Name: FUNCTION sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone) IS 'The Stripe webhook''s one writer of a seat''s pause: it reconciles the seat''s pause not yet ended with what Stripe says of the subscription now, and a replay of the same report writes nothing. Under the product lock, it reads the seat again; a seat not there, or ended by the clock (not is_held_seat), answers noop. Every instant it stamps, and every "has it started" it asks, is clock_timestamp() read under the lock, so a writer that queued never stamps behind one that went first. A reported start is clamped to the seat''s start (a subscription paused before a club switch is paused on the new seat from its start), and a planned resume not after the start it is stored with is dropped, in every branch. Three reports. Paused now (p_paused_since, with p_resumes_at when Stripe plans a resume): a pause that has started keeps its start and takes p_resumes_at only when one is given and differs (resume_changed), so a report with none after a failed resumption payment keeps the stored one (noop); a pause still to start takes Stripe''s start, and keeps its planned resume unless one is given (started); with none, one is written (started). Scheduled ahead (p_scheduled_for, p_resumes_at): a pause still to start takes the new dates when they differ (rescheduled, otherwise noop), none is written (scheduled); a pause that has started and whose start is the one reported is the pause Stripe has not yet moved to paused, so it is kept (noop, or resume_changed when the planned resume differs), one reported to start earlier than ours is a stale schedule (noop), and only one reported to start later than ours means ours ended — it is ended as resumed and the scheduled one written from no earlier than that end (resumed_and_scheduled). Neither: a pause that has started ends as resumed (resumed), one still to start is deleted (unscheduled), and with none it answers noop. With no pause started, a reported start (under way or scheduled) at or before the end of the seat''s latest ended pause describes that pause, already ended, and answers noop: a new pause takes effect only after the previous one ended, so a stale delivery never re-opens one. Both instants given is invalid_parameter_value. Answers {kind, seat_id}. service_role only.';


--
-- Name: FUNCTION sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone) TO service_role;


