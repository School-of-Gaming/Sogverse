-- A group may go unnamed (owner ruling, 2026-12-11). product_groups.name
-- becomes nullable, and NULL means the group was never named: a state of its
-- own, distinct from any string, rather than a placeholder an admin would have
-- to tell apart from a name they chose. A name that is set is always shown.
-- Nothing is backfilled: every existing group keeps the name it has.
--
-- How an unnamed group reads is derived, never stored. On a product with one
-- group it shows no name at all. Among several it is labelled by its place in
-- the product's groups ordered by (created_at, id), named groups counted too,
-- which the app turns into a letter (1 is A, 27 is AA). fallback_ordinal
-- computes that place, as a computed field on product_groups so a direct read
-- selects it beside the name, and every function that hands back a group's
-- name now hands back its fallback ordinal beside it: `fallback_ordinal` next
-- to `name` in a group object, `group_fallback_ordinal` next to `group_name`.
--
-- The readers that listed groups by name now list them by (created_at, id), the
-- order the letters follow, keeping the sort keys around it: a NULL name has no
-- place in an alphabetical order, and the creation order is the one the labels
-- are read in.
--
-- apply_group_changes writes `name` from the JSON with ->>, so a JSON null adds
-- an unnamed group and a rename to null clears a name. The CHECK that refuses an
-- empty or blank name stays, and a NULL passes it. It is replaced near the end of
-- this file for one thing: the groups one call adds are stamped in the order
-- they are listed, so their letters are too.
--
-- A product that sells seats by session is born with its one group, which the
-- trigger writing it now leaves unnamed rather than calling "Group A".
--
-- Every function below is replaced in place (CREATE OR REPLACE), so its
-- signature, volatility, security and grants are as they were; only
-- apply_group_changes, create_session_product_group and create_product have
-- their comments rewritten.

-- ---------------------------------------------------------------------------
-- 1. The column
-- ---------------------------------------------------------------------------

ALTER TABLE public.product_groups ALTER COLUMN name DROP NOT NULL;

COMMENT ON COLUMN public.product_groups.name IS 'The name an admin gave the group, always shown wherever the group is. NULL when the group was never named, which is a state of its own and not a missing value: the app shows no group name when it is its product''s only group, and among several labels it by its place in creation order, fallback_ordinal, as a letter. Never empty or blank (chk_product_groups_name_not_blank).';

-- ---------------------------------------------------------------------------
-- 2. The fallback ordinal
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.fallback_ordinal(public.product_groups) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  -- The group is read by its id, never from the row handed in, so a row made up
  -- by the caller answers about nothing but the stored group with that id.
  SELECT ranked.ordinal::integer
    FROM (
          SELECT sibling.id,
                 sibling.name,
                 row_number() OVER (ORDER BY sibling.created_at, sibling.id) AS ordinal,
                 count(*) OVER () AS group_count
            FROM public.product_groups self
            JOIN public.product_groups sibling ON sibling.product_id = self.product_id
           WHERE self.id = ($1).id
         ) AS ranked
   WHERE ranked.id = ($1).id
     AND ranked.name IS NULL
     AND ranked.group_count > 1;
$$;

COMMENT ON FUNCTION public.fallback_ordinal(public.product_groups) IS 'Where an unnamed group stands among its product''s groups, for the label the app shows in place of a name: its 1-based place in the product''s groups ordered by (created_at, id), named groups counted too, which the app turns into a letter (1 is A, 27 is AA). NULL when the group is named, since a name is always shown, and when it is its product''s only group, which shows no group name at all. Derived on every read, never stored, so adding or deleting a group moves the labels after it. A computed field: a direct read selects fallback_ordinal beside the group''s name, and every function that returns a group''s name returns this beside it. SECURITY DEFINER because the sibling groups it counts are not the caller''s to read — a family sees only its own child''s group — and it hands back one number and nothing of the other groups. It reads the stored group by the id of the row it is handed and trusts none of that row''s other fields, so its answer depends on nobody''s identity and is the same for every caller who holds the group.';

REVOKE ALL ON FUNCTION public.fallback_ordinal(public.product_groups) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fallback_ordinal(public.product_groups) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fallback_ordinal(public.product_groups) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. The readers that hand back a group's name
-- ---------------------------------------------------------------------------

-- >>> get_product_groups_with_details
CREATE OR REPLACE FUNCTION public.get_product_groups_with_details(p_product_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_groups     jsonb;
  v_unassigned jsonb;
  v_waitlist   jsonb;
BEGIN
  PERFORM public.assert_admin();

  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = p_product_id) THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(jsonb_agg(g ORDER BY g->>'created_at', g->>'id'), '[]'::jsonb)
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',            pg.id,
        'name',          pg.name,
        'fallback_ordinal', public.fallback_ordinal(pg),
        'created_at',    pg.created_at,
        -- One pill per CURRENT period: the panel edits who is on the group now,
        -- and an ended period is history it has no control over. The
        -- assignment ROLE rides each pill, which is what the groups panel's
        -- role select reads and writes back through apply_group_changes. This
        -- panel is the permanent-assignment editor; the session-card staffing
        -- editor is a different tool and deliberately does not link to it.
        'gedus', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         gp.id,
                     'first_name', gp.first_name,
                     'email',      gp.email,
                     'role',       ga.role
                   )
                   ORDER BY ga.created_at, gp.id
                 )
            FROM public.gedu_group_assignments ga
            JOIN public.profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        -- The group's trainee seats, which the panel places and removes
        -- through apply_group_changes. No role: a trainee is not paid.
        'trainees', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         tp.id,
                     'first_name', tp.first_name,
                     'email',      tp.email
                   )
                   ORDER BY t.created_at, tp.id
                 )
            FROM public.gedu_group_trainees t
            JOIN public.profiles tp ON tp.id = t.gedu_id
           WHERE t.group_id = pg.id
        ), '[]'::jsonb),
        -- The seats placed in the group now, in the order they were placed.
        'members', COALESCE((
          SELECT jsonb_agg(
                   public.group_panel_person_document(m.participant_id, m.customer_id)
                   || jsonb_build_object(
                        'seat_id',         m.seat_id,
                        'enrollment_id',   s.enrollment_id,
                        'seat_started_at', m.seat_started_at,
                        'placed_at',       m.placed_at,
                        -- The demote/remove dialogs' condition, resolved
                        -- server-side so the panel needs no round trip per
                        -- chip. The join leaves a cancelled subscription out,
                        -- so this is "live", not "ever existed".
                        'has_live_subscription', (fs.id IS NOT NULL),
                        -- The promote dialog's condition: money once arrived
                        -- for this seat.
                        'has_payment_marker', EXISTS (
                          SELECT 1 FROM public.bookings paid
                           WHERE paid.id = s.booking_id
                             AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                        ),
                        -- The staff-only note on the member in this group.
                        'note',                       gn.note,
                        'note_updated_by_first_name', ned.first_name
                      )
                   ORDER BY m.placed_at, m.seat_id
                 )
            FROM public.group_members_now(pg.id) m
            JOIN public.seats s ON s.id = m.seat_id
            -- seat_id is UNIQUE there, so this cannot fan the row out.
            LEFT JOIN public.family_subscriptions fs
                   ON fs.seat_id = m.seat_id
                  AND fs.status <> 'cancelled'
            -- Keyed on exactly (group_id, participant_id), so this cannot fan
            -- the row out; profiles.id behind it is a primary key.
            LEFT JOIN public.gamer_group_notes gn
                   ON gn.group_id       = pg.id
                  AND gn.participant_id = m.participant_id
            LEFT JOIN public.profiles ned ON ned.id = gn.updated_by
        ), '[]'::jsonb)
      ) AS g
        FROM public.product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  -- The unassigned inbox: live seats with no open placement, oldest first.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(u.participant_id, u.customer_id)
           || jsonb_build_object(
                'seat_id',               u.seat_id,
                'enrollment_id',         s.enrollment_id,
                'seat_started_at',       u.seat_started_at,
                'has_live_subscription', (fs.id IS NOT NULL),
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = s.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                )
              )
           ORDER BY u.seat_started_at, u.seat_id
         ), '[]'::jsonb)
    INTO v_unassigned
    FROM public.unplaced_seats_now(p_product_id) u
    JOIN public.seats s ON s.id = u.seat_id
    LEFT JOIN public.family_subscriptions fs
           ON fs.seat_id = u.seat_id
          AND fs.status <> 'cancelled';

  -- The open waitlist, line by line: a product selling seats by session keeps
  -- one line per date, so the entries are ordered by their date and then in
  -- each line's order (waitlisted_at, id), and a position is the index within
  -- the date's run + 1, computed client-side — never stored. An entry whose
  -- date's session has ended waits for nothing and is left out
  -- (waitlist_entry_is_open). An entry holds no
  -- seat, so it carries no subscription. has_payment_marker decides something
  -- here: a demote files the ended seat's booking on the entry, so a family
  -- that paid and was later demoted has a paid shape, where one that only ever
  -- queued has none. The two seat-offer stamps are read by the waitlist card,
  -- and beside them seat_offer_deadline, the instant the offer lapses, from
  -- seat_offer_deadline(): the card compares it with the clock and never
  -- derives a deadline of its own.
  SELECT COALESCE(jsonb_agg(
           public.group_panel_person_document(w.participant_id, w.customer_id)
           || jsonb_build_object(
                'waitlist_entry_id', w.id,
                'session_date',      w.session_date,
                'waitlisted_at',     w.waitlisted_at,
                'has_payment_marker', EXISTS (
                  SELECT 1 FROM public.bookings paid
                   WHERE paid.id = w.booking_id
                     AND paid.purchase_shape IN ('subscription_monthly', 'single_payment')
                ),
                'seat_offer_sent_at',            w.seat_offer_sent_at,
                'seat_offer_expiry_notified_at', w.seat_offer_expiry_notified_at,
                'seat_offer_deadline',           public.seat_offer_deadline(w)
              )
           ORDER BY w.session_date NULLS FIRST, w.waitlisted_at, w.id
         ), '[]'::jsonb)
    INTO v_waitlist
    FROM public.waitlist_entries w
   WHERE w.product_id = p_product_id
     AND public.waitlist_entry_is_open(w.product_id, w.session_date);

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'groups',     v_groups,
    'unassigned', v_unassigned,
    'waitlist',   v_waitlist
  );
END;
$$;

-- >>> get_gedu_assigned_product
CREATE OR REPLACE FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_caller_id   UUID := (SELECT auth.uid());
  v_my_group_id UUID;
  v_product     JSONB;
  v_groups      JSONB;
BEGIN
  PERFORM public.assert_role('gedu');

  -- This RPC is the door to the whole workspace, so its gate and its "which
  -- group is mine" resolution are ONE question and are answered together. A
  -- substitution has no assignment row to resolve a group from, which is why the
  -- resolution had to be widened alongside the gate rather than only the gate.
  IF p_group_id IS NOT NULL THEN
    -- An explicit group: the substitution card's link carries one, so a gedu substituting
    -- a SIBLING group of a product they already teach lands in the right
    -- workspace instead of their own group's. It must belong to this product
    -- and be one the caller is currently assigned to or substitutes on —
    -- gedu_teaches_group is exactly that pair of questions.
    SELECT g.id
      INTO v_my_group_id
      FROM product_groups g
     WHERE g.id         = p_group_id
       AND g.product_id = p_product_id
       AND public.gedu_teaches_group(g.id);
  ELSE
    -- The caller's current period on this product; there is at most one.
    SELECT group_id
      INTO v_my_group_id
      FROM gedu_group_assignments
     WHERE product_id = p_product_id
       AND gedu_id    = v_caller_id
       AND ended_at IS NULL
     LIMIT 1;

    -- No current assignment on this product: a pure substitution. Resolve the substituted group,
    -- deterministically ordered so two live substitutions on one product answer the
    -- same way every call. (The card always sends p_group_id, so this arm is
    -- the fallback for a bare link rather than the normal path.)
    IF v_my_group_id IS NULL THEN
      SELECT g.id
        INTO v_my_group_id
        FROM product_groups g
       WHERE g.product_id = p_product_id
         AND public.gedu_substitutes_group(g.id)
       ORDER BY g.created_at, g.id
       LIMIT 1;
    END IF;
  END IF;

  IF v_my_group_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    -- Which game identity this product's surfaces are about, if any. The enum
    -- travels as its text value; the mapping from a topic to a platform is a
    -- client-side decision (minecraft_java -> Minecraft, roblox_studio ->
    -- Roblox, everything else -> no game identity), deliberately not encoded
    -- here: a topic gaining or losing a platform is a product decision, not a
    -- schema change.
    'topic',        p.topic,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    -- In shell parity with get_gedu_group_feed's, for the same reason the
    -- rosters are in parity: the page composes both documents.
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'locale',      pt.locale,
                 'name',        pt.name,
                 'description', pt.short_description,
                 'voice_join_instructions', pt.voice_join_instructions
               )
             )
        FROM product_translations pt
       WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(
               jsonb_build_object(
                 'weekday',          ss.weekday,
                 'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
                 'duration_minutes', ss.duration_minutes
               )
               ORDER BY ss.weekday, ss.start_time
             )
        FROM schedule_slots ss
       WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM products p
  WHERE p.id = p_product_id;

  IF v_product IS NULL THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(
           jsonb_agg(g ORDER BY g->>'created_at', g->>'id'),
           '[]'::jsonb
         )
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',            pg.id,
        'name',          pg.name,
        'fallback_ordinal', public.fallback_ordinal(pg),
        'created_at',    pg.created_at,
        'is_my_group',   (pg.id = v_my_group_id),
        -- The register of the group's next session, the one its Join names,
        -- whoever is on it — named for the participant rather than for a
        -- gamer, because an adult parent can hold a seat and a gamer-shaped
        -- name would be a lie the badge repeats on screen.
        'participant_count',   public.group_session_register_size(
                                 pg.id, public.group_next_session_date(pg.id)
                               ),
        -- The group's staff now — current periods only — each with their
        -- assignment ROLE, primary or assistant. Every read that LISTS a
        -- group's staff carries it, because "who is on this group" and "in what
        -- capacity" are one answer, and the role is a pay CLASS rather than a
        -- figure.
        'gedus', COALESCE((
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'id',         gp.id,
                     'first_name', gp.first_name,
                     'role',       ga.role
                   )
                   ORDER BY gp.first_name
                 )
            FROM gedu_group_assignments ga
            JOIN profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        'roster',
          CASE WHEN pg.id = v_my_group_id THEN
            COALESCE((
              SELECT jsonb_agg(
                       jsonb_build_object(
                         'participant_id',     m.participant_id,
                         'first_name',         gmp.first_name,
                         'birth_year',         gprof.birth_year,
                         'birth_month',        gprof.birth_month,
                         'gender',             gprof.gender,
                         'minecraft_username', mca.minecraft_username,
                         'minecraft_uuid',     mca.minecraft_uuid,
                         'roblox_username',    rba.roblox_username,
                         'roblox_user_id',     rba.roblox_user_id,
                         'parent_email',       (
                           SELECT pp.email
                             FROM parent_gamer pgm
                             JOIN profiles pp ON pp.id = pgm.parent_id
                            WHERE pgm.gamer_id = m.participant_id
                            ORDER BY pgm.created_at ASC NULLS LAST,
                                     pgm.id           ASC
                            LIMIT 1
                         ),
                         -- Shape parity with get_gedu_group_feed, which is the
                         -- copy every rendered roster actually comes from. Kept
                         -- deliberately rather than left out: one roster shape
                         -- with two definitions is how the two drift, and the
                         -- next reader would delete the wrong one. Do not
                         -- remove this as unused. The role check keeps it in
                         -- step with the feed: an id transposition yields NULL
                         -- rather than a gamer's synthetic handle.
                         'participant_email',
                           CASE WHEN m.participant_id = m.customer_id
                                 AND gmp.role = 'customer'
                                THEN gmp.email END,
                         -- The staff-only flair. Emitted for every roster row,
                         -- note or no note. When the member was placed in the
                         -- group is a FACT and the clubs-only newcomer rule is
                         -- a PRESENTATION rule applied client-side, so nothing
                         -- here is nulled out by product type.
                         'placed_at',                  m.placed_at,
                         'note',                       gn.note,
                         'note_updated_by_first_name', ned.first_name,
                         -- In parity with the feed's roster. Always an array,
                         -- never null.
                         'creations',                  COALESCE(gc.creations, '[]'::jsonb)
                       )
                       ORDER BY gmp.first_name
                     )
                FROM public.group_members_now(pg.id) m
                JOIN profiles gmp              ON gmp.id        = m.participant_id
                LEFT JOIN gamer_profiles gprof  ON gprof.user_id = m.participant_id
                LEFT JOIN minecraft_accounts mca ON mca.user_id  = m.participant_id
                LEFT JOIN roblox_accounts rba    ON rba.user_id   = m.participant_id
                -- Keyed on exactly (group_id, participant_id), so this cannot
                -- fan the row out; profiles.id behind it is a primary key.
                LEFT JOIN public.gamer_group_notes gn
                       ON gn.group_id       = pg.id
                      AND gn.participant_id = m.participant_id
                LEFT JOIN public.profiles ned ON ned.id = gn.updated_by
                -- Same key, same guarantee.
                LEFT JOIN public.gamer_group_creations gc
                       ON gc.group_id       = pg.id
                      AND gc.participant_id = m.participant_id
            ), '[]'::jsonb)
          ELSE NULL
          END
      ) AS g
        FROM product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  RETURN jsonb_build_object(
    'product',     v_product,
    'my_group_id', v_my_group_id,
    'groups',      v_groups,
    -- The plan to the caller's group's horizon and its final session, in parity with
    -- get_gedu_group_feed's, for the reason the shell and the roster are in
    -- parity: the page composes both documents.
    'planned_sessions', public.planned_sessions_document(
                          p_product_id, public.session_plan_horizon(p_product_id, v_my_group_id)
                        ),
    'final_session_date', public.group_final_session_date(v_my_group_id)
  );
END;
$$;

-- >>> get_trainee_assigned_product
CREATE OR REPLACE FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_my_group_id uuid;
  v_timezone    text;
  v_today       date;
  v_product     jsonb;
  v_groups      jsonb;
