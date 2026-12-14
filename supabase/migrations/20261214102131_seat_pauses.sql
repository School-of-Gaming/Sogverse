-- A parent may pause a club subscription in Stripe's customer portal for a
-- period, and it resumes by itself. A pause is a period on the seat the
-- subscription pays for (owner ruling, 2026-12-14): the seat stays held and
-- still counts toward the product's capacity, but its participant cannot join
-- a session's room while paused, and is left off the register of a session the
-- pause covered.
--
-- 1. seat_pauses holds the periods, written by the Stripe webhook through
--    sync_seat_pause and ended with its seat by end_seat. Validity is held the
--    way seat_placements holds its own: a trigger on the table and one on
--    seats, and a partial unique index for the one pause not yet ended.
-- 2. is_seat_paused answers "paused now", which the room asks
--    (session_room_placements); seat_paused_throughout answers "paused for the
--    whole of a session", which the register asks (group_placements_during:
--    the group's membership over the session, group_members_during, less the
--    seats paused throughout — the session report mail asks the membership),
--    by a pause's effective end (seat_pause_effective_end), which allows the
--    webhook a grace past a planned resume (seat_pause_resume_grace). A seat's
--    computed field is_paused asks the first for an admin's read.
-- 3. group_placements_document carries each placement's seat's pauses, each
--    with its effective end (seat_pauses_document), so the session document
--    can place each register by the same rule.
--
-- The existing functions are replaced in place (CREATE OR REPLACE), so
-- their signatures, volatility, security and grants are as they were.

-- ---------------------------------------------------------------------------
-- The table
-- ---------------------------------------------------------------------------

CREATE TYPE public.pause_end_cause AS ENUM (
  'resumed',
  'seat_ended'
);

COMMENT ON TYPE public.pause_end_cause IS 'Why a seat''s pause ended. resumed: Stripe reported the subscription no longer paused, and sync_seat_pause ended the pause at that instant. seat_ended: its seat ended, at the same instant (end_seat).';

CREATE TABLE public.seat_pauses (
  id          uuid DEFAULT gen_random_uuid() NOT NULL,
  seat_id     uuid NOT NULL,
  started_at  timestamp with time zone NOT NULL,
  resumes_at  timestamp with time zone,
  ended_at    timestamp with time zone,
  end_cause   public.pause_end_cause,
  created_at  timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT seat_pauses_pkey PRIMARY KEY (id),
  CONSTRAINT seat_pauses_seat_fkey FOREIGN KEY (seat_id) REFERENCES public.seats(id) ON DELETE CASCADE,
  CONSTRAINT chk_seat_pauses_resumes_after_start CHECK (resumes_at > started_at),
  CONSTRAINT chk_seat_pauses_ends_after_start CHECK (ended_at >= started_at),
  CONSTRAINT chk_seat_pauses_ended_iff_end_cause CHECK ((ended_at IS NULL) = (end_cause IS NULL))
);

CREATE INDEX idx_seat_pauses_seat ON public.seat_pauses USING btree (seat_id);

CREATE UNIQUE INDEX uq_seat_pauses_open_per_seat ON public.seat_pauses USING btree (seat_id) WHERE (ended_at IS NULL);

COMMENT ON TABLE public.seat_pauses IS 'When a seat''s participant is paused, as PERIODS: a row is one pause of one seat from started_at until ended_at, NULL while it has not ended. A parent pauses a club subscription in Stripe''s customer portal, and the Stripe webhook writes what Stripe says through sync_seat_pause, the one writer besides end_seat. A paused seat stays held and counts toward capacity as before; its participant is out of a session''s room while a pause of the seat has started and not ended (is_seat_paused, asked by session_room_placements), and off the register of a session one pause covers whole (seat_paused_throughout, asked by group_placements_during). A pause scheduled ahead is a row whose start is still to come; removed or re-dated before it starts, it is deleted or its dates replaced, having no history. A pause ends once: when Stripe reports the subscription resumed (resumed), or with its seat (seat_ended); a pause not started when its seat ends is deleted. It lies within its seat''s period, no two pauses of one seat overlap, at most one has not ended (uq_seat_pauses_open_per_seat), its start never moves once it has started, and its end is set once and never ahead of the clock (validate_pause_periods, validate_seat_end_after_pauses). Deleted with its seat. Written by service_role only; read directly by an admin alone (admin_select_seat_pauses) — a family reads a pause only through the functions that tell it the sessions the pause covers.';

