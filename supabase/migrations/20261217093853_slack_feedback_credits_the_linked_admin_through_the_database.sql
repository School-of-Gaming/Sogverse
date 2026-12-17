-- Which admin a Slack user acts as is decided in one place,
-- require_slack_linked_admin. The Accept button reaches it through its
-- approval wrapper; the feedback command, which needs the admin's name to
-- credit an issue to, reaches it through get_admin_for_slack_user below
-- rather than re-running the choice as a query of its own.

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

COMMENT ON FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) IS 'Which admin a Slack user id acts as (require_slack_linked_admin, refusing with P0034 when none), as {profile_id, first_name, last_name} — the name the feedback command credits an issue to. For the Slack app, on the service-role client: granted to service_role alone.';

REVOKE ALL ON FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_admin_for_slack_user(p_slack_user_id text) TO service_role;

COMMENT ON FUNCTION public.require_slack_linked_admin(p_slack_user_id text) IS 'The admin account a Slack user id acts as: the profile linked to it in slack_links whose role is admin at the moment of asking, and among several such the most recently linked (linked_at, then profile id). Refuses with P0034 (SLACK_ADMIN_NOT_LINKED) when there is none — no link at all, links only to non-admin accounts, or a NULL id — which the Slack app answers by asking the person to link their account. The one place that choice is made: every function the Slack app calls with a Slack user id calls it first. Granted to nobody.';

COMMENT ON TABLE public.slack_links IS 'An admin''s linked Slack account, at most one per profile, which is what lets an admin act from Slack — approving an offer with the Accept button, and filing feedback with the feedback command, which credits the issue to the admin by name. A Slack user may be linked to several profiles; which one they act as is require_slack_linked_admin''s to decide. Written only by consume_slack_link_token, where linking again replaces the profile''s previous link; there is no unlink. authenticated holds SELECT alone: the owner reads their own row, an admin reads every row.';
