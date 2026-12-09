-- In the group now means holds a place in the group: a placement that has not
-- ended, whether it has started or is still to start. A trial seat and its
-- placement are written at booking with the booked session's period, both
-- still ahead, so a reader asking for a placement live now would leave a
-- trial gamer out of their group — no card, no group to read, no gedu to set
-- their game accounts, no admin inbox — until the session started. A club's
-- seat and placement start at booking, so for a club the set is the one it
-- always was.

-- ---------------------------------------------------------------------------
-- The placement twin of is_held_seat.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) RETURNS boolean
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  SELECT p_ended_at IS NULL OR p_ended_at > clock_timestamp();
$$;

COMMENT ON FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) IS 'Whether a placement whose period ends at p_ended_at holds its seat''s place in its group: it has not ended by the clock at the moment of asking — it is open, or ends at an instant still to come — whether it has started or is still to start. The question every reader meaning "in the group now" asks (group_members_now, unplaced_seats_now, get_my_planned_sessions) and the one the regroup writer finds the seat''s current placement by: a trial''s placement is the booked session, written at booking with that session''s start and end, and holds its place from then until the session ends. A placement lies within its seat, so the seat of a held placement holds its place too (is_held_seat). Asked of the clock for the reason is_held_seat is: a writer under the product lock stamps ends with its own now(), which predates the lock. VOLATILE because it reads the clock.';

REVOKE ALL ON FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_held_placement(p_ended_at timestamp with time zone) TO service_role;

-- ---------------------------------------------------------------------------
-- The group now and the inbox.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.group_members_now(p_group_id uuid) RETURNS TABLE(seat_id uuid, participant_id uuid, customer_id uuid, seat_started_at timestamp with time zone, placed_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id, s.participant_id, s.customer_id, s.started_at, pl.started_at
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE pl.group_id = p_group_id
     AND public.is_held_placement(pl.ended_at)
     AND public.is_held_seat(s.ended_at);
$$;

COMMENT ON FUNCTION public.group_members_now(p_group_id uuid) IS 'Internal: the seats holding a place in a group now — a placement in the group that holds its place (is_held_placement), whether it has started or is still to start, of a seat that holds its place (is_held_seat) — each with its participant, the customer who pays for it, when the seat started (seat_started_at) and when it enters or entered the group (placed_at, the placement''s start, which on a trial booked ahead is the booked session''s start). The one rule every reader meaning "in the group now" asks: rosters, head counts, who a gedu teaches, the targets of the notes, creations and game-account writers, and the family''s read of its group. A club''s seat and placement start at booking, so on a club this is the seats placed in the group live now. A reader asking who was at a session asks group_placements_during instead. At most one row per participant, since a participant holds one seat per product that holds its place and a seat one placement that does.';

CREATE OR REPLACE FUNCTION public.unplaced_seats_now(p_product_id uuid) RETURNS TABLE(seat_id uuid, participant_id uuid, customer_id uuid, seat_started_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.id, s.participant_id, s.customer_id, s.started_at
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at)
     AND NOT EXISTS (
           SELECT 1
             FROM public.seat_placements pl
            WHERE pl.seat_id = s.id
              AND public.is_held_placement(pl.ended_at)
         );
$$;

COMMENT ON FUNCTION public.unplaced_seats_now(p_product_id uuid) IS 'Internal: a product''s unassigned inbox — the seats on it that hold their place (is_held_seat), started or still to start, with no placement holding a place in any of its groups (is_held_placement) — each with its participant, the customer who pays for it and when the seat started. So a trial booked ahead on a product with several groups is in the inbox from booking. The counterpart of group_members_now, and the one rule the groups panel and the admin dashboard ask. Not granted to `authenticated`.';

-- ---------------------------------------------------------------------------
-- The caller's place in a group, for the policies. Renamed: a seat holding a
-- place in a group is not necessarily live.
-- ---------------------------------------------------------------------------

DROP POLICY customers_read_groups_via_gamers ON public.product_groups;
DROP POLICY gamers_read_own_group ON public.product_groups;
DROP FUNCTION public.has_live_seat_in_group(uuid);

CREATE FUNCTION public.holds_place_in_group(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.group_members_now(p_group_id) m
     WHERE m.customer_id    = (SELECT auth.uid())
        OR m.participant_id = (SELECT auth.uid())
  );
$$;

COMMENT ON FUNCTION public.holds_place_in_group(p_group_id uuid) IS 'Whether the CALLER pays for or holds a seat holding a place in this group now (group_members_now), whether its placement has started or is still to start, so a family reads the group of a trial they booked from the moment they booked it. Self-scoping: it answers only about auth.uid(), and an unknown group is false. SECURITY DEFINER because the policies on product_groups call it as the querying role, which cannot read other families'' seats. Exposed to `authenticated` because those policies must be able to call it.';

REVOKE ALL ON FUNCTION public.holds_place_in_group(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.holds_place_in_group(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.holds_place_in_group(p_group_id uuid) TO service_role;

CREATE POLICY customers_read_groups_via_gamers ON public.product_groups FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role) AND ( SELECT public.holds_place_in_group(product_groups.id) AS holds_place_in_group)));
CREATE POLICY gamers_read_own_group ON public.product_groups FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role) AND ( SELECT public.holds_place_in_group(product_groups.id) AS holds_place_in_group)));