BEGIN
  PERFORM public.assert_role('gedu');

  -- The caller's trainee group on this product. There is at most one (the
  -- table is UNIQUE on gedu and product), so a named group only has to agree
  -- with it.
  SELECT t.group_id
    INTO v_my_group_id
    FROM public.gedu_group_trainees t
   WHERE t.product_id = p_product_id
     AND t.gedu_id    = (SELECT auth.uid())
     AND (p_group_id IS NULL OR t.group_id = p_group_id);

  IF v_my_group_id IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id',                       p.id,
    'product_type',             p.product_type,
    'topic',                    p.topic,
    'timezone',                 p.timezone,
    'start_date',               p.start_date,
    'end_date',                 p.end_date,
    'delivery_mode',            p.delivery_mode,
    'voice_room_mode',          p.voice_room_mode,
    'external_voice_url',       p.external_voice_url,
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ))
        FROM public.product_translations pt
       WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss
       WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  ), p.timezone
  INTO v_product, v_timezone
  FROM public.products p
  WHERE p.id = p_product_id;

  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- Every group of the product, ordered as get_gedu_assigned_product orders
  -- them. A sibling group is shown by name only, so the trainee can see it
  -- exists (its voice room, locked): its size, its staff and its members are
  -- nothing a gamer on this group is shown. The caller's own group carries the
  -- rest, and its roster is the trainee workspace document's, row for row.
  SELECT COALESCE(
           jsonb_agg(g ORDER BY g->>'created_at', g->>'id'),
           '[]'::jsonb
         )
    INTO v_groups
    FROM (
      SELECT CASE WHEN pg.id <> v_my_group_id THEN
        jsonb_build_object(
          'id',          pg.id,
          'name',        pg.name,
          'fallback_ordinal', public.fallback_ordinal(pg),
          'created_at',  pg.created_at,
          'is_my_group', false
        )
      ELSE jsonb_build_object(
        'id',          pg.id,
        'name',        pg.name,
        'fallback_ordinal', public.fallback_ordinal(pg),
        'created_at',  pg.created_at,
        'is_my_group', true,
        -- The register of the group's next session, as on the gedu's read.
        'participant_count', public.group_session_register_size(
                               pg.id, public.group_next_session_date(pg.id)
                             ),
        'gedus', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',         gp.id,
                   'first_name', gp.first_name,
                   'role',       ga.role
                 ) ORDER BY gp.first_name)
            FROM public.gedu_group_assignments ga
            JOIN public.profiles gp ON gp.id = ga.gedu_id
           WHERE ga.group_id = pg.id
             AND ga.ended_at IS NULL
        ), '[]'::jsonb),
        'roster', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'participant_id',     m.participant_id,
                   'first_name',         gmp.first_name,
                   'seat_started_at',    m.seat_started_at,
                   'placed_at',          m.placed_at,
                   'age', CASE WHEN gprof.birth_year IS NOT NULL THEN
                            EXTRACT(YEAR FROM age(v_today::timestamp,
                                                  make_date(gprof.birth_year, gprof.birth_month, 1)::timestamp))::integer
                          END,
                   'gender',             gprof.gender,
                   'minecraft_username', mca.minecraft_username,
                   'minecraft_uuid',     mca.minecraft_uuid,
                   'roblox_username',    rba.roblox_username,
                   'roblox_user_id',     rba.roblox_user_id,
                   'has_note',           (gn.participant_id IS NOT NULL),
                   'creations',          '[]'::jsonb
                 ) ORDER BY gmp.first_name)
            FROM public.group_members_now(pg.id) m
            JOIN public.profiles gmp                ON gmp.id        = m.participant_id
            LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
            LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
            LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
            LEFT JOIN public.gamer_group_notes gn
                   ON gn.group_id       = pg.id
                  AND gn.participant_id = m.participant_id
        ), '[]'::jsonb)
      ) END AS g
        FROM public.product_groups pg
       WHERE pg.product_id = p_product_id
    ) AS sub;

  RETURN jsonb_build_object(
    'product',     v_product,
    'my_group_id', v_my_group_id,
    'groups',      v_groups,
    -- As get_gedu_assigned_product carries them, for the trainee's own group.
    'planned_sessions', public.planned_sessions_document(
                          p_product_id, public.session_plan_horizon(p_product_id, v_my_group_id)
                        ),
    'final_session_date', public.group_final_session_date(v_my_group_id)
  );
END;
$$;

-- >>> get_admin_product_sessions
CREATE OR REPLACE FUNCTION public.get_admin_product_sessions(p_product_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product jsonb;
  v_site    jsonb;
  v_groups  jsonb;
  v_viewer  uuid := (SELECT auth.uid());
  v_start_date date;
  v_horizon    date;
BEGIN
  PERFORM public.assert_admin();

  SELECT p.start_date INTO v_start_date
    FROM public.products p WHERE p.id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- The plan's span, once for every group, which the holiday breaks share:
  -- to the furthest of the groups' own horizons, so every group's next
  -- running session is inside; a product with no groups reads to the
  -- product's horizon.
  v_horizon := COALESCE(
                 (SELECT max(public.session_plan_horizon(p_product_id, g.id))
                    FROM public.product_groups g
                   WHERE g.product_id = p_product_id),
                 public.session_plan_horizon(p_product_id)
               );

  -- The schedule parameters and nothing else. The page already holds the
  -- product row from the admin product read; what it cannot get from there is
  -- the slot list in the shape the client's calendar walk takes, which is why
  -- these four fields travel and the rest do not.
  SELECT jsonb_build_object(
    'id',         p.id,
    'timezone',   p.timezone,
    'start_date', p.start_date,
    'end_date',   p.end_date,
    'delivery_mode', p.delivery_mode,
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  WHERE p.id = p_product_id;

  -- The venue, on in-person and hybrid products — the same test
  -- `get_gedu_group_feed` makes, and for the same reason: an online municipality
  -- club carries a location_id (a municipality, by CHECK), so "has a location"
  -- would put a door code and a caretaker's name on a club with no building.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes,
    'gedu_note',   ssd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd        ON sd.location_id  = l.id
  LEFT JOIN public.site_staff_details ssd ON ssd.location_id = l.id
  WHERE p.id = p_product_id
    AND p.delivery_mode <> 'online';

  -- Ordered by (created_at, id), which is the order the groups panel on the
  -- same page lists them in. The group selector sits directly above that panel;
  -- two orders on one page would be a bug the reader has to notice.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'created_at', entry->>'id'), '[]'::jsonb)
    INTO v_groups
    FROM (
      SELECT jsonb_build_object(
        'id',          g.id,
        'name',        g.name,
        'fallback_ordinal', public.fallback_ordinal(g),
        'created_at',  g.created_at,
        'public_note', g.public_note,
        'gedu_note',   g.gedu_note,

        -- Register-shaped and nothing more: every placement period the group
        -- has had, ended ones included, in the gedu feed's `placements` shape
        -- — who was placed in the group when, and what to call them. The
        -- client places each session's register from it by the overlap rule
        -- group_placements_during states, which is who record_attendance
        -- lets be marked; taking the register is all this surface does with
        -- it, and the groups panel on the same page already answers who these
        -- people are.
        'placements', public.group_placements_document(g.id),

        -- Every stored row for the group, in the SAME shape
        -- `get_gedu_group_feed` emits — the two are read by one card component
        -- and must not disagree about what a session is. An orphan the schedule
        -- no longer projects is history and travels too.
        'sessions', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',                s.id,
                   'session_date',      s.session_date,
                   'starts_at',         s.starts_at,
                   'ends_at',           s.ends_at,
                   'report',            s.report,
                   'gedu_note',         s.gedu_note,
                   'created_at',        s.created_at,
                   'updated_at',        s.updated_at,
                   'created_by',        s.created_by,
                   'updated_by',        s.updated_by,
                   -- When the report was mailed to the families, NULL until it
                   -- was. Its audit partner `report_emailed_by` stays off the
                   -- wire here exactly as it does on the gedu feed.
                   'report_emailed_at', s.report_emailed_at,
                   -- The session's LAST EDITOR, not the report's author. An
                   -- admin who corrects one tick is named here, which is what
                   -- the chip on the card claims and is true.
                   'updated_by_first_name', (
                     SELECT pr.first_name
                       FROM public.profiles pr
                      WHERE pr.id = s.updated_by
                   ),
                   -- The session's photos. Byte-for-byte the gedu feed's
                   -- aggregate, because
                   -- one card component renders both: {id, width, height} per
                   -- photo, ordered by (created_at, id) — the stamp is
                   -- clock_timestamp() taken under the session row's lock and
                   -- the id breaks a sub-tick tie, so every surface draws the
                   -- same order — and an empty array rather than a null when
                   -- there are none. `created_by` is deliberately off the wire,
                   -- for the same reason `report_emailed_by` above is: it is
                   -- safeguarding audit, it gates nothing and nothing renders
                   -- it. The URL is derived from the id by one helper rather
                   -- than stored.
                   'images', COALESCE((
                     SELECT jsonb_agg(jsonb_build_object(
                              'id',     img.id,
                              'width',  img.width,
                              'height', img.height
                            ) ORDER BY img.created_at, img.id)
                       FROM public.group_session_images img
                      WHERE img.session_id = s.id
                   ), '[]'::jsonb),
                   -- Sparse map keyed by participant id. A roster member absent
                   -- from it is UNMARKED, which is not 'absent'.
                   'attendance', COALESCE((
                     SELECT jsonb_object_agg(a.participant_id, a.status)
                       FROM public.session_attendance a
                      WHERE a.session_id = s.id
                   ), '{}'::jsonb)
                 ) ORDER BY s.session_date DESC)
            FROM public.group_sessions s
           WHERE s.group_id = g.id
             -- A row on a holiday does not travel, exactly as on the gedu feed.
             AND NOT public.group_session_date_is_holiday(s.group_id, s.session_date)
        ), '[]'::jsonb),

        -- Every assignment period the group has had, ended ones included,
        -- each with its role and its bounds — the first input the session
        -- card's staffing line needs, in the same shape get_gedu_group_feed
        -- emits it, because one card component renders both documents. The
        -- client places each session in the period containing its start, so a
        -- past session keeps the gedu who held the group then.
        'gedus', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',         pr.id,
                   'first_name', pr.first_name,
                   'role',       ga.role,
                   'started_at', ga.started_at,
                   'ended_at',   ga.ended_at
                 ) ORDER BY pr.first_name, ga.started_at, ga.id)
            FROM public.gedu_group_assignments ga
            JOIN public.profiles pr ON pr.id = ga.gedu_id
           WHERE ga.group_id = g.id
        ), '[]'::jsonb),

        -- Every non-withdrawn substitution request on the group, in the gedu feed's
        -- shape verbatim and for the same reason the session shape is: one card
        -- component renders both. `reason` and `reason_note` DO travel here —
        -- this document is admin-only end to end, and the reason is what the
        -- staffing editor shows beside the request.
        'substitutions', COALESCE((
          SELECT jsonb_agg(
                   public.substitution_request_document(r, true, v_viewer)
                   ORDER BY r.session_date DESC, r.created_at, r.id
                 )
            FROM public.session_substitution_requests r
           WHERE r.group_id = g.id
             AND r.status <> 'withdrawn'::public.substitution_request_status
        ), '[]'::jsonb),

        -- Cancellation: the group's cancelled sessions, newest first, with
        -- every admin field — this document is admin-only end to end. Exactly
        -- the ones in effect: a cancellation over a kept record travels even
        -- where the schedule no longer projects its date, so the page can
        -- still restore it, and an inert one is never surfaced. One on a
        -- holiday is not listed: that date carries its break alone, and the
        -- cancellation is listed again if the break goes.
        'cancellations', COALESCE((
          SELECT jsonb_agg(
                   public.session_cancellation_document(sc, true)
                   ORDER BY sc.session_date DESC
                 )
            FROM public.session_cancellations sc
           WHERE sc.group_id = g.id
             AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
             AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date)
        ), '[]'::jsonb),

        -- The run's last session this group has not cancelled, NULL on an
        -- open-ended product. Per group, because each group's cancellations
        -- can hand the role to a different date.
        'final_session_date', public.group_final_session_date(g.id)
      ) AS entry
        FROM public.product_groups g
       WHERE g.product_id = p_product_id
    ) AS group_rows;

  RETURN jsonb_build_object(
    'product', v_product,
    'site',    v_site,
    'groups',  v_groups,
    -- The product's plan from its start, once for every group: the plan is
    -- the product's, and each group's cancellations are laid over it by date.
    'planned_sessions', public.planned_sessions_document(p_product_id, v_horizon),
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above. The product's, like the plan.
    'holiday_breaks',   public.holiday_breaks_document(p_product_id, v_start_date, v_horizon)
  );
END;
$$;