COMMENT ON COLUMN public.seat_pauses.started_at IS 'The instant the pause takes or took effect: Stripe''s, never earlier than its seat''s start, and always after the end of the seat''s previous pause. No default — the writer names it. Replaced while still to come, when the pause is re-dated or Stripe reports it started; never moved once it has started.';

COMMENT ON COLUMN public.seat_pauses.resumes_at IS 'The instant Stripe plans the subscription to resume, or NULL when Stripe gave none. Not the end: a pause ends only when Stripe reports it resumed. A planned resume more than the grace (seat_pause_resume_grace) behind the clock while the pause has not ended means the resumption did not happen — its payment failed — and the participant counts as paused from it until the pause ends. A later report with no planned resume leaves the stored one; one not after the start is dropped.';

COMMENT ON COLUMN public.seat_pauses.ended_at IS 'The instant the pause ended: when the writer learned the subscription resumed, or its seat''s end. NULL while it has not ended. Set once, never to an instant ahead of the clock; a pause that never started is deleted rather than ended.';

COMMENT ON COLUMN public.seat_pauses.end_cause IS 'Why the pause ended (pause_end_cause), one value per writer. NULL exactly when ended_at is.';

ALTER TABLE public.seat_pauses ENABLE ROW LEVEL SECURITY;

-- An admin reads every pause, for the business figures; nobody but
-- service_role writes, so an admin's access is read-only. A family reads no
-- row: every family read of a pause goes through a function that hands back
-- the sessions it covers, never its billing dates.
CREATE POLICY admin_select_seat_pauses ON public.seat_pauses
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

GRANT SELECT ON TABLE public.seat_pauses TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.seat_pauses TO service_role;

