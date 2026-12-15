-- A product that sells its seats by session has exactly one group, created
-- with it and never added to or taken away. Its sessions, not groups, are how
-- its gamers are divided: a family books one date, so the date is the unit an
-- admin reads and moves bookings between, and the admin page shows a sessions
-- board there instead of a groups panel. The one group still carries what a
-- group carries everywhere else — the gedus and trainees who run it, the voice
-- room, the group page — so every dated seat is placed in it as it starts.
-- That there is no group management on such a product is intentional, not a
-- gap (owner ruling, 2026-12-11).
--
-- Three things hold it. The product is born with its group, by a trigger on
-- the insert, so it holds for every writer of a product — the admin create
-- form, a seed, a fixture — and in create_product's own transaction.
-- Deferred constraint triggers on products and product_groups refuse at commit
-- a transaction that leaves such a product with any other number of groups,
-- whoever writes. And apply_group_changes, the admin's group editor, refuses
-- adding or deleting a group there by name before anything is written.

-- ---------------------------------------------------------------------------
-- Born with its group.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.create_session_product_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Named as the admin groups panel names a product's first group by
  -- default, in English: the database has no reader's language to name it
  -- in, and an admin may rename it.
  INSERT INTO public.product_groups (product_id, name)
  VALUES (NEW.id, 'Group A');
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.create_session_product_group() IS 'The body of trg_products_create_session_group: writes the one group of a product that sells seats by session (sells_seats_by_session), in the transaction that inserts the product, named "Group A" — the admin groups panel''s default name for a product''s first group, in English, since the database has no reader''s language; an admin may rename it. Such a product has exactly one group, created with it and never added to or taken away: its sessions, not groups, divide its gamers, and the group carries the gedu staffing, the voice room and the group page. Being a trigger, it holds for every writer of a product — create_product, a seed, a fixture — and create_product, which runs as the admin and holds no write on product_groups, needs no door of its own to it. SECURITY DEFINER for that reason.';

REVOKE ALL ON FUNCTION public.create_session_product_group() FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_session_product_group() TO service_role;

CREATE TRIGGER trg_products_create_session_group
  AFTER INSERT ON public.products
  FOR EACH ROW
  WHEN (public.sells_seats_by_session(NEW.product_type))
  EXECUTE FUNCTION public.create_session_product_group();

COMMENT ON TRIGGER trg_products_create_session_group ON public.products IS
  'Writes the one group a product that sells seats by session is born with (create_session_product_group).';

-- ---------------------------------------------------------------------------
-- Exactly one group, at commit.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.ensure_session_product_has_one_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_ids uuid[];
  v_product     public.products;
  v_groups      integer;
  v_name        text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'products' THEN
      v_product_ids := ARRAY[NEW.id];
    WHEN 'product_groups' THEN
      -- The product a group joined and the one it left: an insert has no OLD
      -- row, and a delete no NEW one.
      CASE TG_OP
        WHEN 'INSERT' THEN v_product_ids := ARRAY[NEW.product_id];
        WHEN 'DELETE' THEN v_product_ids := ARRAY[OLD.product_id];
        ELSE v_product_ids := ARRAY[OLD.product_id, NEW.product_id];
      END CASE;
  END CASE;

  -- Lock each product before counting its groups, in id order, the lock
  -- apply_group_changes takes first, so two transactions each changing one
  -- product's groups count one after the other. A product deleted in the same
  -- transaction is not found and needs nothing, its groups cascading with it.
  FOR v_product IN
    SELECT p.*
      FROM public.products p
     WHERE p.id = ANY (v_product_ids)
       AND public.sells_seats_by_session(p.product_type)
     ORDER BY p.id
       FOR UPDATE
  LOOP
    SELECT count(*)
      INTO v_groups
      FROM public.product_groups g
     WHERE g.product_id = v_product.id;
    CONTINUE WHEN v_groups = 1;

    -- Named as the admin knows it: its English name, or failing that the name
    -- in the first of its locales.
    SELECT pt.name
      INTO v_name
      FROM public.product_translations pt
     WHERE pt.product_id = v_product.id
     ORDER BY pt.locale <> 'en', pt.locale
     LIMIT 1;

    RAISE EXCEPTION '"%" would have % groups: a % has exactly one, created with it, and its sessions divide its gamers',
                    v_name, v_groups, v_product.product_type
      USING ERRCODE = 'check_violation';
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.ensure_session_product_has_one_group() IS 'The body of the two deferred constraint triggers that keep a product selling seats by session (sells_seats_by_session) at exactly one group: trg_products_keep_one_session_group (insert, or product_type written, on such a product) and trg_product_groups_keep_one_session_group (insert, delete, or product_id written: the product the group joined and the one it left). It runs at commit, once per queued row event, and refuses the commit with check_violation, naming the product by its English name (else its name in the first of its locales) and the count, when such a product still existing has any number of groups but one. The rule is intentional, not a gap: such a product is born with its group (create_session_product_group), its sessions rather than groups divide its gamers — the admin page shows a sessions board there instead of a groups panel — and the group carries the gedu staffing, the voice room and the group page, so every dated seat is placed in it as it starts (start_seat). apply_group_changes refuses adding or deleting a group there by name; this holds the rule for every other writer, the admin''s own Data API grant on product_groups included. A product deleted in the transaction is skipped, so its groups'' cascade is no violation. It locks each product FOR UPDATE in id order before counting, the lock the group editor takes first. SECURITY DEFINER because the committing role may hold no UPDATE right on products to take that lock with, and so that the count sees every group rather than those the role''s read policies admit.';

