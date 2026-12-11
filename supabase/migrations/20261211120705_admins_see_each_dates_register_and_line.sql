-- On a product selling seats by session, each date is a session of its own:
-- its seats, its line and its offers. The bookable dates carry their line's
-- size beside their seat count, the admin's sessions board reads each upcoming
-- date whole — who is booked, who waits and in what order — and the dashboard
-- asks of each date, rather than of the product, whether a free seat waits for
-- somebody in its line.

DROP FUNCTION public.get_session_seat_counts(uuid, integer);

CREATE FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer DEFAULT 0) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, waitlist_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         (SELECT public.count_held_seats(p.id, d.starts_at, d.ends_at)
            FROM public.dated_seat_period(p.id, pl.session_date) d),
         -- The date's line: every entry waiting for it, which is open while its
         -- session has not ended, as every session listed here has not.
         (SELECT count(*)::integer
            FROM public.waitlist_entries w
           WHERE w.product_id = p.id
             AND w.session_date = pl.session_date
             AND public.waitlist_entry_is_open(w.product_id, w.session_date)),
         public.product_session_is_cancelled(p.id, pl.session_date)
    FROM public.products p
         -- The list's end: the booking horizon, and the admin's later weeks.
   CROSS JOIN LATERAL (
         SELECT now() + public.trial_booking_horizon()
                      + make_interval(weeks => p_weeks_past_horizon) AS ends_at
         ) AS span
   CROSS JOIN LATERAL public.planned_session_dates(
           p.id,
           (now() AT TIME ZONE p.timezone)::date,
           (span.ends_at AT TIME ZONE p.timezone)::date
         ) AS pl
   WHERE p.id = p_product_id
     AND public.sells_seats_by_session(p.product_type)
         -- A session under way can still be booked: booking a date closes when
         -- its session ends, or at the end of its day when it runs past
         -- midnight (dated_booking_closes_at).
     AND public.dated_booking_closes_at(p.id, pl.session_date) > now()
     AND pl.starts_at <= span.ends_at
   ORDER BY pl.starts_at;
$$;

COMMENT ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) IS 'The dates a product selling seats by session (sells_seats_by_session) can be booked for now: every planned session (planned_session_dates) from the product-local today whose booking has not closed (dated_booking_closes_at) — one under way included, since booking a date closes when its session ends, or at the end of its product-local day when the session runs past midnight — and starts no later than trial_booking_horizon() from now, the window create_booking admits; or, for the admin enrolling a gamer, who has no horizon, p_weeks_past_horizon weeks later than that (0, the default, is the family''s window). Each comes with its date, its instants, held_count — the seats held on the date (count_held_seats over its product-local day, dated_seat_period), which is what its seat cap is measured against — waitlist_count, the open entries waiting for the date (waitlist_entry_is_open), and cancelled, whether every group has it off (product_session_is_cancelled), which booking refuses. The date is the product''s own key: a viewer in another zone books it as listed. No rows for any other product. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included, and the span is the plan''s own, clamped where planned_session_dates clamps it. A live view subscribes to product_seat_changes and reads this again.';

REVOKE ALL ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO anon;
GRANT EXECUTE ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_session_seat_counts(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;

CREATE FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer DEFAULT 0) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_seat_count integer;
  v_sessions   jsonb;