-- ---------------------------------------------------------------------------
-- Validity
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.validate_pause_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_started_at timestamptz;
  v_seat_ended_at   timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.seat_id IS DISTINCT FROM OLD.seat_id THEN
      RAISE EXCEPTION 'a pause stays on its seat (pause %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- A start still to come may be re-dated: a pause re-scheduled, or one
    -- Stripe reports started. One that has started stays where it started.
    IF NEW.started_at IS DISTINCT FROM OLD.started_at AND OLD.started_at <= now() THEN
      RAISE EXCEPTION 'a pause''s start does not move once it has started (pause %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.ended_at IS NOT NULL AND NEW.ended_at IS DISTINCT FROM OLD.ended_at THEN
      RAISE EXCEPTION 'a pause ends once (pause % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- An end records what happened, so it is never ahead of the clock: "not
  -- ended" is then exactly ended_at IS NULL.
  IF NEW.ended_at > clock_timestamp() THEN
    RAISE EXCEPTION 'a pause''s end % is still to come (seat %)', NEW.ended_at, NEW.seat_id
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_pauses:' || NEW.seat_id::text, 0));

  -- A seat that does not exist is the foreign key's to refuse.
  SELECT s.started_at, s.ended_at
    INTO v_seat_started_at, v_seat_ended_at
    FROM public.seats s
   WHERE s.id = NEW.seat_id;
  IF FOUND THEN
    IF NEW.started_at < v_seat_started_at THEN
      RAISE EXCEPTION 'pause of seat % starts at %, before the seat does (%)',
        NEW.seat_id, NEW.started_at, v_seat_started_at
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_seat_ended_at IS NOT NULL
       AND (NEW.ended_at IS NULL OR NEW.ended_at > v_seat_ended_at) THEN
      RAISE EXCEPTION 'pause of seat % runs past the seat''s end (%)',
        NEW.seat_id, v_seat_ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Two pauses not ended are left to the partial unique index.
  IF EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = NEW.seat_id
       AND p.id <> NEW.id
       AND NOT (p.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(p.started_at, p.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'seat % already has a pause overlapping [%, %)',
      NEW.seat_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_pause_periods() IS 'Trigger on seat_pauses: a pause stays on its seat and lies within its seat''s period — it starts no earlier than the seat, and on an ended seat it has ended no later than the seat (check_violation); no two pauses of one seat overlap, ended ones included (exclusion_violation; two not ended are left to uq_seat_pauses_open_per_seat); its start may be re-dated only while still to come by the writer''s now(), and its end is set once and never to an instant ahead of the clock (check_violation). Takes a transaction-scoped advisory lock on the seat, shared with validate_seat_end_after_pauses. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_pause_periods() FROM PUBLIC;

CREATE TRIGGER trg_validate_pause_periods
  BEFORE INSERT OR UPDATE OF seat_id, started_at, ended_at ON public.seat_pauses
  FOR EACH ROW EXECUTE FUNCTION public.validate_pause_periods();

CREATE FUNCTION public.validate_seat_end_after_pauses() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  IF NEW.ended_at IS NULL THEN
    RETURN NEW;
  END IF;
  -- The lock validate_pause_periods takes, so a pause written beside this end
  -- waits for it and then sees the seat ended.
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_pauses:' || NEW.id::text, 0));
  IF EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = NEW.id
       AND (p.ended_at IS NULL OR p.ended_at > NEW.ended_at)
  ) THEN
    RAISE EXCEPTION 'seat % has a pause not ended or ending past %: end or delete the pause first',
      NEW.id, NEW.ended_at
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_seat_end_after_pauses() IS 'Trigger on seats: a seat may not end while a pause of it has not ended or ends after the seat does (check_violation), so a writer ending a seat ends its started pause first, at the same instant, and deletes one not yet started (end_seat). Takes the per-seat advisory lock validate_pause_periods takes. Granted to nobody.';

REVOKE ALL ON FUNCTION public.validate_seat_end_after_pauses() FROM PUBLIC;

CREATE TRIGGER trg_validate_seat_end_after_pauses
  BEFORE UPDATE OF ended_at ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.validate_seat_end_after_pauses();

-- ---------------------------------------------------------------------------
-- The two reader questions
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.is_seat_paused(p_seat_id uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     WHERE p.seat_id = p_seat_id
       AND p.started_at <= now()
       AND p.ended_at IS NULL
  );
$$;

COMMENT ON FUNCTION public.is_seat_paused(p_seat_id uuid) IS 'Whether the seat''s participant is paused now: a pause of the seat has started by now() and has not ended. A planned resume that has passed does not end it — only Stripe reporting the subscription resumed does — and a pause scheduled ahead does not count until it starts. The one question of "paused now", asked by session_room_placements, so a paused participant is out of a session''s room, its zones and its chat from the instant the pause starts until the instant it ends. An end is never ahead of the clock, so not ended is ended_at IS NULL. Granted to service_role; the SECURITY DEFINER readers call it, the seat''s computed field is_paused among them.';

REVOKE ALL ON FUNCTION public.is_seat_paused(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_seat_paused(p_seat_id uuid) TO service_role;

CREATE FUNCTION public.is_paused(public.seats) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  -- An admin's question alone: anybody else is answered NULL, "not yours to
  -- ask", never a false that would read as not paused.
  SELECT CASE WHEN public.is_admin() THEN public.is_seat_paused(($1).id) END;
$_$;

COMMENT ON FUNCTION public.is_paused(public.seats) IS 'Whether this seat is paused now (is_seat_paused), as a computed field beside is_live and is_held, for an admin: a reader selects is_paused beside the seat''s columns, so the answer comes from the database''s clock rather than the reader''s. SECURITY DEFINER because seat_pauses is an admin''s read alone, and keyed to is_admin(): an admin is answered true or false for the seat id of the row it is handed, and every other caller NULL — not theirs to ask — so a non-admin read can never mistake it for not paused. A family learns of a pause through its own functions.';

REVOKE ALL ON FUNCTION public.is_paused(public.seats) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_paused(public.seats) TO authenticated;
GRANT ALL ON FUNCTION public.is_paused(public.seats) TO service_role;

CREATE FUNCTION public.seat_pause_resume_grace() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT interval '2 hours';
$$;

COMMENT ON FUNCTION public.seat_pause_resume_grace() IS 'How long after a pause''s planned resume an open pause is still read as resuming on time: two hours. A resume on time is known only once Stripe has charged the resumption invoice and the webhook has processed the update, which lags the planned instant, so without it every on-time resume would read for a moment as a failed payment — the family warned, the child off every register ahead, no first session back. Until the planned resume plus this has passed, seat_pause_effective_end still ends the pause at its planned resume and is_seat_pause_overdue is false; paused now (is_seat_paused) does not ask it, so the room stays closed until the pause actually ends. The one statement of the grace. Granted to service_role; the readers call it.';

REVOKE ALL ON FUNCTION public.seat_pause_resume_grace() FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pause_resume_grace() TO service_role;

CREATE FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) RETURNS timestamp with time zone
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  -- Its end once it has one; while it has not, its planned resume until the
  -- grace past it has run out; and with no planned resume, or one whose
  -- grace ran out without the pause ending (the resumption payment failed),
  -- no end in sight.
  SELECT COALESCE(
           p_ended_at,
           CASE WHEN p_resumes_at + public.seat_pause_resume_grace() > now() THEN p_resumes_at END,
           'infinity'::timestamptz
         );
$$;

COMMENT ON FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) IS 'Where a pause, given its resumes_at and ended_at, effectively ends by the database''s clock: ended_at once the pause has ended; while it has not, resumes_at until now() is past it by the grace (seat_pause_resume_grace), which the webhook''s report of an on-time resume lags by; otherwise ''infinity'' — no end in sight, since a pause with no planned resume, or whose planned resume and grace passed without Stripe reporting it resumed, lasts until it ends. The one statement of the rule: seat_paused_throughout and seat_first_session_back_at ask it, and group_placements_document hands it to the client as each pause''s until, so TypeScript never decides it on its own clock. Reads no table. Granted to service_role; the SECURITY DEFINER readers call it.';