REVOKE ALL ON FUNCTION public.ensure_session_product_has_one_group() FROM PUBLIC;
GRANT ALL ON FUNCTION public.ensure_session_product_has_one_group() TO service_role;

CREATE CONSTRAINT TRIGGER trg_products_keep_one_session_group
  AFTER INSERT OR UPDATE OF product_type ON public.products
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (public.sells_seats_by_session(NEW.product_type))
  EXECUTE FUNCTION public.ensure_session_product_has_one_group();

COMMENT ON TRIGGER trg_products_keep_one_session_group ON public.products IS
  'Refuses, at commit, a transaction that inserts a product selling seats by session, or makes one of a product, and leaves it with any number of groups but one. Deferred, because the group is written after the product it points at.';

CREATE CONSTRAINT TRIGGER trg_product_groups_keep_one_session_group
  AFTER INSERT OR DELETE OR UPDATE OF product_id ON public.product_groups
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.ensure_session_product_has_one_group();

COMMENT ON TRIGGER trg_product_groups_keep_one_session_group ON public.product_groups IS
  'Refuses, at commit, a transaction that adds a group to a product selling seats by session, deletes its group or moves a group to or from one, and leaves it with any number of groups but one. Deferred, so one transaction may replace the group and so a product''s deletion cascades through its groups.';

-- ---------------------------------------------------------------------------
-- The group editor refuses by name.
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
  v_product_type    public.product_type;
BEGIN
  PERFORM public.assert_admin();

  SELECT product_type INTO v_product_type
    FROM products WHERE id = p_product_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- A product selling seats by session has exactly one group, created with
  -- it: its sessions, not groups, divide its gamers, so there is no group to
  -- add and none to take away. Its one group is renamed, staffed and has its
  -- seats regrouped like any other. Refused here by name before anything is
  -- written; the deferred constraint triggers hold it at commit whoever
  -- writes.
  IF public.sells_seats_by_session(v_product_type)
     AND (jsonb_array_length(p_added_groups) > 0
          OR cardinality(p_deleted_group_ids) > 0) THEN
    RAISE EXCEPTION 'A % has exactly one group, created with it: its sessions divide its gamers, so a group is neither added to it nor deleted', v_product_type
      USING ERRCODE = 'check_violation';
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
        -- replaced. A dated seat booked for a later day is moved this way.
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

