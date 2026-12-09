-- A product's seat counts are derived when they are read, and the stored rollup
-- goes. The rollup counted the seats holding their place at the moment of the
-- last write on the product, which held only while no seat ended at an instant
-- still to come; a trial seat is written with its session's end, so after a
-- session the rollup would go on counting its seats until somebody next wrote.
--
-- What the parent-facing counter needs live is not a count but word that one
-- may have changed: its realtime callback only invalidates the query that reads
-- the counts. A count changes only when a seat starts or ends, or a waitlist
-- entry is filed or leaves — a held seat's end passing by the clock is a trial
-- session ending, which leaves every count of a session still ahead as it was
-- — so the counter subscribes to product_seat_changes, a row per product
-- stamped by those writes, public like the rollup was and carrying no count.

-- ---------------------------------------------------------------------------
-- The rollup goes.
-- ---------------------------------------------------------------------------

DROP TRIGGER trg_seats_refresh_counts_ins ON public.seats;
DROP TRIGGER trg_seats_refresh_counts_upd ON public.seats;
DROP TRIGGER trg_seats_refresh_counts_del ON public.seats;
DROP TRIGGER trg_waitlist_entries_refresh_counts_ins ON public.waitlist_entries;
DROP TRIGGER trg_waitlist_entries_refresh_counts_del ON public.waitlist_entries;
DROP TRIGGER trg_products_seed_seat_counts ON public.products;

DROP FUNCTION public.trg_refresh_product_seat_counts();
DROP FUNCTION public.refresh_product_seat_counts(uuid);
DROP FUNCTION public.trg_seed_product_seat_counts();

ALTER PUBLICATION supabase_realtime DROP TABLE public.product_seat_counts;
DROP TABLE public.product_seat_counts;

-- ---------------------------------------------------------------------------
-- The signal the counter subscribes to.
-- ---------------------------------------------------------------------------

CREATE TABLE public.product_seat_changes (
    product_id uuid NOT NULL,
    changed_at timestamp with time zone NOT NULL,
    CONSTRAINT product_seat_changes_pkey PRIMARY KEY (product_id),
    CONSTRAINT product_seat_changes_product_id_fkey FOREIGN KEY (product_id)
      REFERENCES public.products(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.product_seat_changes IS 'Per product, when a seat on it last started or ended or a waitlist entry was last filed or left — word that the product''s seat counts may have changed, for the parent-facing counter to subscribe to live (it is in the supabase_realtime publication) and then read the counts again. It carries no count: the counts are derived when read, by get_product_seat_counts and get_trial_session_seat_counts. Written only by the triggers on seats and waitlist_entries; a product nobody has booked has no row. Public like the counts it announces.';

COMMENT ON COLUMN public.product_seat_changes.changed_at IS 'The clock at the last write that may have changed the product''s counts.';

ALTER TABLE public.product_seat_changes ENABLE ROW LEVEL SECURITY;

CREATE POLICY public_read_product_seat_changes ON public.product_seat_changes
  FOR SELECT TO anon, authenticated USING (true);

GRANT SELECT ON TABLE public.product_seat_changes TO anon;
GRANT SELECT ON TABLE public.product_seat_changes TO authenticated;
GRANT ALL ON TABLE public.product_seat_changes TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.product_seat_changes;

CREATE FUNCTION public.note_product_seat_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_product_id := OLD.product_id;
  ELSE
    v_product_id := NEW.product_id;
  END IF;
  -- A product being deleted takes its seats and entries with it, and its own
  -- row is already gone by the time theirs are: there is nobody left to tell.
  INSERT INTO public.product_seat_changes (product_id, changed_at)
  SELECT p.id, clock_timestamp()
    FROM public.products p
   WHERE p.id = v_product_id
  ON CONFLICT (product_id) DO UPDATE SET changed_at = EXCLUDED.changed_at;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.note_product_seat_change() IS 'Trigger on seats (insert, an end, a delete) and waitlist_entries (insert, delete): stamps the product''s product_seat_changes row with the clock, so the parent-facing counter hears that the counts may have changed. Writes nothing for a product that is being deleted. Granted to nobody.';

REVOKE ALL ON FUNCTION public.note_product_seat_change() FROM PUBLIC;

CREATE TRIGGER trg_seats_note_seat_change
  AFTER INSERT OR DELETE OR UPDATE OF ended_at ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.note_product_seat_change();

CREATE TRIGGER trg_waitlist_entries_note_seat_change
  AFTER INSERT OR DELETE ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.note_product_seat_change();

-- ---------------------------------------------------------------------------
-- The counts, derived when read.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) RETURNS TABLE(product_id uuid, held_count integer, waitlist_count integer)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         public.count_held_seats(p.id, now(), NULL),
         (SELECT COUNT(*)::integer
            FROM public.waitlist_entries w
           WHERE w.product_id = p.id)
    FROM public.products p
   WHERE p.id = ANY (p_product_ids)
   ORDER BY p.id;
$$;

COMMENT ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) IS 'Per product asked for that exists: held_count, the seats holding their place now (count_held_seats from now, open-ended — every seat that holds its place), the number a club''s seat cap is measured against and the parent-facing counter shows; and waitlist_count, its waitlist entries. On a trial held_count is every session still booked ahead, which no cap is measured against; its per-session counts are get_trial_session_seat_counts. SECURITY DEFINER because it is an aggregate over other families'' seats and entries, which no caller may read: it hands back the two numbers alone, identical for every caller, anon included, as the public rollup it replaces did. A live view subscribes to product_seat_changes and reads this again.';

