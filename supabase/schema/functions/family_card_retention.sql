--
-- Name: family_card_retention(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.family_card_retention() RETURNS interval
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  SELECT interval '3 months';
$$;


--
-- Name: FUNCTION family_card_retention(); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.family_card_retention() IS 'How long a family''s My SOG card stays after its enrollment finished — the earlier of its last seat''s end and the product''s last session. The one place the length is written, so changing it is a change to this function alone. Not granted to `authenticated`.';


--
-- Name: FUNCTION family_card_retention(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.family_card_retention() FROM PUBLIC;
GRANT ALL ON FUNCTION public.family_card_retention() TO service_role;