-- >>> get_gedu_group_feed
CREATE OR REPLACE FUNCTION public.get_gedu_group_feed(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
  v_product    jsonb;
  v_group      jsonb;
  v_site       jsonb;
  v_roster     jsonb;
  v_placements jsonb;
  v_sessions   jsonb;
  v_gedus      jsonb;
  v_substitutions     jsonb;
  v_cancellations     jsonb;
  v_trainees          jsonb;
  v_temporary_seat    jsonb;
  v_viewer     uuid    := (SELECT auth.uid());
  v_is_admin   boolean;
  v_start_date date;
  v_horizon    date;
BEGIN
  -- Guard-first, in the shape set_group_notes established and the authorization
  -- spine reads: the role half admits an admin or a gedu and refuses everyone
  -- else on the first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. An admin passes it outright — the admin group details
  -- page renders this same document for any group of any product, which is what
  -- makes it the same surface as the gedu workspace rather than a second one.
  --
  -- For a GEDU this is unchanged: v1 shows them only their OWN group's feed.
  -- Peer-group feeds are not a schema restriction — relaxing this to "any group
  -- on a product the caller is assigned to" is a change to this predicate alone,
  -- and nothing downstream assumes the caller teaches the group they are
  -- reading, which is exactly what the admin path above now relies on.
  v_is_admin := public.is_admin();

  IF NOT v_is_admin
     AND NOT public.gedu_teaches_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT g.product_id, p.start_date INTO v_product_id, v_start_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The plan's span, which the holiday breaks share.
  v_horizon := public.session_plan_horizon(v_product_id, p_group_id);

  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    'billing_mode', p.billing_mode,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    -- Gedu-only, and stored somewhere only this function and an admin can
    -- reach. This document is never served to a parent or a gamer.
    'material_url', psd.material_url,
    -- Staff-facing only, and the one thing a client needs before it can
    -- decide that the final session owes creations: the condition is derived on
    -- the client from this flag, the schedule and the roster's creations, so no
    -- document carries an "owed" field of its own.
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ) ORDER BY pt.locale)
        FROM public.product_translations pt WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  LEFT JOIN public.product_staff_details psd ON psd.product_id = p.id
  WHERE p.id = v_product_id;

  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'fallback_ordinal', public.fallback_ordinal(g),
    'public_note', g.public_note,
    'gedu_note',   g.gedu_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = p_group_id;

  -- The venue, on in-person and hybrid products. An online municipality club carries a
  -- location_id too (a municipality, by CHECK), so "has a location" is the
  -- wrong test and would put a site-notes panel on a club that has no building.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes,
    'gedu_note',   ssd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd       ON sd.location_id  = l.id
  LEFT JOIN public.site_staff_details ssd ON ssd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- The roster: the members of the group now (group_members_now). Who was
  -- on a past session's register is the `placements` list below, not this.
  -- `seat_started_at` travels with each row so the client can tell someone
  -- who joined last week from one who has been here all term.
  --
  -- The identity key is `participant_id`. Every row on this roster is whoever
  -- holds the seat, and that can be an adult — the
  -- birth year and month / gender / game-account columns below simply come back NULL
  -- for one, which is the deliberate empty the row renders rather than a gap.
  --
  -- Both platforms travel, and neither implies the other: a child may
  -- have given one handle, both, or none. Which one a surface draws is decided
  -- by the product's topic, which this document does not carry — the page takes
  -- it from get_gedu_assigned_product.
  --
  -- `seat_started_at` and `placed_at` answer two different questions and
  -- both travel: the first is when the member's seat on the PRODUCT began,
  -- the second when it entered THIS GROUP, and a member moved between two
  -- groups of one product has a fresh second and an unchanged first.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_roster
    FROM (
      SELECT jsonb_build_object(
        'participant_id',     m.participant_id,
        'first_name',         gmp.first_name,
        'seat_started_at',    m.seat_started_at,
        'birth_year',         gprof.birth_year,
        'birth_month',        gprof.birth_month,
        'gender',             gprof.gender,
        'minecraft_username', mca.minecraft_username,
        'minecraft_uuid',     mca.minecraft_uuid,
        'roblox_username',    rba.roblox_username,
        'roblox_user_id',     rba.roblox_user_id,
        -- Every gamer account is created by a parent who signed up with an
        -- email, so on a CHILD row this is non-null in practice. An ADULT row
        -- has no parent link at all, so it is NULL there and the wire contract
        -- allows it — the address for that row is the one below.
        'parent_email', (
          SELECT pp.email
            FROM public.parent_gamer pgm
            JOIN public.profiles pp ON pp.id = pgm.parent_id
           WHERE pgm.gamer_id = m.participant_id
           ORDER BY pgm.created_at ASC NULLS LAST, pgm.id ASC
           LIMIT 1
        ),
        -- The adult's own address, and NULL on every child row. Deliberately
        -- not "the participant's email whoever they are": a gamer's profile
        -- email is the synthetic @gamer.sogverse.internal handle, which is not
        -- a mailbox and must never reach a copy-email affordance. The role
        -- check is what makes "adult seat" mean the ROLE, not id
        -- equality alone: a hand-written row with a gamer's id transposed into
        -- customer_id satisfies the equality but is not a customer, and yields
        -- NULL here rather than leaking the synthetic handle.
        'participant_email',
          CASE WHEN m.participant_id = m.customer_id
                AND gmp.role = 'customer' THEN gmp.email END,
        -- The staff-only flair, in parity with
        -- get_gedu_assigned_product's roster — the two shapes are kept
        -- identical on purpose, and this is the copy the page renders.
        -- placed_at is when the member's open placement in this group began.
        'placed_at',                  m.placed_at,
        'note',                       gn.note,
        'note_updated_by_first_name', ned.first_name,
        -- The one field on this roster that is NOT staff-only: the
        -- member's own family reads the same list on their product page. It
        -- rides here because the roster is where the per-gamer dialog is opened
        -- from, and because the client derives the final session's fourth
        -- completeness condition by tallying it against this same roster.
        -- Always an array, never null.
        'creations',                  COALESCE(gc.creations, '[]'::jsonb)
      ) AS entry
        FROM public.group_members_now(p_group_id) m
        JOIN public.profiles gmp                ON gmp.id        = m.participant_id
        LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
        LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
        LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
        -- Keyed on exactly (group_id, participant_id), so this cannot fan the
        -- row out; profiles.id behind it is a primary key.
        LEFT JOIN public.gamer_group_notes gn
               ON gn.group_id       = p_group_id
              AND gn.participant_id = m.participant_id
        LEFT JOIN public.profiles ned           ON ned.id        = gn.updated_by
        -- Same key, same guarantee.
        LEFT JOIN public.gamer_group_creations gc
               ON gc.group_id       = p_group_id
              AND gc.participant_id = m.participant_id
    ) AS roster_rows;

  -- Every placement period the group has had, ended ones included: the input
  -- the client places each session's register from, by the overlap rule
  -- group_placements_during states — placed before the session ended and not
  -- moved out or gone before it started — so a member who has since left or
  -- moved is still on the sessions they were placed for, and one placed after
  -- a session is not on it. First name only, in the shape of `gedus`.
  SELECT public.group_placements_document(p_group_id) INTO v_placements;

  -- Every stored row for the group, newest first — including rows the schedule
  -- no longer projects. An orphan is history, not a mistake.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',               s.id,
        'session_date',     s.session_date,
        'starts_at',        s.starts_at,
        'ends_at',          s.ends_at,
        'report',           s.report,
        'gedu_note',        s.gedu_note,
        'created_at',       s.created_at,
        'updated_at',       s.updated_at,
        'created_by',       s.created_by,
        'updated_by',       s.updated_by,
        -- When this session's report was mailed to the group's families, and
        -- NULL until it has been. The card renders the sent line from
        -- it and decides whether to offer the button, so it has to travel with
        -- the session rather than be read separately.
        --
        -- Its partner column `report_emailed_by` deliberately stays OFF the
        -- wire: it is an audit trail for staff, nothing renders it, and the
        -- card's author chip is `updated_by_first_name` above.
        'report_emailed_at', s.report_emailed_at,
        -- The last editor's first name, for the author chip on the card.
        --
        -- LEFT-JOIN-shaped on purpose: NULL when nothing has stamped the row
        -- yet, and NULL again if the profile has gone. The FK is ON DELETE SET
        -- NULL, so the second case cannot arise from a deleted profile — it is
        -- written this way so the shape survives any future relaxation rather
        -- than because it is reachable today.
        --
        -- This is the LAST TOUCHER of the whole session, not the report's
        -- author: an attendance correction or a staff-note edit moves it.
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        -- The session's photos. `created_by` is deliberately NOT on the
        -- wire — it is safeguarding audit, it gates nothing and nothing renders
        -- it, exactly like report_emailed_by above. Ordered by (created_at, id):
        -- the stamp is clock_timestamp() taken under the session row's lock and
        -- the id breaks a sub-tick tie, so every surface draws the same order.
        -- The URL is derived from the id by one helper rather than stored.
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        -- Sparse map keyed by participant id. A roster member absent from this
        -- object is UNMARKED, which is a different claim from 'absent'.
        'attendance', COALESCE((
          SELECT jsonb_object_agg(a.participant_id, a.status)
            FROM public.session_attendance a
           WHERE a.session_id = s.id
        ), '{}'::jsonb)
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = p_group_id
         -- A row on a holiday does not travel: that date carries its break
         -- and nothing else, and the row is back as it was when the break goes.
         AND NOT public.group_session_date_is_holiday(s.group_id, s.session_date)
    ) AS session_rows;

  -- The group's STAFF: every assignment period it has had, ended ones
  -- included, each with its role and its bounds. The client's staffing
  -- derivation needs two inputs — who was assigned at the session and in what
  -- role, and the non-withdrawn requests for the date — and this is the first
  -- of them; it places each session in the period containing its start, so a
  -- past session keeps the gedu who held the group then. First name only,
  -- exactly as every other staff list on this surface: a workspace names
  -- colleagues, it does not carry their records.
  SELECT COALESCE(
           jsonb_agg(entry ORDER BY first_name, started_at, period_id),
           '[]'::jsonb
         )
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name,
        'role',       ga.role,
        'started_at', ga.started_at,
        'ended_at',   ga.ended_at
      ) AS entry,
      pr.first_name,
      ga.started_at,
      ga.id AS period_id
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = p_group_id
    ) AS gedu_rows;

  -- Every NON-WITHDRAWN substitution request on the group, unbounded — exactly as this
  -- document already returns every stored session row. A withdrawn request is
  -- history that changes nothing about who is expected, so it is the one status
  -- that does not travel. The client merges these onto its entries by date; a
  -- projected date with no session row carries its requests like any other.
  --
  -- `reason` and `reason_note` ride only for an ADMIN. This document is served
  -- to an admin too (the admin group details page renders the gedu workspace's
  -- body), so the flag is the CALLER's role rather than a property of the RPC —
  -- which is what keeps a `sick` category, which is health data about a
  -- contractor, off a colleague's screen while the one document stays one
  -- document.
  SELECT COALESCE(
           jsonb_agg(
             public.substitution_request_document(r, v_is_admin, v_viewer, true)
             ORDER BY r.session_date DESC, r.created_at, r.id
           ),
           '[]'::jsonb
         )
    INTO v_substitutions
    FROM public.session_substitution_requests r
   WHERE r.group_id = p_group_id
     AND r.status <> 'withdrawn'::public.substitution_request_status;

  -- Cancellation: the group's cancelled sessions in effect, newest first —
  -- including one over a kept record the schedule no longer projects, which
  -- the feed draws as cancelled in the record's place rather than as the
  -- record. The reason, who cancelled and when ride for an ADMIN caller
  -- only, keyed to the caller exactly as a substitution reason is: a gedu
  -- learns that the session is off and nothing about why. One on a holiday is
  -- not listed: that date carries its break alone.
  SELECT COALESCE(
           jsonb_agg(
             public.session_cancellation_document(sc, v_is_admin)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = p_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date);

  -- The group's trainees in the order they were placed, drawn as
  -- Trainee-marked chips after the gedus. A trainee is not staff, so they
  -- are not in `gedus` above and never in the staffing derivation.
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('id', pr.id, 'first_name', pr.first_name)
             ORDER BY t.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_trainees
    FROM public.gedu_group_trainees t
    JOIN public.profiles pr ON pr.id = t.gedu_id
   WHERE t.group_id = p_group_id;

  -- The reader's TEMPORARY SEAT on the group, or NULL where they hold it
  -- outright: an admin, or a gedu with a current period on it, may write and
  -- mail every session. Anyone else reached this document through
  -- gedu_substitutes_group, and the page offers them only what the database
  -- admits:
  --
  -- * `writes_every_session` — whether a live substitution writes every
  --   session of the group (gedu_writes_group_session).
  -- * `session_dates` — the dates they may mail, and the only ones they may
  --   write unless a substitution writes every session: the dates they
  --   substitute (gedu_holds_unexpired_substitution, the card's own test) and
  --   the dates they still hold through an ended assignment
  --   (gedu_unexpired_ended_assignment_dates).
  -- * `voice_dates` — the dates whose room admits them, which are the
  --   substitution dates alone. is_voice_group_member and the voice token
  --   route admit a current period on the product, a live substitution on its
  --   date and a trainee seat; an ended assignment is none of them, so its
  --   windowed dates are writes and mail, never a room.
  -- * `teaches_product` — whether they hold a current period on any group of
  --   the product, which admits them to every room of it, this one included,
  --   whatever their seat on this group.
  --
  -- The window is the database's; the page never derives one.
  IF NOT v_is_admin
     AND NOT EXISTS (
           SELECT 1
             FROM public.gedu_group_assignments ga
            WHERE ga.group_id = p_group_id
              AND ga.gedu_id  = v_viewer
              AND ga.ended_at IS NULL
         ) THEN
    WITH substituted AS (
      SELECT DISTINCT r.session_date
        FROM public.session_substitution_requests r
       WHERE r.group_id      = p_group_id
         AND r.substitute_id = v_viewer
         AND r.status        = 'substituted'::public.substitution_request_status
         AND public.gedu_holds_unexpired_substitution(v_viewer, p_group_id, r.session_date)
    ),
    held AS (
      SELECT s.session_date FROM substituted s
      UNION
      SELECT e.session_date
        FROM public.gedu_unexpired_ended_assignment_dates(v_viewer, p_group_id) e
    )
    SELECT jsonb_build_object(
             'writes_every_session',
             public.gedu_holds_live_substitution_on_group(p_group_id),
             'session_dates',
             COALESCE(
               (SELECT jsonb_agg(h.session_date ORDER BY h.session_date) FROM held h),
               '[]'::jsonb
             ),
             'voice_dates',
             COALESCE(
               (SELECT jsonb_agg(s.session_date ORDER BY s.session_date) FROM substituted s),
               '[]'::jsonb
             ),
             'teaches_product',
             EXISTS (
               SELECT 1
                 FROM public.gedu_group_assignments ga
                WHERE ga.product_id = v_product_id
                  AND ga.gedu_id    = v_viewer
                  AND ga.ended_at IS NULL
             )
           )
      INTO v_temporary_seat;
  END IF;

  RETURN jsonb_build_object(
    'product',  v_product,
    'group',    v_group,
    'site',     v_site,
    'roster',   v_roster,
    'placements', v_placements,
    'sessions', v_sessions,
    'gedus',    v_gedus,
    'substitutions',   v_substitutions,
    'cancellations', v_cancellations,
    'trainees',      v_trainees,
    -- The plan from the product's start to this group's horizon: the end
    -- date of a dated product, the eighth unfinished session the group has
    -- not cancelled on an open-ended one. Plain plan rows; the cancellations
    -- above are laid over them by date.
    'planned_sessions', public.planned_sessions_document(v_product_id, v_horizon),
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above.
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon),
    -- The run's last session the group has not cancelled, NULL on an
    -- open-ended product: the session that owes creations.
    'final_session_date', public.group_final_session_date(p_group_id),
    -- NULL, or what the reader's temporary seat reaches; see above.
    'viewer_temporary_seat', v_temporary_seat
  );
END;
$$;

-- >>> get_trainee_group_feed
CREATE OR REPLACE FUNCTION public.get_trainee_group_feed(p_group_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id    uuid;
  v_timezone      text;
  v_today         date;
  v_product       jsonb;
  v_group         jsonb;
  v_site          jsonb;
  v_roster        jsonb;
  v_sessions      jsonb;
  v_gedus         jsonb;
  v_cancellations jsonb;
  v_trainees      jsonb;
  v_start_date    date;
  v_horizon       date;
BEGIN
  -- Guard-first, in the shape get_gedu_group_feed uses: an admin or a gedu
  -- past the first statement, everyone else refused on it.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The ownership half. A gedu reads this only for a group they hold a
  -- trainee seat on — an assigned gedu reads the full document instead. An
  -- admin passes outright, so the trainee's view can be previewed.
  IF NOT public.is_admin()
     AND NOT public.gedu_trains_group(p_group_id) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT g.product_id, p.timezone, p.start_date
    INTO v_product_id, v_timezone, v_start_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   WHERE g.id = p_group_id;

  -- The plan's span, which the holiday breaks share.
  v_horizon := public.session_plan_horizon(v_product_id, p_group_id);

  -- Ages are counted on the product's own calendar day.
  v_today := (now() AT TIME ZONE v_timezone)::date;

  -- The shell, the material link included: a trainee prepares from the same
  -- material the session is run from.
  SELECT jsonb_build_object(
    'id',                       p.id,
    'product_type',             p.product_type,
    'billing_mode',             p.billing_mode,
    'timezone',                 p.timezone,
    'start_date',               p.start_date,
    'end_date',                 p.end_date,
    'delivery_mode',            p.delivery_mode,
    'voice_room_mode',          p.voice_room_mode,
    'external_voice_url',       p.external_voice_url,
    'material_url',             psd.material_url,
    'requires_gamer_creations', p.requires_gamer_creations,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ) ORDER BY pt.locale)
        FROM public.product_translations pt WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  LEFT JOIN public.product_staff_details psd ON psd.product_id = p.id
  WHERE p.id = v_product_id;

  -- The public note only. The staff note does not travel at all.
  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'fallback_ordinal', public.fallback_ordinal(g),
    'public_note', g.public_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = p_group_id;

  -- The venue on in-person and hybrid products, without its staff note.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd ON sd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- The roster of the group now (group_members_now), keyed by participant_id
  -- like the gedu document's. An age rather than a birth year and month, no
  -- contact address of any kind, and whether a staff note exists rather than
  -- what it says. `creations` is always empty: a gamer sees only their own.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_roster
    FROM (
      SELECT jsonb_build_object(
        'participant_id',     m.participant_id,
        'first_name',         gmp.first_name,
        'seat_started_at',    m.seat_started_at,
        'placed_at',          m.placed_at,
        'age', CASE WHEN gprof.birth_year IS NOT NULL THEN
                 EXTRACT(YEAR FROM age(v_today::timestamp,
                                       make_date(gprof.birth_year, gprof.birth_month, 1)::timestamp))::integer
               END,
        'gender',             gprof.gender,
        'minecraft_username', mca.minecraft_username,
        'minecraft_uuid',     mca.minecraft_uuid,
        'roblox_username',    rba.roblox_username,
        'roblox_user_id',     rba.roblox_user_id,
        -- A note row exists only while it holds text (the table's CHECK).
        'has_note',           (gn.participant_id IS NOT NULL),
        'creations',          '[]'::jsonb
      ) AS entry
        FROM public.group_members_now(p_group_id) m
        JOIN public.profiles gmp                ON gmp.id        = m.participant_id
        LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = m.participant_id
        LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = m.participant_id
        LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = m.participant_id
        LEFT JOIN public.gamer_group_notes gn
               ON gn.group_id       = p_group_id
              AND gn.participant_id = m.participant_id
    ) AS roster_rows;

  -- Every stored session the group's families are shown, newest first: the
  -- family-facing report, its photos, when it was mailed and who last touched
  -- the row. No staff note, and an empty register — a gamer sees only their
  -- own mark. A record kept under a cancellation does not travel, as on the
  -- family document; the cancellation below does.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',                s.id,
        'session_date',      s.session_date,
        'starts_at',         s.starts_at,
        'ends_at',           s.ends_at,
        'report',            s.report,
        'report_emailed_at', s.report_emailed_at,
        'updated_by',        s.updated_by,
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        'attendance', '{}'::jsonb
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = p_group_id
         AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
    ) AS session_rows;

  -- Every assignment period the group has had, ended ones included, as the
  -- gedu document names them.
  SELECT COALESCE(
           jsonb_agg(entry ORDER BY first_name, started_at, period_id),
           '[]'::jsonb
         )
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name,
        'role',       ga.role,
        'started_at', ga.started_at,
        'ended_at',   ga.ended_at
      ) AS entry,
      pr.first_name,
      ga.started_at,
      ga.id AS period_id
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = p_group_id
    ) AS gedu_rows;

  -- The cancelled sessions in effect, in the staff documents' shape with the
  -- detail left null: that a session is off, never why. One on a holiday is
  -- not listed — that date carries its break alone.
  SELECT COALESCE(
           jsonb_agg(
             public.session_cancellation_document(sc, false)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = p_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date);

  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('id', pr.id, 'first_name', pr.first_name)
             ORDER BY t.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_trainees
    FROM public.gedu_group_trainees t
    JOIN public.profiles pr ON pr.id = t.gedu_id
   WHERE t.group_id = p_group_id;

  RETURN jsonb_build_object(
    'product',       v_product,
    'group',         v_group,
    'site',          v_site,
    'roster',        v_roster,
    'sessions',      v_sessions,
    'gedus',         v_gedus,
    -- A trainee is nobody's substitute and nobody's absence is theirs to know.
    'substitutions', '[]'::jsonb,
    'cancellations', v_cancellations,
    'trainees',      v_trainees,
    -- The plan and the final session, as the gedu document carries them: the
    -- schedule is no secret from anyone on the group, and nor are the holiday
    -- breaks over the same span.
    'planned_sessions', public.planned_sessions_document(v_product_id, v_horizon),
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon),
    'final_session_date', public.group_final_session_date(p_group_id)
  );
END;
$$;