COMMENT ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) IS 'The admin groups panel''s whole batch, applied in one transaction: end assignments, delete groups, rename groups, add groups (each with its educators inline), add assignments, and move seats between groups. Admin-only, guard-first, and it takes the PRODUCT row''s lock first so two admins editing one product''s groups serialize rather than interleave. Every period the batch starts or ends records the acting admin as started_by or ended_by. An assignment is a PERIOD, and every assignment period the batch ends or starts is stamped with ONE clock_timestamp() read under that lock: a removal { groupId, geduId } ends the current period at that instant with cause unassigned (no current period is a silent no-op) and never deletes it; an add { groupId, geduId, role } is a no-op when the gedu is current on that group in that role, a ROLE CHANGE when current there in another role — the period ends and one in the new role starts at the same instant, both with cause role_changed, so past sessions keep the role they were taught in, except that a period begun in this same batch has its role corrected in place rather than leave a period of no length — and otherwise starts a new period at that instant with cause assigned. Re-adding a gedu who was removed is a new row; the gap belongs to neither. Removes run BEFORE adds, so moving an educator from group A to group B is one batch: A''s period ends where B''s begins, and the one-live-period-per-product index would otherwise refuse the add, as it refuses assigning one gedu to two groups of a product. A seat move { seatId, toGroupId } (toGroupId NULL for the unassigned inbox) ends the placement holding the seat''s place (is_held_placement) and starts the next at one instant, both with cause regrouped, the next running to the seat''s end — open on a club, the end of the booked date''s product-local day on a dated seat. The instant is now(), as every placement writer stamps it, or the seat''s start when it has not started yet. A placement that has not started by then is replaced rather than ended, having no history to keep, so a dated seat booked ahead moves its whole booked day; one that has started and was written to run to its seat''s end has that end brought forward to the instant. A move to the group the seat is already in writes nothing, and a move of a seat that no longer holds its place (is_held_seat) is skipped silently, so an ended seat keeps the group it ended in. Deleting a group deletes its assignments, sessions and seat placements by their foreign keys, which leaves its seats in the unassigned inbox. Newly added groups are addressed by a client-minted `tempId` and the returned `tempMap` hands back the real ids, which is what lets one batch create a group and move seats into it. An added GROUP''s educators arrive as gedus: [{ geduId, role }] and are added exactly as explicit adds are, ahead of them. An omitted role is a primary, which is also the column''s default. This function is DELIBERATELY ASSIGNMENT-ONLY with respect to session substitutions, and is annotated as such in the completeness check: it is the writer of the permanent relationship, not a gate on it. Ending an assignment also sweeps the substitution requests it orphans: for every date the removed gedu held a live request on whose session starts at or after the removal, the same fixpoint every other unseating runs — a session that started before the removal still belongs to the ended period, so nothing in the past is withdrawn. The sweeps run at the end of the batch, after the adds, so a gedu removed and re-added in one batch keeps the requests their new period covers. It remains ASSIGNMENT-ONLY as a GATE — it still gates on nothing and still writes no substitution row — but a writer that can unseat somebody has to leave the derivation consistent, or an admin could answer a request filed by a person who is no longer expected at the session. TRAINEE SEATS ride the same batch: p_trainees_removed and p_trainees_added, each element { groupId, geduId } (an added one may name a tempId), removed with the assignments and added after them, so the one-seat-per-product trigger, which refuses a gedu holding both a current assignment and a trainee seat on the product, judges the batch''s end state. An added trainee seat has no ON CONFLICT, so placing a gedu already seated on the product is refused. A PRODUCT SELLING SEATS BY SESSION (sells_seats_by_session) has exactly one group, created with it, and a batch that adds a group to one or deletes its group is refused with check_violation before anything is written: its sessions, not groups, divide its gamers, so the admin page shows a sessions board there rather than this panel. That is intentional, not a gap. Its one group is still renamed, staffed with gedus and trainees, and has seats regrouped out of and back into it through this function; the deferred constraint triggers on products and product_groups hold the one group at commit whoever writes.';


-- ---------------------------------------------------------------------------
-- create_product is how an admin makes such a product, and its group comes
-- with it.
-- ---------------------------------------------------------------------------

