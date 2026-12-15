--
-- Name: get_my_planned_sessions(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_planned_sessions() RETURNS TABLE(enrollment_id uuid, session_date date, starts_at timestamp with time zone, ends_at timestamp with time zone, cancelled boolean, paused boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id,
         planned.session_date,
         planned.starts_at,
         planned.ends_at,
         -- An unplaced seat has no group, so nothing is cancelled for it.
         COALESCE(pl.group_id = ANY (planned.cancelled_group_ids), false) AS cancelled,
         -- A pause of the seat covering the whole session, one scheduled ahead
         -- included: the session is shown, and not joined.
         public.seat_paused_throughout(s.id, planned.starts_at, planned.ends_at) AS paused
    FROM public.seats s
    JOIN public.products pr ON pr.id = s.product_id
         -- The seat's group now: its placement holding a place, if it has one.
    LEFT JOIN public.seat_placements pl
      ON pl.seat_id = s.id
     AND public.is_held_placement(pl.ended_at)
         -- The product-local today, and the product-local date the seat became
         -- the family's in its group: the placement's start, or the seat's own
         -- on an unplaced seat. A placement never starts before its seat, so
         -- GREATEST is the placement's start whenever there is one. It is the
         -- moment the prep window counts its sessions from.
   CROSS JOIN LATERAL (
         SELECT (now() AT TIME ZONE pr.timezone)::date AS today,
                (GREATEST(s.started_at, pl.started_at)
                   AT TIME ZONE pr.timezone)::date    AS seat_day
         ) AS local
         -- A cancelled membership's paid-through date: the product-local date
         -- of the `canceling` subscription's cancel_at, the instant Stripe ends
         -- it and the family's access ends. NULL on anything else.
    LEFT JOIN public.family_subscriptions fs
      ON fs.seat_id = s.id
     AND fs.status = 'canceling'
   CROSS JOIN LATERAL public.planned_group_sessions(
         pr.id,
         -- From the day before the earlier of today and the seat's day: the
         -- day before so a session still running past midnight is in, and back
         -- to the seat's day so the prep window's sessions are in however long
         -- ago the seat was placed.
         LEAST(local.today, local.seat_day) - 1,
         -- To the plan's horizon for this group, raised to the paid-through
         -- date so a winding-down membership's last covered session is in, to
         -- the day a seat with a known end ends, so a date booked beyond the
         -- horizon is in, and to the first session back from a pause, so a
         -- long pause's plan still names the session after it.
         public.session_plan_horizon(
           pr.id,
           pl.group_id,
           GREATEST(
             (fs.cancel_at AT TIME ZONE pr.timezone)::date,
             (s.ended_at AT TIME ZONE pr.timezone)::date,
             (public.seat_first_session_back_at(s.id) AT TIME ZONE pr.timezone)::date
           )
         )
       ) AS planned
   WHERE public.is_held_seat(s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         )
         -- The sessions the seat's period overlaps: none that ended before it
         -- started, and none that start after it ends. A dated seat is the
         -- day of its one session, so that date is its whole plan — named by
         -- its date, since a session late the night before runs into its day.
     AND planned.ends_at > s.started_at
     AND (s.ended_at IS NULL OR planned.starts_at < s.ended_at)
     AND (s.session_date IS NULL OR planned.session_date = s.session_date)
   ORDER BY s.enrollment_id, planned.session_date, planned.starts_at;
$$;


--
-- Name: FUNCTION get_my_planned_sessions(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_my_planned_sessions() IS 'The planned sessions (planned_group_sessions) of every enrollment the caller is party to through a seat holding its place (is_held_seat) — as the buyer or as the one in the seat — started or still to start, placed and unplaced alike, one row per (enrollment, session), each with `cancelled` true when the seat''s group has cancelled that date and false on an unplaced seat, and `paused` true when one pause of the seat covers the whole session (seat_paused_throughout) — a pause under way or scheduled ahead, and, once a planned resume and the grace past it have passed without the pause ending, every session from then on. A paused session is listed, not dropped: the card shows it as paused and offers no Join. So a date booked weeks ahead has its card''s plan from booking. An enrollment holds at most one seat that holds its place, so one span each; an enrollment with none has no plan. Dates only: never the reason or who cancelled, and no billing date. Only the sessions the seat''s period overlaps: none that ended before the seat started and none starting after a seat with a known end ends, and of a dated seat only the sessions on its date (seats.session_date), so its plan is its one booked session. The span runs from the day before the earlier of the product-local today and the product-local date of the placement''s start (the seat''s own start when it is unplaced), to session_plan_horizon for its group raised to the product-local date a `canceling` subscription''s cancel_at falls on, the instant Stripe ends it, to the date a seat with a known end ends, and to the date of the seat''s first session back from a pause (seat_first_session_back_at). That span holds the four things the My SOG cards derive: the next session that runs; every session a winding-down membership''s paid window still covers; the first session back from a pause, however long the pause; and the prep window, the second session starting at or after the seat''s moment (TOPIC_PREP_WINDOW_SESSIONS in src/components/family/enrollment-rollup.ts). The last is inside the span because a dated product''s horizon is its end_date, and an open-ended one''s is at least its eighth session that has not ended, of which at least two start after now unless six sessions run at once — and a club seat''s moment is never after now, while a dated seat''s plan is its one session whatever its moment. The exception is an open-ended product with fewer than two sessions in the year ahead, whose horizon stops a year out. SECURITY DEFINER to cross into session_cancellations, which has no authenticated grant, and seat_pauses, narrowed to the caller''s own seats. Takes no argument, so the set is defined by auth.uid() alone.';


--
-- Name: FUNCTION get_my_planned_sessions(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_planned_sessions() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_planned_sessions() TO service_role;