-- >>> get_my_family_product_feed
CREATE OR REPLACE FUNCTION public.get_my_family_product_feed(p_enrollment_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_participant_id uuid;
  v_group_id       uuid;
  v_seat_id        uuid;
  v_product_id     uuid;
  v_participant    jsonb;
  v_product        jsonb;
  v_group          jsonb;
  v_site           jsonb;
  v_gedus          jsonb;
  v_sessions       jsonb;
  v_creations      jsonb;
  v_cancellations  jsonb;
  v_paid_through   date;
  v_start_date     date;
  v_horizon        date;
  v_access_end     timestamptz;
  v_planned        jsonb;
  v_own_dates      date[];
BEGIN
  -- No caller, no answer. This function is scoped entirely to auth.uid(); with
  -- no uid there is nobody for it to be scoped TO, so there is no correct
  -- document to return and the only safe reply is a refusal. Checked FIRST and
  -- on its own, rather than folded into the predicate below, where a NULL uid
  -- would disappear into a larger boolean expression instead of refusing.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT e.participant_id, e.product_id
    INTO v_participant_id, v_product_id
    FROM public.enrollments e
   WHERE e.id = p_enrollment_id;

  -- An enrollment that does not exist and one belonging to another family
  -- answer IDENTICALLY, on purpose. Distinguishing them would turn this
  -- function into an oracle for "is this a real enrollment id", which is a
  -- question no caller has a right to ask about a row that is not theirs.
  --
  -- The first arm is also what admits a PARENT'S OWN ENROLLMENT with no
  -- change: the participant is the caller, so it matches directly and the
  -- parent-link fallback is never reached.
  --
  -- `IS NOT DISTINCT FROM`, not `=`: the equality form is only safe here
  -- because of the guard above, and a predicate whose correctness depends on a
  -- check twenty lines away is one edit away from being wrong again. This form
  -- is false — never NULL — for every input, so the IF cannot be skipped.
  IF v_participant_id IS NULL
     OR NOT (v_participant_id IS NOT DISTINCT FROM v_uid
             OR public.is_parent_of(v_participant_id))
  THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- The page is about the group of the enrollment's latest placement, whichever
  -- of its seats that placement belongs to: a member moved between groups
  -- reads the group they are in, and a gamer who left and rejoined reads the
  -- group of their latest seat. Its end, when it has one, is where the page
  -- stops (below).
  SELECT pl.group_id, pl.seat_id, pl.ended_at
    INTO v_group_id, v_seat_id, v_access_end
    FROM public.seat_placements pl
    JOIN public.seats s ON s.id = pl.seat_id
   WHERE s.enrollment_id = p_enrollment_id
   ORDER BY pl.started_at DESC, pl.id DESC
   LIMIT 1;

  -- An enrollment never placed in a group (bought, awaiting a group) has no
  -- feed and no page: the sessions, the gedus and the group note all hang off
  -- the group. A DIFFERENT error from the refusal above, and deliberately so —
  -- the caller owns this enrollment, so there is nothing to conceal from them,
  -- and the client renders both as not-found anyway. `no_data_found` is P0002,
  -- which PostgREST maps to a 404; the refusals above are 42501, which it maps
  -- to a 403.
  IF v_group_id IS NULL THEN
    RAISE EXCEPTION 'Enrollment % has never been placed in a group', p_enrollment_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- A product selling seats by session is booked a date at a time, and its
  -- group meets families who each come to their own date. The page is about
  -- this group's sessions the enrollment was on the register of, and no
  -- others: a date of its seats counts where a placement of its seats in THIS
  -- group overlaps the group's session on that date (group_placements_during
  -- over group_session_starts_at and group_session_ends_at, the register
  -- rule). A date booked but placed in another group, or in none, is another
  -- group's session, and the reports and cancellations of a session the
  -- enrollment held no seat for, earlier or later, are other families'. An
  -- empty list, never NULL, on such a product, so a page with no date left
  -- in this group lists nothing; NULL on any other product, which leaves every
  -- list below as it was.
  IF EXISTS (
    SELECT 1 FROM public.products p
     WHERE p.id = v_product_id
       AND public.sells_seats_by_session(p.product_type)
  ) THEN
    SELECT COALESCE(array_agg(DISTINCT s.session_date ORDER BY s.session_date), '{}')
      INTO v_own_dates
      FROM public.seats s
     WHERE s.enrollment_id = p_enrollment_id
       AND EXISTS (
             SELECT 1
               FROM public.group_placements_during(
                      v_group_id,
                      public.group_session_starts_at(v_group_id, s.session_date),
                      public.group_session_ends_at(v_group_id, s.session_date)
                    ) r
               JOIN public.seats rs ON rs.id = r.seat_id
              WHERE rs.enrollment_id = p_enrollment_id
           );
  END IF;

  -- A page whose placement has ended keeps its group as far as the placement
  -- went: up to the instant it ended, and no further (owner ruling,
  -- 2026-11-03: reports up to the day they left). A seat that ends ends its
  -- placement at the same instant, so an enrollment with no live seat stops
  -- where its last placed seat ended. Not raised to a subscription's
  -- paid-through date: a seat Stripe cancels ends at its period end anyway, and
  -- an admin's removal is immediate, so its page must not go on listing
  -- sessions the child no longer attends. NULL while the placement is open,
  -- which leaves every list below as it was.

  -- Whoever holds the seat. The page is participant-scoped and reachable by
  -- URL, so it cannot get the name from a dashboard card it was not opened
  -- from. This is the caller's own child, or the caller themselves — the
  -- ownership check above is what makes that true.
  SELECT jsonb_build_object(
    'id',         pr.id,
    'first_name', pr.first_name
  )
  INTO v_participant
  FROM public.profiles pr WHERE pr.id = v_participant_id;

  -- The product shell. Names live in product_translations, not on `products`,
  -- so the translations array IS the name. `material_url` lives on
  -- product_staff_details and this query does not join it. The requirement flag
  -- is not selected either, and its absence here is the enforcement: it
  -- is staff-facing, and a family sees nothing different on a flagged product.
  SELECT jsonb_build_object(
    'id',           p.id,
    'product_type', p.product_type,
    'timezone',     p.timezone,
    'start_date',   p.start_date,
    'end_date',     p.end_date,
    'delivery_mode', p.delivery_mode,
    'voice_room_mode', p.voice_room_mode,
    'external_voice_url', p.external_voice_url,
    'translations', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'locale',      pt.locale,
               'name',        pt.name,
               'description', pt.short_description,
               'voice_join_instructions', pt.voice_join_instructions
             ) ORDER BY pt.locale)
        FROM public.product_translations pt WHERE pt.product_id = p.id
    ), '[]'::jsonb),
    'schedule_slots', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'weekday',          ss.weekday,
               'start_time',       to_char(ss.start_time, 'HH24:MI:SS'),
               'duration_minutes', ss.duration_minutes
             ) ORDER BY ss.weekday, ss.start_time)
        FROM public.schedule_slots ss WHERE ss.product_id = p.id
    ), '[]'::jsonb)
  )
  INTO v_product
  FROM public.products p
  WHERE p.id = v_product_id;

  -- The group's family-facing half. `gedu_note` is not selected, and its
  -- absence here is the enforcement — not a filter somewhere downstream. The id
  -- travels because the voice-room href and the feed's entry keys are built
  -- from it.
  SELECT jsonb_build_object(
    'id',          g.id,
    'name',        g.name,
    'fallback_ordinal', public.fallback_ordinal(g),
    'public_note', g.public_note
  )
  INTO v_group
  FROM public.product_groups g WHERE g.id = v_group_id;

  -- The venue, in-person and hybrid products — same test as the gedu feed, and for
  -- the same reason: an online municipality club carries a location_id (a
  -- municipality, by CHECK), so "has a location" would put an address on a club
  -- with no building. site_staff_details is not joined at all.
  SELECT jsonb_build_object(
    'location_id', l.id,
    'name',        l.name,
    'address',     sd.address,
    'public_note', sd.notes
  )
  INTO v_site
  FROM public.products p
  JOIN public.locations l ON l.id = p.location_id
  LEFT JOIN public.site_details sd ON sd.location_id = l.id
  WHERE p.id = v_product_id
    AND p.delivery_mode <> 'online';

  -- Who teaches this group now — current periods only — by first name.
  -- Nothing else about them: not the surname, not the email, not the
  -- verification state. A family is being told who they are with, which is a
  -- first name's worth of information.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'first_name'), '[]'::jsonb)
    INTO v_gedus
    FROM (
      SELECT jsonb_build_object(
        'id',         pr.id,
        'first_name', pr.first_name
      ) AS entry
        FROM public.gedu_group_assignments ga
        JOIN public.profiles pr ON pr.id = ga.gedu_id
       WHERE ga.group_id = v_group_id
         AND ga.ended_at IS NULL
    ) AS gedu_rows;

  -- THIS participant's creations in THIS group, and nobody else's. A
  -- flat array on the document rather than a map keyed by participant, so
  -- another child's work has nowhere to live here BY TYPE — the same move
  -- `attendance` makes below, where the gedu feed carries a map and this
  -- document carries one answer. Empty array when there is no row, so the card
  -- renders on "is this empty" and never on "is this null".
  SELECT COALESCE(
           (SELECT c.creations
              FROM public.gamer_group_creations c
             WHERE c.group_id       = v_group_id
               AND c.participant_id = v_participant_id),
           '[]'::jsonb
         )
    INTO v_creations;

  -- The group's whole stored history, newest first — including sessions that
  -- predate this participant's enrolment, and including rows the schedule no
  -- longer projects. There is deliberately no window here: what is stored is
  -- what travels — except on a product selling seats by session, whose
  -- enrollment reads only its own sessions of this group (above).
  --
  -- `report` and nothing else of the two note fields. `attendance` is ONE
  -- answer — this participant's — rather than the gedu feed's map over the
  -- roster, which is what makes another child's mark structurally unreachable
  -- rather than merely unrendered. NULL means unmarked, which is a third state
  -- and not the same claim as 'absent'.
  --
  -- The two `updated_by*` keys ride on every session, and the name travels per
  -- session rather than being resolved against `gedus` above because the sets
  -- genuinely differ: the gedu who wrote up September may not teach the group in
  -- November, and resolving against the current list would leave the oldest
  -- reports unsigned. It is the last editor of the SESSION, not the report's
  -- author — an attendance mark moves it — which is a limitation this document
  -- states rather than hides.
  --
  -- `images` has the same shape as the gedu and admin documents' —
  -- {id, width, height}, ordered by (created_at, id) — because one shared
  -- gallery component renders them all. The uploader does not travel: it is
  -- safeguarding audit, and a family surface is the last place for it.
  SELECT COALESCE(jsonb_agg(entry ORDER BY entry->>'session_date' DESC), '[]'::jsonb)
    INTO v_sessions
    FROM (
      SELECT jsonb_build_object(
        'id',           s.id,
        'session_date', s.session_date,
        'starts_at',    s.starts_at,
        'ends_at',      s.ends_at,
        'report',       s.report,
        'updated_by',   s.updated_by,
        'updated_by_first_name', (
          SELECT pr.first_name
            FROM public.profiles pr
           WHERE pr.id = s.updated_by
        ),
        'images', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id',     img.id,
                   'width',  img.width,
                   'height', img.height
                 ) ORDER BY img.created_at, img.id)
            FROM public.group_session_images img
           WHERE img.session_id = s.id
        ), '[]'::jsonb),
        'attendance', (
          SELECT a.status
            FROM public.session_attendance a
           WHERE a.session_id = s.id
             AND a.participant_id   = v_participant_id
        )
      ) AS entry
        FROM public.group_sessions s
       WHERE s.group_id = v_group_id
         -- Cancellation: a record kept under a cancellation does not travel. A
         -- family is told the session is off, and a report on it would say
         -- otherwise; a restore brings the row back here as it was.
         AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
         -- An ended placement: nothing that started after it ended.
         AND (v_access_end IS NULL OR s.starts_at < v_access_end)
         -- A dated enrollment: its own sessions of this group alone.
         AND (v_own_dates IS NULL OR s.session_date = ANY (v_own_dates))
    ) AS session_rows;

  -- Cancellation: the group's cancelled sessions in effect, newest first, as a
  -- date and NOTHING ELSE. The reason and who cancelled are admin-only; a
  -- family is told the session is off, not why. One kept over a record the
  -- schedule no longer projects travels too, and the record beside it does
  -- not (above): the family has no instants to draw it at, so the date
  -- simply stops being shown rather than showing the report. One on a holiday
  -- is not listed: that date carries its break and nothing else, and the
  -- cancellation is listed again if the break goes.
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object('session_date', sc.session_date)
             ORDER BY sc.session_date DESC
           ),
           '[]'::jsonb
         )
    INTO v_cancellations
    FROM public.session_cancellations sc
   WHERE sc.group_id = v_group_id
     AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
     AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date)
     AND (v_own_dates IS NULL OR sc.session_date = ANY (v_own_dates))
     AND (v_access_end IS NULL
          OR sc.session_date <= (v_access_end AT TIME ZONE (
               SELECT p.timezone FROM public.products p WHERE p.id = v_product_id
             ))::date);

  -- The product-local date a cancelled membership is paid through: the
  -- `canceling` subscription's current_period_end on the seat the page's
  -- placement belongs to, the instant the family's access ends, which the page
  -- also reads (as its access-until) to clamp the list. NULL on anything else,
  -- which leaves the horizon as it is.
  SELECT (fs.current_period_end AT TIME ZONE p.timezone)::date
    INTO v_paid_through
    FROM public.family_subscriptions fs
    JOIN public.products p ON p.id = v_product_id
   WHERE fs.seat_id = v_seat_id
     AND fs.status = 'canceling';

  -- An ended placement's access stops at the product-local date it ended.
  IF v_access_end IS NOT NULL THEN
    SELECT (v_access_end AT TIME ZONE p.timezone)::date
      INTO v_paid_through
      FROM public.products p WHERE p.id = v_product_id;
  END IF;

  -- The plan's span, which the holiday breaks share: the product's start to
  -- its horizon for THIS group, raised to the paid-through date.
  SELECT p.start_date INTO v_start_date
    FROM public.products p WHERE p.id = v_product_id;
  v_horizon := public.session_plan_horizon(v_product_id, v_group_id, v_paid_through);
  -- For an ended placement the paid-through date is a ceiling as well as a
  -- floor: the plan stops where the access did.
  IF v_access_end IS NOT NULL THEN
    v_horizon := LEAST(v_horizon, v_paid_through);
  END IF;

  v_planned := public.planned_sessions_document(v_product_id, v_horizon);
  -- The horizon is a date, and an ended placement ended at an instant: a
  -- session later on the day it ended is not the family's to join. The plan
  -- keeps only what started before that instant, in its own order.
  IF v_access_end IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(planned.entry ORDER BY planned.ord), '[]'::jsonb)
      INTO v_planned
      FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord)
     WHERE (planned.entry->>'starts_at')::timestamptz < v_access_end;
  END IF;
  -- A dated enrollment's plan is its own dates in this group.
  IF v_own_dates IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(planned.entry ORDER BY planned.ord), '[]'::jsonb)
      INTO v_planned
      FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord)
     WHERE (planned.entry->>'session_date')::date = ANY (v_own_dates);
  END IF;

  RETURN jsonb_build_object(
    'participant', v_participant,
    'product',     v_product,
    'group',       v_group,
    'site',        v_site,
    'gedus',       v_gedus,
    'creations',   v_creations,
    'sessions',    v_sessions,
    'cancellations', v_cancellations,
    -- The plan from the product's start to its horizon for THIS group — the
    -- eighth session that has not ended and that the group has not cancelled,
    -- on an open-ended product — raised to the paid-through date, so a cancelled membership's
    -- plan reaches the last session the family may still attend. Plain plan
    -- rows; the cancellations above are laid over them by date. An ended
    -- placement's plan stops at the instant it ended.
    'planned_sessions', v_planned,
    -- The holiday breaks over the same span, each with the sessions it
    -- withdrew from the plan above.
    'holiday_breaks',   public.holiday_breaks_document(v_product_id, v_start_date, v_horizon)
  );
END;
$$;

-- >>> get_admin_dashboard
CREATE OR REPLACE FUNCTION public.get_admin_dashboard() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_gedu_tasks jsonb;
  v_attention jsonb;
  v_schedule  jsonb;
BEGIN
  PERFORM public.assert_admin();

  -- ---------------------------------------------------------------------------
  -- 1. The Gedu tasks: every educator with something open for an admin, once.
  --
  -- Two things put a Gedu here, and a Gedu holding both is still one entry,
  -- carrying both facts: an admin reads the section by person, and a person
  -- listed twice reads as two people.
  --
  --   * `certification`  — the Gedu is not certified yet. The object carries the
  --                        standings an admin certifies against, and is NULL
  --                        once the Gedu is certified, so a standing is never
  --                        shipped for a decision that is no longer open.
  --   * `team_profile_awaiting_review` — the Gedu's team profile is marked
  --                        ready (`opted_in`) and not yet public (`approved`).
  --                        The CHECK on team_profiles makes approved imply
  --                        opted_in, so this is the one state in which making
  --                        it public is an admin's to do. Only a Gedu's: an
  --                        admin's own profile is made public by admins who
  --                        already know it is there.
  --
  -- An INNER JOIN to gedu_profiles, deliberately. A gedu with no
  -- `gedu_profiles` row is a data error, and a LEFT JOIN would read that
  -- missing row as `certified = false` — offering a broken account a Certify
  -- whose write lands on the row that is not there. Missing means excluded.
  --
  -- `contract_accepted_at` is the candidate's standing against the
  -- CURRENT contract version, or NULL. It informs the certification decision and
  -- does not gate it — an unsigned candidate is still certifiable, and the admin
  -- is the one who decides what to make of the gap.
  --
  -- Standing is judged on the BASE version: a version string is
  -- `<base>/<language>` and the languages of one version are the same agreement,
  -- so signing either makes a candidate current. min() because a candidate may
  -- hold both languages' rows — the first signature is the moment they agreed,
  -- and a scalar subquery would error rather than answer.
  --
  -- `criminal_record_check_at` is when an admin recorded seeing this
  -- candidate's criminal record extract, or NULL if none has been recorded. The
  -- flag beside it is deliberately not shipped: the stamp is non-NULL exactly
  -- when the flag is true, so a second field could only ever contradict the
  -- first. It informs the decision on the same terms as the contract stamp and
  -- gates nothing either.
  -- ---------------------------------------------------------------------------
  SELECT COALESCE(
           jsonb_agg(
             jsonb_build_object(
               'id',         pr.id,
               'first_name', pr.first_name,
               'last_name',  pr.last_name,
               'created_at', pr.created_at,
               'certification', CASE WHEN gp.certified THEN NULL ELSE
                 jsonb_build_object(
                   'contract_accepted_at', (
                     SELECT min(ca.accepted_at)
                       FROM public.gedu_contract_acceptances ca
                      WHERE ca.gedu_id = pr.id
                        AND split_part(ca.contract_version, '/', 1) = (
                              SELECT split_part(v.version, '/', 1)
                                FROM public.gedu_contract_versions v
                               ORDER BY v.created_at DESC, v.version DESC
                               LIMIT 1
                            )
                   ),
                   'criminal_record_check_at', gp.criminal_record_check_at
                 )
               END,
               'team_profile_awaiting_review', COALESCE(tp.opted_in AND NOT tp.approved, false)
             )
             ORDER BY pr.created_at, pr.id
           ),
           '[]'::jsonb
         )
    INTO v_gedu_tasks
    FROM public.profiles pr
    JOIN public.gedu_profiles gp ON gp.user_id = pr.id
    LEFT JOIN public.team_profiles tp ON tp.user_id = pr.id
   WHERE pr.role = 'gedu'
     AND (gp.certified = false
          OR (tp.opted_in AND NOT tp.approved));

  -- ---------------------------------------------------------------------------
  -- 2. The attention queue: live products with at least one thing wrong.
  --
  -- Seven kinds of wrong, and each is stated as the fact rather than as a
  -- sentence — the page words them, because the wording is translated copy.
  --
  --   * `unassigned_count`  — live seats sitting in no group
  --                           (unplaced_seats_now). A child enrolled and nobody
  --                           looking after them is the worst of these.
  --   * `groups_without_gedu` — a group with members now (group_members_now)
  --                           and no educator assigned.
  --   * `waitlist`          — people queueing while seats stand open AND those
  --                           seats have not all been offered to somebody. Only
  --                           meaningful on a capped product with the queue
  --                           switched on. NULL when there is nothing to say,
  --                           and always on a product selling seats by
  --                           session, whose seats and lines are per date.
  --   * `dated_waitlist`    — the same question asked of each date of a
  --                           product selling seats by session: one object per
  --                           bookable date with an open line, a seat free and
  --                           not every free seat offered. Empty on every other
  --                           product.
  --   * `empty_groups_without_gedu` — a group with no educator AND no member
  --                           now. An admin pre-building next term's groups
  --                           has not made a mistake, which is why this is a
  --                           SEPARATE and LOWER-ranked kind rather than part
  --                           of the one above — but it is still a loose end
  --                           somebody has to come back to, so it is named
  --                           rather than carved out of the group check.
  --   * `missing_gedu_fee`  — NULL, not zero. Zero is a volunteer session, which
  --                           is a decision somebody made; NULL is a blank field.
  --                           The assistant fee is never flagged — NULL there
  --                           means "no assistant", which is the ordinary case.
  --   * `missing_municipality_fee` — municipality clubs only; the CHECK already
  --                           forbids the column elsewhere.
  --   * `missing_invoice_customer` — municipality clubs only, on the same terms
  --                           as the fee beside it: the link is nullable because
  --                           a club is created before anybody has agreed who
  --                           pays for it, and by the time it starts both the
  --                           fee and the buyer are meant to be set. A club with
  --                           neither is one nobody can raise an invoice for, so
  --                           the omission belongs in the same queue as the fee's.
  --
  -- A product with none of them is not in the list at all.
  -- ---------------------------------------------------------------------------
  SELECT COALESCE(jsonb_agg(a.doc ORDER BY a.product_id), '[]'::jsonb)
    INTO v_attention
    FROM (
      WITH candidate AS (
        SELECT p.*
          FROM public.products p
         WHERE public.effective_status(p.id) IN ('pending', 'running')
      )
      SELECT c.id AS product_id,
             jsonb_build_object(
               'id',                  c.id,
               'product_type',        c.product_type,
               'translations',        tr.items,
               'unassigned_count',    ua.n,
               'groups_without_gedu', gw.items,
               'empty_groups_without_gedu', eg.items,
               'waitlist',
                 CASE WHEN wl.open_seats IS NOT NULL
                      THEN jsonb_build_object(
                             'waitlist_count',   wl.waitlist_count,
                             'open_seats',       wl.open_seats,
                             -- How many of those open seats already have a
                             -- family thinking about them. Emitted so
                             -- the page can say why the number of open seats
                             -- and the size of the queue do not by themselves
                             -- explain the flag.
                             'live_offer_count', wl.live_offer_count
                           )
                 END,
               'dated_waitlist',      COALESCE(dw.items, '[]'::jsonb),
               'missing_gedu_fee', (c.primary_gedu_fee_cents IS NULL),
               'missing_municipality_fee',
                 (c.product_type = 'municipality_club'
                  AND c.municipality_fee_cents IS NULL),
               'missing_invoice_customer',
                 (c.product_type = 'municipality_club'
                  AND c.invoice_customer_id IS NULL)
             ) AS doc
        FROM candidate c
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('locale', pt.locale, 'name', pt.name)
                            ORDER BY pt.locale
                          )
                     FROM public.product_translations pt
                    WHERE pt.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) tr
        CROSS JOIN LATERAL (
          SELECT count(*) AS n
            FROM public.unplaced_seats_now(c.id)
        ) ua
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('id', g.id, 'name', g.name, 'fallback_ordinal', public.fallback_ordinal(g))
                            ORDER BY g.created_at, g.id
                          )
                     FROM public.product_groups g
                    WHERE g.product_id = c.id
                      AND EXISTS (SELECT 1 FROM public.group_members_now(g.id))
                      AND NOT EXISTS (
                            SELECT 1 FROM public.gedu_group_assignments ga
                             WHERE ga.group_id = g.id
                               AND ga.ended_at IS NULL
                          )
                 ), '[]'::jsonb) AS items
        ) gw
        -- The same question asked of the OTHER half of the unstaffed groups:
        -- no educator, and nobody in it either. Deliberately a second
        -- lateral with an inverted membership test rather than a flag on the one
        -- above, because the page ranks the two differently and one wire fact per
        -- kind of wrong is what its ranking maps over. The EXISTS / NOT EXISTS
        -- pair is what makes the two arrays disjoint: no group can be in both,
        -- and a group somebody teaches now is in neither. Only a current period
        -- staffs a group: one whose gedus have all been taken off is unstaffed.
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('id', g.id, 'name', g.name, 'fallback_ordinal', public.fallback_ordinal(g))
                            ORDER BY g.created_at, g.id
                          )
                     FROM public.product_groups g
                    WHERE g.product_id = c.id
                      AND NOT EXISTS (SELECT 1 FROM public.group_members_now(g.id))
                      AND NOT EXISTS (
                            SELECT 1 FROM public.gedu_group_assignments ga
                             WHERE ga.group_id = g.id
                               AND ga.ended_at IS NULL
                          )
                 ), '[]'::jsonb) AS items
        ) eg
        -- The waitlist flag asks "is there something for an admin to do here",
        -- not "is this product in an interesting state". An open seat
        -- that has already been offered to a family is being dealt with, so it
        -- is subtracted before the comparison; a product whose every open seat
        -- carries a live offer drops out of the queue entirely. When that family
        -- declines, or the offer's deadline passes (seat_offer_deadline), the
        -- live count falls and the flag comes back on its own — which is
        -- exactly why the count is derived from the stamp rather than stored
        -- anywhere.
        LEFT JOIN LATERAL (
          SELECT psc.waitlist_count,
                 c.seat_count - psc.held_count AS open_seats,
                 lo.n                            AS live_offer_count
            FROM public.get_product_seat_counts(ARRAY[c.id]) psc
            CROSS JOIN LATERAL (
              SELECT count(*)::integer AS n
                FROM public.waitlist_entries po
               WHERE po.product_id = c.id
                 AND po.seat_offer_sent_at IS NOT NULL
                 AND public.seat_offer_deadline(po) > now()
            ) lo
           WHERE psc.product_id = c.id
             AND NOT public.sells_seats_by_session(c.product_type)
             AND c.waitlist_enabled
             AND psc.waitlist_count > 0
             AND c.seat_count IS NOT NULL
             AND psc.held_count < c.seat_count
             AND (c.seat_count - psc.held_count) > lo.n
        ) wl ON true
        -- The same flag per date, on a product selling seats by session: its cap
        -- is per date and each date keeps its own line, so a seat free on one
        -- date is nothing to the line of another. Asked of the dates a family
        -- can book (get_session_seat_counts), the only ones a line can wait for;
        -- a date every group cancelled has no seat to offer.
        LEFT JOIN LATERAL (
          SELECT jsonb_agg(
                   jsonb_build_object(
                     'session_date',     sc.session_date,
                     'starts_at',        sc.starts_at,
                     'waitlist_count',   sc.waitlist_count,
                     'open_seats',       c.seat_count - sc.held_count,
                     'live_offer_count', lo.n
                   )
                   ORDER BY sc.starts_at
                 ) AS items
            FROM public.get_session_seat_counts(c.id) sc
            CROSS JOIN LATERAL (
              SELECT count(*)::integer AS n
                FROM public.waitlist_entries po
               WHERE po.product_id = c.id
                 AND po.session_date = sc.session_date
                 AND public.waitlist_entry_is_open(po.product_id, po.session_date)
                 AND po.seat_offer_sent_at IS NOT NULL
                 AND public.seat_offer_deadline(po) > now()
            ) lo
           WHERE public.sells_seats_by_session(c.product_type)
             AND c.waitlist_enabled
             AND c.seat_count IS NOT NULL
             AND NOT sc.cancelled
             AND sc.waitlist_count > 0
             AND sc.held_count < c.seat_count
             AND (c.seat_count - sc.held_count) > lo.n
        ) dw ON true
       WHERE ua.n > 0
          OR jsonb_array_length(gw.items) > 0
          OR jsonb_array_length(eg.items) > 0
          OR wl.open_seats IS NOT NULL
          OR dw.items IS NOT NULL
          OR c.primary_gedu_fee_cents IS NULL
          OR (c.product_type = 'municipality_club'
              AND c.municipality_fee_cents IS NULL)
          OR (c.product_type = 'municipality_club'
              AND c.invoice_customer_id IS NULL)
    ) a;

  -- ---------------------------------------------------------------------------
  -- 3. The schedule set: the calendar facts the page resolves weeks from.
  --
  -- Slots carry the weekday exactly as the column stores it (0 = Monday) and the
  -- start time as a bare HH:MM wall clock in the product's own zone — the admin
  -- schedule is deliberately read in the zone it was authored in.
  --
  -- The sessions themselves are `planned_sessions`: planned_group_sessions over
  -- the product's window, [window_start, window_end), as rows of
  -- {session_date, starts_at, ends_at, cancelled_group_ids, held_count}.
  -- `held_count` is what the session's chip counts against the product's cap:
  -- on a product selling seats by session, whose cap is per date, the seats
  -- held on that date (count_held_seats over its day); on every other product
  -- its held seats, the same number on each session. Cancellation is per
  -- (group, date) and the schedule is per product, so each product also carries
  -- `group_ids`, every group the product has (not only groups some other fact
  -- mentions), and the page decides each date from the two: a date every group
  -- cancelled is a cancelled date; a date some cancelled still runs for the rest.
  -- Beside them ride the product's `holiday_breaks` over the same window, each
  -- with the sessions it withdrew; a planned date is never a holiday, so no
  -- cancellation above is on one.
  -- ---------------------------------------------------------------------------
  SELECT COALESCE(jsonb_agg(s.doc ORDER BY s.product_id), '[]'::jsonb)
    INTO v_schedule
    FROM (
      WITH candidate AS (
        SELECT p.*, w.window_start, w.window_end
          FROM public.products p
          CROSS JOIN LATERAL (
            SELECT (now() AT TIME ZONE p.timezone)::date - 30 AS window_start,
                   ((now() AT TIME ZONE p.timezone)::date
                     + INTERVAL '4 months')::date             AS window_end
          ) w
         WHERE (
                 public.effective_status(p.id) IN ('pending', 'running')
              OR (p.end_date IS NOT NULL
                  AND p.end_date >= w.window_start
                  AND p.end_date <  w.window_end)
               )
      )
      SELECT c.id AS product_id,
             jsonb_build_object(
               'id',             c.id,
               'product_type',   c.product_type,
               'translations',   tr.items,
               'timezone',       c.timezone,
               'start_date',     c.start_date,
               'end_date',       c.end_date,
               'seat_count',     c.seat_count,
               'active_count',   psc.held_count,
               'waitlist_count', psc.waitlist_count,
               'schedule_slots', sl.items,
               'group_ids',      gr.items,
               'planned_sessions', pl.items,
               'holiday_breaks', public.holiday_breaks_document(
                                   c.id, c.window_start, c.window_end - 1
                                 )
             ) AS doc
        FROM candidate c
        CROSS JOIN LATERAL public.get_product_seat_counts(ARRAY[c.id]) psc
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object('locale', pt.locale, 'name', pt.name)
                            ORDER BY pt.locale
                          )
                     FROM public.product_translations pt
                    WHERE pt.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) tr
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object(
                              'weekday',          ss.weekday,
                              'start_time',       to_char(ss.start_time, 'HH24:MI'),
                              'duration_minutes', ss.duration_minutes
                            )
                            ORDER BY ss.weekday, ss.start_time
                          )
                     FROM public.schedule_slots ss
                    WHERE ss.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) sl
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(g.id ORDER BY g.id)
                     FROM public.product_groups g
                    WHERE g.product_id = c.id
                 ), '[]'::jsonb) AS items
        ) gr
        -- The window's end is exclusive and the plan's span is inclusive.
        CROSS JOIN LATERAL (
          SELECT COALESCE((
                   SELECT jsonb_agg(
                            jsonb_build_object(
                              'session_date',        planned.session_date,
                              'starts_at',           planned.starts_at,
                              'ends_at',             planned.ends_at,
                              'cancelled_group_ids', to_jsonb(planned.cancelled_group_ids),
                              -- A dated seat is one date, so the cap is per
                              -- date and a session counts the seats held on
                              -- its day; every other product's seats are all
                              -- of its sessions'.
                              'held_count',
                                CASE WHEN public.sells_seats_by_session(c.product_type)
                                     THEN (SELECT public.count_held_seats(c.id, d.starts_at, d.ends_at)
                                             FROM public.dated_seat_period(c.id, planned.session_date) d)
                                     ELSE psc.held_count
                                END
                            )
                            ORDER BY planned.session_date, planned.starts_at
                          )
                     FROM public.planned_group_sessions(
                            c.id, c.window_start, c.window_end - 1
                          ) AS planned
                 ), '[]'::jsonb) AS items
        ) pl
    ) s;

  RETURN jsonb_build_object(
    'gedu_tasks',         v_gedu_tasks,
    'attention_products', v_attention,
    'schedule_products',  v_schedule
  );
