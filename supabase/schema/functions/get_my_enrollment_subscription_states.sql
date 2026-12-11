--
-- Name: get_my_enrollment_subscription_states(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_my_enrollment_subscription_states() RETURNS TABLE(enrollment_id uuid, seat_id uuid, status text, current_period_end timestamp with time zone, cancel_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT s.enrollment_id, s.id, fs.status, fs.current_period_end, fs.cancel_at
    FROM public.family_subscriptions fs
    JOIN public.seats s ON s.id = fs.seat_id
   WHERE fs.status IN ('past_due', 'canceling')
     AND public.is_live_seat(s.started_at, s.ended_at)
     AND (
           s.customer_id    = (SELECT auth.uid())
        OR s.participant_id = (SELECT auth.uid())
         );
$$;


--
-- Name: FUNCTION get_my_enrollment_subscription_states(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_my_enrollment_subscription_states() IS 'The billing-state signals on My SOG''s cards: for every seat live now (is_live_seat) that the caller pays for or holds, its subscription when it is past_due or canceling, as {enrollment_id, seat_id, status, current_period_end, cancel_at} — the card is the enrollment''s, and the badge belongs to its live seat''s subscription. cancel_at is the instant Stripe will end the subscription, the access-until date of a canceling one, which always has it; a past_due one may have it or not. No money. SECURITY DEFINER because a gamer has no policy on family_subscriptions, narrowed to the caller''s own seats; takes no argument, so the set is defined by auth.uid() alone.';


--
-- Name: FUNCTION get_my_enrollment_subscription_states(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_enrollment_subscription_states() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_enrollment_subscription_states() TO service_role;