REVOKE ALL ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO anon;
GRANT EXECUTE ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO service_role;

CREATE FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) RETURNS TABLE(session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, held_count integer, cancelled boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT pl.session_date,
         pl.starts_at,
         pl.ends_at,
         public.count_held_seats(p.id, pl.starts_at, pl.ends_at),
         public.product_session_is_cancelled(p.id, pl.session_date)
    FROM public.products p
   CROSS JOIN LATERAL public.planned_session_dates(
           p.id,
           (now() AT TIME ZONE p.timezone)::date,
           ((now() + public.trial_booking_horizon()) AT TIME ZONE p.timezone)::date
         ) AS pl
   WHERE p.id = p_product_id
     AND p.product_type = 'trial'
     AND pl.starts_at > now()
     AND pl.starts_at <= now() + public.trial_booking_horizon()
   ORDER BY pl.starts_at;
$$;

COMMENT ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) IS 'A trial''s sessions a family may book now: every planned session (planned_session_dates) starting after now and no later than trial_booking_horizon() from now — the window create_booking admits — each with held_count, the seats booked on it (count_held_seats over the session''s period, which is what its seat cap is measured against), and cancelled, whether every group has it off (product_session_is_cancelled), which create_booking refuses. No rows for a product that is not a trial. SECURITY DEFINER because the counts are an aggregate over other families'' seats and the cancellations are staff rows: it hands back the plan, the numbers and one flag, identical for every caller, anon included. A live view subscribes to product_seat_changes and reads this again.';

REVOKE ALL ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_trial_session_seat_counts(p_product_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- The admin dashboard reads the counts the same way.
-- ---------------------------------------------------------------------------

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
  --                           switched on. NULL when there is nothing to say.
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
        -- declines, or the five days run out, the live count falls and the flag
        -- comes back on its own — which is exactly why the count is derived
        -- from the stamp rather than stored anywhere.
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
                 AND po.seat_offer_sent_at + interval '5 days' > now()
            ) lo
           WHERE psc.product_id = c.id
             AND c.waitlist_enabled
             AND psc.waitlist_count > 0
             AND c.seat_count IS NOT NULL
             AND psc.held_count < c.seat_count
             AND (c.seat_count - psc.held_count) > lo.n
        ) wl ON true
       WHERE ua.n > 0
          OR jsonb_array_length(gw.items) > 0
          OR jsonb_array_length(eg.items) > 0
          OR wl.open_seats IS NOT NULL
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
  -- {session_date, starts_at, ends_at, cancelled_group_ids}. Cancellation is per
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
                              'cancelled_group_ids', to_jsonb(planned.cancelled_group_ids)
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

-- is_held_seat names the counts by where they are now derived.
COMMENT ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) IS 'Whether a seat whose period ends at p_ended_at holds its place on the product: it has not ended by the clock at the moment of asking (clock_timestamp()) — it is open, or ends at an instant still to come — whether it has started or is still to start. The question capacity and the seat writers'' gates ask: the seat cap and the seat counts read for families (count_held_seats), whether a participant already holds a seat, and the exclusion between a seat and a waitlist entry. A writer asks under the product lock, and its now() is its transaction''s start, which predates the lock, so neither side of the question can be asked of now(). The start is not asked at all: a seat another writer started while this one queued began after this one''s now(), is not yet live to it (is_live_seat), and yet holds its place. The end is asked of the clock: writers stamp an end with their own now(), so a seat another writer ended while this one queued can carry an end later than this one''s now(), and read against now() it would still hold its place — a paid booking confirmed as a duplicate, a rejoin refused, a place counted twice. The clock when asked is past every end a committed writer stamped and every end this transaction stamped itself, so none of those seats holds its place. Readers asking who is in the club now — rosters, access — ask is_live_seat. VOLATILE because it reads the clock.';