END;
$$;

-- >>> gedu_assignment_summaries
CREATE OR REPLACE FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN

  RETURN COALESCE((
    -- The gedu's SEATS on groups. Everything below the union is written
    -- against a (product, group) pair and a possible substitution DATE, and
    -- does not care which arm produced them.
    --
    --   * `assignment` — one row per CURRENT gedu_group_assignments period,
    --     with `substitution_date` null.
    --   * `substitution`      — one row per UNEXPIRED substitution date.
    --     gedu_holds_unexpired_substitution carries the whole of that: keyed to
    --     the gedu asked about, the holder still certified, and the window's END not yet
    --     passed. Deliberately not gedu_substitutes_session, which would also
    --     require the session to be within 48 hours — this arm feeds the substitution
    --     card a sub reads on My SOG, which exists from approval, where the
    --     workspace it links to opens at T-48h.
    --   * `ended_assignment` — one row per group the gedu was taken off and
    --     still holds through an ended assignment in its window
    --     (gedu_unexpired_ended_assignment_dates is empty for a gedu current
    --     on the group, so a role change or a re-add draws no second card).
    --
    -- `gedu_id` is carried through rather than dropped so the closing
    -- `WHERE a.gedu_id = p_gedu_id` still reads as the statement it always was.
    WITH seat AS (
      SELECT a0.product_id,
             a0.group_id,
             a0.gedu_id,
             'assignment'::text AS kind,
             NULL::date         AS substitution_date
        FROM public.gedu_group_assignments a0
       WHERE a0.gedu_id = p_gedu_id
         AND a0.ended_at IS NULL
      UNION ALL
      SELECT g0.product_id,
             r0.group_id,
             r0.substitute_id AS gedu_id,
             'substitution'::text  AS kind,
             r0.session_date AS substitution_date
        FROM public.session_substitution_requests r0
        JOIN public.product_groups g0 ON g0.id = r0.group_id
       WHERE r0.substitute_id = p_gedu_id
         AND r0.status     = 'substituted'::public.substitution_request_status
         AND public.gedu_holds_unexpired_substitution(p_gedu_id, r0.group_id, r0.session_date)
      UNION ALL
      --   * `trainee` — one row per gedu_group_trainees seat. It owes nothing
      --     (see the attention count below).
      SELECT t0.product_id,
             t0.group_id,
             t0.gedu_id,
             'trainee'::text AS kind,
             NULL::date      AS substitution_date
        FROM public.gedu_group_trainees t0
       WHERE t0.gedu_id = p_gedu_id
      UNION ALL
      SELECT e0.product_id,
             e0.group_id,
             p_gedu_id AS gedu_id,
             'ended_assignment'::text AS kind,
             NULL::date               AS substitution_date
        FROM (
          SELECT DISTINCT ea.product_id, ea.group_id
            FROM public.gedu_group_assignments ea
           WHERE ea.gedu_id = p_gedu_id
             AND ea.ended_at IS NOT NULL
        ) e0
       WHERE EXISTS (
               SELECT 1
                 FROM public.gedu_unexpired_ended_assignment_dates(p_gedu_id, e0.group_id)
             )
    )
    SELECT jsonb_agg(
             jsonb_build_object(
               'product_id',              a.product_id,
               'group_id',                a.group_id,
               'group_name',              g.name,
               'group_fallback_ordinal',  public.fallback_ordinal(g),
               -- Which kind of seat this row is, and on which date when it is a
               -- substitution. The dashboard rollup keys on (product, group) and a
               -- substitution card's identity is (group, date) — one card per substituted
               -- date, standing from approval until the substitution expires.
               'kind',                    a.kind,
               'substitution_date',            a.substitution_date,
               -- The count is the register of the session the card's Join
               -- names (see headcount below), and one of those can be an adult
               -- — which is why it is named for the participant rather than
               -- for a gamer.
               'group_participant_count', headcount.register_size,
               'site_name',               site.name,
               'attention_count',         COALESCE(owed.owed_count, 0)
             )
             ORDER BY g.created_at, g.id, a.kind, a.substitution_date
           )
      FROM seat a
      JOIN public.product_groups g ON g.id = a.group_id
      JOIN public.products p       ON p.id = a.product_id

      -- The venue, in-person and hybrid products only (see get_gedu_group_feed).
      LEFT JOIN LATERAL (
        SELECT l.name
          FROM public.locations l
         WHERE l.id = p.location_id AND p.delivery_mode <> 'online'
      ) AS site ON true

      -- The headcount: the register of the session the row's card names — a
      -- standing seat's group's next session (group_next_session_date), the
      -- date a substitution is for, and the latest session an ended
      -- assignment still holds. One rule for every product: on a club it is
      -- the group now unless somebody joins or leaves before that session, and
      -- on a product selling seats by session the seats booked for its date.
      -- 0 when there is no such session.
      CROSS JOIN LATERAL (
        SELECT public.group_session_register_size(
                 g.id,
                 CASE a.kind
                   WHEN 'substitution' THEN a.substitution_date
                   WHEN 'ended_assignment' THEN (
                     SELECT max(d.session_date)
                       FROM public.gedu_unexpired_ended_assignment_dates(p_gedu_id, g.id) d
                   )
                   ELSE public.group_next_session_date(g.id)
                 END
               ) AS register_size
      ) AS headcount

      -- The run's FINAL session this group has not cancelled, which is the
      -- only session the creations condition below can attach to. NULL for an
      -- open-ended product, and NULL for a run whose plan holds nothing at
      -- all; either way the equality below never holds and nothing ever owes.
      CROSS JOIN LATERAL (
        SELECT public.group_final_session_date(g.id) AS session_date
      ) AS final_occurrence

      LEFT JOIN LATERAL (
        SELECT COUNT(*)::integer AS owed_count
          FROM (
            -- Occurrences the plan holds, floored at max(product start,
            -- epoch) and bounded above by "has actually finished".
            --
            -- The epoch floors THIS COUNT and nothing else. A pre-epoch session
            -- is fully recordable — a gedu may take its attendance and write it
            -- up — it simply never becomes work the platform asks for. That is
            -- why the write validator has no epoch floor of its own.
            SELECT planned.session_date
              FROM public.planned_session_dates(
                     p.id,
                     GREATEST(p.start_date, p_epoch_date),
                     (now() AT TIME ZONE p.timezone)::date
                   ) AS planned
             WHERE planned.ends_at <= now()
            UNION
            -- Rows the schedule no longer projects still count: a session
            -- orphaned by a weekday move is history, and history that is
            -- missing marks is still owed.
            SELECT gs.session_date
              FROM public.group_sessions gs
             WHERE gs.group_id = g.id
               AND gs.ends_at <= now()
               AND gs.session_date >= COALESCE(p_epoch_date, DATE '0001-01-01')
               AND gs.session_date >= p.start_date
          ) AS occurrence

          -- The occurrence's register — who the session was FOR: everybody
          -- placed in the group at some point during it
          -- (group_placements_during over group_session_starts_at and
          -- group_session_ends_at, the stored row's instants where the
          -- occurrence has a row and the plan's otherwise), whether or not
          -- they are in the group now. One set per occurrence, and the same
          -- set whichever arm of the union above produced it: the union is
          -- deliberately keyed on the date alone, and the instants are
          -- resolved here. It also answers the empty-group exemption below.
          CROSS JOIN LATERAL (
            SELECT COALESCE(array_agg(DISTINCT r.participant_id), '{}'::uuid[]) AS participant_ids
              FROM public.group_placements_during(
                     g.id,
                     public.group_session_starts_at(g.id, occurrence.session_date),
                     public.group_session_ends_at(g.id, occurrence.session_date)
                   ) r
          ) AS register

          CROSS JOIN LATERAL (
            SELECT cardinality(register.participant_ids) AS expected_size
          ) AS expected

         -- A session nobody in the group was expected at owes nothing: there
         -- was no register to take and no family to write to. Measured on the
         -- members on THIS occurrence's register rather than the group now,
         -- so a group whose first members were placed after its first weeks
         -- had run does not owe a report and a mail for the weeks before them.
         -- An empty group falls out of the same test.
         WHERE expected.expected_size > 0
           -- A TRAINEE seat owes nothing: the register, the report, the mail
           -- and the creations are the staff's work, not the trainee's, so its
           -- count is 0 without being computed.
           AND a.kind <> 'trainee'
           -- A SUBSTITUTION row owes ONE date: the one it substitutes for. The four conditions
           -- below are untouched and simply see a set of one occurrence, which
           -- is what "the same code path, restricted to that date" means — no
           -- second computation, and in particular the creations condition (4)
           -- fires for a substitution only when the substitution date really is the run's
           -- final occurrence. An ASSIGNMENT row sees every occurrence, as
           -- before.
           AND (a.substitution_date IS NULL OR occurrence.session_date = a.substitution_date)
           -- A gedu owes only the sessions they were EXPECTED at
           -- (gedu_is_expected_at_session), whichever kind of seat this row
           -- is: one inside a period of theirs on the group, or the one they
           -- substitute — and never a date they filed a non-withdrawn request
           -- on, whether it is still open, already substituted, or a sub-of-sub
           -- chain's second link: they have said they cannot be there. So a
           -- gedu added mid-run owes nothing from before they were, and one
           -- taken off owes nothing from after. This has a TWIN IN TYPESCRIPT
           -- (see the comment below on the four conditions) and the twin
           -- learns the same rule.
           AND public.gedu_is_expected_at_session(p_gedu_id, g.id, occurrence.session_date)
           -- An ENDED row owes only the sessions still open to the gedu: one
           -- whose window has closed is out of their reach, and a count they
           -- cannot clear is no use to them.
           AND (a.kind <> 'ended_assignment'
                OR public.gedu_holds_unexpired_ended_assignment(p_gedu_id, g.id, occurrence.session_date))
           -- Cancellation: a cancelled session owes nothing — nothing ran, so
           -- there is no register, report or mail to ask for, and a record
           -- kept under the cancellation is frozen rather than owed — and
           -- stays so when the stored-row arm reaches it on a date the
           -- schedule no longer projects, because a cancellation over a
           -- record stays in effect. This has the same TypeScript twin as the
           -- rule above, and it learns it too.
           AND NOT public.group_session_is_cancelled(g.id, occurrence.session_date)
           -- "Needs attention" is FOUR questions joined by OR, and any one
           -- alone keeps the session on the list.
           --
           -- This derivation has a TWIN IN TYPESCRIPT — the gedu feed's
           -- entry-state module, which decides the same thing for the card
           -- from the feed document — and the two must agree, or the dashboard
           -- badge counts a session the card calls finished. Changing either
           -- half means changing both, in the same commit. That includes the
           -- CREATIONS condition (4) below — which is scoped by the same
           -- register (1) is, and by the present mark on it — and which
           -- members a session is FOR at all: the TS side applies the same
           -- overlap rule to the same placement periods, in both conditions.
           AND (
             -- (1) Somebody on this session's register has no answer yet.
             -- Both sides of the comparison are scoped the same way: marks are
             -- counted only for members on the register, and they are compared
             -- against how many members it holds.
             --
             -- Comparing every mark against the group now instead would mean
             -- that placing a member into a group reopens every session in its
             -- history, with no way to clear the alert but to record an
             -- absence that never happened, and that a member who left stops
             -- being asked about sessions they were placed for.
             (
               SELECT COUNT(*)
                 FROM public.session_attendance att
                 JOIN public.group_sessions gs2 ON gs2.id = att.session_id
                WHERE gs2.group_id     = g.id
                  AND gs2.session_date = occurrence.session_date
                  AND att.participant_id = ANY (register.participant_ids)
             ) < expected.expected_size
             -- (2) Nothing has been written for the families. NOT EXISTS rather
             -- than a LEFT JOIN's NULL test, so a date with no materialized row
             -- at all — the common case for a session nobody has touched — is
             -- the same answer as a row holding a blank report.
             --
             -- Unscoped by who had joined, and that is right: a session owes the
             -- families a write-up whoever was in the room.
             OR NOT EXISTS (
               SELECT 1
                 FROM public.group_sessions gs3
                WHERE gs3.group_id     = g.id
                  AND gs3.session_date = occurrence.session_date
                  AND btrim(COALESCE(gs3.report, ''), E' \t\r\n\v\f') <> ''
             )
             -- (3) The families have not been told it is there.
             -- Writing the report is half the job; a report nobody was mailed
             -- about is a report nobody reads, so a session stays owed until
             -- the send has been claimed.
             --
             -- NOT EXISTS again, for the same reason as (2): a date with no
             -- materialized row is the same answer as a row that was never
             -- mailed, and neither is a LEFT JOIN's three-valued NULL test.
             OR NOT EXISTS (
               SELECT 1
                 FROM public.group_sessions gs4
                WHERE gs4.group_id     = g.id
                  AND gs4.session_date = occurrence.session_date
                  AND gs4.report_emailed_at IS NOT NULL
             )
             -- (4) The FINAL session of a product that requires creations, with
             -- somebody it owes a creation from who has none. Creations are part
             -- of the last session's work, so this fires on exactly one
             -- occurrence per run and only once that occurrence has finished —
             -- which is free, because every member of this set has finished.
             --
             -- A creation is owed from a member when all three hold:
             --
             --   * They are on that session's register — the same register (1)
             --     counts. A gedu owes a creation for every gamer who was in
             --     the group at the time of the last session, so a seat placed
             --     into the group after that session owes nothing and cannot
             --     reopen a run that was square.
             --   * The register marks them PRESENT (owner ruling, 2026-12-08).
             --     A gamer marked absent made nothing at the session the
             --     creation is the work of. One not marked yet owes nothing
             --     here either, and that leaves no hole: (1) keeps the session
             --     owed until everybody on the register has a mark.
             --   * They are in the group now, because a creation can be filed
             --     only for a member still in it (the write's target check,
             --     group_members_now): a member who has left owes nothing, in
             --     both twins.
             --
             -- A group nobody was expected at on the final session — empty, or
             -- every placement postdating it — is already excluded by the
             -- expected_size guard above, so nothing here has to restate it.
             --
             -- A row IS a creation: the table's CHECK refuses an empty array and
             -- the write RPC deletes the row instead of storing one, so "no row"
             -- is the only empty there is.
             OR (
               p.requires_gamer_creations
               AND occurrence.session_date = final_occurrence.session_date
               AND EXISTS (
                 SELECT 1
                   FROM public.group_members_now(g.id) m
                  WHERE m.participant_id = ANY (register.participant_ids)
                    -- Marked present on the final occurrence's register.
                    AND EXISTS (
                      SELECT 1
                        FROM public.session_attendance att3
                        JOIN public.group_sessions gs6 ON gs6.id = att3.session_id
                       WHERE gs6.group_id        = g.id
                         AND gs6.session_date    = occurrence.session_date
                         AND att3.participant_id = m.participant_id
                         AND att3.status         = 'present'
                    )
                    AND NOT EXISTS (
                      SELECT 1
                        FROM public.gamer_group_creations c
                       WHERE c.group_id       = g.id
                         AND c.participant_id = m.participant_id
                    )
               )
             )
           )
      ) AS owed ON true

     WHERE a.gedu_id = p_gedu_id
  ), '[]'::jsonb);
END;
$$;

-- >>> gedu_live_substitution_requests
CREATE OR REPLACE FUNCTION public.gedu_live_substitution_requests(p_gedu_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE(
           jsonb_agg(
             -- The request as its requester reads it, plus the session it is
             -- on: the group's name, the product as session_product_document
             -- describes it — the one shell every substitution surface shares —
             -- the session's instants from the plan, and whether that session
             -- is cancelled. A cancelled session's request stays in this list,
             -- because the filing write still refuses a second one there; a
             -- surface that describes requests hides it, as the pool and the
             -- admin page do.
             public.substitution_request_document(r, false, p_gedu_id)
               || jsonb_build_object(
                    'group_name',        g.name,
                    'group_fallback_ordinal', public.fallback_ordinal(g),
                    'product',           public.session_product_document(p),
                    'starts_at',         lower(sw.session_window),
                    'ends_at',           upper(sw.session_window),
                    'session_cancelled', public.group_session_is_cancelled(r.group_id, r.session_date)
                  )
             ORDER BY r.session_date, r.group_id
           ),
           '[]'::jsonb
         )
    FROM public.session_substitution_requests r
    JOIN public.product_groups g ON g.id = r.group_id
    JOIN public.products p       ON p.id = g.product_id
   CROSS JOIN LATERAL public.derive_group_session_window(r.group_id, r.session_date) AS sw(session_window)
   WHERE r.requested_by = p_gedu_id
     -- The first clause of gedu_is_expected_at_session: a non-withdrawn
     -- request, open or substituted, means its filer is not coming.
     AND r.status <> 'withdrawn'::public.substitution_request_status
     -- The filing write's own past-session bound, in the product's zone.
     AND r.session_date >= (now() AT TIME ZONE p.timezone)::date;
$$;

-- >>> get_open_substitution_requests
CREATE OR REPLACE FUNCTION public.get_open_substitution_requests() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
BEGIN
  PERFORM public.assert_role('gedu');

  -- The pool list: every open request the caller could actually take. The
  -- exclusion is the `may substitute` predicate itself rather than a hand-written
  -- copy of its clauses, so the list and the offer button can never disagree —
  -- a session the gedu is expected at, one they have their own request on, and
  -- their own absence are all out by construction. The qualification, language
  -- and coverage predicates are the offer's other three tests and are asked
  -- here for the same reason: a request on a product the caller is not
  -- qualified for, that is run in a language they have not listed, or whose
  -- site is outside their coverage areas, is not in their pool.
  --
  -- A request the caller DECLINED stays in the list, marked by my_response, so
  -- they can still change their mind and offer.
  --
  -- The ABSENT GEDU IS NOT NAMED. Naming them half-reveals a private reason
  -- (everybody knows who is off sick), and the seat being substituted belongs to the
  -- group rather than to a person the volunteer needs to know about.
  --
  -- No upper bound on the date: the list matches the notification DMs, which go
  -- out when a request is filed, however far ahead its session is.
  RETURN COALESCE((
    SELECT jsonb_agg(
             jsonb_build_object(
               'request_id',   r.id,
               'group_id',     r.group_id,
               'group_name',   g.name,
               'group_fallback_ordinal', public.fallback_ordinal(g),
               'session_date', r.session_date,
               -- The session's instants from the plan; NULL on a date the plan
               -- no longer has.
               'starts_at',    lower(sw.session_window),
               'ends_at',      upper(sw.session_window),
               'role',         r.role,
               -- The fee for THIS role, and null when the product has not set
               -- one. Null is a blank field rather than a volunteer session: the
               -- surface shows nothing and flags nothing, which is the existing
               -- treatment of a missing assistant fee.
               'fee_cents',
                 CASE r.role
                   WHEN 'primary'::public.gedu_assignment_role
                     THEN p.primary_gedu_fee_cents
                   ELSE p.assistant_gedu_fee_cents
                 END,
               -- The caller's own answer — 'offer', 'decline' or null when
               -- they have not answered — and never anybody else's.
               'my_response', (
                 SELECT o.response
                   FROM public.session_substitution_offers o
                  WHERE o.request_id = r.id
                    AND o.gedu_id    = v_caller
               ),
               -- The session, described exactly as every other substitution
               -- surface describes it.
               'product', public.session_product_document(p)
             )
             ORDER BY r.session_date, p.id, g.created_at, g.id, r.id
           )
      FROM public.session_substitution_requests r
      JOIN public.product_groups g ON g.id = r.group_id
      JOIN public.products p       ON p.id = g.product_id
     CROSS JOIN LATERAL public.derive_group_session_window(r.group_id, r.session_date) AS sw(session_window)
     WHERE r.status = 'open'::public.substitution_request_status
       AND r.session_date >= (now() AT TIME ZONE p.timezone)::date
       AND public.gedu_may_substitute_session(
             v_caller, r.group_id, r.session_date, r.requested_by
           )
       AND public.gedu_holds_session_qualifications(v_caller, r.group_id)
       AND public.gedu_speaks_session_language(v_caller, r.group_id)
       AND public.gedu_covers_product_site(v_caller, p.id)
  ), '[]'::jsonb);
END;
$$;

-- >>> get_admin_substitution_requests
CREATE OR REPLACE FUNCTION public.get_admin_substitution_requests() RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.assert_admin();

  RETURN COALESCE((
    SELECT jsonb_agg(q.doc ORDER BY q.session_date, q.product_id, q.id)
      FROM (
        SELECT r.id,
               r.session_date,
               p.id AS product_id,
               jsonb_build_object(
                 'id',           r.id,
                 'status',       r.status,
                 'group_id',     r.group_id,
                 'group_name',   g.name,
                 'group_fallback_ordinal', public.fallback_ordinal(g),
                 'session_date', r.session_date,
                 -- The session's instants from the plan; NULL on a date the
                 -- plan no longer has, which the page sorts on its day.
                 'starts_at',    lower(sw.session_window),
                 'ends_at',      upper(sw.session_window),
                 'role',         r.role,
                 'reason',       r.reason,
                 'reason_note',  r.reason_note,
                 'created_at',   r.created_at,
                 'requested_by', r.requested_by,
                 'requested_by_first_name', rq.first_name,
                 'requested_by_last_name',  rq.last_name,
                 'substitute_id',           r.substitute_id,
                 'substitute_first_name',   sp.first_name,
                 'substitute_last_name',    sp.last_name,
                 'approved_at',             r.approved_at,
                 'approved_by',             r.approved_by,
                 'approved_by_first_name',  ap.first_name,
                 'approved_by_last_name',   ap.last_name,
                 -- The session, described exactly as every other substitution
                 -- surface describes it — venue or remote included.
                 'product', public.session_product_document(p),
                 -- Offers are the open question; a substituted row has had it
                 -- answered, so it carries none. Only the answers that ARE
                 -- offers: a decline cannot be approved.
                 'offers', CASE
                   WHEN r.status = 'open'::public.substitution_request_status
                   THEN COALESCE((
                     SELECT jsonb_agg(
                              jsonb_build_object(
                                'id',           o.id,
                                'gedu_id',      o.gedu_id,
                                'first_name',   op.first_name,
                                'last_name',    op.last_name,
                                'responded_at', o.responded_at
                              )
                              ORDER BY o.responded_at, o.id
                            )
                       FROM public.session_substitution_offers o
                       JOIN public.profiles op ON op.id = o.gedu_id
                      WHERE o.request_id = r.id
                        AND o.response = 'offer'::public.substitution_offer_response
                   ), '[]'::jsonb)
                   ELSE '[]'::jsonb
                 END,
                 -- Who said they cannot, on an open row — for the office to
                 -- read, with nothing to act on. Their ids and names only.
                 'declines', CASE
                   WHEN r.status = 'open'::public.substitution_request_status
                   THEN COALESCE((
                     SELECT jsonb_agg(
                              jsonb_build_object(
                                'gedu_id',      o.gedu_id,
                                'first_name',   op.first_name,
                                'last_name',    op.last_name,
                                'responded_at', o.responded_at
                              )
                              ORDER BY o.responded_at, o.id
                            )
                       FROM public.session_substitution_offers o
                       JOIN public.profiles op ON op.id = o.gedu_id
                      WHERE o.request_id = r.id
                        AND o.response = 'decline'::public.substitution_offer_response
                   ), '[]'::jsonb)
                   ELSE '[]'::jsonb
                 END
               ) AS doc
          FROM public.session_substitution_requests r
          JOIN public.product_groups g ON g.id = r.group_id
          JOIN public.products p       ON p.id = g.product_id
          JOIN public.profiles rq      ON rq.id = r.requested_by
          -- LEFT only because an open row has no substitute and no approver;
          -- chk_substitution_state sets both on every substituted row.
          LEFT JOIN public.profiles sp ON sp.id = r.substitute_id
          LEFT JOIN public.profiles ap ON ap.id = r.approved_by
         CROSS JOIN LATERAL public.derive_group_session_window(r.group_id, r.session_date) AS sw(session_window)
         WHERE r.status IN (
                 'open'::public.substitution_request_status,
                 'substituted'::public.substitution_request_status
               )
           AND r.session_date >= (now() AT TIME ZONE p.timezone)::date
           -- Cancellation: a cancelled session needs no cover, so its requests
           -- leave both lists. They are kept, not withdrawn, so restoring the
           -- session brings them back as they were.
           AND NOT public.group_session_is_cancelled(r.group_id, r.session_date)
      ) q
  ), '[]'::jsonb);
END;
$$;

-- >>> get_substitution_notification_snapshot
CREATE OR REPLACE FUNCTION public.get_substitution_notification_snapshot(p_request_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_row     public.session_substitution_requests;
  v_group   public.product_groups;
  v_product public.products;
  v_window  tstzrange;
BEGIN
  SELECT * INTO v_row
    FROM public.session_substitution_requests r
   WHERE r.id = p_request_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_group FROM public.product_groups g WHERE g.id = v_row.group_id;
  SELECT * INTO v_product FROM public.products p WHERE p.id = v_group.product_id;
  -- The session's instants from the plan; NULL on a date the plan no longer has.
  v_window := public.derive_group_session_window(v_row.group_id, v_row.session_date);

  RETURN jsonb_build_object(
    'request', jsonb_build_object(
      'id',           v_row.id,
      'status',       v_row.status,
      'group_id',     v_row.group_id,
      'group_name',   v_group.name,
      'group_fallback_ordinal', public.fallback_ordinal(v_group),
      'session_date', v_row.session_date,
      'starts_at',    lower(v_window),
      'ends_at',      upper(v_window),
      'role',         v_row.role,
      -- The fee for THIS role, null when the product has not set one — the
      -- pool's own rule.
      'fee_cents',
        CASE v_row.role
          WHEN 'primary'::public.gedu_assignment_role
            THEN v_product.primary_gedu_fee_cents
          ELSE v_product.assistant_gedu_fee_cents
        END,
      'reason',       v_row.reason,
      'reason_note',  v_row.reason_note,
      'created_at',   v_row.created_at,
      'approved_at',  v_row.approved_at,
      -- The requester is told when the request is filled, so they come with
      -- the locale that DM is written in and the Discord account it goes to —
      -- only the account that ACTS as them, as for every DM.
      'requester', (
        SELECT jsonb_build_object(
                 'id',         pr.id,
                 'first_name', pr.first_name,
                 'last_name',  pr.last_name,
                 'locale',     pr.locale,
                 'discord_user_id', (
                   SELECT l.discord_user_id
                     FROM public.discord_links l
                    WHERE l.profile_id = pr.id
                      AND public.discord_acting_gedu(l.discord_user_id) = pr.id
                 )
               )
          FROM public.profiles pr
         WHERE pr.id = v_row.requested_by
      ),
      'substitute', (
        SELECT jsonb_build_object('id', pr.id, 'first_name', pr.first_name, 'last_name', pr.last_name)
          FROM public.profiles pr
         WHERE pr.id = v_row.substitute_id
      ),
      'approver', (
        SELECT jsonb_build_object('id', pr.id, 'first_name', pr.first_name, 'last_name', pr.last_name)
          FROM public.profiles pr
         WHERE pr.id = v_row.approved_by
      )
    ),
    'product',                 public.session_product_document(v_product),
    'required_qualifications', to_jsonb(public.product_required_qualifications(v_product.product_type, v_product.tag)),
    'is_cancelled',            public.group_session_is_cancelled(v_row.group_id, v_row.session_date),
    'product_today',           (now() AT TIME ZONE v_product.timezone)::date,
    'candidates', COALESCE((
      WITH eligible AS (
        -- Exactly the pool's four tests, so a DM goes to exactly the gedus
        -- whose pool lists the request.
        SELECT pr.id
          FROM public.profiles pr
         WHERE pr.role = 'gedu'::public.user_role
           AND public.gedu_may_substitute_session(
                 pr.id, v_row.group_id, v_row.session_date, v_row.requested_by
               )
           AND public.gedu_holds_session_qualifications(pr.id, v_row.group_id)
           AND public.gedu_speaks_session_language(pr.id, v_row.group_id)
           AND public.gedu_covers_product_site(pr.id, v_product.id)
      ),
      candidate AS (
        SELECT e.id AS gedu_id FROM eligible e
        UNION
        SELECT o.gedu_id
          FROM public.session_substitution_offers o
         WHERE o.request_id = v_row.id
        UNION
        SELECT d.gedu_id
          FROM public.substitution_notification_dms d
         WHERE d.request_id = v_row.id
        UNION
        -- The seated substitute, who may never have answered or been sent a
        -- DM (an admin can seat anyone) and is no longer eligible once
        -- expected at the session — the sync still owes them their DM.
        SELECT v_row.substitute_id
         WHERE v_row.substitute_id IS NOT NULL
      )
      SELECT jsonb_agg(
               jsonb_build_object(
                 'gedu_id',    c.gedu_id,
                 'first_name', pr.first_name,
                 'last_name',  pr.last_name,
                 'locale',     pr.locale,
                 -- E.164 digits without the plus, or null; the staff channel
                 -- lists it so an admin can ring a gedu about the session.
                 'phone',      pr.phone,
                 -- Only the Discord account that ACTS as this gedu: one linked
                 -- to a second gedu account more recently answers for that
                 -- account, and a DM to it would be answered as the wrong
                 -- person.
                 'discord_user_id', (
                   SELECT l.discord_user_id
                     FROM public.discord_links l
                    WHERE l.profile_id = c.gedu_id
                      AND public.discord_acting_gedu(l.discord_user_id) = c.gedu_id
                 ),
                 'eligible',     EXISTS (SELECT 1 FROM eligible e WHERE e.id = c.gedu_id),
                 'response',     o.response,
                 'offer_id',     o.id,
                 'responded_at', o.responded_at
               )
               ORDER BY pr.first_name, pr.last_name, c.gedu_id
             )
        FROM candidate c
        JOIN public.profiles pr ON pr.id = c.gedu_id
        LEFT JOIN public.session_substitution_offers o
               ON o.request_id = v_row.id
              AND o.gedu_id    = c.gedu_id
    ), '[]'::jsonb),
    'notification', (
      SELECT to_jsonb(n)
        FROM public.substitution_notifications n
       WHERE n.request_id = v_row.id
    ),
    'dms', COALESCE((
      SELECT jsonb_agg(to_jsonb(d) ORDER BY d.gedu_id)
        FROM public.substitution_notification_dms d
       WHERE d.request_id = v_row.id
    ), '[]'::jsonb)
  );
END;
$$;

-- >>> get_admin_session_feedback
CREATE OR REPLACE FUNCTION public.get_admin_session_feedback(p_from date, p_to date, p_window_before_minutes integer) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
DECLARE
  v_result jsonb;
BEGIN
  PERFORM public.assert_admin();

  IF p_from IS NULL OR p_to IS NULL OR p_window_before_minutes IS NULL THEN
    RAISE EXCEPTION 'A range and a window are required' USING ERRCODE = '22004';
  END IF;

  IF p_from > p_to THEN
    RAISE EXCEPTION 'The range ends before it starts' USING ERRCODE = '22023';
  END IF;

  WITH
  -- Every non-empty gamer answer whose session day falls in the range. The
  -- opening instant is first narrowed by a two-day slack around the range,
  -- which no timezone offset can exceed, so the exact day is computed only for
  -- rows that can match. Seat state is deliberately not consulted: a gamer who
  -- has since left the group still answered about a session they were in.
  answered AS (
    SELECT sf.group_id,
           sf.participant_id,
           sf.answers,
           sf.note,
           sf.updated_at,
           ((sf.session_opens_at + make_interval(mins => p_window_before_minutes))
              AT TIME ZONE p.timezone)::date AS session_date
      FROM public.session_feedback sf
      JOIN public.product_groups g ON g.id = sf.group_id
      JOIN public.products p       ON p.id = g.product_id
      JOIN public.profiles pr      ON pr.id = sf.participant_id
     WHERE pr.role = 'gamer'::public.user_role
       -- A note of nothing but whitespace (newlines and tabs too, as the
       -- client's trim() reads it) is blank.
       AND NOT (sf.answers = '{}'::jsonb AND sf.note ~ '^\s*$')
       AND sf.session_opens_at >= (p_from::timestamp AT TIME ZONE 'UTC') - interval '2 days'
       AND sf.session_opens_at <  (p_to::timestamp   AT TIME ZONE 'UTC') + interval '3 days'
  ),
  responses_in_range AS (
    SELECT * FROM answered a WHERE a.session_date BETWEEN p_from AND p_to
  ),
  -- Every recorded session of a product with a voice room, online or hybrid,
  -- in the range, with how many
  -- gamers were marked present. A cancelled session is left out: it is not a
  -- session anybody could have answered about.
  sessions_in_range AS (
    SELECT s.group_id,
           s.session_date,
           (SELECT count(*)
              FROM public.session_attendance sa
              JOIN public.profiles pr ON pr.id = sa.participant_id
             WHERE sa.session_id = s.id
               AND sa.status = 'present'
               AND pr.role = 'gamer'::public.user_role) AS eligible_count
      FROM public.group_sessions s
      JOIN public.product_groups g ON g.id = s.group_id
      JOIN public.products p       ON p.id = g.product_id
     WHERE p.delivery_mode IN ('online', 'hybrid')
       AND s.session_date BETWEEN p_from AND p_to
       AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
  ),
  session_keys AS (
    SELECT group_id, session_date FROM responses_in_range
    UNION
    SELECT group_id, session_date FROM sessions_in_range
  ),
  -- Each (group, day)'s session start instant, computed once per key: the
  -- instant a session is placed in an assignment period by.
  key_instants AS MATERIALIZED (
    SELECT k.group_id,
           k.session_date,
           public.group_session_starts_at(k.group_id, k.session_date) AS starts_at
      FROM session_keys k
  ),
  -- The candidates who can be expected at (group, day): the gedus assigned to
  -- the group at that session, each with that period's role, and the
  -- substitutes seated on that day who are not also assigned at it. The
  -- predicate decides which of them are expected.
  key_gedus AS (
    SELECT k.group_id,
           k.session_date,
           jsonb_agg(
             jsonb_build_object(
               'id',   gp.id,
               'name', concat_ws(' ', gp.first_name, NULLIF(gp.last_name, '')),
               'role', c.role
             )
             ORDER BY CASE c.role WHEN 'primary' THEN 0 WHEN 'assistant' THEN 1 ELSE 2 END,
                      gp.first_name, gp.last_name, gp.id
           ) AS gedus
      FROM key_instants k
      CROSS JOIN LATERAL (
        SELECT held.gedu_id, held.role::text AS role
          FROM public.group_assignments_at(k.group_id, k.starts_at) held
        UNION
        SELECT r.substitute_id, 'substitute'
          FROM public.session_substitution_requests r
         WHERE r.group_id     = k.group_id
           AND r.session_date = k.session_date
           AND r.status       = 'substituted'::public.substitution_request_status
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.group_assignments_at(k.group_id, k.starts_at) held
                  WHERE held.gedu_id = r.substitute_id
               )
      ) c
      JOIN public.profiles gp ON gp.id = c.gedu_id
     WHERE public.gedu_is_expected_at_session(c.gedu_id, k.group_id, k.session_date)
     GROUP BY k.group_id, k.session_date
  ),
  -- The group and product every entry names. The product's name is per
  -- locale, so every translation travels and the reader picks one.
  group_refs AS (
    SELECT g.id AS group_id,
           jsonb_build_object(
             'groupId',     g.id,
             'groupName',   g.name,
             'groupFallbackOrdinal', public.fallback_ordinal(g),
             'productId',   p.id,
             'productType', p.product_type,
             'deliveryMode', p.delivery_mode,
             'productTranslations', COALESCE((
               SELECT jsonb_agg(
                        jsonb_build_object('locale', pt.locale, 'name', pt.name)
                        ORDER BY pt.locale
                      )
                 FROM public.product_translations pt
                WHERE pt.product_id = p.id
             ), '[]'::jsonb)
           ) AS ref
      FROM public.product_groups g
      JOIN public.products p ON p.id = g.product_id
     WHERE g.id IN (SELECT group_id FROM session_keys)
  )
  SELECT jsonb_build_object(
    'responses', COALESCE((
      SELECT jsonb_agg(
               gr.ref || jsonb_build_object(
                 'source',      'gamer_online',
                 'sessionDate', r.session_date,
                 'respondent',  jsonb_build_object(
                   'id',   pr.id,
                   'name', concat_ws(' ', pr.first_name, NULLIF(pr.last_name, ''))
                 ),
                 'gedus',       COALESCE(kg.gedus, '[]'::jsonb),
                 'answers',     r.answers,
                 'note',        r.note,
                 -- The response rate is "of the gamers marked present, how
                 -- many answered", so only an answer from a gamer the session's
                 -- register marks present counts toward it, and a cancelled
                 -- session has no register, exactly as the sessions list reads it.
                 -- The session must be one sessions_in_range counts — an online
                 -- or hybrid product's — so the numerator is never outside the
                 -- denominator.
                 'countsTowardRate', EXISTS (
                   SELECT 1
                     FROM public.group_sessions s
                     JOIN public.session_attendance sa ON sa.session_id = s.id
                     JOIN public.product_groups sg     ON sg.id = s.group_id
                     JOIN public.products sp           ON sp.id = sg.product_id
                    WHERE sp.delivery_mode IN ('online', 'hybrid')
                      AND s.group_id        = r.group_id
                      AND s.session_date    = r.session_date
                      AND sa.participant_id = r.participant_id
                      AND sa.status         = 'present'
                      AND NOT public.group_session_is_cancelled(s.group_id, s.session_date)
                 ),
                 'submittedAt', r.updated_at
               )
               ORDER BY r.session_date, r.group_id, r.updated_at, r.participant_id
             )
        FROM responses_in_range r
        JOIN group_refs gr      ON gr.group_id = r.group_id
        JOIN public.profiles pr ON pr.id = r.participant_id
        LEFT JOIN key_gedus kg  ON kg.group_id = r.group_id AND kg.session_date = r.session_date
    ), '[]'::jsonb),
    'sessions', COALESCE((
      SELECT jsonb_agg(
               gr.ref || jsonb_build_object(
                 'source',        'gamer_online',
                 'sessionDate',   s.session_date,
                 'eligibleCount', s.eligible_count,
                 'gedus',         COALESCE(kg.gedus, '[]'::jsonb)
               )
               ORDER BY s.session_date, s.group_id
             )
        FROM sessions_in_range s
        JOIN group_refs gr     ON gr.group_id = s.group_id
        LEFT JOIN key_gedus kg ON kg.group_id = s.group_id AND kg.session_date = s.session_date
    ), '[]'::jsonb)
  )
  INTO v_result;

  RETURN v_result;
END;
$_$;

-- >>> gedu_invoicing_document
CREATE OR REPLACE FUNCTION public.gedu_invoicing_document(p_month_start date, p_gedu_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_month_end date;
  v_doc       jsonb;
BEGIN
  -- The month is named by its first day and nothing else, exactly as the
  -- municipality invoicing read demands: a mid-month argument would answer
  -- for a month-long span that matches no calendar month.
  IF p_month_start IS NULL
     OR p_month_start <> date_trunc('month', p_month_start::timestamp)::date THEN
    RAISE EXCEPTION
      'gedu invoicing: p_month_start must be the first day of a month (got %)',
      p_month_start
      USING ERRCODE = 'check_violation';
  END IF;

  v_month_end := (p_month_start + INTERVAL '1 month' - INTERVAL '1 day')::date;

  WITH
  -- Standing seats: every assignment period that overlaps the month's
  -- instants, read in its product's timezone, on a group whose month says
  -- anything — its product's term overlaps the month, or it stored a session
  -- row inside it (a stored row on an unscheduled date still ran). A gedu
  -- taken off a group keeps the period they held, and one added mid-month
  -- brings only theirs; which session each period holds is decided by the
  -- builder at the instant session_starts gives for its date.
  assigned AS (
    SELECT a.gedu_id, a.group_id, a.role, a.started_at, a.ended_at
      FROM public.gedu_group_assignments a
      JOIN public.product_groups g ON g.id = a.group_id
      JOIN public.products p       ON p.id = g.product_id
     WHERE (p_gedu_id IS NULL OR a.gedu_id = p_gedu_id)
       AND a.started_at
             < ((p_month_start + INTERVAL '1 month')::date)::timestamp AT TIME ZONE p.timezone
       AND (a.ended_at IS NULL
            OR a.ended_at > p_month_start::timestamp AT TIME ZONE p.timezone)
       AND (
             (p.start_date <= v_month_end
              AND (p.end_date IS NULL OR p.end_date >= p_month_start))
          OR EXISTS (
               SELECT 1
                 FROM public.group_sessions gs
                WHERE gs.group_id = a.group_id
                  AND gs.session_date >= p_month_start
                  AND gs.session_date <= v_month_end
             )
           )
  ),
  -- Dated seats: every live substitution inside the month, in the role the
  -- request records — the absent gedu's role when it was filed — and naming
  -- the absent gedu the sub stood in for.
  subbed AS (
    SELECT r.id, r.substitute_id AS gedu_id, r.group_id, r.session_date, r.role,
           r.requested_by AS absent_gedu_id
      FROM public.session_substitution_requests r
     WHERE r.status = 'substituted'::public.substitution_request_status
       AND r.substitute_id IS NOT NULL
       AND (p_gedu_id IS NULL OR r.substitute_id = p_gedu_id)
       AND r.session_date >= p_month_start
       AND r.session_date <= v_month_end
  ),
  seat AS (
    SELECT s.gedu_id, s.group_id FROM assigned s
    UNION
    SELECT s.gedu_id, s.group_id FROM subbed s
  ),
  -- The gedu's OWN live absences inside the month, on groups they hold a seat
  -- on — the first half of the derivation, which takes them out of those
  -- sessions — naming the sub who covered, once one is seated. Never the
  -- reason: the document does not say why anybody was away.
  absent AS (
    SELECT r.id, r.requested_by AS gedu_id, r.group_id, r.session_date,
           r.role, r.status, r.substitute_id
      FROM public.session_substitution_requests r
      JOIN seat s ON s.gedu_id = r.requested_by AND s.group_id = r.group_id
     WHERE r.status <> 'withdrawn'::public.substitution_request_status
       AND r.session_date >= p_month_start
       AND r.session_date <= v_month_end
  ),
  seat_group AS (
    SELECT DISTINCT g.id, g.product_id, g.name, g.created_at,
                    public.fallback_ordinal(g) AS fallback_ordinal
      FROM seat s
      JOIN public.product_groups g ON g.id = s.group_id
  ),
  seat_product AS (
    SELECT p.*
      FROM public.products p
     WHERE p.id IN (SELECT sg.product_id FROM seat_group sg)
  ),
  -- The nearest municipality in the lineage of each product's location, the
  -- same read the municipality invoicing document makes, so a club can be
  -- labelled by its town. A consumer club may reach none, and an online one
  -- may have no location; either then carries null.
  municipality AS (
    SELECT DISTINCT ON (o.location_id)
           o.location_id AS origin_id, l.id, l.name, l.name_i18n
      FROM (SELECT DISTINCT sp.location_id FROM seat_product sp) AS o
     CROSS JOIN LATERAL public.location_lineage(o.location_id) AS lin
      JOIN public.locations l ON l.id = lin.location_id
     WHERE l.type = 'municipality'
     ORDER BY o.location_id, lin.distance
  )
  SELECT jsonb_build_object(
           'month_start', to_char(p_month_start, 'YYYY-MM-DD'),
           'gedus', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',         pr.id,
                        'first_name', pr.first_name,
                        'last_name',  pr.last_name,
                        -- The gedu's own address, so an admin can find them by
                        -- it. Only here: a counterpart below is named, never
                        -- addressed.
                        'email',      pr.email,
                        'assignments', COALESCE((
                          SELECT jsonb_agg(
                                   jsonb_build_object(
                                     'group_id',   a.group_id,
                                     'role',       a.role,
                                     'started_at', a.started_at,
                                     'ended_at',   a.ended_at
                                   )
                                   ORDER BY a.group_id, a.started_at
                                 )
                            FROM assigned a
                           WHERE a.gedu_id = pr.id
                        ), '[]'::jsonb),
                        'substitutions', COALESCE((
                          SELECT jsonb_agg(
                                   jsonb_build_object(
                                     'request_id',   s.id,
                                     'group_id',     s.group_id,
                                     'session_date', s.session_date,
                                     'role',         s.role,
                                     'absent_gedu',  jsonb_build_object(
                                                       'id',         ap.id,
                                                       'first_name', ap.first_name,
                                                       'last_name',  ap.last_name
                                                     )
                                   )
                                   ORDER BY s.session_date, s.group_id, s.id
                                 )
                            FROM subbed s
                            JOIN public.profiles ap ON ap.id = s.absent_gedu_id
                           WHERE s.gedu_id = pr.id
                        ), '[]'::jsonb),
                        'absences', COALESCE((
                          SELECT jsonb_agg(
                                   jsonb_build_object(
                                     'request_id',   ab.id,
                                     'group_id',     ab.group_id,
                                     'session_date', ab.session_date,
                                     'role',         ab.role,
                                     'status',       ab.status,
                                     -- Null while the request is open.
                                     'substitute',
                                       CASE WHEN sp.id IS NULL THEN NULL
                                            ELSE jsonb_build_object(
                                                   'id',         sp.id,
                                                   'first_name', sp.first_name,
                                                   'last_name',  sp.last_name
                                                 )
                                       END
                                   )
                                   ORDER BY ab.session_date, ab.group_id, ab.id
                                 )
                            FROM absent ab
                            LEFT JOIN public.profiles sp ON sp.id = ab.substitute_id
                           WHERE ab.gedu_id = pr.id
                        ), '[]'::jsonb)
                      )
                      ORDER BY pr.id
                    )
               FROM public.profiles pr
              WHERE pr.id IN (SELECT s.gedu_id FROM seat s)
           ), '[]'::jsonb),
           'groups', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',         sg.id,
                        'product_id', sg.product_id,
                        'name',       sg.name,
                        'fallback_ordinal', sg.fallback_ordinal,
                        -- When the group was made, which orders a date's
                        -- groups as every other list of groups does.
                        'created_at', sg.created_at,
                        -- Stored rows in the month with no cancellation in
                        -- effect: the evidence a session ran. A row kept
                        -- under a cancellation is not one, and is left out
                        -- here so no reader can count it.
                        'sessions', COALESCE((
                          SELECT jsonb_agg(gs.session_date ORDER BY gs.session_date)
                            FROM public.group_sessions gs
                           WHERE gs.group_id = sg.id
                             AND gs.session_date >= p_month_start
                             AND gs.session_date <= v_month_end
                             AND NOT public.group_session_is_cancelled(gs.group_id, gs.session_date)
                        ), '[]'::jsonb),
                        -- The month's cancellations in effect, by the same
                        -- predicate, so a date here never also appears above
                        -- and an inert cancellation appears in neither. One
                        -- on a holiday is not listed: that date is the
                        -- break's holiday line and nothing else.
                        'cancelled_sessions', COALESCE((
                          SELECT jsonb_agg(sc.session_date ORDER BY sc.session_date)
                            FROM public.session_cancellations sc
                           WHERE sc.group_id = sg.id
                             AND sc.session_date >= p_month_start
                             AND sc.session_date <= v_month_end
                             AND public.group_session_is_cancelled(sc.group_id, sc.session_date)
                             AND NOT public.group_session_date_is_holiday(sc.group_id, sc.session_date)
                        ), '[]'::jsonb),
                        -- The start instant of every date the document can
                        -- name on the group — the plan with its holiday-
                        -- withdrawn dates, the stored rows, the
                        -- cancellations and the live requests — by the one
                        -- start rule, so the builder places each date in the
                        -- period holding its start.
                        'session_starts', COALESCE((
                          SELECT jsonb_agg(
                                   jsonb_build_object(
                                     'date',      d.session_date,
                                     'starts_at', public.group_session_starts_at(sg.id, d.session_date)
                                   )
                                   ORDER BY d.session_date
                                 )
                            FROM (
                                  SELECT psd.session_date
                                    FROM public.planned_session_dates(
                                           sg.product_id, p_month_start, v_month_end, true
                                         ) psd
                                  UNION
                                  SELECT gs.session_date
                                    FROM public.group_sessions gs
                                   WHERE gs.group_id = sg.id
                                     AND gs.session_date >= p_month_start
                                     AND gs.session_date <= v_month_end
                                  UNION
                                  SELECT sc.session_date
                                    FROM public.session_cancellations sc
                                   WHERE sc.group_id = sg.id
                                     AND sc.session_date >= p_month_start
                                     AND sc.session_date <= v_month_end
                                  UNION
                                  SELECT r.session_date
                                    FROM public.session_substitution_requests r
                                   WHERE r.group_id = sg.id
                                     AND r.status <> 'withdrawn'::public.substitution_request_status
                                     AND r.session_date >= p_month_start
                                     AND r.session_date <= v_month_end
                                 ) AS d
                        ), '[]'::jsonb)
                      )
                      ORDER BY sg.id
                    )
               FROM seat_group sg
           ), '[]'::jsonb),
           'products', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',                       sp.id,
                        'product_type',             sp.product_type,
                        'timezone',                 sp.timezone,
                        'start_date',               sp.start_date,
                        'end_date',                 sp.end_date,
                        'primary_gedu_fee_cents',   sp.primary_gedu_fee_cents,
                        'assistant_gedu_fee_cents', sp.assistant_gedu_fee_cents,
                        'product_translations', COALESCE((
                          SELECT jsonb_agg(
                                   jsonb_build_object('locale', pt.locale, 'name', pt.name)
                                   ORDER BY pt.locale
                                 )
                            FROM public.product_translations pt
                           WHERE pt.product_id = sp.id
                        ), '[]'::jsonb),
                        -- The plan: every date planned_session_dates puts
                        -- inside the month, clipped to the term by that
                        -- function — the dates a seat was due.
                        'planned_dates', COALESCE((
                          SELECT jsonb_agg(psd.session_date ORDER BY psd.session_date)
                            FROM public.planned_session_dates(sp.id, p_month_start, v_month_end) psd
                        ), '[]'::jsonb),
                        -- The holiday breaks touching the month, each with
                        -- the planned dates it withdrew inside it: the
                        -- invoice shows those as holiday lines at no charge.
                        'holiday_breaks', public.holiday_breaks_document(
                                            sp.id, p_month_start, v_month_end
                                          ),
                        'location',
                          CASE WHEN l.id IS NULL THEN NULL
                               ELSE jsonb_build_object(
                                      'id',        l.id,
                                      'name',      l.name,
                                      'name_i18n', l.name_i18n,
                                      'type',      l.type
                                    )
                          END,
                        'municipality',
                          CASE WHEN m.id IS NULL THEN NULL
                               ELSE jsonb_build_object(
                                      'id',        m.id,
                                      'name',      m.name,
                                      'name_i18n', m.name_i18n
                                    )
                          END
                      )
                      ORDER BY sp.id
                    )
               FROM seat_product sp
               LEFT JOIN public.locations l ON l.id = sp.location_id
               LEFT JOIN municipality m     ON m.origin_id = sp.location_id
           ), '[]'::jsonb)
         )
    INTO v_doc;

  RETURN v_doc;