REVOKE ALL ON FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pause_effective_end(p_resumes_at timestamp with time zone, p_ended_at timestamp with time zone) TO service_role;

CREATE FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seat_pauses p
     CROSS JOIN LATERAL (
       SELECT public.seat_pause_effective_end(p.resumes_at, p.ended_at) AS ends_at
     ) e
     WHERE p.seat_id = p_seat_id
       AND p.started_at <= p_starts_at
       AND e.ends_at >= p_ends_at
       -- A window that is one instant: the pause holds it.
       AND e.ends_at > p_starts_at
  );
$$;

COMMENT ON FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'Whether one pause of the seat covers the whole of [p_starts_at, p_ends_at): it started at or before p_starts_at and its effective end (seat_pause_effective_end) is at or after p_ends_at — ended_at once the pause has ended; while it has not, resumes_at until the grace past it has run out (seat_pause_resume_grace); otherwise none, so a pause with no planned resume, or whose planned resume and grace passed without Stripe reporting it resumed, covers every session until it ends. So a past session inside an ended pause stays covered for good, a session after a planned resume still ahead, or just passed within the grace, is not covered, and a pause starting or ending mid-session covers nothing of it. A window that is one instant is covered when a pause holds it. A pause scheduled ahead covers the sessions it will. False for a NULL instant. The one question of "paused at a session", asked by group_placements_during. Granted to service_role; the SECURITY DEFINER readers call it.';

REVOKE ALL ON FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_paused_throughout(p_seat_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;

-- ---------------------------------------------------------------------------
-- The writer
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone DEFAULT NULL, p_scheduled_for timestamp with time zone DEFAULT NULL, p_resumes_at timestamp with time zone DEFAULT NULL) RETURNS jsonb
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