COMMENT ON FUNCTION public.create_product(p_product_type public.product_type, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) IS 'Admin-gated product create: the parent row plus its translations, schedule slots, prices, the staff-only material link and the consent documents enrolling on it requires. It takes NO status: a product''s lifecycle is derived from its dates, so there is nothing for a creating caller to choose and nothing stored for a later reader to mistake for a fact. p_start_date is defaulted like every other optional argument, but the column behind it is NOT NULL — an omitting caller is refused by the column rather than creating a product with no day it begins. p_schedule_slots is defaulted for the same reason, because Postgres allows no required argument after a defaulted one, and NULL or an empty array is refused before anything is written: every product has at least one weekly slot, a rule the deferred constraint triggers on products and schedule_slots hold at commit whoever writes the rows. SECURITY INVOKER — the assert_admin() first statement runs as the caller, which is also why assert_admin itself is granted to authenticated. p_for_gamers/p_for_parents are non-defaulted on purpose: a defaulted audience is one an omitting caller could set without meaning to. p_tag IS defaulted, and for the opposite reason: null is a legal value for a tag, no CHECK backstops it, and codegen cannot express an explicit null for a non-defaulted argument at all — so omission is how "untagged" reaches the column, and the required-nullable wire schema is what stops an accidental omission upstream. p_region_lock_country is defaulted for exactly that reason too, and carries one more thing worth knowing: the lock it writes is enforced in the UI alone, because a family''s location is self-attested — see the column comment. p_required_consent_slugs is defaulted on the same argument and is NOT written inline: this function is SECURITY INVOKER and product_required_consents carries no write grant, so the row goes through set_product_required_consents, the join table''s single guarded writer. p_requires_gamer_creations is defaulted to FALSE rather than to null, because the column is NOT NULL and false is the resting state of that whole feature — so an omitting caller creates an unflagged product, which is what omission should mean, and an explicit null is refused loudly by the column rather than silently becoming false. p_invoice_customer_id is defaulted on the same argument as p_tag — null is legal, nothing backstops its absence, and codegen cannot express an explicit null — and names the FENNOA CUSTOMER a municipality club is invoiced to; it is per club and never derived from a location, and chk_products_invoice_customer_only_for_muni refuses one on any other product type. This function does NOT take a picture: a product''s picture is the catalogue_images entry its image_id points at, written by the route in a second statement, and the served image_path column is derived from that link by trg_products_apply_image_path. p_spoken_language_code is public.spoken_language, an enum rather than a text key into a reference table. p_holiday_calendar_ids names the holiday calendars a club follows and is NOT written inline either: it goes through set_product_holiday_calendars, product_holiday_calendars'' single guarded writer, which refuses a non-empty set on a product that is not a club. NULL, the default, follows none. p_voice_room_mode and p_external_voice_url say how an online product''s sessions are joined: a Sogverse voice room (the default), an outside link, or no room at all, in which case each translation may carry voice_join_instructions. The CHECKs on products refuse a link on any mode but external and anything but a Sogverse room on a product that is not online; the rule that crosses into the translations is this function''s own, enforced after they are written: mode none needs instructions in at least one translation, and instructions on any translation need mode none. p_voice_room_mode defaults to ''sogverse'' for the reason p_requires_gamer_creations defaults to false: the column is NOT NULL and that is its resting state. p_delivery_mode — online, in_person or hybrid — is non-defaulted on purpose, like the audience: there is no resting state to fall back on, so an admin always chooses it. A product that is not online needs a site location, and only an online one may leave the Sogverse room, both enforced by the CHECKs and validate_products_location rather than here. p_soft_min_age and p_soft_max_age are the soft limits beyond the age range, defaulted to NULL like the ages themselves, so omission is how a hard end reaches the column; the CHECKs on products keep each strictly outside its end of the range and refuse one without that end. They are a note to a parent and nothing more: no function refuses a seat on them, or on the range. A product that sells seats by session (sells_seats_by_session) is created with its one group, named "Group A", by trg_products_create_session_group on the product''s insert, in this transaction: such a product has exactly one group, never added to or taken away, because its sessions divide its gamers.';