END;
$$;

-- >>> holiday_change_impact
CREATE OR REPLACE FUNCTION public.holiday_change_impact(p_product_id uuid, p_before daterange[], p_after daterange[]) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  -- The ranges in one set and not the other. Every date whose holiday standing
  -- flips lies in one of them, so nothing outside them is looked at.
  WITH changed AS (
    (SELECT u.r FROM unnest(COALESCE(p_before, '{}'::daterange[])) AS u(r)
     EXCEPT
     SELECT u.r FROM unnest(COALESCE(p_after, '{}'::daterange[])) AS u(r))
    UNION
    (SELECT u.r FROM unnest(COALESCE(p_after, '{}'::daterange[])) AS u(r)
     EXCEPT
     SELECT u.r FROM unnest(COALESCE(p_before, '{}'::daterange[])) AS u(r))
  ),
  -- The plan over each changed range, holidays included, so the term and the
  -- schedule clip it; two changed ranges may overlap, hence DISTINCT.
  planned AS (
    SELECT DISTINCT psd.session_date, psd.starts_at, psd.ends_at
      FROM changed c
     CROSS JOIN LATERAL public.planned_session_dates(
             p_product_id, lower(c.r), upper(c.r) - 1, true
           ) AS psd
  ),
  -- Every stored record and every live substitution request on a date some
  -- changed range touches, whether or not the plan still projects it: a
  -- holiday is judged by the date alone. A (group, date) a cancellation sits on
  -- is left out of both: the holiday coming or going does not change that it
  -- is not running, since the cancellation stays in force wherever the plan
  -- projects the date or a record is stored on it.
  stored AS (
    SELECT gs.group_id, g.name AS group_name,
           public.fallback_ordinal(g) AS group_fallback_ordinal,
           g.created_at AS group_created_at, gs.session_date
      FROM public.product_groups g
      JOIN public.group_sessions gs ON gs.group_id = g.id
     WHERE g.product_id = p_product_id
       AND EXISTS (SELECT 1 FROM changed c WHERE c.r @> gs.session_date)
       AND NOT EXISTS (
             SELECT 1 FROM public.session_cancellations sc
              WHERE sc.group_id = gs.group_id
                AND sc.session_date = gs.session_date
           )
  ),
  requested AS (
    SELECT r.id AS request_id, r.group_id, g.name AS group_name,
           public.fallback_ordinal(g) AS group_fallback_ordinal,
           g.created_at AS group_created_at,
           r.session_date, r.status
      FROM public.product_groups g
      JOIN public.session_substitution_requests r ON r.group_id = g.id
     WHERE g.product_id = p_product_id
       AND r.status <> 'withdrawn'
       AND EXISTS (SELECT 1 FROM changed c WHERE c.r @> r.session_date)
       AND NOT EXISTS (
             SELECT 1 FROM public.session_cancellations sc
              WHERE sc.group_id = r.group_id
                AND sc.session_date = r.session_date
           )
  ),
  -- Each date's standing before and after, read against the two whole sets.
  dates AS (
    SELECT d.session_date,
           EXISTS (
             SELECT 1 FROM unnest(p_before) AS b(r) WHERE b.r @> d.session_date
           ) AS was_holiday,
           EXISTS (
             SELECT 1 FROM unnest(p_after) AS a(r) WHERE a.r @> d.session_date
           ) AS is_holiday
      FROM (
             SELECT session_date FROM planned
             UNION SELECT session_date FROM stored
             UNION SELECT session_date FROM requested
           ) AS d
  ),
  impact AS (
    SELECT
      COALESCE((
        SELECT jsonb_agg(
                 jsonb_build_object(
                   'session_date', p.session_date,
                   'starts_at',    p.starts_at,
                   'ends_at',      p.ends_at
                 )
                 ORDER BY p.session_date, p.starts_at
               )
          FROM planned p
          JOIN dates d USING (session_date)
         WHERE d.is_holiday AND NOT d.was_holiday
      ), '[]'::jsonb) AS removed,
      COALESCE((
        SELECT jsonb_agg(
                 jsonb_build_object(
                   'session_date', p.session_date,
                   'starts_at',    p.starts_at,
                   'ends_at',      p.ends_at
                 )
                 ORDER BY p.session_date, p.starts_at
               )
          FROM planned p
          JOIN dates d USING (session_date)
         WHERE d.was_holiday AND NOT d.is_holiday
      ), '[]'::jsonb) AS restored,
      COALESCE((
        SELECT jsonb_agg(
                 jsonb_build_object(
                   'group_id',     s.group_id,
                   'group_name',   s.group_name,
                   'group_fallback_ordinal', s.group_fallback_ordinal,
                   'session_date', s.session_date,
                   'effect',       CASE WHEN d.is_holiday THEN 'hidden' ELSE 'shown' END
                 )
                 ORDER BY s.session_date, s.group_created_at, s.group_id
               )
          FROM stored s
          JOIN dates d USING (session_date)
         WHERE d.is_holiday <> d.was_holiday
      ), '[]'::jsonb) AS records,
      COALESCE((
        SELECT jsonb_agg(
                 jsonb_build_object(
                   'request_id',   q.request_id,
                   'group_id',     q.group_id,
                   'group_name',   q.group_name,
                   'group_fallback_ordinal', q.group_fallback_ordinal,
                   'session_date', q.session_date,
                   'status',       q.status,
                   'effect',       CASE WHEN d.is_holiday THEN 'no_session' ELSE 'reopened' END
                 )
                 ORDER BY q.session_date, q.group_created_at, q.group_id, q.request_id
               )
          FROM requested q
          JOIN dates d USING (session_date)
         WHERE d.is_holiday <> d.was_holiday
      ), '[]'::jsonb) AS requests
  )
  SELECT jsonb_build_object(
           'product_id',   p.id,
           'product_type', p.product_type,
           'timezone',     p.timezone,
           'today',        (now() AT TIME ZONE p.timezone)::date,
           'translations', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object('locale', pt.locale, 'name', pt.name)
                      ORDER BY pt.locale
                    )
               FROM public.product_translations pt
              WHERE pt.product_id = p.id
           ), '[]'::jsonb),
           'removed',  i.removed,
           'restored', i.restored,
           'records',  i.records,
           'requests', i.requests
         )
    FROM public.products p
   CROSS JOIN impact i
   WHERE p.id = p_product_id
     AND (   i.removed  <> '[]'::jsonb
          OR i.restored <> '[]'::jsonb
          OR i.records  <> '[]'::jsonb
          OR i.requests <> '[]'::jsonb);