COMMENT ON FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone) IS 'The Stripe webhook''s one writer of a seat''s pause: it reconciles the seat''s pause not yet ended with what Stripe says of the subscription now, and a replay of the same report writes nothing. Under the product lock, it reads the seat again; a seat not there, or ended by the clock (not is_held_seat), answers noop. Every instant it stamps, and every "has it started" it asks, is clock_timestamp() read under the lock, so a writer that queued never stamps behind one that went first. A reported start is clamped to the seat''s start (a subscription paused before a club switch is paused on the new seat from its start), and a planned resume not after the start it is stored with is dropped, in every branch. Three reports. Paused now (p_paused_since, with p_resumes_at when Stripe plans a resume): a pause that has started keeps its start and takes p_resumes_at only when one is given and differs (resume_changed), so a report with none after a failed resumption payment keeps the stored one (noop); a pause still to start takes Stripe''s start, and keeps its planned resume unless one is given (started); with none, one is written (started). Scheduled ahead (p_scheduled_for, p_resumes_at): a pause still to start takes the new dates when they differ (rescheduled, otherwise noop), none is written (scheduled); a pause that has started and whose start is the one reported is the pause Stripe has not yet moved to paused, so it is kept (noop, or resume_changed when the planned resume differs), one reported to start earlier than ours is a stale schedule (noop), and only one reported to start later than ours means ours ended — it is ended as resumed and the scheduled one written from no earlier than that end (resumed_and_scheduled). Neither: a pause that has started ends as resumed (resumed), one still to start is deleted (unscheduled), and with none it answers noop. With no pause started, a reported start (under way or scheduled) at or before the end of the seat''s latest ended pause describes that pause, already ended, and answers noop: a new pause takes effect only after the previous one ended, so a stale delivery never re-opens one. Both instants given is invalid_parameter_value. Answers {kind, seat_id}. service_role only.';

REVOKE ALL ON FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.sync_seat_pause(p_seat_id uuid, p_paused_since timestamp with time zone, p_scheduled_for timestamp with time zone, p_resumes_at timestamp with time zone) TO service_role;

-- ---------------------------------------------------------------------------
-- A seat's end ends its pause
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id              uuid;
  v_seat                    public.seats;
  v_stripe_subscription_id  text;
  v_session_starts_at       timestamptz;
  v_session_ends_at         timestamptz;
