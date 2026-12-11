-- Staff count the next session's register. The headcount on a gedu's dashboard
-- card and on the group header of the workspace is the register of the session
-- the card's Join names — the group's next session, the one in progress or the
-- soonest ahead that the group has not cancelled — read by the overlap rule
-- group_placements_during states. One rule for every product: on a club it is
-- the group now unless somebody joins or leaves before that session, and on a
-- product selling seats by session it is the number booked on that date.

CREATE FUNCTION public.group_next_session_date(p_group_id uuid) RETURNS date
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT planned.session_date
    FROM public.product_groups g
    JOIN public.products p ON p.id = g.product_id
   CROSS JOIN LATERAL public.planned_group_sessions(
         p.id,
         -- The day before the product-local today, so a session still running
         -- past midnight is in.
         (now() AT TIME ZONE p.timezone)::date - 1,
         public.session_plan_horizon(p.id, g.id)
       ) AS planned
   WHERE g.id = p_group_id
     AND NOT (g.id = ANY (planned.cancelled_group_ids))
     -- A session is the next one until its voice window closes, five minutes
     -- after its end: the tail group_open_session_windows uses and
     -- VOICE_CONFIG.SESSION_WINDOW_AFTER_MINUTES twins, so the date is the one
     -- the Join names.
     AND planned.ends_at + interval '5 minutes' > now()
   ORDER BY planned.session_date, planned.starts_at
   LIMIT 1;
$$;

COMMENT ON FUNCTION public.group_next_session_date(p_group_id uuid) IS 'Internal: the date of the group''s next session — the one the Join on its card and its workspace names: the soonest planned session (planned_group_sessions, read from the day before the product-local today to session_plan_horizon for the group) that the group has not cancelled and whose voice window has not closed, five minutes after its end, so a session in progress is still the next one. NULL when no session is ahead: the run has ended, or every session ahead within the horizon is cancelled. The client finds the same session from the same plan (nextRunning in src/lib/planned-sessions.ts). SECURITY INVOKER, reached from inside SECURITY DEFINER readers.';

REVOKE ALL ON FUNCTION public.group_next_session_date(p_group_id uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.group_next_session_date(p_group_id uuid) TO service_role;

CREATE FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) RETURNS integer
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  SELECT COUNT(DISTINCT r.participant_id)::integer
    FROM public.group_placements_during(
           p_group_id,
           public.group_session_starts_at(p_group_id, p_session_date),
           public.group_session_ends_at(p_group_id, p_session_date)
         ) AS r;
$$;

COMMENT ON FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) IS 'Internal: how many people are on the register of the group''s session on a date — everybody placed in the group at some point during it (group_placements_during over group_session_starts_at and group_session_ends_at), counted once each. On a club that is the group now unless somebody joins or leaves before the session; on a product selling seats by session it is the seats booked for that date. 0 for a NULL date, which is how a group with no next session (group_next_session_date) counts. The staff headcount: a gedu''s card and the groups of their workspace. SECURITY INVOKER, reached from inside SECURITY DEFINER readers.';

REVOKE ALL ON FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) TO service_role;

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
               -- The count is the register of the session the card's Join
               -- names (see headcount below), and one of those can be an adult
               -- — which is why it is named for the participant rather than
               -- for a gamer.
               'group_participant_count', headcount.register_size,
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

