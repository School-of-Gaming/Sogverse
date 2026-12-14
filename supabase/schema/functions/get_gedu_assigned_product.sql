--
-- Name: get_gedu_assigned_product(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid DEFAULT NULL::uuid) RETURNS jsonb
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
                       -- In parity with the feed's roster: paused now, and the
                       -- first session back.
                       || public.seat_pause_roster_document(m.seat_id)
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


--
-- Name: FUNCTION get_gedu_assigned_product(p_product_id uuid, p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) IS 'One round trip for a gedu opening a product they have a seat on: the product shell, which group is theirs, and every group on the product with its participant_count and gedus. participant_count is the register of the group''s next session — the one its Join names (group_next_session_date) — by the overlap rule (group_session_register_size): one rule for every product, so on a club it is the group now unless somebody joins or leaves before that session, and on a product selling seats by session the seats booked for that date; 0 for a group with no session ahead. The roster — the members of the group now — rides only on the caller''s own group and is keyed by participant_id — the same shape get_gedu_group_feed serves, kept in parity on purpose even though the rendered roster always comes from the feed''s fresher copy. The shell carries the product''s topic (which decides whether a game identity is shown at all, and which one) and each roster entry carries roblox_username/roblox_user_id beside the Minecraft pair. Each roster entry also carries the staff-only flair — placed_at (when the member''s open placement in the group began), note and note_updated_by_first_name — emitted unconditionally, because when a member was placed is a fact and the clubs-only newcomer rule is applied by the client. Each roster entry carries `creations` too (always an array, [] when there is no row) and the shell carries requires_gamer_creations, both in parity with get_gedu_group_feed for the same reason every other field is: the page composes both documents. THIS IS THE DOOR A SUBSTITUTION COMES THROUGH, and both halves of it are widened rather than only the gate: p_group_id is optional and, when given, must name a group of this product that the caller is currently assigned to or substitutes on — which is what lets a gedu substituting a SIBLING group of a product they already teach land in the right workspace instead of their own group''s. Without it the group of the caller''s current assignment period is resolved, and a caller with no current period on the product falls back to their substituted group, deterministically ordered. A caller with neither is refused with 42501. `gedus` lists each group''s staff now, current periods only, and each entry additionally carries the assignment `role`. The document also carries `planned_sessions`, read to the resolved group''s session_plan_horizon, and that group''s `final_session_date`, in parity with get_gedu_group_feed. Each roster row also carries paused (the member is paused now, is_seat_paused) and first_session_back_at (the start of the first session they can join again, seat_first_session_back_at; NULL when not paused or none to name), merged in from seat_pause_roster_document: a paused member keeps their place on the roster, and nothing about billing travels.';


--
-- Name: FUNCTION get_gedu_assigned_product(p_product_id uuid, p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) TO service_role;