BEGIN
  SELECT product_id INTO v_product_id
    FROM public.seats
   WHERE id = p_seat_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  -- The seat is read again under it, so two concurrent ends see one another,
  -- and a cancel that deleted it meanwhile is seen as gone.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  SELECT * INTO v_seat
    FROM public.seats
   WHERE id = p_seat_id;

  -- A seat ends once: one gone, or ended by the clock, answers noop, so a
  -- redelivered Stripe deletion writes nothing.
  IF NOT FOUND OR NOT public.is_held_seat(v_seat.ended_at) THEN
    RETURN jsonb_build_object('kind', 'noop');
  END IF;

  -- A dated seat is the day of one session, and that session decides: one
  -- that has run its course is left as it ran, its seat ending with the day as
  -- it was written to, since the gamer was booked and the session happened.
  -- The plan holds a held seat's date, which refuse_trial_bookings_off_plan
  -- keeps so.
  IF v_seat.session_date IS NOT NULL THEN
    SELECT sp.starts_at, sp.ends_at INTO v_session_starts_at, v_session_ends_at
      FROM public.planned_session_period(v_seat.product_id, v_seat.session_date) sp;
    IF v_session_ends_at <= now() THEN
      RETURN jsonb_build_object('kind', 'noop');
    END IF;
  END IF;

  -- Not started yet: a dated booking cancelled before its session. The seat
  -- held no place anybody was taught in, so it is deleted with its placement,
  -- and its booking records the cancellation — the family's, or the one an
  -- admin's enrolment wrote, since every dated seat is booked. A move to
  -- another date, or a demotion to a date's line, cancels nothing: the
  -- booking goes on, carried by the seat the move starts or the place in line
  -- the demotion files, so it is left as it is. Klaviyo heard
  -- enrolled when the seat was written, so it hears cancelled now; filed here
  -- because the row that would otherwise announce it is the one being deleted.
  -- A seat on any other product starts when it is written, so none is ever
  -- before its start.
  IF v_session_starts_at > now() THEN
    IF p_cause NOT IN ('moved'::public.seat_end_cause,
                       'demoted_to_waitlist'::public.seat_end_cause) THEN
      UPDATE public.bookings
         SET cancelled_at = now(),
             cancelled_by = p_actor_id
       WHERE id = v_seat.booking_id;
    END IF;

    PERFORM public.enqueue_klaviyo_event(
      'cancelled'::public.klaviyo_event_kind,
      v_seat.id, v_seat.customer_id, v_seat.product_id,
      now(),
      public.klaviyo_seat_holder_facts(v_seat.participant_id, v_seat.customer_id)
        || jsonb_build_object('seat_id', v_seat.id, 'reason', p_cause::text)
    );

    DELETE FROM public.seats WHERE id = p_seat_id;

    RETURN jsonb_build_object(
      'kind', 'cancelled_before_start',
      'product_id', v_product_id,
      'reason', p_cause::text
    );
  END IF;

  SELECT stripe_subscription_id INTO v_stripe_subscription_id
    FROM public.family_subscriptions
   WHERE seat_id = p_seat_id;

  -- One instant for all, now() as every seat writer stamps. The placement
  -- holding the seat's place ends first — an open one, or one written to run
  -- to a trial's end still to come — since a seat may not end while a
  -- placement of it is open or runs past its end. Its pause goes the same
  -- way: one that has started ends with the seat, and one still to start is
  -- deleted, having no history.
  UPDATE public.seat_placements
     SET ended_at  = now(),
         end_cause = 'seat_ended',
         ended_by  = p_actor_id
   WHERE seat_id = p_seat_id
     AND (ended_at IS NULL OR ended_at > now());

  UPDATE public.seat_pauses
     SET ended_at  = now(),
         end_cause = 'seat_ended'
   WHERE seat_id = p_seat_id
     AND ended_at IS NULL
     AND started_at <= now();

  DELETE FROM public.seat_pauses
   WHERE seat_id = p_seat_id
     AND ended_at IS NULL
     AND started_at > now();

  UPDATE public.seats
     SET ended_at  = now(),
         end_cause = p_cause,
         ended_by  = p_actor_id
   WHERE id = p_seat_id;

  UPDATE public.family_subscriptions
     SET status   = 'cancelled',
         ended_at = now()
   WHERE seat_id = p_seat_id;

  RETURN jsonb_build_object(
    'kind', 'cancelled',
    'product_id', v_product_id,
    'stripe_subscription_id', v_stripe_subscription_id,
    'reason', p_cause::text
  );
END;
$$;

COMMENT ON FUNCTION public.end_seat(p_seat_id uuid, p_cause public.seat_end_cause, p_actor_id uuid) IS 'The one way a seat ends. Under the product lock, it reads the seat again and: a seat not there, or ended by the clock (not is_held_seat), answers kind=noop and writes nothing, so a redelivered Stripe deletion is harmless; so does a dated seat (seats.session_date) whose session has ended by now(), which is left to end with its day as it was written to. A dated seat whose session has not started by now() — a booking cancelled before its session — is cancelled: its booking — every dated seat has one, the family''s or the one an admin''s enrolment wrote — gets cancelled_at now() and cancelled_by p_actor_id, except on a move to another date (p_cause moved) or a demotion to a date''s line (p_cause demoted_to_waitlist), whose booking goes on with the seat the move starts or the place in line the demotion files, a Klaviyo cancelled event is filed with klaviyo_seat_holder_facts, the seat''s id as seat_id and p_cause as reason, and the seat is deleted with its placement and any pause (guard_seat_delete allows it), answering kind=cancelled_before_start with product_id and reason. Any other seat ends at one instant, now(): its placement holding a place ends with cause seat_ended, its pause that has started and not ended ends with cause seat_ended and one still to start is deleted, the seat ends with p_cause and p_actor_id as ended_by (NULL, the default, when the system ends it, as the Stripe webhook does) — an open seat, or a dated seat whose session is under way, whose end is brought forward — and its family_subscriptions row becomes cancelled with that ended_at, after which that row is terminal; it answers kind=cancelled with product_id, the stripe_subscription_id the seat carried (NULL when none) and reason. An ended seat, its placements and its pauses are kept, so the family reads the feed up to that day. Touches only the database: whoever calls it has already dealt with Stripe, or Stripe is the one telling us. service_role only; the admin and parent writers call it with their actor.';

