--
-- Name: resolve_my_enrollment(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.resolve_my_enrollment(p_id uuid) RETURNS uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid            uuid := (SELECT auth.uid());
  v_enrollment_id  uuid;
  v_participant_id uuid;
BEGIN
  -- No caller, nobody to scope the answer to: refused, as the page read is.
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- An enrollment id names itself; a seat id — what a link minted before pages
  -- were per enrollment carries — names the enrollment it is a period of. The
  -- two id spaces never meet: both are random uuids.
  SELECT e.id, e.participant_id
    INTO v_enrollment_id, v_participant_id
    FROM public.enrollments e
   WHERE e.id = p_id;

  IF v_enrollment_id IS NULL THEN
    SELECT s.enrollment_id, s.participant_id
      INTO v_enrollment_id, v_participant_id
      FROM public.seats s
     WHERE s.id = p_id;
  END IF;

  -- The family page's ownership rule: the participant, or a parent linked to
  -- them. An id that is neither and one belonging to another
  -- family are refused identically, so this is no oracle for ids.
  IF v_participant_id IS NULL
     OR NOT (v_participant_id IS NOT DISTINCT FROM v_uid
             OR public.is_parent_of(v_participant_id))
  THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN v_enrollment_id;
END;
$$;


--
-- Name: FUNCTION resolve_my_enrollment(p_id uuid); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.resolve_my_enrollment(p_id uuid) IS 'The enrollment an id in a family page''s URL means: an enrollment id names itself, and a seat id — what links minted before the page was per enrollment carry, emailed ones included — names the enrollment it is a period of, so the route can redirect an old link to the page. Self-scoping on get_my_family_product_feed''s own rule: the caller must be the enrollment''s participant or a parent linked to them; an unknown id and another family''s are refused identically (42501). Says nothing about whether the enrollment has a page: the page read answers that.';


--
-- Name: FUNCTION resolve_my_enrollment(p_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.resolve_my_enrollment(p_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.resolve_my_enrollment(p_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.resolve_my_enrollment(p_id uuid) TO service_role;


