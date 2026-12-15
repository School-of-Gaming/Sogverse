-- Database comments say what each object does now and why. This migration
-- re-issues the comments that carried a decision's date or author, or described
-- an earlier version of the schema: four function bodies are re-created with
-- only their comment lines changed, and twelve COMMENT ON strings are re-issued.
-- It changes no behaviour: every statement, attribute and grant is as it was.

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
             --   * The register marks them PRESENT.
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
  v_back_date      date;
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
  -- went: up to the instant it ended, and no further, so a family reads
  -- reports up to the day they left. A seat that ends ends its
  -- placement at the same instant, so an enrollment with no live seat stops
  -- where its last placed seat ended. Not raised to a subscription's
  -- paid-through date: a seat Stripe cancels ends at its cancel_at anyway, and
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
  -- `canceling` subscription's cancel_at on the seat the page's placement
  -- belongs to, the instant Stripe ends it and the family's access ends, which
  -- the page also reads (as its access-until) to clamp the list. NULL on
  -- anything else, which leaves the horizon as it is.
  SELECT (fs.cancel_at AT TIME ZONE p.timezone)::date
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

  -- The product-local date of the first session back from a pause of the
  -- page's seat, so a long pause's plan still names the session after it.
  -- NULL when there is none, which leaves the horizon as it is; an ended
  -- placement's seat has no pause still to end.
  IF v_access_end IS NULL THEN
    SELECT (public.seat_first_session_back_at(v_seat_id) AT TIME ZONE p.timezone)::date
      INTO v_back_date
      FROM public.products p WHERE p.id = v_product_id;
  END IF;

  -- The plan's span, which the holiday breaks share: the product's start to
  -- its horizon for THIS group, raised to the paid-through date and to the
  -- first session back.
  SELECT p.start_date INTO v_start_date
    FROM public.products p WHERE p.id = v_product_id;
  v_horizon := public.session_plan_horizon(
    v_product_id, v_group_id, GREATEST(v_paid_through, v_back_date)
  );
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
  -- Each plan row says whether the page's seat is paused throughout it
  -- (seat_paused_throughout): listed, shown as paused, not joined.
  SELECT COALESCE(
           jsonb_agg(
             planned.entry || jsonb_build_object(
               'paused', public.seat_paused_throughout(
                           v_seat_id,
                           (planned.entry->>'starts_at')::timestamptz,
                           (planned.entry->>'ends_at')::timestamptz
                         )
             )
             ORDER BY planned.ord
           ),
           '[]'::jsonb
         )
    INTO v_planned
    FROM jsonb_array_elements(v_planned) WITH ORDINALITY AS planned(entry, ord);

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