-- ---------------------------------------------------------------------------
-- The register and the room
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.group_members_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT DISTINCT pl.seat_id, s.participant_id
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE pl.group_id = p_group_id
     AND (pl.ended_at IS NULL OR p_starts_at < pl.ended_at)
     AND CASE
           -- A session with a length: the placement began before it ended.
           WHEN p_ends_at > p_starts_at THEN pl.started_at < p_ends_at
           -- A session that is one instant: the placement holds it.
           ELSE pl.started_at <= p_starts_at
         END;
$$;

COMMENT ON FUNCTION public.group_members_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'Internal: the seats that were members of a group at some point during a session, each with its participant, paused or not — the group''s membership over the session, where group_placements_during is who was on its register. A placement counts when it overlaps the session, [started_at, ended_at) against [p_starts_at, p_ends_at): placed before the session ended and not moved out or gone before it started. A session whose end equals its start is that one instant, and a placement counts when it holds it. The one statement of the overlap rule: group_placements_during is this set less the seats paused throughout, and the session report mail asks it directly, since the report goes to every family with a place in the group whatever the child''s attendance or pause. Asked with group_session_starts_at and group_session_ends_at. One row per seat, so a participant who held two seats over one session appears twice. No rows for a NULL instant. Granted to service_role.';

REVOKE ALL ON FUNCTION public.group_members_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_members_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;

CREATE OR REPLACE FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.seat_id, m.participant_id
    FROM public.group_members_during(p_group_id, p_starts_at, p_ends_at) m
   -- A participant paused for the whole session was not on it.
   WHERE NOT public.seat_paused_throughout(m.seat_id, p_starts_at, p_ends_at);
$$;