BEGIN
  PERFORM public.assert_admin();

  SELECT seat_count INTO v_seat_count
    FROM public.products
   WHERE id = p_product_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found' USING ERRCODE = 'P0002';
  END IF;

  -- One document per date an admin can book (get_session_seat_counts: every
  -- planned session that has not ended, to the booking horizon and the weeks
  -- past it asked for), with the counts it already carries. A product that
  -- does not sell seats by session lists none.
  SELECT COALESCE(jsonb_agg(
           jsonb_build_object(
             'session_date',   sc.session_date,
             'starts_at',      sc.starts_at,
             'ends_at',        sc.ends_at,
             'seat_count',     v_seat_count,
             'cancelled',      sc.cancelled,
             'held_count',     sc.held_count,
             'waitlist_count', sc.waitlist_count,
             -- The open offers standing on the date's line: an admin reads them
             -- beside the free seats, as the dashboard does.
             'live_offer_count', (
               SELECT count(*)::integer
                 FROM public.waitlist_entries po
                WHERE po.product_id = p_product_id
                  AND po.session_date = sc.session_date
                  AND public.waitlist_entry_is_open(po.product_id, po.session_date)
                  AND po.seat_offer_sent_at IS NOT NULL
                  AND public.seat_offer_deadline(po) > now()
             ),
             -- Who is booked: the seats held on the date (is_held_seat), the
             -- seats its held_count counts, each with the person the groups
             -- panel draws and the group it is placed in now, if any.
             'register', COALESCE((
               SELECT jsonb_agg(
                        public.group_panel_person_document(s.participant_id, s.customer_id)
                        || jsonb_build_object(
                             'seat_id',         s.id,
                             'enrollment_id',   s.enrollment_id,
                             'seat_started_at', s.started_at,
                             'start_cause',     s.start_cause,
                             'group_id', (
                               SELECT sp.group_id
                                 FROM public.seat_placements sp
                                WHERE sp.seat_id = s.id
                                  AND public.is_held_placement(sp.ended_at)
                                ORDER BY sp.started_at DESC
                                LIMIT 1
                             )
                           )
                        ORDER BY s.created_at, s.id
                      )
                 FROM public.seats s
                WHERE s.product_id = p_product_id
                  AND s.session_date = sc.session_date
                  AND public.is_held_seat(s.ended_at)
             ), '[]'::jsonb),
             -- Who waits: the date's open line in its order, each with its
             -- place in it and the offer it holds.
             'waitlist', COALESCE((
               SELECT jsonb_agg(
                        public.group_panel_person_document(w.participant_id, w.customer_id)
                        || jsonb_build_object(
                             'waitlist_entry_id',             w.id,
                             'session_date',                  w.session_date,
                             'waitlisted_at',                 w.waitlisted_at,
                             'waitlist_position',             public.waitlist_position(w.id),
                             'seat_offer_sent_at',            w.seat_offer_sent_at,
                             'seat_offer_expiry_notified_at', w.seat_offer_expiry_notified_at,
                             'seat_offer_deadline',           public.seat_offer_deadline(w)
                           )
                        ORDER BY w.waitlisted_at, w.id
                      )
                 FROM public.waitlist_entries w
                WHERE w.product_id = p_product_id
                  AND w.session_date = sc.session_date
                  AND public.waitlist_entry_is_open(w.product_id, w.session_date)
             ), '[]'::jsonb)
           )
           ORDER BY sc.starts_at
         ), '[]'::jsonb)
    INTO v_sessions
    FROM public.get_session_seat_counts(p_product_id, p_weeks_past_horizon) sc;

  RETURN jsonb_build_object(
    'product_id', p_product_id,
    'sessions',   v_sessions
  );
END;
$$;

COMMENT ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) IS 'Admin-gated read behind the sessions board of a product selling seats by session: {product_id, sessions}, one document per date an admin can book — every planned session that has not ended, to the booking horizon and p_weeks_past_horizon weeks past it (get_session_seat_counts) — soonest first, and none for any other product. Each carries session_date, starts_at, ends_at, seat_count (the product''s cap, which is per date), cancelled (every group has it off), held_count, waitlist_count, live_offer_count (open entries of the date holding an offer still live, seat_offer_deadline), its register — the seats held on the date (is_held_seat), in the order they were written, each the groups panel''s person document (group_panel_person_document) with seat_id, enrollment_id, seat_started_at, start_cause and group_id, the group its placement holding a place is in, NULL in the unassigned inbox — and its waitlist — the date''s open entries (waitlist_entry_is_open) in line order, each the same person document with waitlist_entry_id, session_date, waitlisted_at, waitlist_position (waitlist_position), seat_offer_sent_at, seat_offer_expiry_notified_at and seat_offer_deadline. An unknown product raises P0002. SECURITY DEFINER because the seats, entries and people of every family on the product are not an admin''s to read row by row through this one call otherwise; the assert_admin() first statement is what authorizes it.';