-- ---------------------------------------------------------------------------
-- The family's plan: a seat from booking, and only the sessions it covers.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_my_planned_sessions() RETURNS TABLE(enrollment_id uuid, session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, cancelled boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id,
         planned.session_date,
         planned.starts_at,
         planned.ends_at,
         -- An unplaced seat has no group, so nothing is cancelled for it.
         COALESCE(pl.group_id = ANY (planned.cancelled_group_ids), false) AS cancelled
    FROM public.seats s
    JOIN public.products pr ON pr.id = s.product_id
         -- The seat's group now: its placement holding a place, if it has one.
    LEFT JOIN public.seat_placements pl
      ON pl.seat_id = s.id
     AND public.is_held_placement(pl.ended_at)
         -- The product-local today, and the product-local date the seat became
         -- the family's in its group: the placement's start, or the seat's own
         -- on an unplaced seat. A placement never starts before its seat, so
         -- GREATEST is the placement's start whenever there is one. It is the
         -- moment the prep window counts its sessions from.
   CROSS JOIN LATERAL (
         SELECT (now() AT TIME ZONE pr.timezone)::date AS today,
                (GREATEST(s.started_at, pl.started_at)
                   AT TIME ZONE pr.timezone)::date    AS seat_day
         ) AS local
         -- A cancelled membership's paid-through date: the product-local date
         -- of the `canceling` subscription's current_period_end, the instant
         -- the family's access ends. NULL on anything else.
    LEFT JOIN public.family_subscriptions fs
      ON fs.seat_id = s.id
     AND fs.status = 'canceling'
   CROSS JOIN LATERAL public.planned_group_sessions(
         pr.id,
         -- From the day before the earlier of today and the seat's day: the
         -- day before so a session still running past midnight is in, and back
         -- to the seat's day so the prep window's sessions are in however long
         -- ago the seat was placed.
         LEAST(local.today, local.seat_day) - 1,
         -- To the plan's horizon for this group, raised to the paid-through
         -- date so a winding-down membership's last covered session is in, and
         -- to the day a seat with a known end ends, so a trial session booked
         -- beyond the horizon is in.
         public.session_plan_horizon(
           pr.id,
           pl.group_id,
           GREATEST(
             (fs.current_period_end AT TIME ZONE pr.timezone)::date,
             (s.ended_at AT TIME ZONE pr.timezone)::date
           )
         )
       ) AS planned
   WHERE public.is_held_seat(s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         )
         -- The sessions the seat's period overlaps: none that ended before it
         -- started, and none that start after it ends. A trial seat is its one
         -- booked session, so that session is its whole plan.
     AND planned.ends_at > s.started_at
     AND (s.ended_at IS NULL OR planned.starts_at < s.ended_at)
   ORDER BY s.enrollment_id, planned.session_date, planned.starts_at;
$$;

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat holding its place (is_held_seat) — as the buyer or as the one in the seat — started or still to start, placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the seat''s group has cancelled that date and false on an unplaced seat. So a trial booked weeks ahead has its card''s plan from booking. An enrollment holds at most one seat that holds its place, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled. Only the sessions the seat''s period overlaps: none that ended before the seat started and none starting after a seat with a known end ends, so a trial seat''s plan is its one booked session. The span runs from the day before the earlier of the product-local today and the product-local date of the placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s current_period_end falls on and to the date a seat with a known end ends. That span holds the three things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; and the prep window, the second session starting after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a club seat''s moment is never after now. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';