CREATE OR REPLACE FUNCTION public.set_group_session_notes(p_group_id uuid, p_session_date date, p_report text, p_gedu_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_session_id uuid;
  v_uid        uuid := (SELECT auth.uid());
  v_row        public.group_sessions;
BEGIN
  -- An admin, or a gedu. Written as one guard call rather than a branch around
  -- one because the authorization spine reads the guard only as the body's
  -- first statement.
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- The assignment half of the gate, which is what an admin is exempt from.
  -- Everything below it applies to both callers identically.
  IF NOT public.is_admin() AND NOT public.gedu_writes_group_session(p_group_id, p_session_date) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT public.group_session_date_is_writable(p_group_id, p_session_date) THEN
    RAISE EXCEPTION 'No scheduled session on % for this group', p_session_date
      USING ERRCODE = 'check_violation';
  END IF;

  v_session_id := public.ensure_group_session(p_group_id, p_session_date);

  UPDATE public.group_sessions
     SET report     = NULLIF(btrim(COALESCE(p_report, '')), ''),
         gedu_note  = NULLIF(btrim(COALESCE(p_gedu_note, '')), ''),
         updated_by = v_uid
   WHERE id = v_session_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'id',           v_row.id,
    'group_id',     v_row.group_id,
    'session_date', v_row.session_date,
    'starts_at',    v_row.starts_at,
    'ends_at',      v_row.ends_at,
    'report',       v_row.report,
    'gedu_note',    v_row.gedu_note
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.set_site_notes(p_location_id uuid, p_public_note text, p_gedu_note text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_public_note text;
  v_gedu_note   text;
  v_address     text;
BEGIN
  PERFORM public.assert_role(
    CASE WHEN public.is_admin() THEN 'admin' ELSE 'gedu' END::public.user_role
  );

  -- "You run something at this building now" — the site-scoped analogue of the
  -- assignment check, read from current periods only, and the half an admin is
  -- exempt from.
  IF NOT public.is_admin() AND NOT EXISTS (
    SELECT 1
      FROM public.gedu_group_assignments ga
      JOIN public.products p ON p.id = ga.product_id
     WHERE ga.gedu_id     = (SELECT auth.uid())
       AND ga.ended_at IS NULL
       AND p.location_id  = p_location_id
       AND p.delivery_mode <> 'online'
  )
  -- The substitution branch, shaped like the assignment one above rather than borrowed
  -- from a group predicate: the question this function asks is about a BUILDING,
  -- so the substitution arm is "I hold a live substitution on some group of a product
  -- held at this site, in person or hybrid". A sub sees everything the
  -- main gedu sees, and a site note is low-risk enough not to earn a special
  -- case of its own.
  AND NOT EXISTS (
    SELECT 1
      FROM public.product_groups g
      JOIN public.products p2 ON p2.id = g.product_id
     WHERE p2.location_id = p_location_id
       AND p2.delivery_mode <> 'online'
       AND public.gedu_substitutes_group(g.id)
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  v_public_note := NULLIF(btrim(COALESCE(p_public_note, '')), '');
  v_gedu_note   := NULLIF(btrim(COALESCE(p_gedu_note, '')), '');

  INSERT INTO public.site_details (location_id, address, notes)
  VALUES (p_location_id, NULL, v_public_note)
  ON CONFLICT (location_id) DO UPDATE
    -- `address` is deliberately absent from this SET list: whatever an admin
    -- put there stays there.
    SET notes = EXCLUDED.notes
  RETURNING address INTO v_address;

  INSERT INTO public.site_staff_details (location_id, notes)
  VALUES (p_location_id, v_gedu_note)
  ON CONFLICT (location_id) DO UPDATE
    SET notes = EXCLUDED.notes;

  RETURN jsonb_build_object(
    'location_id', p_location_id,
    'address',     v_address,
    'public_note', v_public_note,
    'gedu_note',   v_gedu_note
  );
END;
$$;

COMMENT ON FUNCTION public.can_read_product(p_product_id uuid) IS 'Read predicate behind the products SELECT policy and the seven satellite tables that defer to it: translations, prices, schedule slots, marketing consents, gamer photo consents, required consents, holiday calendars. True for ANY product that exists; false only for an id no product has. Every product is readable by direct link forever, because a parent following a link to a term that ended should land on the product''s page and read that it is over, with the product''s own picture in the link preview, rather than meet a not-found page and the site''s default card — and the crawler that renders that preview holds no session either. is_visible governs LISTING alone — the browse queries apply it, alongside their own date filters — so a finished or unlisted product is absent from the shop and present at its URL. Whether a place can be BOUGHT is decided somewhere else entirely: the term dates, the seat cap and the registration window. It has no arm for an admin, a party to a seat or a waitlist entry, or an assigned gedu: with the answer true for every product none of them could decide anything, and a security predicate whose branches cannot decide is one the next reader has to reason about for nothing. It remains a function rather than a USING (true) written into each policy, so those eight policies keep ONE predicate to tighten if product reads are ever narrowed, and it remains SECURITY DEFINER because it runs inside the products SELECT policy and must not depend on the caller''s own RLS.';

COMMENT ON FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) IS 'One row per gedu seat for the dashboard cards — a CURRENT assignment period, a substitution date, a trainee seat, or a group the gedu was taken off and still holds through an ended assignment in its window — group name, that group''s participant count, the venue name on in-person and hybrid products, and how many past sessions still need attention. A finished session on or after the epoch counts until ALL of: the register is in, a family-facing report is written, the mail telling the families it is there has been sent, and — on the run''s FINAL session of a product with requires_gamer_creations set — every member on that session''s register whom it marks present and who is still in the group has at least one creation. A session''s REGISTER is everybody placed in the group at some point during it — group_placements_during over group_session_starts_at and group_session_ends_at — whether or not they are in the group now, so a member who has since left or moved is still owed on the sessions they were placed for, and one placed after a session is not. The register condition compares the marks of the members on the register against how many it holds. group_participant_count is the register of the session the card''s Join names, by the same overlap rule (group_session_register_size; a seat may be held by an adult as well as by a child): the group''s next session (group_next_session_date) on an assignment or trainee row, the substituted date on a substitution row, and the latest session still open to the gedu on an ended_assignment row — one rule for every product, so on a club it is the group now unless somebody joins or leaves before that session, and on a product selling seats by session it is the seats booked for that date; 0 when the row names no session, a run that has ended or whose every session ahead is cancelled. The empty-group exemption is: an occurrence whose register is empty owes nothing at all, so a group whose first members were placed after its first sessions had run owes no register, report or mail for those sessions. The report and mail conditions are unscoped because a session owes those whoever was in the room. The creations condition is scoped by the same register, so a seat placed into the group after the final session owes nothing; narrowed to the members that register marks PRESENT, because a gamer marked absent made nothing, and an unmarked one owes nothing either, which leaves no hole because the register condition keeps the session owed until everybody on it has a mark; and narrowed to members still in the group, because a creation can be filed only for one (set_gamer_group_creations): a member who has left owes nothing. The final session is group_final_session_date: the last planned date on or before end_date that the group has not cancelled, derived rather than stored — so a cancelled last session hands the creations condition to the one before it; an open-ended product (end_date NULL) has none and therefore never owes creations, which is documented behaviour rather than an error. A gedu owes only the occurrences they were EXPECTED at (gedu_is_expected_at_session): inside an assignment period of theirs on the group or the date they substitute, and never a date they filed a non-withdrawn request on — so a gedu added mid-run owes nothing from before their period began and one taken off nothing from after it ended. A CANCELLED occurrence is never owed, by group_session_is_cancelled — including a cancelled record the schedule no longer projects, which the stored-row arm would otherwise reach: nothing ran, and a record kept under a cancellation is frozen. The badge''s unit is the SESSION: it counts sessions needing attention, and the final one simply has one more way to need it. The enforcement epoch travels in as an argument because it is a code constant, not a column. This count has a twin in TypeScript — the gedu feed''s entry-state derivation, which answers the same question for one card — and the two must be changed together, on all four conditions, on who a session is for (the TS twin applies the same overlap rule to the placement periods get_gedu_group_feed carries), which scopes two of them, on the present mark the creations condition adds, and on whether the viewer was expected at it. A SECOND KIND OF SEAT feeds the same machinery: a `substitution` row per substitution date, carrying `kind` and `substitution_date`, whose owed count is the same four conditions applied to a set of one occurrence — so it is 0 or 1 and never a term''s worth. That arm asks gedu_holds_unexpired_substitution rather than gedu_substitutes_session: the card stands from approval, where the workspace behind it opens 48 hours before the substituted session, and a card that waited for the workspace would hide from a sub the afternoon they had agreed to take. A substitution still locked owes nothing by construction, because every occurrence this count ranges over has already ended. A FOURTH KIND, `ended_assignment`: a row per group on which gedu_unexpired_ended_assignment_dates is non-empty — the gedu held it in an ended period, holds no current one, is still certified, and some session they were expected at there still has its substitute window open — with substitution_date null, whose owed count is the same four conditions over just those still-open sessions. A THIRD KIND, `trainee`: a row per gedu_group_trainees seat with substitution_date null, the group name, participant count and venue name like an assignment row, and an attention_count that is always 0 — what a session owes is the staff''s work, so no staff-only aggregate is computed for a trainee seat.';

COMMENT ON FUNCTION public.get_chat_channel_roster(p_channel_id uuid) IS 'The accounts a channel can name: the group''s active seat-holders, the product''s assigned gedus, and everyone who has a message in the channel — that last clause is what keeps a departed member''s name on the words they left behind, and how a covering gedu or an admin becomes mentionable the moment they send. First name, role and is_trainee only; nothing else about anybody. is_trainee is true for a trainee of the channel''s group when the CALLER moderates the channel or is themselves a trainee of that group (so a trainee sees the tag on their own row and on a fellow trainee''s), and false for everyone otherwise: a trainee''s role is gedu, and a family is never told the difference. Membership-scoped on is_chat_channel_member. Exists because `profiles` RLS correctly refuses cross-participant reads, and persisted history has to name people who are not in the call. ORDERED BY PROFILE ID and that is a contract: mention resolution settles two accounts sharing a name by list position, and the composer and the in-place editor must be handed the same array in the same order or one typed name would mean two different people.';

COMMENT ON FUNCTION public.gedu_substitutes_group(p_group_id uuid) IS 'Internal-by-intent predicate: does the CALLER hold a TEMPORARY seat on this group — a live substitution on ANY of its dates (an EXISTS over gedu_substitutes_session, so the access window has exactly one definition), or an ENDED assignment still in its window on any of its dates (gedu_unexpired_ended_assignment_dates, which closes on the same window end and on the same certification test, so decertifying ends both kinds)? This is the arm added to every GROUP-WIDE gate on gedu_group_assignments — the workspace, the feed, notes, roster, member flair, the game-account editors and the site notes — on the rule that a sub sees everything the main gedu sees for as long as their window is open, and that a gedu taken off a group is treated like one. It is NOT the arm used by the two date-scoped exceptions (the voice room and the family report mail): the voice room is current-only for an ended gedu, and the report mail asks about the claimed date itself. EXPOSED TO `authenticated`, unlike the other substitution predicates, and for one reason: the gedus_read_assigned_groups policy on product_groups calls it, and an RLS policy is evaluated as the querying role, so it cannot call a private helper. Inlining the EXISTS instead would have needed a table SELECT grant AND a read policy on session_substitution_requests — strictly more Data API surface than one boolean. Self-scoping: it answers only about the caller, no argument can name a different asker, and it is total, so a USING clause is never handed a three-valued answer.';

COMMENT ON FUNCTION public.set_site_notes(p_location_id uuid, p_public_note text, p_gedu_note text) IS 'Write a site''s shared family note and its gedu note. The venue ADDRESS is not a parameter and is never touched — it belongs to the location record and is an admin''s to edit through the location itself. Open to an ADMIN, or to a gedu who currently teaches on a product held at that site (a current assignment period) — in person or hybrid, the two delivery modes with a site, a hybrid product''s gedu included although they join it online. Last-write-wins on the notes, across products. A live SUBSTITUTION on any group of such a product passes the site half too. The arm is location-shaped like the assignment one beside it rather than borrowed from a group predicate, because the question this function asks is about a BUILDING. It is the rule that a sub sees everything the main gedu sees, applied to the lowest-risk write on the surface, which is one fewer special case than carving it out would be.';

COMMENT ON COLUMN public.user_list_entries.linked_gamers IS 'This family''s children, oldest first, as a JSON array of objects carrying id, first_name, last_name, email, email_verified_at, role, created_at and sign_in — everything the two list surfaces render or gate on per child, including the sign-in mode, so the list needs no per-gamer lookup after it. Empty array, never NULL. A child the caller''s RLS cannot see is simply absent, so an array is never a claim about somebody the caller could not have read directly.';

COMMENT ON TABLE public.group_session_images IS 'The photos attached to one session''s report — mostly in-game screenshots. One row per upload, and the row''s id is also the object''s name in the public `session-images` bucket (`<id>.jpg`), which is why there is no path column: it would restate the primary key. The name is a random UUID rather than a content hash on purpose — the unguessable name IS the access control (the bucket is public, so a photo is unlisted rather than private: whoever holds its URL can fetch it), and per-upload identity means deleting one report''s photo can never collide with another report that attached identical bytes. Dedup is a non-goal. RLS on with ZERO policies and no grant to `authenticated`: the same posture group_sessions itself carries, so the two RPCs below are the only way in and a grant added by accident still fails closed. A photo lives exactly as long as its report — removed by a gedu or an admin, or CASCADEd away when the session row goes — and there is no timer, no reaper and no scheduled job.';

COMMENT ON TRIGGER trg_set_location_depth ON public.locations IS 'Keeps locations.depth equal to the ancestor-chain length: 0 when parent_id is NULL, parent.depth + 1 otherwise. Fires on every INSERT and UPDATE so the column cannot be forged from outside. LIMIT, stated so nobody assumes otherwise: a FOR EACH ROW trigger corrects the row it is handed and cannot re-depth that row''s descendants, so re-parenting a node that HAS descendants would leave their depth stale. Nothing does that — nothing above `site` is ever created or moved by the application, sync never reparents without a human widening the migration by hand, and the FI/FR cutover re-parents only sites, which are leaves. Anything that reparents a non-leaf must recompute depth for every descendant of the moved node, parents before children.';

COMMENT ON COLUMN public.product_translations.voice_join_instructions IS 'PUBLIC TO EVERYONE, LOGGED-OUT VISITORS INCLUDED. product_translations carries a table-level SELECT grant for anon and its read policy admits the translations of every product, so anybody can read these instructions through the Data API without an account or a seat. That is a KNOWN AND ACCEPTED RISK: do not write anything here that must stay private. How to join the product''s sessions in this locale when the product''s voice_room_mode is none, as plain text the team writes per locale; NULL where this locale has none, never blank. A reader is shown one locale''s version through the app''s translation picker, like the rest of the row. create_product and update_product refuse mode none with instructions in no translation, and instructions in any translation under another mode — a rule across two tables, so it is theirs rather than a CHECK. A STOPGAP like products.external_voice_url, to be removed with the none mode once Sogverse rooms can hold more than 50 people — see docs/investigations/voice-room-scale.md.';

COMMENT ON COLUMN public.products.invoice_customer_id IS 'The Fennoa customer this municipality club is invoiced to, or NULL where nobody has said yet. Per CLUB rather than per municipality on purpose: one city can be two customers (library clubs and school clubs under two agreements) and an association can be the customer for clubs running in a municipality it is not, so this may NEVER be derived from location_id. Nullable and refused later, exactly like municipality_fee_cents: a club is created before anybody has agreed who pays for it, so the invoicing page is what flags a club with no customer and blocks its file. Restricted to municipality clubs by chk_products_invoice_customer_only_for_muni, the same shape the fee column carries. ON DELETE RESTRICT, which is what makes "no delete in v1" free: a customer a club points at cannot be removed. NOTE ON EXPOSURE: `products` carries a table-level SELECT grant for `anon`, so this column joins the set an unauthenticated reader can select — a known and accepted exposure for the fee columns already, and what leaks is an opaque id, since invoice_customers itself is admin-only and holds everything that would say who the customer is.';

COMMENT ON COLUMN public.products.external_voice_url IS 'PUBLIC TO EVERYONE, LOGGED-OUT VISITORS INCLUDED. products carries a table-level SELECT grant for anon and its read policy admits every product, so anybody can read this link through the Data API without an account, a seat or a session window. That is a KNOWN AND ACCEPTED RISK: the meeting is marketed publicly anyway. Do not put a link here that must stay private. The meeting a family is sent to when voice_room_mode is external, and NULL otherwise (chk_products_external_voice_url_iff_external, which also requires an http or https address so a javascript: or mistyped value cannot be stored). Admin-supplied and otherwise unrestricted: any meeting service will do. A STOPGAP for audiences larger than a Sogverse room holds; remove the column, with the external mode, once Sogverse rooms can hold more than 50 people — see docs/investigations/voice-room-scale.md.';

COMMENT ON CONSTRAINT chk_session_feedback_answers_shape ON public.session_feedback IS 'The shape of `answers`, and only the shape: a JSON object, at most 32 entries, every value an integer from 1 to 5. The value clause is jsonpath in STRICT mode on purpose — lax mode auto-unwraps arrays, so `{"k": [3]}` and `{"k": []}` would both pass as levels. Keys are deliberately unconstrained: a statement is added or retired in the code catalogue with no migration, and this constraint is the bound on that freedom.';
