--
-- Name: group_session_register_size(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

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


--
-- Name: FUNCTION group_session_register_size(p_group_id uuid, p_session_date date); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) IS 'Internal: how many people are on the register of the group''s session on a date — everybody placed in the group at some point during it (group_placements_during over group_session_starts_at and group_session_ends_at), counted once each. On a club that is the group now unless somebody joins or leaves before the session; on a product selling seats by session it is the seats booked for that date. 0 for a NULL date, which is how a group with no next session (group_next_session_date) counts. The staff headcount: a gedu''s card and the groups of their workspace. SECURITY INVOKER, reached from inside SECURITY DEFINER readers.';


--
-- Name: FUNCTION group_session_register_size(p_group_id uuid, p_session_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_session_register_size(p_group_id uuid, p_session_date date) TO service_role;