$$;


-- ---------------------------------------------------------------------------
-- 4. Groups added in one batch keep their order
-- ---------------------------------------------------------------------------

-- The fallback letters follow (created_at, id), and every group one
-- apply_group_changes call adds took the column's now() default — one instant
-- for the whole transaction — so the groups of one batch tied and their letters
-- fell to their random ids. Each added group is now stamped with
-- clock_timestamp() as its row is inserted, which keeps them in the order the
-- batch lists them. Replaced in place, so its signature, security and grants
-- are as they were; its comment gains the two sentences that say so.

-- >>> apply_group_changes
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
  --
  -- Each added group is stamped with clock_timestamp(), read as its INSERT
  -- runs, rather than the column's now() default: now() is one instant for the
  -- whole transaction, so every group of one batch would tie on created_at and
  -- their creation order, the order an unnamed group's fallback letter is read
  -- in, would fall to their random ids. Read statement by statement, the
  -- stamps follow the order the groups are listed in the batch.
  FOR v_group IN SELECT * FROM jsonb_array_elements(p_added_groups) LOOP
    INSERT INTO product_groups (product_id, name, created_at)
    VALUES (p_product_id, v_group->>'name', clock_timestamp())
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

COMMENT ON FUNCTION public.apply_group_changes(p_product_id uuid, p_added_groups jsonb, p_renamed_groups jsonb, p_deleted_group_ids uuid[], p_gedu_assignments_added jsonb, p_gedu_assignments_removed jsonb, p_seat_moves jsonb, p_trainees_added jsonb, p_trainees_removed jsonb) IS 'The admin groups panel''s whole batch, applied in one transaction: end assignments, delete groups, rename groups, add groups (each with its educators inline), add assignments, and move seats between groups. Admin-only, guard-first, and it takes the PRODUCT row''s lock first so two admins editing one product''s groups serialize rather than interleave. Every period the batch starts or ends records the acting admin as started_by or ended_by. An assignment is a PERIOD, and every assignment period the batch ends or starts is stamped with ONE clock_timestamp() read under that lock: a removal { groupId, geduId } ends the current period at that instant with cause unassigned (no current period is a silent no-op) and never deletes it; an add { groupId, geduId, role } is a no-op when the gedu is current on that group in that role, a ROLE CHANGE when current there in another role — the period ends and one in the new role starts at the same instant, both with cause role_changed, so past sessions keep the role they were taught in, except that a period begun in this same batch has its role corrected in place rather than leave a period of no length — and otherwise starts a new period at that instant with cause assigned. Re-adding a gedu who was removed is a new row; the gap belongs to neither. Removes run BEFORE adds, so moving an educator from group A to group B is one batch: A''s period ends where B''s begins, and the one-live-period-per-product index would otherwise refuse the add, as it refuses assigning one gedu to two groups of a product. A seat move { seatId, toGroupId } (toGroupId NULL for the unassigned inbox) ends the placement holding the seat''s place (is_held_placement) and starts the next at one instant, both with cause regrouped, the next running to the seat''s end — open on a club, the end of the booked date''s product-local day on a dated seat. The instant is now(), as every placement writer stamps it, or the seat''s start when it has not started yet. A placement that has not started by then is replaced rather than ended, having no history to keep, so a dated seat booked ahead moves its whole booked day; one that has started and was written to run to its seat''s end has that end brought forward to the instant. A move to the group the seat is already in writes nothing, and a move of a seat that no longer holds its place (is_held_seat) is skipped silently, so an ended seat keeps the group it ended in. Deleting a group deletes its assignments, sessions and seat placements by their foreign keys, which leaves its seats in the unassigned inbox. Newly added groups are addressed by a client-minted `tempId` and the returned `tempMap` hands back the real ids, which is what lets one batch create a group and move seats into it. An added GROUP''s educators arrive as gedus: [{ geduId, role }] and are added exactly as explicit adds are, ahead of them. An added group''s name is the JSON name, and a JSON null adds an unnamed group; a rename to null clears a name. Each added group''s created_at is a clock_timestamp() read as its row is inserted, so the groups of one batch keep the order they are listed in — the creation order an unnamed group''s fallback letter is read in — rather than tying on the transaction''s now() and falling to their random ids. An omitted role is a primary, which is also the column''s default. This function is DELIBERATELY ASSIGNMENT-ONLY with respect to session substitutions, and is annotated as such in the completeness check: it is the writer of the permanent relationship, not a gate on it. Ending an assignment also sweeps the substitution requests it orphans: for every date the removed gedu held a live request on whose session starts at or after the removal, the same fixpoint every other unseating runs — a session that started before the removal still belongs to the ended period, so nothing in the past is withdrawn. The sweeps run at the end of the batch, after the adds, so a gedu removed and re-added in one batch keeps the requests their new period covers. It remains ASSIGNMENT-ONLY as a GATE — it still gates on nothing and still writes no substitution row — but a writer that can unseat somebody has to leave the derivation consistent, or an admin could answer a request filed by a person who is no longer expected at the session. TRAINEE SEATS ride the same batch: p_trainees_removed and p_trainees_added, each element { groupId, geduId } (an added one may name a tempId), removed with the assignments and added after them, so the one-seat-per-product trigger, which refuses a gedu holding both a current assignment and a trainee seat on the product, judges the batch''s end state. An added trainee seat has no ON CONFLICT, so placing a gedu already seated on the product is refused. A PRODUCT SELLING SEATS BY SESSION (sells_seats_by_session) has exactly one group, created with it, and a batch that adds a group to one or deletes its group is refused with check_violation before anything is written: its sessions, not groups, divide its gamers, so the admin page shows a sessions board there rather than this panel. That is intentional, not a gap. Its one group is still renamed, staffed with gedus and trainees, and has seats regrouped out of and back into it through this function; the deferred constraint triggers on products and product_groups hold the one group at commit whoever writes.';