COMMENT ON FUNCTION public.group_placements_during(p_group_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'Internal: a session''s register — the seats placed in a group at some point during the session (group_members_during, the overlap rule), less a seat one pause covers for the whole session (seat_paused_throughout), each with its participant. The one register rule for gamers, asked by attendance, the session surfaces, the headcounts, the room and the feedback: a gamer who arrives late or leaves early is on it, a paused participant is not, and a pause starting or ending mid-session leaves them on. Asked with group_session_starts_at and group_session_ends_at. One row per seat, so a participant who held two seats over one session appears twice. No rows for a NULL instant. Not granted to `authenticated`.';

CREATE OR REPLACE FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) RETURNS TABLE(seat_id uuid, participant_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT m.seat_id, m.participant_id
    FROM public.group_placements_during(p_group_id, p_opens_at, p_closes_at) m
   WHERE EXISTS (
           SELECT 1
             FROM public.seat_placements sp
             JOIN public.seats s ON s.id = sp.seat_id
            WHERE sp.seat_id = m.seat_id
              AND sp.group_id = p_group_id
              AND sp.started_at < p_closes_at
              AND (
                    -- Still placed now, or placed for a moment still to come.
                    sp.ended_at IS NULL
                 OR GREATEST(p_opens_at, now()) < sp.ended_at
                    -- A dated seat whose day ran its course: the placement
                    -- ended with it at the day's end, which a session late
                    -- in the evening, or one running past midnight, reaches
                    -- before its window closes. It keeps the window's tail.
                 OR (sp.end_cause = 'seat_ended'
                     AND s.end_cause = 'session_over'
                     AND p_opens_at < sp.ended_at)
                  )
         )
     -- Paused now: out from the instant the pause starts until it ends.
     AND NOT public.is_seat_paused(m.seat_id);
$$;

COMMENT ON FUNCTION public.session_room_placements(p_group_id uuid, p_opens_at timestamp with time zone, p_closes_at timestamp with time zone) IS 'Internal: the seats a session''s room admits now, each with its participant — the one rule for a seat-holder in a session''s voice room, its zones and its chat. A seat on the register of the window [p_opens_at, p_closes_at), five minutes either side of the session (group_placements_during), with a placement in the group that started before the window closes and has not ended by now() — or, on a dated seat whose day ran its course (seat end cause session_over, placement ended with its seat at the day''s end), that ended inside the window, as a session late in the evening or past midnight reaches — and that is not paused now (is_seat_paused). So a gamer booked for a date is in from the lead-in to the window''s close, while a placement someone ended — an admin removal, a regroup, any end an actor made — admits nobody from its end on, mid-session or after; a paused participant is out from the instant the pause starts, and in again from the instant it ends, the window''s register still holding a pause that ends before the window closes. Asked by is_placed_in_session_window for the caller, by chat_channel_roster_ids for a channel''s roster, and by the voice token route on the joiner''s behalf. Not granted to `authenticated`.';

CREATE FUNCTION public.seat_pauses_document(p_seat_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'started_at', p.started_at,
               -- JSON has no infinity: no end in sight travels as null.
               'until',      NULLIF(
                               public.seat_pause_effective_end(p.resumes_at, p.ended_at),
                               'infinity'::timestamptz
                             )
             )
             ORDER BY p.started_at
           ),
           '[]'::jsonb
         )
    FROM public.seat_pauses p
   WHERE p.seat_id = p_seat_id;
$$;

COMMENT ON FUNCTION public.seat_pauses_document(p_seat_id uuid) IS 'Every pause of the seat as a session document hands it to the client, [{started_at, until}] ordered by started_at, ended ones and ones scheduled ahead included, for the register rule''s pause half (seat_paused_throughout): until is the pause''s effective end by the database''s clock (seat_pause_effective_end), null when no end is in sight, so the client places a register without deciding a pause''s end on its own clock. [] for a seat with none. Merged into group_placements_document''s placements and the trainee roster. Granted to service_role; the SECURITY DEFINER readers call it.';

REVOKE ALL ON FUNCTION public.seat_pauses_document(p_seat_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.seat_pauses_document(p_seat_id uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.group_placements_document(p_group_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'participant_id', s.participant_id,
               'first_name',     pr.first_name,
               'started_at',     pl.started_at,
               'ended_at',       pl.ended_at,
               'pauses',         public.seat_pauses_document(pl.seat_id)
             )
             ORDER BY pl.started_at, pl.id
           ),
           '[]'::jsonb
         )
    FROM public.seat_placements pl
    JOIN public.seats s     ON s.id  = pl.seat_id
    JOIN public.profiles pr ON pr.id = s.participant_id
   WHERE pl.group_id = p_group_id;
$$;

COMMENT ON FUNCTION public.group_placements_document(p_group_id uuid) IS 'Internal: every placement period a group has had, ended ones included, as [{participant_id, first_name, started_at, ended_at, pauses}] ordered by started_at — the history a session document places each session''s register from, by the rule group_placements_during states. pauses is every pause of the placement''s seat (seat_pauses_document), [{started_at, until}] ordered by started_at, ended ones and ones scheduled ahead included, for the rule''s pause half (seat_paused_throughout): until is the pause''s effective end by the database''s clock (seat_pause_effective_end), null when no end is in sight, so the client places a register without deciding a pause''s end on its own clock. One element per placement, so a member placed in the group twice appears twice, each with their seat''s pauses. The one shape get_gedu_group_feed and get_admin_product_sessions carry, since one session card renders both. Not granted to `authenticated`.';
