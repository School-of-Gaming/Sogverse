--
-- Name: is_chat_channel_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_chat_channel_member(p_channel_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COALESCE((
    SELECT
      CASE c.type
        WHEN 'group_session'::public.chat_channel_type THEN
          -- Staff read without a time bound: after-the-fact review is the
          -- whole point of keeping the rows.
          public.is_voice_group_moderator(c.group_id)
          OR (
            -- A participant of this channel's session: admitted to its room
            -- now, or a trainee of the group.
            (
              public.is_placed_in_session_window(
                c.group_id, c.session_opens_at, c.session_ends_at
              )
              OR public.gedu_trains_group(c.group_id)
            )
            -- A family participant reads around this channel's own window.
            AND now() < c.session_ends_at + interval '1 hour'
          )
      END
      FROM public.chat_channels c
     WHERE c.id = p_channel_id
  ), false);
$$;


--
-- Name: FUNCTION is_chat_channel_member(p_channel_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) IS 'Who may READ this channel — the predicate every chat RLS policy and every chat RPC guard composes from, and the seam a later channel type extends by adding a branch. For a group_session channel: a moderator of the group''s room (is_voice_group_moderator) without a time bound, and otherwise a participant of the channel''s own session — a seat-holder that session''s room admits (is_placed_in_session_window over the channel''s window), or a trainee of the group — until an hour after the window closes. Asked of the channel''s window rather than of the room now, so a family keeps the chat of the session they were in for that hour, and a trial gamer is in it for the whole window; a seat-holder whose placement someone ended reads nothing from that instant. The bound is not belt-and-braces — postgres_changes respects RLS, so the subscriber reads these tables directly and any member''s own account can query PostgREST for them; without it that path returns every past session''s log. The one hour is chat''s own number, duplicated on purpose rather than derived from the TypeScript voice margins SQL cannot see. Total boolean: an unknown id is false, never NULL.';


--
-- Name: FUNCTION is_chat_channel_member(p_channel_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_chat_channel_member(p_channel_id uuid) TO service_role;


