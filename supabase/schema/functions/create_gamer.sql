--
-- Name: create_gamer(uuid, uuid, text, text, smallint, smallint, public.gender_type, public.gamer_sign_in, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type DEFAULT NULL::public.gender_type, p_sign_in public.gamer_sign_in DEFAULT 'parent'::public.gamer_sign_in, p_guardian_attested boolean DEFAULT false) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_email text;
  v_declaration_version text;
begin
  -- The PIN invariant, first and before anything is written: a gamer must never
  -- exist in a family that has no parent PIN, because the gate on leaving a
  -- gamer session IS that PIN, and a family without one would leave the gate
  -- with nothing behind it. Named SQLSTATE, because this is the one failure in
  -- this body the parent can actually act on — the route turns P0025 into "set
  -- a PIN first" rather than into the generic failure the raises below get.
  if not exists (
    select 1 from public.customer_profiles
     where user_id = p_parent_id
       and pin_hash is not null
  ) then
    raise exception 'PIN_REQUIRED' using errcode = 'P0025';
  end if;

  -- The declaration, refused before anything is written and refused on NULL as
  -- well as on false: a three-valued answer to "are you this child's parent or
  -- guardian" is not an answer. There is no route by which a parent reaches
  -- this with the box unticked — the form disables the button and the body
  -- schema refuses anything but true — so this is the database's own guarantee
  -- rather than the user-facing check, and a plain raise is the right shape:
  -- nothing the parent can act on reaches them through it.
  if p_guardian_attested is not true then
    raise exception
      'a gamer may only be created with the guardian declaration attested';
  end if;

  select u.email into v_email from auth.users u where u.id = p_gamer_id;
  if not found then
    raise exception 'create_gamer: no auth user %', p_gamer_id
      using errcode = 'no_data_found';
  end if;

  -- The gamer's profile, on the auth user the route has just created, with the
  -- address that auth user was created with — gamers are email-first, whichever
  -- sign-in mode they are in. A second call fails on the primary key.
  --
  -- The child starts in the parent's locale: the parent is the one setting the
  -- account up, so the welcome mail and the child's first sign-in read the way
  -- the parent uses the site. Copied once, never synced; the child's to change.
  -- The names are trimmed of whitespace of every kind, which the profiles
  -- CHECKs refuse at either edge.
  insert into public.profiles (
    id, email, role, first_name, last_name, locale, registration_completed_at
  )
  values (
    p_gamer_id, v_email, 'gamer',
    regexp_replace(p_first_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    regexp_replace(p_last_name, '^[[:space:] ​﻿]+|[[:space:] ​﻿]+$', '', 'g'),
    (select parent.locale from public.profiles parent where parent.id = p_parent_id),
    now()
  );

  -- `sign_in` rides along rather than being written afterwards: the route has
  -- already created the auth user with whichever address the chosen mode calls
  -- for, so the mode and the address it describes land in one transaction.
  insert into public.gamer_profiles (user_id, birth_year, birth_month, gender, sign_in)
  values (p_gamer_id, p_birth_year, p_birth_month, p_gender, p_sign_in);

  -- The declaration, against the wording that is current right now. It has to
  -- follow the gamer_profiles insert above, because that is what the row's
  -- foreign key points at. A slug with no published version is a broken deploy
  -- rather than a runtime condition, and it is named rather than left to the
  -- NOT NULL to abort with a message mentioning no document.
  select cdv.version
    into v_declaration_version
    from public.consent_document_versions cdv
   where cdv.document_slug = 'guardian-declaration'
   order by cdv.created_at desc, cdv.version desc
   limit 1;

  if v_declaration_version is null then
    raise exception 'no published version exists for guardian-declaration';
  end if;

  insert into public.gamer_consent_acceptances (
    gamer_id, document_slug, document_version, accepted_by
  )
  values (
    p_gamer_id, 'guardian-declaration', v_declaration_version, p_parent_id
  );

  -- Link to the parent. The validate_parent_gamer_on_insert trigger re-checks
  -- both roles, so this must run after the profile insert above.
  insert into public.parent_gamer (parent_id, gamer_id)
  values (p_parent_id, p_gamer_id);
end;
$_$;


--
-- Name: FUNCTION create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type, p_sign_in public.gamer_sign_in, p_guardian_attested boolean); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type, p_sign_in public.gamer_sign_in, p_guardian_attested boolean) IS 'Creates a gamer account on the auth user the gamer-creation route has just minted: the gamer profile in the parent''s locale with the auth user''s address, the gamer row with its birth year and month and its chosen sign-in mode, the parent''s guardian declaration about THIS child, and the link to the parent — in ONE transaction, so a failure anywhere leaves nothing behind for the route to compensate but the auth user itself. Its boundary is an atomic write across grant-locked tables, so service_role only. Refuses with SQLSTATE P0025 and the message PIN_REQUIRED when the named parent holds no PIN: the gate on leaving a gamer session is the parent''s PIN, so a family may not acquire a gamer before it has one, and the route turns that one refusal into a specific ask. Refuses with a plain raise when p_guardian_attested is not true — false and NULL alike, because a three-valued answer to "are you this child''s parent or guardian" is not an answer — and the declaration is written against the CURRENT version of the guardian-declaration document, resolved here and never supplied by a caller. Raises no_data_found when the auth user is missing, and a second call fails on the primary key (23505). The locale is copied from the parent once and never synced; the child changes it like anyone else. `p_sign_in` defaults to `parent`, the switch-only shape every gamer had before the modes existed; `p_guardian_attested` defaults to false so an untaught caller is refused rather than admitted.';


--
-- Name: FUNCTION create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type, p_sign_in public.gamer_sign_in, p_guardian_attested boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type, p_sign_in public.gamer_sign_in, p_guardian_attested boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_gamer(p_gamer_id uuid, p_parent_id uuid, p_first_name text, p_last_name text, p_birth_year smallint, p_birth_month smallint, p_gender public.gender_type, p_sign_in public.gamer_sign_in, p_guardian_attested boolean) TO service_role;


