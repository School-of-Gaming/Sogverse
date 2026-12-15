-- An enrollment says whether its participant was seated at a session of their
-- group: on the register of at least one session that has started and was not
-- cancelled. A family's My SOG keeps the card of an enrollment that holds no
-- seat only when this is true, so a place bought and given up, or removed,
-- before its first session leaves no card behind.
--
-- The register is the one rule group_placements_during applies, at the
-- instants group_session_starts_at and group_session_ends_at give a (group,
-- date); the dates are the plan's (planned_session_dates) and the stored
-- sessions', exactly the occurrences the register is taken over. None of those
-- three is granted to `authenticated`, and the stored sessions and the
-- cancellations are staff data, so the field cannot run as its caller: it is
-- SECURITY DEFINER, and answers only about an enrollment the caller holds or
-- pays for a seat of.

CREATE FUNCTION public.was_seated_at_a_session(public.enrollments) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.seats s
      JOIN public.seat_placements pl ON pl.seat_id = s.id
      JOIN public.product_groups g   ON g.id = pl.group_id
      JOIN public.products p         ON p.id = g.product_id
           -- The product-local dates the placement could have sat a session
           -- on: from the day before it started, for a session that started
           -- the evening before and was still running, to the day it ended, or
           -- today while it is open — a session after today has not started.
     CROSS JOIN LATERAL (
           SELECT (pl.started_at AT TIME ZONE p.timezone)::date - 1          AS first_day,
                  (LEAST(pl.ended_at, now()) AT TIME ZONE p.timezone)::date AS last_day
           ) AS span
     CROSS JOIN LATERAL (
           SELECT planned.session_date
             FROM public.planned_session_dates(p.id, span.first_day, span.last_day) AS planned
           UNION
           -- A stored session the plan no longer projects was still held.
           SELECT gs.session_date
             FROM public.group_sessions gs
            WHERE gs.group_id = g.id
              AND gs.session_date BETWEEN span.first_day AND span.last_day
           ) AS occurrence
     CROSS JOIN LATERAL (
           SELECT public.group_session_starts_at(g.id, occurrence.session_date) AS starts_at,
                  public.group_session_ends_at(g.id, occurrence.session_date)   AS ends_at
           ) AS session
     WHERE s.enrollment_id = ($1).id
       -- The caller's own enrollment: they hold or pay for a seat of it.
       AND EXISTS (
             SELECT 1
               FROM public.seats mine
              WHERE mine.enrollment_id = ($1).id
                AND (mine.customer_id = (SELECT auth.uid()) OR mine.participant_id = (SELECT auth.uid()))
           )
       -- A session that has not started cannot have been sat in.
       AND session.starts_at <= now()
       -- Nor can one that did not run: a cancelled date, or a holiday.
       AND NOT public.group_session_is_cancelled(g.id, occurrence.session_date)
       AND EXISTS (
             SELECT 1
               FROM public.group_placements_during(g.id, session.starts_at, session.ends_at) AS r
              WHERE r.seat_id = pl.seat_id
           )
  );
$$;

COMMENT ON FUNCTION public.was_seated_at_a_session(public.enrollments) IS 'Whether this enrollment''s participant was seated at a session of their group: a placement of one of its seats is on the register (group_placements_during, at group_session_starts_at and group_session_ends_at) of a session that has started — a planned date (planned_session_dates) or a stored one — and was not cancelled or a holiday (group_session_is_cancelled). A computed field, read beside the enrollment''s columns: My SOG keeps the card of an enrollment that holds no seat only while this is true, on the database''s clock. SECURITY DEFINER because the register, the stored sessions and the cancellations are not the caller''s to read; it hands back one boolean, and only about an enrollment the caller holds or pays for a seat of — false for any other.';

REVOKE ALL ON FUNCTION public.was_seated_at_a_session(public.enrollments) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.was_seated_at_a_session(public.enrollments) TO authenticated;
GRANT EXECUTE ON FUNCTION public.was_seated_at_a_session(public.enrollments) TO service_role;