-- ---------------------------------------------------------------------------
-- A regroup may bring a placement's end forward.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.validate_placement_periods() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_started_at timestamptz;
  v_seat_ended_at   timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.started_at IS DISTINCT FROM OLD.started_at THEN
      RAISE EXCEPTION 'a placement''s start does not move (placement %)', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    -- An end is set once, except that an end still to come may be brought
    -- forward to the writer's instant: a regroup ends a placement written to
    -- run to its seat's end, as a trial's is. An end already passed, an end
    -- moved later or taken away, and an end brought back before now are
    -- refused, so no session that has happened changes its register.
    IF OLD.ended_at IS NOT NULL
       AND NEW.ended_at IS DISTINCT FROM OLD.ended_at
       AND NOT (NEW.ended_at IS NOT NULL
                AND OLD.ended_at > clock_timestamp()
                AND NEW.ended_at < OLD.ended_at
                AND NEW.ended_at >= now()) THEN
      RAISE EXCEPTION 'a placement ends once (placement % ended at %)', OLD.id, OLD.ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.started_at IS NULL OR NEW.ended_at <= NEW.started_at THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('seat_placements:' || NEW.seat_id::text, 0));

  -- A seat that does not exist is the foreign key's to refuse.
  SELECT s.started_at, s.ended_at
    INTO v_seat_started_at, v_seat_ended_at
    FROM public.seats s
   WHERE s.id = NEW.seat_id;
  IF FOUND THEN
    IF NEW.started_at < v_seat_started_at THEN
      RAISE EXCEPTION 'placement of seat % starts at %, before the seat does (%)',
        NEW.seat_id, NEW.started_at, v_seat_started_at
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_seat_ended_at IS NOT NULL
       AND (NEW.ended_at IS NULL OR NEW.ended_at > v_seat_ended_at) THEN
      RAISE EXCEPTION 'placement of seat % runs past the seat''s end (%)',
        NEW.seat_id, v_seat_ended_at
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  -- Two OPEN placements are left to the partial unique index.
  IF EXISTS (
    SELECT 1
      FROM public.seat_placements pl
     WHERE pl.seat_id = NEW.seat_id
       AND pl.id <> NEW.id
       AND NOT (pl.ended_at IS NULL AND NEW.ended_at IS NULL)
       AND tstzrange(pl.started_at, pl.ended_at, '[)')
           && tstzrange(NEW.started_at, NEW.ended_at, '[)')
  ) THEN
    RAISE EXCEPTION 'seat % already has a placement overlapping [%, %)',
      NEW.seat_id, NEW.started_at, NEW.ended_at
      USING ERRCODE = 'exclusion_violation';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.validate_placement_periods() IS 'Trigger on seat_placements: a placement lies within its seat''s period — it starts no earlier than the seat, and on an ended seat it has ended no later than the seat (check_violation); no two placements of one seat overlap, closed ones included (exclusion_violation; two open ones are left to uq_seat_placements_open_per_seat); its start never moves and its end is set once (check_violation), except that an end still to come by the clock may be brought forward to no earlier than the writer''s now(), which is how a regroup ends a placement written to run to its seat''s end. Takes a transaction-scoped advisory lock on the seat, shared with validate_seat_end_after_placements. Granted to nobody.';

COMMENT ON TABLE public.seat_placements IS 'Which group a seat sits in, as PERIODS: a row is one seat in one group from started_at until ended_at, NULL while open. A trial''s placement is written with its seat, the booked session''s start and end both still ahead. A placement holds the seat''s place in its group until it ends, whether it has started or is still to start (is_held_placement), and a seat with no placement holding a place is in its product''s unassigned inbox. Moving a seat between groups ends its placement and starts the next at one instant (regrouped), the next running to the seat''s end; a placement that has not started yet is replaced rather than ended, since it has no history to keep. A seat''s end ends its placement at the same instant (seat_ended). No two placements of one seat overlap, at most one is open (uq_seat_placements_open_per_seat), and each lies within its seat''s period (validate_placement_periods); its start never moves and its end is set once, except that a regroup may bring an end still to come forward. The two composite foreign keys hold the group and the seat on one product. Deleting a group deletes its placements, as it does its assignments and sessions, which leaves its members unassigned. A gamer is on a session''s register when a placement of theirs in the group overlaps the session (group_placements_during); a reader meaning now asks for the placement holding a place (group_members_now).';