COMMENT ON FUNCTION public.gedu_assignment_summaries(p_gedu_id uuid, p_epoch_date date) IS 'One row per gedu seat for the dashboard cards — a CURRENT assignment period, a substitution date, a trainee seat, or a group the gedu was taken off and still holds through an ended assignment in its window — group name, that group''s participant count, the venue name on in-person and hybrid products, and how many past sessions still need attention. A finished session on or after the epoch counts until ALL of: the register is in, a family-facing report is written, the mail telling the families it is there has been sent, and — on the run''s FINAL session of a product with requires_gamer_creations set — every member on that session''s register whom it marks present and who is still in the group has at least one creation. A session''s REGISTER is everybody placed in the group at some point during it — group_placements_during over group_session_starts_at and group_session_ends_at — whether or not they are in the group now, so a member who has since left or moved is still owed on the sessions they were placed for, and one placed after a session is not. The register condition compares the marks of the members on the register against how many it holds. group_participant_count is the register of the session the card''s Join names, by the same overlap rule (group_session_register_size; a seat may be held by an adult as well as by a child): the group''s next session (group_next_session_date) on an assignment or trainee row, the substituted date on a substitution row, and the latest session still open to the gedu on an ended_assignment row — one rule for every product, so on a club it is the group now unless somebody joins or leaves before that session, and on a product selling seats by session it is the seats booked for that date; 0 when the row names no session, a run that has ended or whose every session ahead is cancelled. The empty-group exemption is: an occurrence whose register is empty owes nothing at all, so a group whose first members were placed after its first sessions had run owes no register, report or mail for those sessions. The report and mail conditions are unscoped because a session owes those whoever was in the room. The creations condition is scoped by the same register, so a seat placed into the group after the final session owes nothing; narrowed to the members that register marks PRESENT (owner ruling, 2026-12-08), because a gamer marked absent made nothing, and an unmarked one owes nothing either, which leaves no hole because the register condition keeps the session owed until everybody on it has a mark; and narrowed to members still in the group, because a creation can be filed only for one (set_gamer_group_creations): a member who has left owes nothing. The final session is group_final_session_date: the last planned date on or before end_date that the group has not cancelled, derived rather than stored — so a cancelled last session hands the creations condition to the one before it; an open-ended product (end_date NULL) has none and therefore never owes creations, which is documented behaviour rather than an error. A gedu owes only the occurrences they were EXPECTED at (gedu_is_expected_at_session): inside an assignment period of theirs on the group or the date they substitute, and never a date they filed a non-withdrawn request on — so a gedu added mid-run owes nothing from before their period began and one taken off nothing from after it ended. A CANCELLED occurrence is never owed, by group_session_is_cancelled — including a cancelled record the schedule no longer projects, which the stored-row arm would otherwise reach: nothing ran, and a record kept under a cancellation is frozen. The badge''s unit is the SESSION: it counts sessions needing attention, and the final one simply has one more way to need it. The enforcement epoch travels in as an argument because it is a code constant, not a column. This count has a twin in TypeScript — the gedu feed''s entry-state derivation, which answers the same question for one card — and the two must be changed together, on all four conditions, on who a session is for (the TS twin applies the same overlap rule to the placement periods get_gedu_group_feed carries), which scopes two of them, on the present mark the creations condition adds, and on whether the viewer was expected at it. A SECOND KIND OF SEAT feeds the same machinery: a `substitution` row per substitution date, carrying `kind` and `substitution_date`, whose owed count is the same four conditions applied to a set of one occurrence — so it is 0 or 1 and never a term''s worth. That arm asks gedu_holds_unexpired_substitution rather than gedu_substitutes_session: the card stands from approval, where the workspace behind it opens 48 hours before the substituted session, and a card that waited for the workspace would hide from a sub the afternoon they had agreed to take. A substitution still locked owes nothing by construction, because every occurrence this count ranges over has already ended. A FOURTH KIND, `ended_assignment`: a row per group on which gedu_unexpired_ended_assignment_dates is non-empty — the gedu held it in an ended period, holds no current one, is still certified, and some session they were expected at there still has its substitute window open — with substitution_date null, whose owed count is the same four conditions over just those still-open sessions. A THIRD KIND, `trainee`: a row per gedu_group_trainees seat with substitution_date null, the group name, participant count and venue name like an assignment row, and an attention_count that is always 0 — what a session owes is the staff''s work, so no staff-only aggregate is computed for a trainee seat.';


