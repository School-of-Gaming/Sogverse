--
-- Name: settle_klaviyo_consent_carry(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  UPDATE public.klaviyo_profile_outbox o
     SET consent_carry_owed = false
   WHERE o.customer_id = p_customer_id;
$$;


--
-- Name: FUNCTION settle_klaviyo_consent_carry(p_customer_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) IS 'Clears a consent carry owed on the parent''s Klaviyo profile outbox row (klaviyo_profile_outbox.consent_carry_owed): the profile sync calls it once the address the profile holds is subscribed, or was found subscribed, unsubscribed or suppressed already, and once it has deleted the Klaviyo profile of a parent who is gone. A parent with no row is left as they are. Service role only.';


--
-- Name: FUNCTION settle_klaviyo_consent_carry(p_customer_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) TO service_role;