COMMENT ON COLUMN public.seat_placements.ended_at IS 'The instant the seat leaves or left the group, exclusive. NULL while open; a trial''s placement is written with its session''s end. Set once and never moved later; an end still to come may be brought forward by a regroup, never to before the regroup''s instant. Never after its seat''s end.';

COMMENT ON TYPE public.placement_end_cause IS 'Why a placement ended. regrouped: an admin moved the seat to another group or out of every group (apply_group_changes), at that instant, bringing forward an end still to come when the placement was written to run to its seat''s end. seat_ended: its seat ended, at the same instant — on a trial, the end the placement was written with.';

-- ---------------------------------------------------------------------------
-- A regroup moves a seat holding a place, started or not.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb DEFAULT '[]'::jsonb, p_renamed_groups jsonb DEFAULT '[]'::jsonb, p_deleted_group_ids uuid[] DEFAULT '{}'::uuid[], p_gedu_assignments_added jsonb DEFAULT '[]'::jsonb, p_gedu_assignments_removed jsonb DEFAULT '[]'::jsonb, p_seat_moves jsonb DEFAULT '[]'::jsonb, p_trainees_added jsonb DEFAULT '[]'::jsonb, p_trainees_removed jsonb DEFAULT '[]'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_now             TIMESTAMPTZ;
  v_actor           UUID;
  v_group           JSONB;
  v_assignment      JSONB;
  v_move            JSONB;
  v_new_id          UUID;
  v_real_to_id      UUID;
  v_resolved_group  UUID;
  v_gedu_id         UUID;
  v_seat_id         UUID;
  v_temp_map        JSONB := '{}'::jsonb;
  v_inline_gedu     JSONB;
  v_adds            JSONB := '[]'::jsonb;
  v_role            public.gedu_assignment_role;
  v_current         RECORD;
  v_placement       RECORD;
  v_seat            RECORD;
  v_moved_at        TIMESTAMPTZ;
  v_removed_group   UUID;
  v_removed_gedu    UUID;
  v_sweep_groups    UUID[] := '{}';
  v_sweep_dates     DATE[] := '{}';
  v_sweep           RECORD;
  v_trainee         JSONB;