CREATE OR REPLACE FUNCTION public.gedu_assigned_products(p_gedu_id uuid) RETURNS TABLE(group_id uuid, product jsonb, group_count integer, participant_count integer, kind text, substitution_date date, substitution_cancelled boolean, upcoming_sessions jsonb, substitution_starts_at timestamp with time zone, substitution_ends_at timestamp with time zone, last_session_date date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- Four arms, discriminated by `kind`: a CURRENT ASSIGNMENT (one row per
  -- current period, `substitution_date` null), an unexpired SUBSTITUTION (one
  -- row per substituted date, `substitution_date` set), a TRAINEE seat, and an
  -- ENDED ASSIGNMENT still in its window (one row per group). They share every
  -- product fact, which is why they are one RPC — the card the dashboard draws
  -- differs in its chrome, not in the facts it needs — and every arm states the
  -- product through the same shell every substitution surface uses.
  RETURN QUERY
  SELECT
    a.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    -- The register of the session the card's Join names: the group's next.
    public.group_session_register_size(
      a.group_id, public.group_next_session_date(a.group_id)
    ),
    'assignment'::text,
    NULL::date,
    false,
    public.group_upcoming_planned_sessions(a.group_id),
    NULL::timestamptz,
    NULL::timestamptz,
    NULL::date
  FROM public.gedu_group_assignments a
  JOIN public.products p ON p.id = a.product_id
  WHERE a.gedu_id = p_gedu_id
    AND a.ended_at IS NULL

  UNION ALL

  -- The gedu's UNEXPIRED substitutions: one row per substituted (group, date) the gedu
  -- still holds. `gedu_holds_unexpired_substitution` carries the whole of that — it is
  -- keyed to the gedu asked about, requires the holder to still be certified, and applies
  -- the window's END — so nothing here restates any of it. The status test
  -- beside it is not redundant either: it is what makes the join read as "a
  -- substituted request", and the predicate then decides whether it is still
  -- current.
  --
  -- Deliberately NOT gedu_substitutes_session, which would also require the session
  -- to be within 48 hours: this is the row the substitution card on My SOG is drawn
  -- from, and a sub has to see the afternoon they accepted from the moment it
  -- is theirs, not from the moment they can open the group. The workspace the
  -- card links to is the thing that stays shut, and it is gated on
  -- gedu_substitutes_session like every other access surface.
  SELECT
    r.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    -- The register of the substituted session, the one the card names.
    public.group_session_register_size(r.group_id, r.session_date),
    'substitution'::text,
    r.session_date,
    -- Asked of the substituted date itself: the card stands for days after
    -- its date, so the flag has to hold once the date is behind today.
    public.group_session_is_cancelled(r.group_id, r.session_date),
    -- A substitution is one afternoon, not a run: its card and the picker read
    -- the substituted session's own instants below, never the group's plan.
    '[]'::jsonb,
    lower(sw.session_window),
    upper(sw.session_window),
    NULL::date
  FROM public.session_substitution_requests r
  JOIN public.product_groups g ON g.id = r.group_id
  JOIN public.products p       ON p.id = g.product_id
  -- NULL on a date the plan no longer has: the card then states the date alone.
  CROSS JOIN LATERAL public.derive_group_session_window(r.group_id, r.session_date) AS sw(session_window)
  WHERE r.substitute_id = p_gedu_id
    AND r.status     = 'substituted'::public.substitution_request_status
    AND public.gedu_holds_unexpired_substitution(p_gedu_id, r.group_id, r.session_date)

  UNION ALL

  -- The gedu's TRAINEE seats, one row per seat, shaped like an assignment
  -- row. The card links to the trainee's own workspace.
  SELECT
    t.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    public.group_session_register_size(
      t.group_id, public.group_next_session_date(t.group_id)
    ),
    'trainee'::text,
    NULL::date,
    false,
    public.group_upcoming_planned_sessions(t.group_id),
    NULL::timestamptz,
    NULL::timestamptz,
    NULL::date
  FROM public.gedu_group_trainees t
  JOIN public.products p ON p.id = t.product_id
  WHERE t.gedu_id = p_gedu_id

  UNION ALL

  -- The gedu's ENDED assignments still in their window: one row per group,
  -- however many ended periods (a role change) the gedu held it in, dated by
  -- the latest session still open to them. A gedu current on the group gets
  -- no row here: gedu_unexpired_ended_assignment_dates is empty for them.
  SELECT
    e.group_id,
    public.session_product_document(p),
    (
      SELECT count(*)::integer
        FROM public.product_groups pg
       WHERE pg.product_id = p.id
    ),
    -- The register of the latest session still open to the gedu, the one
    -- the card names.
    public.group_session_register_size(e.group_id, last_open.session_date),
    'ended_assignment'::text,
    NULL::date,
    -- A cancelled date never holds the window, so the date below never is.
    false,
    -- The run is no longer theirs: no plan.
    '[]'::jsonb,
    lower(sw.session_window),
    upper(sw.session_window),
    last_open.session_date
  FROM (
    SELECT DISTINCT a.group_id, a.product_id
      FROM public.gedu_group_assignments a
     WHERE a.gedu_id = p_gedu_id
       AND a.ended_at IS NOT NULL
  ) e
  JOIN public.products p ON p.id = e.product_id
  CROSS JOIN LATERAL (
    SELECT max(d.session_date) AS session_date
      FROM public.gedu_unexpired_ended_assignment_dates(p_gedu_id, e.group_id) d
  ) last_open
  CROSS JOIN LATERAL public.derive_group_session_window(e.group_id, last_open.session_date) AS sw(session_window)
  WHERE last_open.session_date IS NOT NULL;
END;
$$;

COMMENT ON FUNCTION public.gedu_assigned_products(p_gedu_id uuid) IS 'Every product the given gedu has a seat on, one row per seat, with the product as session_product_document describes it — the one shell every substitution surface shares, slots included — how many groups it has, and participant_count: the register of the session the row''s card names, by the overlap rule (group_session_register_size; a seat may be held by an adult as well as by a child) — the group''s next session (group_next_session_date) on an assignment or trainee row, the substituted date on a substitution row, and `last_session_date` on an ended_assignment row; one rule for every product, so on a club it is the group now unless somebody joins or leaves before that session, and on a product selling seats by session the seats booked for that date; 0 when the row names no session. FOUR KINDS OF SEAT, discriminated by `kind`: an `assignment` row per CURRENT gedu_group_assignments period, with `substitution_date` null; a `substitution` row per UNEXPIRED substitution date, with `substitution_date` set — a `substituted` request whose holder is still certified and whose window has not closed, which is the whole of what gedu_holds_unexpired_substitution decides; a `trainee` row per gedu_group_trainees seat, shaped like an assignment row (substitution_date null, substitution_cancelled false); and an `ended_assignment` row per group the gedu was taken off and still holds through gedu_unexpired_ended_assignment_dates — some session they were expected at in an ended period whose substitute window is still open, while they are still certified — with `last_session_date` the latest such date, never for a group the gedu is current on. gedu_holds_unexpired_substitution rather than gedu_substitutes_session, and the difference is the point: this read draws the substitution CARD on My SOG, which stands from approval, where the workspace the card links to opens 48 hours before the substituted session. A substitution row therefore reaches a sub who cannot yet open the group, and carries nothing that would not be theirs to read then: the product shell, a date, two head counts; `substitution_cancelled` — whether the substituted date itself is cancelled (group_session_is_cancelled), asked of the date because the substitution card stands for days after it, and false on the other kinds; and `substitution_starts_at`/`substitution_ends_at` — the instants of the session the row is dated by (the substituted date, or an ended assignment''s `last_session_date`), derive_group_session_window''s bounds, NULL where the plan has no session on the date and NULL on the other kinds. `upcoming_sessions` is the standing seat''s group''s plan (group_upcoming_planned_sessions: {session_date, starts_at, ends_at, cancelled} from the day before the product-local today to the group''s plan horizon), which the card names its next session from and the absence picker lists; the empty array on a substitution or an ended row, neither of which is a run. `last_session_date` is NULL on every kind but `ended_assignment`. One RPC rather than four because the kinds share every product fact and the dashboard card differs in its chrome rather than in the facts it needs.';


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

COMMENT ON FUNCTION public.get_gedu_assigned_product(p_product_id uuid, p_group_id uuid) IS 'One round trip for a gedu opening a product they have a seat on: the product shell, which group is theirs, and every group on the product with its participant_count and gedus. participant_count is the register of the group''s next session — the one its Join names (group_next_session_date) — by the overlap rule (group_session_register_size): one rule for every product, so on a club it is the group now unless somebody joins or leaves before that session, and on a product selling seats by session the seats booked for that date; 0 for a group with no session ahead. The roster — the members of the group now — rides only on the caller''s own group and is keyed by participant_id — the same shape get_gedu_group_feed serves, kept in parity on purpose even though the rendered roster always comes from the feed''s fresher copy. The shell carries the product''s topic (which decides whether a game identity is shown at all, and which one) and each roster entry carries roblox_username/roblox_user_id beside the Minecraft pair. Each roster entry also carries the staff-only flair — placed_at (when the member''s open placement in the group began), note and note_updated_by_first_name — emitted unconditionally, because when a member was placed is a fact and the clubs-only newcomer rule is applied by the client. Each roster entry carries `creations` too (always an array, [] when there is no row) and the shell carries requires_gamer_creations, both in parity with get_gedu_group_feed for the same reason every other field is: the page composes both documents. THIS IS THE DOOR A SUBSTITUTION COMES THROUGH, and both halves of it are widened rather than only the gate: p_group_id is optional and, when given, must name a group of this product that the caller is currently assigned to or substitutes on — which is what lets a gedu substituting a SIBLING group of a product they already teach land in the right workspace instead of their own group''s. Without it the group of the caller''s current assignment period is resolved, and a caller with no current period on the product falls back to their substituted group, deterministically ordered. A caller with neither is refused with 42501. `gedus` lists each group''s staff now, current periods only, and each entry additionally carries the assignment `role`. The document also carries `planned_sessions`, read to the resolved group''s session_plan_horizon, and that group''s `final_session_date`, in parity with get_gedu_group_feed.';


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
          'created_at',  pg.created_at,
          'is_my_group', false
        )
      ELSE jsonb_build_object(
        'id',          pg.id,
        'name',        pg.name,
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

COMMENT ON FUNCTION public.get_trainee_assigned_product(p_product_id uuid, p_group_id uuid) IS 'The trainee''s door to a product: get_gedu_assigned_product''s document for a gedu holding a TRAINEE seat on it, refused with 42501 otherwise (gedu-only on its first statement). p_group_id is optional and, when given, must be the caller''s trainee group. The shell is the gedu one''s (topic included). `groups` holds every group of the product, ordered by created_at then id. A sibling group carries {id, name, created_at, is_my_group: false} and nothing else — its name is shown so the trainee can see it exists, but its size, staff and members are nothing a gamer on this group is shown. The caller''s own group carries is_my_group true, participant_count (the register of its next session, as get_gedu_assigned_product counts it), `gedus` as {id, first_name, role} for its staff now (current periods only), and the same redacted roster get_trainee_group_feed serves: an integer `age` instead of the birth year and month, `has_note` instead of the note, `creations` always [], and no contact address. It also carries `planned_sessions`, read to the trainee group''s session_plan_horizon, and that group''s `final_session_date`, as get_gedu_assigned_product does.';

