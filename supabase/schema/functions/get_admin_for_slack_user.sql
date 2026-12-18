--
-- Name: get_admin_for_slack_user(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_admin_id uuid;
BEGIN
  v_admin_id := public.require_slack_linked_admin(p_slack_user_id);

  RETURN (
    SELECT jsonb_build_object(
             'profile_id', p.id,
             'first_name', p.first_name,
             'last_name',  p.last_name
           )
      FROM public.profiles p
     WHERE p.id = v_admin_id
  );
END;
$$;


--
-- Name: FUNCTION get_admin_for_slack_user(p_slack_user_id text); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) IS 'Which admin a Slack user id acts as (require_slack_linked_admin, refusing with P0034 when none), as {profile_id, first_name, last_name} — the name the feedback command credits an issue to. For the Slack app, on the service-role client: granted to service_role alone.';


--
-- Name: FUNCTION get_admin_for_slack_user(p_slack_user_id text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) TO service_role;