REVOKE ALL ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_product_sessions_board(p_product_id uuid, p_weeks_past_horizon integer) TO service_role;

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
                            jsonb_build_object('id', g.id, 'name', g.name)
                            ORDER BY g.name, g.id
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
                            jsonb_build_object('id', g.id, 'name', g.name)
                            ORDER BY g.name, g.id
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

COMMENT ON FUNCTION public.get_admin_dashboard() IS 'The whole admin dashboard in one document: the Gedu tasks (one entry per Gedu who is uncertified or whose team profile is marked ready and not yet public, never two entries for one Gedu), live products carrying at least one ops issue, and the calendar facts the schedule and coming-up feed resolve weeks from. Admin-only, guard-first on assert_admin. Each Gedu task carries certification, NULL once the Gedu is certified and otherwise the standings the decision is made against, and team_profile_awaiting_review, true while the Gedu''s team profile is marked ready (opted_in) and not yet public (approved); an admin''s own team profile is never listed. The certification standings are contract_accepted_at — when they accepted the current gedu contract, or NULL — which informs the certification decision without gating it; that standing is judged on the version''s BASE, so either equally binding language of the current version counts, and a candidate holding both carries the earlier of the two signatures. Beside it is criminal_record_check_at — when an admin recorded seeing their criminal record extract, or NULL — which informs the same decision on the same terms and gates nothing either; the flag beside it is not shipped because the stamp is non-NULL exactly when the flag is true. The waitlist attention item asks whether there is something for an admin to DO rather than what state the product is in: an open seat that already carries a live seat offer is subtracted, so a product whose every open seat has been offered drops out of the queue, and a decline or an expiry raises it again on its own. The count rides in the emitted object as live_offer_count so the page can explain the absence. On a product selling seats by session the item is NULL, since its cap and its lines are per date, and dated_waitlist asks the same question of each date a family can book (get_session_seat_counts): one {session_date, starts_at, waitlist_count, open_seats, live_offer_count} per date that is not cancelled, has open entries in its line (waitlist_entry_is_open), a seat free under the cap, and more free seats than live offers, soonest first; it is empty on every other product, and a non-empty one puts the product in the queue. An unstaffed group with NO member now is named too, in its own empty_groups_without_gedu array beside groups_without_gedu, and can put a product in the queue by itself: an admin pre-building next term has not made a mistake, and that reasoning decides the item''s RANK on the page rather than hiding it. The two arrays are disjoint by construction and neither holds a group somebody is currently assigned to — a group whose every assignment period has ended is unstaffed. Both product sections ask effective_status() and nothing else: there is no stored status to pre-filter on, so the derived answer is the only lifecycle test either candidate set makes, and every date window is computed in the product''s own timezone. Each attention candidate also carries missing_invoice_customer — municipality clubs only, true when the club names no Fennoa invoice customer, and false everywhere else by construction because the CHECK forbids the column on any other product type. It puts a club in the queue on its own, exactly as the municipality fee beside it does: the link is nullable because a club is created before anybody has agreed who pays for it, and by the time it starts both the fee and the buyer are meant to be set, so a club still missing one is an admin omission rather than an ordinary state. The two are the bottom of the page''s ranking and sit together there, because both are a blank field on one form with one consequence — a month of invoices that cannot be written for that buyer. Each schedule product also carries group_ids, every group it has, and planned_sessions, planned_group_sessions over its window [product-local today - 30 days, + 4 months) as {session_date, starts_at, ends_at, cancelled_group_ids, held_count} rows, soonest first — held_count being the seats the session''s chip counts against the cap: on a product selling seats by session those held on its date (count_held_seats over dated_seat_period), on any other the product''s held seats — so the page places each session at its start instant and can tell a date every group cancelled from one only some did, and holiday_breaks, holiday_breaks_document over the same window (each break of a calendar the product follows, with its name in every locale and the sessions it withdrew). Product names are shipped as the whole product_translations array because which one to read is a property of the reader, exactly as every other admin surface treats them.';
