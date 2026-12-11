--
-- Name: cancel_session(uuid, date, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_caller      uuid := (SELECT auth.uid());
  v_reason      text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_row         public.session_cancellations;
  v_product_id  uuid;
  v_already_run date[];
BEGIN
  PERFORM public.assert_admin();

  IF p_group_id IS NULL OR p_session_date IS NULL THEN
    RAISE EXCEPTION 'cancel_session needs a group and a date'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT g.product_id INTO v_product_id
    FROM public.product_groups g
   WHERE g.id = p_group_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Group not found' USING ERRCODE = 'P0002';
  END IF;

  -- Read before the cancellation is written, while the session still runs.
  v_already_run := public.trial_dates_already_run(ARRAY[v_product_id]);

  -- The date must be a session: one the schedule projects, or one holding a
  -- stored record — exactly the dates group_session_is_cancelled can answer
  -- true for, so a cancellation written here is never born inert. The record
  -- arm is what lets an admin re-word the reason on a cancelled record whose
  -- slot has since been removed, and call off a record the schedule no longer
  -- projects. There is deliberately no visible horizon: an admin calling off a
  -- session months ahead inside the term (a holiday, a closed venue) is the
  -- ordinary case, and a past session is cancellable too.
  IF NOT (
       public.group_session_date_is_scheduled(p_group_id, p_session_date)
       OR EXISTS (
            SELECT 1
              FROM public.group_sessions s
             WHERE s.group_id     = p_group_id
               AND s.session_date = p_session_date
          )
     ) THEN
    RAISE EXCEPTION 'No scheduled session on % for this group', p_session_date
      USING ERRCODE = 'check_violation';
  END IF;

  -- The lock every session write takes, so a write in flight either lands
  -- before this cancellation or is refused after it. A stored record on the
  -- date is no bar: the admin's word wins, and the record is kept, frozen and
  -- hidden until a restore.
  PERFORM public.lock_group_session_key(p_group_id, p_session_date);

  -- Cancelling a cancelled session re-words it: the reason is replaced and the
  -- stamp moves to this admin, so the record names who wrote the reason shown.
  INSERT INTO public.session_cancellations
    (group_id, session_date, reason, cancelled_by)
  VALUES (p_group_id, p_session_date, v_reason, v_caller)
  ON CONFLICT (group_id, session_date) DO UPDATE
    SET reason       = EXCLUDED.reason,
        cancelled_by = EXCLUDED.cancelled_by,
        cancelled_at = now()
  RETURNING * INTO v_row;

  -- A trial session with bookings is not called off under them.
  PERFORM public.refuse_trial_bookings_off_plan(ARRAY[v_product_id], v_already_run);

  RETURN public.session_cancellation_document(v_row, true)
         || jsonb_build_object('group_id', v_row.group_id);
END;
$$;


--
-- Name: FUNCTION cancel_session(p_group_id uuid, p_session_date date, p_reason text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) IS 'An admin cancels one session — a (group, date) the current schedule projects or that holds a stored record, past or future, with no visible-horizon bound; those are exactly the dates on which group_session_is_cancelled can hold, so no cancellation is written inert. The optional reason is trimmed and nulled when blank. A date that already holds a record (report, note, photo or attendance) is cancelled all the same: the admin''s word wins, nothing is deleted, and the record stays frozen and hidden until a restore. Taken under the (group, date) advisory lock every session write also takes. Cancelling an already-cancelled session is an UPSERT: the reason is replaced and cancelled_by / cancelled_at move to the caller. Returns the cancellation document with every admin field, plus group_id. Admin-only, guard-first. On a product selling seats by session it refuses with P0037, naming the date, while bookings are held for it (refuse_trial_bookings_off_plan): the admin cancels them first, or, when its session had already run as the call began (trial_dates_already_run), waits for the next day.';


--
-- Name: FUNCTION cancel_session(p_group_id uuid, p_session_date date, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.cancel_session(p_group_id uuid, p_session_date date, p_reason text) TO service_role;


