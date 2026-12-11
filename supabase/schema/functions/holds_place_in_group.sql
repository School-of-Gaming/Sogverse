--
-- Name: holds_place_in_group(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.holds_place_in_group(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.group_members_now(p_group_id) m
     WHERE m.customer_id    = (SELECT auth.uid())
        OR m.participant_id = (SELECT auth.uid())
  );
$$;


--
-- Name: FUNCTION holds_place_in_group(p_group_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.holds_place_in_group(p_group_id uuid) IS 'Whether the CALLER pays for or holds a seat holding a place in this group now (group_members_now), whether its placement has started or is still to start, so a family reads the group of a trial they booked from the moment they booked it. Self-scoping: it answers only about auth.uid(), and an unknown group is false. SECURITY DEFINER because the policies on product_groups call it as the querying role, which cannot read other families'' seats. Exposed to `authenticated` because those policies must be able to call it.';


--
-- Name: FUNCTION holds_place_in_group(p_group_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.holds_place_in_group(p_group_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.holds_place_in_group(p_group_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.holds_place_in_group(p_group_id uuid) TO service_role;