BEGIN
  PERFORM public.assert_admin();

  PERFORM 1 FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- The admin every period this batch starts or ends is recorded against.
  v_actor := (SELECT auth.uid());

  -- The one instant every assignment period this batch ends or starts is
  -- stamped with, read under the product's lock: two admins' transactions can
  -- start in one order and take the lock in the other, and now() would stamp
  -- them in the first. One instant also means a gedu moved between groups
  -- leaves one period exactly where the next begins.
  v_now := clock_timestamp();

  -- Removes first, so an admin can move a Gedu from group A to B in one batch:
  -- the period on A ends before the one on B starts.
  FOR v_assignment IN SELECT * FROM jsonb_array_elements(p_gedu_assignments_removed) LOOP
    v_removed_group := (v_assignment->>'groupId')::UUID;
    v_removed_gedu  := (v_assignment->>'geduId')::UUID;

    UPDATE gedu_group_assignments
       SET ended_at  = v_now,
           end_cause = 'unassigned',
           ended_by  = v_actor
     WHERE group_id   = v_removed_group
       AND gedu_id    = v_removed_gedu
       AND product_id = p_product_id
       AND ended_at IS NULL;

    -- ENDING AN ASSIGNMENT IS AN UNSEATING for every session starting at or
    -- after this instant, and every other write that can unseat somebody
    -- sweeps the substitution requests it orphans. A gedu removed while they
    -- have a live request for next Tuesday leaves that request open, and an
    -- admin answering it would seat a sub to substitute for nobody.
    --
    -- Only the removed gedu's LIVE REQUESTS on sessions starting at or after
    -- the removal are collected: a session that started before it still
    -- belongs to the ended period, so its request, and any substitution on it,
    -- stands. A date they merely SUBSTITUTE on is not collected: a
    -- substitution is a seat of its own. The sweeps run at the END of the
    -- batch, after the adds, so a gedu removed and added again in one batch
    -- keeps the requests their new period still covers.
    SELECT v_sweep_groups || array_agg(r.group_id),
           v_sweep_dates  || array_agg(r.session_date)
      INTO v_sweep_groups, v_sweep_dates
      FROM (
        SELECT DISTINCT r.group_id, r.session_date
          FROM session_substitution_requests r
         WHERE r.group_id     = v_removed_group
           AND r.requested_by = v_removed_gedu
           AND r.status <> 'withdrawn'::public.substitution_request_status
           AND public.group_session_starts_at(r.group_id, r.session_date) >= v_now
      ) r;
  END LOOP;

  -- Trainee seats removed, with the assignments and for the same reason: the
  -- one-seat-per-product trigger refuses an add while a seat of the other
  -- kind is still there, so every remove runs before any add. A trainee holds
  -- no substitution request, so nothing is swept.
  FOR v_trainee IN SELECT * FROM jsonb_array_elements(p_trainees_removed) LOOP
    DELETE FROM gedu_group_trainees
     WHERE group_id = (v_trainee->>'groupId')::UUID
       AND gedu_id  = (v_trainee->>'geduId')::UUID;
  END LOOP;

  -- A deleted group takes its assignments, sessions and seat placements with
  -- it, by their foreign keys, so the seats placed in it are back in the
  -- unassigned inbox.
  IF array_length(p_deleted_group_ids, 1) > 0 THEN
    DELETE FROM product_groups
     WHERE id = ANY(p_deleted_group_ids)
       AND product_id = p_product_id;
  END IF;

  FOR v_group IN SELECT * FROM jsonb_array_elements(p_renamed_groups) LOOP
    UPDATE product_groups
       SET name = v_group->>'name'
     WHERE id = (v_group->>'groupId')::UUID
       AND product_id = p_product_id;
  END LOOP;

  -- An added group's educators arrive inline as `gedus: [{ geduId, role }]`.
  -- They join the batch's adds ahead of the explicit ones, addressed by the
  -- group's real id, so both go through the one add below.
  FOR v_group IN SELECT * FROM jsonb_array_elements(p_added_groups) LOOP
    INSERT INTO product_groups (product_id, name)
    VALUES (p_product_id, v_group->>'name')
    RETURNING id INTO v_new_id;

    v_temp_map := v_temp_map || jsonb_build_object(v_group->>'tempId', v_new_id::TEXT);

    IF jsonb_typeof(v_group->'gedus') = 'array' THEN
      FOR v_inline_gedu IN SELECT * FROM jsonb_array_elements(v_group->'gedus') LOOP
        v_adds := v_adds || jsonb_build_array(
          v_inline_gedu || jsonb_build_object('groupId', v_new_id::TEXT)
        );
      END LOOP;
    END IF;
  END LOOP;

  v_adds := v_adds || p_gedu_assignments_added;

  -- An add { groupId, geduId, role } (an omitted role is a primary):
  --   - a current period on that group in that role: nothing to do;
  --   - a current period there in another role: a role change, which ends that
  --     period and starts one in the new role, both with cause role_changed, so
  --     past sessions keep the role they were taught in — unless the period
  --     began in this very batch, when its role is corrected in place, since
  --     ending it at the instant it began would leave a period of no length;
  --   - otherwise a new period from this instant, cause assigned. A gedu still
  --     current on another group of the product meets the one-live-period
  --     index, which is the error an admin assigning one gedu to two groups has
  --     always met.
  FOR v_assignment IN SELECT * FROM jsonb_array_elements(v_adds) LOOP
    IF v_temp_map ? (v_assignment->>'groupId') THEN
      v_resolved_group := (v_temp_map->>(v_assignment->>'groupId'))::UUID;
    ELSE
      v_resolved_group := (v_assignment->>'groupId')::UUID;
    END IF;

    v_gedu_id := (v_assignment->>'geduId')::UUID;
    v_role    := COALESCE(
                   (v_assignment->>'role')::public.gedu_assignment_role,
                   'primary'
                 );

    SELECT a.id, a.role, a.started_at INTO v_current
      FROM gedu_group_assignments a
     WHERE a.group_id = v_resolved_group
       AND a.gedu_id  = v_gedu_id
       AND a.ended_at IS NULL
       FOR UPDATE;

    IF FOUND THEN
      CONTINUE WHEN v_current.role = v_role;

      IF v_current.started_at = v_now THEN
        UPDATE gedu_group_assignments
           SET role = v_role
         WHERE id = v_current.id;
        CONTINUE;
      END IF;

      UPDATE gedu_group_assignments
         SET ended_at  = v_now,
             end_cause = 'role_changed',
             ended_by  = v_actor
       WHERE id = v_current.id;

      INSERT INTO gedu_group_assignments (
        group_id, gedu_id, product_id, role, started_at, start_cause, started_by
      ) VALUES (
        v_resolved_group, v_gedu_id, p_product_id, v_role, v_now, 'role_changed', v_actor
      );
    ELSE
      INSERT INTO gedu_group_assignments (
        group_id, gedu_id, product_id, role, started_at, start_cause, started_by
      ) VALUES (
        v_resolved_group, v_gedu_id, p_product_id, v_role, v_now, 'assigned', v_actor
      );
    END IF;
  END LOOP;

  -- Trainee seats added, after every remove. A group added in this batch is
  -- addressed by its tempId. No ON CONFLICT: re-adding a seat that is
  -- there, or placing a gedu already seated on the product, is refused.
  FOR v_trainee IN SELECT * FROM jsonb_array_elements(p_trainees_added) LOOP
    IF v_temp_map ? (v_trainee->>'groupId') THEN
      v_resolved_group := (v_temp_map->>(v_trainee->>'groupId'))::UUID;
    ELSE
      v_resolved_group := (v_trainee->>'groupId')::UUID;
    END IF;

    INSERT INTO gedu_group_trainees (group_id, gedu_id, product_id)
    VALUES (v_resolved_group, (v_trainee->>'geduId')::UUID, p_product_id);
  END LOOP;

  -- A seat moved between groups, a move { seatId, toGroupId } with a NULL
  -- toGroupId meaning the unassigned inbox: the placement holding its place
  -- ends and the next starts at one instant, both with cause regrouped, and
  -- the next runs to the seat's end. Placements are stamped with now(), as
  -- every seat and placement writer stamps them, so a placement's instants
  -- compare with its seat's.
  FOR v_move IN SELECT * FROM jsonb_array_elements(p_seat_moves) LOOP
    IF (v_move->'toGroupId') IS NULL OR jsonb_typeof(v_move->'toGroupId') = 'null' THEN
      v_real_to_id := NULL;
    ELSIF v_temp_map ? (v_move->>'toGroupId') THEN
      v_real_to_id := (v_temp_map->>(v_move->>'toGroupId'))::UUID;
    ELSE
      v_real_to_id := (v_move->>'toGroupId')::UUID;
    END IF;
    v_seat_id := (v_move->>'seatId')::UUID;

    -- Only a seat that holds its place moves: an ended seat keeps the group it
    -- ended in. A move naming one, from a panel that loaded before the seat
    -- ended, is skipped; the panel refetches after the batch and no longer
    -- shows it.
    SELECT s.started_at, s.ended_at INTO v_seat
      FROM seats s
     WHERE s.id = v_seat_id
       AND s.product_id = p_product_id
       AND public.is_held_seat(s.ended_at);
    CONTINUE WHEN NOT FOUND;

    -- The instant the seat moves: now, or its start when it has not started
    -- yet, since a placement lies within its seat.
    v_moved_at := GREATEST(now(), v_seat.started_at);

    SELECT pl.id, pl.group_id, pl.started_at INTO v_placement
      FROM seat_placements pl
     WHERE pl.seat_id = v_seat_id
       AND public.is_held_placement(pl.ended_at)
       FOR UPDATE;

    IF FOUND THEN
      -- Already there: nothing starts or ends.
      CONTINUE WHEN v_placement.group_id = v_real_to_id;

      IF v_placement.started_at >= v_moved_at THEN
        -- A placement that has not started has no history to keep, and
        -- ending it where it starts would leave a period of no length: it is
        -- replaced. A trial booked ahead is moved this way.
        DELETE FROM seat_placements WHERE id = v_placement.id;
      ELSE
        -- An end still to come — a placement written to run to its seat's
        -- end — is brought forward to this instant.
        UPDATE seat_placements
           SET ended_at  = v_moved_at,
               end_cause = 'regrouped',
               ended_by  = v_actor
         WHERE id = v_placement.id;
      END IF;
    END IF;

    IF v_real_to_id IS NOT NULL THEN
      INSERT INTO seat_placements (
        seat_id, group_id, product_id, started_at, start_cause, started_by,
        ended_at, end_cause
      ) VALUES (
        v_seat_id, v_real_to_id, p_product_id, v_moved_at, 'regrouped', v_actor,
        v_seat.ended_at,
        CASE WHEN v_seat.ended_at IS NOT NULL THEN 'seat_ended'::public.placement_end_cause END
      );
    END IF;
  END LOOP;

  -- The removals' sweeps, against the batch's end state. Each is the same
  -- fixpoint every other unseating runs, so a chain that starts here unwinds
  -- exactly as it does there.
  FOR v_sweep IN
    SELECT DISTINCT s.group_id, s.session_date
      FROM unnest(v_sweep_groups, v_sweep_dates) AS s(group_id, session_date)
  LOOP
    PERFORM public.cascade_withdraw_orphaned_substitution_requests(
              v_sweep.group_id, v_sweep.session_date
            );
  END LOOP;

  RETURN jsonb_build_object('tempMap', v_temp_map);
