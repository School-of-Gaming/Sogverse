--
-- Name: get_product_groups_with_details(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_product_groups_with_details(p_product_id uuid) RETURNS jsonb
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
                        'note_updated_by_first_name', ned.first_name,
                        -- A pause whose planned resume passed without it
                        -- ending: the resumption payment is outstanding.
                        'pause_overdue', public.is_seat_pause_overdue(m.seat_id)
                      )
                   -- Paused now, and the first session back.
                   || public.seat_pause_roster_document(m.seat_id)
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
                ),
                'pause_overdue', public.is_seat_pause_overdue(u.seat_id)
              )
           -- An unplaced seat may be paused too; it has no session to come
           -- back to, so its first session back is NULL.
           || public.seat_pause_roster_document(u.seat_id)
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


--
-- Name: FUNCTION get_product_groups_with_details(p_product_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) IS 'Admin-gated snapshot behind the product Groups panel: each group with its current gedus (one per current assignment period, each with its role, which the panel''s per-pill role select reads and writes back through apply_group_changes), its trainees ({id, first_name, email}, in placement order) and its `members`, the seats placed in it now (group_members_now) in placement order; `unassigned`, the live seats with no open placement (unplaced_seats_now), oldest first; and `waitlist`, the product''s open waitlist entries (waitlist_entry_is_open), ordered by the date each waits for and then in the line''s (waitlisted_at, id) order, so each date''s line is one run. Every item carries the person it is about (group_panel_person_document): participant_* (whoever holds the place, Minecraft and Roblox identities included, so the panel can show whichever the product''s topic is about — the topic itself is not emitted, since the page holds the product row), the first-linked parent''s parent_first_name/parent_last_name/parent_email on a child, and participant_email on an adult. A member and an inbox item are a SEAT: seat_id, enrollment_id, seat_started_at, has_live_subscription (its subscription, a cancelled one left out, so live rather than ever-existed) and has_payment_marker (its booking is a paid shape — money once arrived for it); a member adds placed_at (when it entered this group) and the staff-only note with note_updated_by_first_name. A waitlist item is an ENTRY: waitlist_entry_id, session_date (the date it waits for, on a product selling seats by session, else NULL), waitlisted_at, has_payment_marker (the booking it joined with, or the one of the seat a demote ended) and the two seat-offer stamps, seat_offer_sent_at and seat_offer_expiry_notified_at; an entry holds no seat, so it carries no subscription. Beside them the item carries seat_offer_deadline, the instant the offer lapses, from seat_offer_deadline(); NULL on an entry never offered a seat. This panel is the PERMANENT assignment editor; the session card''s staffing editor is a different tool, and nothing links the two, deliberately. A member and an inbox item also carry paused (the seat is paused now, is_seat_paused), first_session_back_at (the start of the first session the participant can join again, seat_first_session_back_at; NULL when not paused, unplaced or none to name) and pause_overdue (is_seat_pause_overdue: paused past its planned resume, so the resumption payment is outstanding), so an admin can answer a family about either.';


--
-- Name: FUNCTION get_product_groups_with_details(p_product_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_product_groups_with_details(p_product_id uuid) TO service_role;


