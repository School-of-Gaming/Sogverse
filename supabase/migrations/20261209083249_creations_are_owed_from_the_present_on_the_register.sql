-- A flagged run's final session owes a creation only from the members on its
-- register whom that register marks present and who are still in the group.
--
-- Two changes to gedu_assignment_summaries' creations condition met here: the
-- register became the members placed in the group at some point during the
-- session (group_placements_during), narrowed to those in it now
-- (group_members_now); and, by owner ruling 2026-12-08, a gamer marked absent
-- at the final session — or not marked yet — owes no creation, since they made
-- nothing there. Each was written against the schema it landed on, so the
-- definition that holds both is written here, after both. The gedu feed's
-- entry-state derivation, the TypeScript twin of this count, asks the same
-- three questions.
--
-- The body is otherwise unchanged, and the product flag's comment follows the
-- rule. CREATE OR REPLACE keeps the function's privileges as they were.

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
               -- Which kind of seat this row is, and on which date when it is a
               -- substitution. The dashboard rollup keys on (product, group) and a
               -- substitution card's identity is (group, date) — one card per substituted
               -- date, standing from approval until the substitution expires.
               'kind',                    a.kind,
               'substitution_date',            a.substitution_date,
               -- The count is every seat in the group now (group_members_now),
               -- and one of those can be an adult — which is why it is named
               -- for the participant rather than for a gamer.
               --
               -- It is the WHOLE group now and stays that way. "How many
               -- gamers are in my group" is a fact about the group today, not
               -- about any one occurrence — the per-occurrence expected size
               -- that condition (1) uses is derived separately below and must
               -- never be routed through this value.
               'group_participant_count', roster.roster_size,
               'site_name',               site.name,
               'attention_count',         COALESCE(owed.owed_count, 0)
             )
             ORDER BY g.name, a.kind, a.substitution_date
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

      CROSS JOIN LATERAL (
        SELECT COUNT(*)::integer AS roster_size
          FROM public.group_members_now(g.id)
      ) AS roster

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
          -- resolved here.
          --
          -- Separate from roster.roster_size on purpose: that one is the
          -- group now and answers the dashboard card's headcount, which is not
          -- a per-occurrence question. This one also answers the empty-group
          -- exemption below, which is.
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


COMMENT ON FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) IS 'One row per gedu seat for the dashboard cards — a CURRENT assignment period, a substitution date, a trainee seat, or a group the gedu was taken off and still holds through an ended assignment in its window — group name, that group''s participant count (the seats in it now, group_members_now — a seat may be held by an adult as well as by a child), the venue name on in-person and hybrid products, and how many past sessions still need attention. A finished session on or after the epoch counts until ALL of: the register is in, a family-facing report is written, the mail telling the families it is there has been sent, and — on the run''s FINAL session of a product with requires_gamer_creations set — every member on that session''s register whom it marks present and who is still in the group has at least one creation. A session''s REGISTER is everybody placed in the group at some point during it — group_placements_during over group_session_starts_at and group_session_ends_at — whether or not they are in the group now, so a member who has since left or moved is still owed on the sessions they were placed for, and one placed after a session is not. The register condition compares the marks of the members on the register against how many it holds. group_participant_count deliberately keeps measuring the whole group now — a card''s headcount is not a per-occurrence question. The empty-group exemption is: an occurrence whose register is empty owes nothing at all, so a group whose first members were placed after its first sessions had run owes no register, report or mail for those sessions. The report and mail conditions are unscoped because a session owes those whoever was in the room. The creations condition is scoped by the same register, so a seat placed into the group after the final session owes nothing; narrowed to the members that register marks PRESENT (owner ruling, 2026-12-08), because a gamer marked absent made nothing, and an unmarked one owes nothing either, which leaves no hole because the register condition keeps the session owed until everybody on it has a mark; and narrowed to members still in the group, because a creation can be filed only for one (set_gamer_group_creations): a member who has left owes nothing. The final session is group_final_session_date: the last planned date on or before end_date that the group has not cancelled, derived rather than stored — so a cancelled last session hands the creations condition to the one before it; an open-ended product (end_date NULL) has none and therefore never owes creations, which is documented behaviour rather than an error. A gedu owes only the occurrences they were EXPECTED at (gedu_is_expected_at_session): inside an assignment period of theirs on the group or the date they substitute, and never a date they filed a non-withdrawn request on — so a gedu added mid-run owes nothing from before their period began and one taken off nothing from after it ended. A CANCELLED occurrence is never owed, by group_session_is_cancelled — including a cancelled record the schedule no longer projects, which the stored-row arm would otherwise reach: nothing ran, and a record kept under a cancellation is frozen. The badge''s unit is the SESSION: it counts sessions needing attention, and the final one simply has one more way to need it. The enforcement epoch travels in as an argument because it is a code constant, not a column. This count has a twin in TypeScript — the gedu feed''s entry-state derivation, which answers the same question for one card — and the two must be changed together, on all four conditions, on who a session is for (the TS twin applies the same overlap rule to the placement periods get_gedu_group_feed carries), which scopes two of them, on the present mark the creations condition adds, and on whether the viewer was expected at it. A SECOND KIND OF SEAT feeds the same machinery: a `substitution` row per substitution date, carrying `kind` and `substitution_date`, whose owed count is the same four conditions applied to a set of one occurrence — so it is 0 or 1 and never a term''s worth. That arm asks gedu_holds_unexpired_substitution rather than gedu_substitutes_session: the card stands from approval, where the workspace behind it opens 48 hours before the substituted session, and a card that waited for the workspace would hide from a sub the afternoon they had agreed to take. A substitution still locked owes nothing by construction, because every occurrence this count ranges over has already ended. A FOURTH KIND, `ended_assignment`: a row per group on which gedu_unexpired_ended_assignment_dates is non-empty — the gedu held it in an ended period, holds no current one, is still certified, and some session they were expected at there still has its substitute window open — with substitution_date null, whose owed count is the same four conditions over just those still-open sessions. A THIRD KIND, `trainee`: a row per gedu_group_trainees seat with substitution_date null, the group name, participant count and venue name like an assignment row, and an attention_count that is always 0 — what a session owes is the staff''s work, so no staff-only aggregate is computed for a trainee seat.';


COMMENT ON COLUMN public.products.requires_gamer_creations IS 'Does this product contractually require a creation from every member? An ADMIN decision, deliberately not derived from `topic`: not every roblox_studio product is Roblox-sponsored, so a contract obligation is stated rather than inferred. STAFF-FACING ONLY — a family sees nothing different on a flagged product, and no family document carries this column. What it changes is SIGNALS, never the authoring surface: adding a creation is the same gesture on every product, and the flag only makes the final session''s completeness gain a fourth condition (every member on the final session''s register whom it marks present and who is still in the group has at least one creation) beside attendance, the report and the report mail. Defaults false, so flagging a product IS the opt-in and no epoch gating is needed. An open-ended product (end_date NULL) may be flagged and never owes, because it has no final session.';
