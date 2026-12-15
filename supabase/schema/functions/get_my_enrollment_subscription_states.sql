--
-- Name: get_my_enrollment_subscription_states(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_enrollment_subscription_states() RETURNS TABLE(enrollment_id uuid, seat_id uuid, status text, current_period_end timestamp with time zone, cancel_at timestamp with time zone, paused boolean, payment_problem boolean, first_session_back_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id,
         s.id,
         fs.status,
         fs.current_period_end,
         fs.cancel_at,
         pause.paused,
         -- A card declined, or a pause whose resumption payment has not gone
         -- through: both are a payment the family has to sort out.
         (fs.status = 'past_due' OR pause.overdue) AS payment_problem,
         CASE WHEN pause.paused THEN public.seat_first_session_back_at(s.id) END
    FROM public.family_subscriptions fs
    JOIN public.seats s ON s.id = fs.seat_id
   CROSS JOIN LATERAL (
         SELECT public.is_seat_paused(s.id)        AS paused,
                public.is_seat_pause_overdue(s.id) AS overdue
         ) AS pause
   WHERE (fs.status IN ('past_due', 'canceling')
          OR (pause.paused AND fs.status <> 'cancelled'))
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         );
$$;


--
-- Name: FUNCTION get_my_enrollment_subscription_states(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_my_enrollment_subscription_states() IS 'The billing-state signals on My SOG''s cards: for every seat live now (is_live_seat) that the caller pays for or holds, its subscription when it is past_due or canceling, or when the seat is paused now (is_seat_paused) and the subscription not cancelled, as {enrollment_id, seat_id, status, current_period_end, cancel_at, paused, payment_problem, first_session_back_at} — the card is the enrollment''s, and the badge belongs to its live seat''s subscription. cancel_at is the instant Stripe will end the subscription, the access-until date of a canceling one, which always has it; a past_due one may have it or not. A paused subscription is stored active, so a paused row''s status is whatever the subscription''s is. paused is whether the seat is paused now; payment_problem is true when the subscription is past_due or the pause is overdue (is_seat_pause_overdue: its planned resume and the grace past it passed without it ending, which is a resumption payment not yet made); first_session_back_at is the start of the first session the participant can join again (seat_first_session_back_at), NULL when not paused or when there is none to name — a pause''s billing dates are not carried. No money. SECURITY DEFINER because a gamer has no policy on family_subscriptions, narrowed to the caller''s own seats; takes no argument, so the set is defined by auth.uid() alone.';


--
-- Name: FUNCTION get_my_enrollment_subscription_states(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_enrollment_subscription_states() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO service_role;


