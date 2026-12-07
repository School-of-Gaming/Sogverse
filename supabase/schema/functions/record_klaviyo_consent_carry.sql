--
-- Name: record_klaviyo_consent_carry(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  UPDATE public.klaviyo_profile_outbox o
     SET consent_carry_owed = true
   WHERE o.customer_id = p_customer_id;
  -- The sync holds the row it is syncing; with no row there is nowhere to keep
  -- the carry, so the address must not move.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The parent has no Klaviyo profile outbox row to owe a consent carry on'
      USING ERRCODE = 'no_data_found';
  END IF;
END;
$$;


--
-- Name: FUNCTION record_klaviyo_consent_carry(p_customer_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) IS 'Marks a consent carry owed on the parent''s Klaviyo profile outbox row (klaviyo_profile_outbox.consent_carry_owed). The profile sync calls it before it moves a subscribed profile to the parent''s new address, so a sync failing after the move leaves the subscribe for a retry. Raises no_data_found when the parent has no row. Service role only.';


--
-- Name: FUNCTION record_klaviyo_consent_carry(p_customer_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) TO service_role;