-- ---------------------------------------------------------------------------
-- 5. A product selling seats by session is born with its one group unnamed
-- ---------------------------------------------------------------------------

-- Its one group was written with the name "Group A", standing in for the name
-- the groups panel used to give a product's first group. An unnamed group is
-- now a state of its own, and a product's only group shows no group name, so
-- the trigger writes the group unnamed and an admin may still name it.

-- >>> create_session_product_group
CREATE OR REPLACE FUNCTION public.create_session_product_group() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Unnamed: the product's only group shows no group name, and an admin may
  -- name it.
  INSERT INTO public.product_groups (product_id)
  VALUES (NEW.id);
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.create_session_product_group() IS 'The body of trg_products_create_session_group: writes the one group of a product that sells seats by session (sells_seats_by_session), in the transaction that inserts the product, unnamed — a product''s only group shows no group name — and an admin may name it. Such a product has exactly one group, created with it and never added to or taken away: its sessions, not groups, divide its gamers, and the group carries the gedu staffing, the voice room and the group page. Being a trigger, it holds for every writer of a product — create_product, a seed, a fixture — and create_product, which runs as the admin and holds no write on product_groups, needs no door of its own to it. SECURITY DEFINER for that reason.';

COMMENT ON FUNCTION public.create_product(p_product_type public.product_type, p_billing_mode public.billing_mode, p_translations jsonb, p_topic public.product_topic, p_spoken_language_code public.spoken_language, p_delivery_mode public.delivery_mode, p_timezone text, p_registration_opens_at timestamp with time zone, p_for_gamers boolean, p_for_parents boolean, p_min_age integer, p_max_age integer, p_is_visible boolean, p_waitlist_enabled boolean, p_location_id uuid, p_start_date date, p_end_date date, p_seat_count integer, p_schedule_slots jsonb, p_prices jsonb, p_primary_gedu_fee_cents integer, p_assistant_gedu_fee_cents integer, p_municipality_fee_cents integer, p_material_url text, p_tag public.product_tag, p_region_lock_country text, p_required_consent_slugs text[], p_requires_gamer_creations boolean, p_invoice_customer_id uuid, p_holiday_calendar_ids uuid[], p_voice_room_mode public.voice_room_mode, p_external_voice_url text, p_soft_min_age integer, p_soft_max_age integer) IS 'Admin-gated product create: the parent row plus its translations, schedule slots, prices, the staff-only material link and the consent documents enrolling on it requires. It takes NO status: a product''s lifecycle is derived from its dates, so there is nothing for a creating caller to choose and nothing stored for a later reader to mistake for a fact. p_start_date is defaulted like every other optional argument, but the column behind it is NOT NULL — an omitting caller is refused by the column rather than creating a product with no day it begins. p_schedule_slots is defaulted for the same reason, because Postgres allows no required argument after a defaulted one, and NULL or an empty array is refused before anything is written: every product has at least one weekly slot, a rule the deferred constraint triggers on products and schedule_slots hold at commit whoever writes the rows. SECURITY INVOKER — the assert_admin() first statement runs as the caller, which is also why assert_admin itself is granted to authenticated. p_for_gamers/p_for_parents are non-defaulted on purpose: a defaulted audience is one an omitting caller could set without meaning to. p_tag IS defaulted, and for the opposite reason: null is a legal value for a tag, no CHECK backstops it, and codegen cannot express an explicit null for a non-defaulted argument at all — so omission is how "untagged" reaches the column, and the required-nullable wire schema is what stops an accidental omission upstream. p_region_lock_country is defaulted for exactly that reason too, and carries one more thing worth knowing: the lock it writes is enforced in the UI alone, because a family''s location is self-attested — see the column comment. p_required_consent_slugs is defaulted on the same argument and is NOT written inline: this function is SECURITY INVOKER and product_required_consents carries no write grant, so the row goes through set_product_required_consents, the join table''s single guarded writer. p_requires_gamer_creations is defaulted to FALSE rather than to null, because the column is NOT NULL and false is the resting state of that whole feature — so an omitting caller creates an unflagged product, which is what omission should mean, and an explicit null is refused loudly by the column rather than silently becoming false. p_invoice_customer_id is defaulted on the same argument as p_tag — null is legal, nothing backstops its absence, and codegen cannot express an explicit null — and names the FENNOA CUSTOMER a municipality club is invoiced to; it is per club and never derived from a location, and chk_products_invoice_customer_only_for_muni refuses one on any other product type. This function does NOT take a picture: a product''s picture is the catalogue_images entry its image_id points at, written by the route in a second statement, and the served image_path column is derived from that link by trg_products_apply_image_path. p_spoken_language_code is public.spoken_language, an enum rather than a text key into a reference table. p_holiday_calendar_ids names the holiday calendars a club follows and is NOT written inline either: it goes through set_product_holiday_calendars, product_holiday_calendars'' single guarded writer, which refuses a non-empty set on a product that is not a club. NULL, the default, follows none. p_voice_room_mode and p_external_voice_url say how an online product''s sessions are joined: a Sogverse voice room (the default), an outside link, or no room at all, in which case each translation may carry voice_join_instructions. The CHECKs on products refuse a link on any mode but external and anything but a Sogverse room on a product that is not online; the rule that crosses into the translations is this function''s own, enforced after they are written: mode none needs instructions in at least one translation, and instructions on any translation need mode none. p_voice_room_mode defaults to ''sogverse'' for the reason p_requires_gamer_creations defaults to false: the column is NOT NULL and that is its resting state. p_delivery_mode — online, in_person or hybrid — is non-defaulted on purpose, like the audience: there is no resting state to fall back on, so an admin always chooses it. A product that is not online needs a site location, and only an online one may leave the Sogverse room, both enforced by the CHECKs and validate_products_location rather than here. p_soft_min_age and p_soft_max_age are the soft limits beyond the age range, defaulted to NULL like the ages themselves, so omission is how a hard end reaches the column; the CHECKs on products keep each strictly outside its end of the range and refuse one without that end. They are a note to a parent and nothing more: no function refuses a seat on them, or on the range. A product that sells seats by session (sells_seats_by_session) is created with its one group, unnamed, by trg_products_create_session_group on the product''s insert, in this transaction: such a product has exactly one group, never added to or taken away, because its sessions divide its gamers.';
