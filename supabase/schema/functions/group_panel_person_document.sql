--
-- Name: group_panel_person_document(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT jsonb_build_object(
           'participant_id',                 gmp.id,
           'participant_first_name',         gmp.first_name,
           'participant_birth_year',         gprof.birth_year,
           'participant_birth_month',        gprof.birth_month,
           'participant_gender',             gprof.gender,
           'participant_minecraft_username', mca.minecraft_username,
           'participant_minecraft_uuid',     mca.minecraft_uuid,
           -- The Roblox pair, on the same terms as the Minecraft one next to
           -- it: both are LEFT-joined, both are null on a person who has never
           -- given that platform a handle, and neither implies the other. The
           -- chip shows whichever the product's topic is about.
           'participant_roblox_username',    rba.roblox_username,
           'participant_roblox_user_id',     rba.roblox_user_id,
           -- The contact behind a CHILD's place, which is what these three
           -- describe — not the participant. All three come from the one
           -- parent the join below picks, and the email is that parent's real
           -- address. An adult has no linked parent, so all three are NULL
           -- there and its address is participant_email instead.
           'parent_first_name',              parent.first_name,
           'parent_last_name',               parent.last_name,
           'parent_email',                   parent.email,
           -- An adult's own address, NULL on every child: a gamer profile's
           -- email is the synthetic @gamer.sogverse.internal handle, not a
           -- mailbox. The role check makes "adult" the ROLE, not the id
           -- equality alone — a transposed id yields NULL, not a leak.
           'participant_email',
             CASE WHEN gmp.id = p_customer_id
                   AND gmp.role = 'customer'
                  THEN gmp.email END
         )
    FROM public.profiles gmp
    LEFT JOIN public.gamer_profiles gprof   ON gprof.user_id = gmp.id
    LEFT JOIN public.minecraft_accounts mca ON mca.user_id   = gmp.id
    -- user_id is this table's primary key, so this cannot fan the row out any
    -- more than the Minecraft join above it can.
    LEFT JOIN public.roblox_accounts rba    ON rba.user_id   = gmp.id
    LEFT JOIN LATERAL (
      SELECT pp.first_name, pp.last_name, pp.email
        FROM public.parent_gamer pgm
        JOIN public.profiles pp ON pp.id = pgm.parent_id
       WHERE pgm.gamer_id = gmp.id
       ORDER BY pgm.created_at ASC NULLS LAST, pgm.id ASC
       LIMIT 1
    ) parent ON true
   WHERE gmp.id = p_participant_id;
$$;


--
-- Name: FUNCTION group_panel_person_document(p_participant_id uuid, p_customer_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) IS 'Internal: who one chip of the admin groups panel is about — the participant''s first name, birth year and month, gender, Minecraft and Roblox identities, the first-linked parent''s first and last name and real email (NULL on an adult), and participant_email, the adult''s own address when the participant is the paying customer (NULL on every child, whose profile email is a synthetic handle). One shape for a member, an inbox seat and a waitlist entry. Not granted to `authenticated`.';


--
-- Name: FUNCTION group_panel_person_document(p_participant_id uuid, p_customer_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.group_panel_person_document(p_participant_id uuid, p_customer_id uuid) TO service_role;


