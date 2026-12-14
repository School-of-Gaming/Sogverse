-- A gamer's name is changed by their parent or by an admin, never from the
-- gamer's own session. The UPDATE grants on profiles.first_name and
-- profiles.last_name are shared by every role — parents, gedus and admins edit
-- their own names through them — so the grant cannot be taken from gamers
-- alone, and the self-update policy admits a gamer's own row. A trigger
-- refuses what those two let through: a gamer's session renaming the gamer.
--
-- The writers it leaves alone: the parent, through the gamer route, which
-- writes with the service role and so carries no auth.uid(); an admin, from
-- the admin's own session under the admin policy; and whatever creates a
-- gamer, which inserts rather than updates.

CREATE FUNCTION public.refuse_gamer_renaming_themselves() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
BEGIN
  -- A rewrite that changes nothing is not a rename, and passes: a settings
  -- page loaded before gamers' names were locked still sends the name beside
  -- the columns it does change.
  IF OLD.role = 'gamer'
     AND OLD.id = auth.uid()
     AND (NEW.first_name IS DISTINCT FROM OLD.first_name
          OR NEW.last_name IS DISTINCT FROM OLD.last_name) THEN
    RAISE EXCEPTION 'A gamer''s name is changed by their parent or an admin, not from the gamer''s own account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.refuse_gamer_renaming_themselves() IS 'BEFORE UPDATE OF first_name, last_name on profiles: refuses (42501) a gamer''s own session changing the gamer''s first or last name. Only a gamer''s parent and an admin change it: the parent through the gamer route, which writes with the service role and so carries no auth.uid(), and an admin from the admin''s own session, whose auth.uid() is the admin. The UPDATE grants on the two columns are shared by every role, so they cannot be withheld from gamers alone; this narrows them. It keys on auth.uid() being the row''s own id rather than on the caller''s role: the self-update policy is the only way a gamer''s session reaches a profile, so the two refuse the same writes, and the id says exactly what is refused — the gamer renaming themselves — without reading the caller''s profile. A rewrite that changes nothing is not a rename and passes: the trigger fires on any SET of either column, and a settings page loaded before gamers'' names were locked still sends the name beside the columns it does change. SECURITY INVOKER: it reads nothing but the row and the caller''s id.';

REVOKE ALL ON FUNCTION public.refuse_gamer_renaming_themselves() FROM PUBLIC;
GRANT ALL ON FUNCTION public.refuse_gamer_renaming_themselves() TO service_role;

CREATE TRIGGER trg_refuse_gamer_renaming_themselves
  BEFORE UPDATE OF first_name, last_name ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.refuse_gamer_renaming_themselves();

COMMENT ON TRIGGER trg_refuse_gamer_renaming_themselves ON public.profiles IS
  'Refuses a gamer''s own session changing the gamer''s name; their parent or an admin changes it (refuse_gamer_renaming_themselves).';