END;
$$;

COMMENT ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) IS 'The admin groups panel''s whole batch, applied in one transaction: end assignments, delete groups, rename groups, add groups (each with its educators inline), add assignments, and move seats between groups. Admin-only, guard-first, and it takes the PRODUCT row''s lock first so two admins editing one product''s groups serialize rather than interleave. Every period the batch starts or ends records the acting admin as started_by or ended_by. An assignment is a PERIOD, and every assignment period the batch ends or starts is stamped with ONE clock_timestamp() read under that lock: a removal { groupId, geduId } ends the current period at that instant with cause unassigned (no current period is a silent no-op) and never deletes it; an add { groupId, geduId, role } is a no-op when the gedu is current on that group in that role, a ROLE CHANGE when current there in another role — the period ends and one in the new role starts at the same instant, both with cause role_changed, so past sessions keep the role they were taught in, except that a period begun in this same batch has its role corrected in place rather than leave a period of no length — and otherwise starts a new period at that instant with cause assigned. Re-adding a gedu who was removed is a new row; the gap belongs to neither. Removes run BEFORE adds, so moving an educator from group A to group B is one batch: A''s period ends where B''s begins, and the one-live-period-per-product index would otherwise refuse the add, as it refuses assigning one gedu to two groups of a product. A seat move { seatId, toGroupId } (toGroupId NULL for the unassigned inbox) ends the placement holding the seat''s place (is_held_placement) and starts the next at one instant, both with cause regrouped, the next running to the seat''s end — open on a club, the booked session''s end on a trial. The instant is now(), as every placement writer stamps it, or the seat''s start when it has not started yet. A placement that has not started by then is replaced rather than ended, having no history to keep, so a trial booked ahead moves its whole booked session; one that has started and was written to run to its seat''s end has that end brought forward to the instant. A move to the group the seat is already in writes nothing, and a move of a seat that no longer holds its place (is_held_seat) is skipped silently, so an ended seat keeps the group it ended in. Deleting a group deletes its assignments, sessions and seat placements by their foreign keys, which leaves its seats in the unassigned inbox. Newly added groups are addressed by a client-minted `tempId` and the returned `tempMap` hands back the real ids, which is what lets one batch create a group and move seats into it. An added GROUP''s educators arrive as gedus: [{ geduId, role }] and are added exactly as explicit adds are, ahead of them. An omitted role is a primary, which is also the column''s default. This function is DELIBERATELY ASSIGNMENT-ONLY with respect to session substitutions, and is annotated as such in the completeness check: it is the writer of the permanent relationship, not a gate on it. Ending an assignment also sweeps the substitution requests it orphans: for every date the removed gedu held a live request on whose session starts at or after the removal, the same fixpoint every other unseating runs — a session that started before the removal still belongs to the ended period, so nothing in the past is withdrawn. The sweeps run at the end of the batch, after the adds, so a gedu removed and re-added in one batch keeps the requests their new period covers. It remains ASSIGNMENT-ONLY as a GATE — it still gates on nothing and still writes no substitution row — but a writer that can unseat somebody has to leave the derivation consistent, or an admin could answer a request filed by a person who is no longer expected at the session. TRAINEE SEATS ride the same batch: p_trainees_removed and p_trainees_added, each element { groupId, geduId } (an added one may name a tempId), removed with the assignments and added after them, so the one-seat-per-product trigger, which refuses a gedu holding both a current assignment and a trainee seat on the product, judges the batch''s end state. An added trainee seat has no ON CONFLICT, so placing a gedu already seated on the product is refused.';
