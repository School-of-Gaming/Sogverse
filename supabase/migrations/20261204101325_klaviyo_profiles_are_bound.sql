-- Sogverse keeps which Klaviyo profile is each parent's.
--
-- Until now nothing stored it: every write found the profile again, by
-- external id or by address, and two drains running at once let an event's
-- address-only subscribe race the profile's own write and create a second
-- profile for one parent. A parent is now bound to one Klaviyo id, once, by
-- the one code path that may create a profile, and every other write names
-- that id.
--
-- The binding gates the events: one is sent only to a bound parent whose
-- Klaviyo profile is current, because a send names the profile by id and the
-- parent's address together, and Klaviyo rewrites the profile's address to
-- the one sent. A parent still owing their registration can never be bound,
-- so the claim's old check for them is carried by the binding now, and
-- bind_klaviyo_profile refuses one outright.
--
-- Nothing is backfilled. A parent synced before the binding existed has events
-- the claim will not take, and the sync files them for a profile sync — which
-- binds them — before each claim of events. A quiet one, with no event coming
-- due, is filed when somebody looks: the parent opening their email marketing
-- in Settings, or an admin opening their user page. A parent unbound because
-- Klaviyo no longer holds their profile is filed the same way, by the unbind
-- itself.
--
-- Klaviyo keeps email consent with the address, so a subscribed parent whose
-- address the profile sync moves is subscribed again at the new one. That
-- carry is owed from the moment the sync decides to move the address until the
-- subscribe has been sent, and the profile outbox row now keeps it owed across
-- a failed sync, its backoff and a fresh filing, so a retry finishes it.
--
-- An admin reads which Klaviyo profile a parent is bound to, to link to it.

-- ---------------------------------------------------------------------------
-- The binding
-- ---------------------------------------------------------------------------

CREATE TABLE public.klaviyo_profile_links (
    customer_id        uuid PRIMARY KEY,
    klaviyo_profile_id text NOT NULL UNIQUE,
    created_at         timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT klaviyo_profile_links_klaviyo_profile_id_not_empty CHECK (klaviyo_profile_id <> '')
);

COMMENT ON TABLE public.klaviyo_profile_links IS 'Which Klaviyo profile is each parent''s: one row per parent the sync has given a Klaviyo profile, made by bind_klaviyo_profile and by nothing else. Every Klaviyo write after the bind names the bound id rather than finding the profile again by address or external id, which is what keeps two syncs running at once from creating a second profile for one parent. A row is never overwritten: a parent keeps the id they were bound to until unbind_klaviyo_profile removes it — when Klaviyo answers that it no longer holds that profile, or once the sync has deleted it. NO foreign key to profiles, on purpose: the row must outlive the parent, because deleting a gone parent''s Klaviyo profile needs its id after the parent row is gone. claim_klaviyo_event_jobs sends a registered parent''s events only once they are bound. Service role only; RLS on with no policy.';
COMMENT ON COLUMN public.klaviyo_profile_links.customer_id IS 'The parent''s profile id, which is also their Klaviyo external id. Not a foreign key: the row must outlive the profile it names.';
COMMENT ON COLUMN public.klaviyo_profile_links.klaviyo_profile_id IS 'Klaviyo''s own id for the parent''s profile. Unique: one Klaviyo profile is never two parents''.';
COMMENT ON COLUMN public.klaviyo_profile_links.created_at IS 'When the parent was bound.';

ALTER TABLE public.klaviyo_profile_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.klaviyo_profile_links FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.klaviyo_profile_links TO service_role;

-- The profile outbox deletes a gone parent's Klaviyo profile by the bound id.
COMMENT ON TABLE public.klaviyo_profile_outbox IS 'Parents whose Klaviyo profile has something not yet told: one row per parent, filed by enqueue_klaviyo_profiles from triggers on every table the Klaviyo snapshot reads, and deleted by finish_klaviyo_profile_job once a sync has told everything up to the row''s seq and owes no consent carry. NO foreign key to profiles, on purpose: a deleted parent stays filed, the snapshot then returns nothing for them, and the sync deletes their Klaviyo profile by the id klaviyo_profile_links keeps for them. The sync route works it through claim_klaviyo_profile_jobs, which leases rows, because no lock can be held across the HTTP calls a sync makes. A row whose sync has failed 12 times in a row stays, with next_attempt_at at infinity, until the parent changes again. While a parent has a row here, in any state, claim_klaviyo_event_jobs holds their events back. Service role only; RLS on with no policy.';

-- ---------------------------------------------------------------------------
-- The sync's three calls on it
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[])
RETURNS TABLE(customer_id uuid, klaviyo_profile_id text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT l.customer_id, l.klaviyo_profile_id
    FROM public.klaviyo_profile_links l
   WHERE l.customer_id = ANY (p_customer_ids);
$$;

COMMENT ON FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) IS 'The Klaviyo profile id each named parent is bound to: one row per named parent that is bound, and none for one that is not. Service role only.';

REVOKE ALL ON FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_klaviyo_profile_links(p_customer_ids uuid[]) TO service_role;

CREATE FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text)
RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_bound text;
BEGIN
  -- Only a registered parent is ever given a Klaviyo profile, and the stamp is
  -- never taken back, so a parent who still owes it has nothing to bind. The
  -- event claim relies on that to hold their events back.
  IF public.klaviyo_parent_owes_registration(p_customer_id) THEN
    RAISE EXCEPTION 'A parent who still owes their registration has no Klaviyo profile to bind';
  END IF;

  BEGIN
    INSERT INTO public.klaviyo_profile_links (customer_id, klaviyo_profile_id)
    VALUES (p_customer_id, p_klaviyo_profile_id)
    ON CONFLICT (customer_id) DO NOTHING
    RETURNING klaviyo_profile_id INTO v_bound;
  EXCEPTION WHEN unique_violation THEN
    -- The parent's own row is the conflict the insert absorbs, so this is the
    -- Klaviyo id already bound to another parent.
    RAISE EXCEPTION 'Klaviyo profile % is already bound to another parent', p_klaviyo_profile_id
      USING ERRCODE = 'unique_violation';
  END;

  IF v_bound IS NULL THEN
    -- Already bound, perhaps by a sync that committed a moment ago: the
    -- existing id stands.
    SELECT l.klaviyo_profile_id INTO v_bound
      FROM public.klaviyo_profile_links l
     WHERE l.customer_id = p_customer_id;
  END IF;
  RETURN v_bound;
END;
$$;

COMMENT ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) IS 'Binds a parent to a Klaviyo profile if they are not bound yet, and answers the Klaviyo id they are bound to now: p_klaviyo_profile_id when this call bound them, the existing id when they were already bound, which is never overwritten. Raises unique_violation when another parent already holds that Klaviyo id, and refuses a parent who still owes their registration, who has no snapshot and so no profile. Service role only.';

REVOKE ALL ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) TO service_role;

CREATE FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text)
RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  DELETE FROM public.klaviyo_profile_links l
   WHERE l.customer_id        = p_customer_id
     AND l.klaviyo_profile_id = p_klaviyo_profile_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- A parent who is still a customer has lost a profile Klaviyo no longer
  -- holds, and is filed so that the next profile sync binds them afresh; until
  -- it has, their events wait. A parent who is gone is filed by nothing.
  PERFORM public.enqueue_klaviyo_profiles(ARRAY[p_customer_id]);
  RETURN true;
END;
$$;

COMMENT ON FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) IS 'Removes a parent''s binding only while it still names p_klaviyo_profile_id, and answers whether it did. The sync calls it when Klaviyo answers that it no longer holds the bound profile, and once it has deleted a gone parent''s profile; naming the id means a binding made since, to another profile, is left alone. A parent it unbinds who is still a customer is filed in the profile outbox through enqueue_klaviyo_profiles, so the next profile sync binds them afresh. Service role only.';

REVOKE ALL ON FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.unbind_klaviyo_profile(p_customer_id uuid, p_klaviyo_profile_id text) TO service_role;

CREATE FUNCTION public.file_unbound_klaviyo_parents()
RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT e.customer_id), '{}')
    INTO v_ids
    FROM public.klaviyo_event_outbox e
    JOIN public.profiles p
      ON p.id = e.customer_id
     AND p.role = 'customer'::public.user_role
     AND p.registration_completed_at IS NOT NULL
   WHERE e.next_attempt_at <= now()
     AND (e.leased_until IS NULL OR e.leased_until <= now())
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_links l
                      WHERE l.customer_id = e.customer_id)
     AND NOT EXISTS (SELECT 1
                       FROM public.klaviyo_profile_outbox o
                      WHERE o.customer_id = e.customer_id);

  PERFORM public.file_klaviyo_profiles(v_ids);
  RETURN cardinality(v_ids);
END;
$$;

COMMENT ON FUNCTION public.file_unbound_klaviyo_parents() IS 'Files in the Klaviyo profile outbox every registered parent with a due event who is neither bound in klaviyo_profile_links nor already filed, and answers how many it filed. claim_klaviyo_event_jobs never claims such a parent''s events, and nothing else would file them: a parent whose profile was last synced before the binding existed. The sync calls it before every claim of events, so such a parent binds themselves on the next profile sync and their events follow. Service role only.';

REVOKE ALL ON FUNCTION public.file_unbound_klaviyo_parents() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.file_unbound_klaviyo_parents() TO service_role;

CREATE FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid)
RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  -- A parent already filed is left as they are: filing again would reset a
  -- failing row's backoff every time somebody looked.
  IF NOT EXISTS (SELECT 1
                   FROM public.profiles p
                  WHERE p.id = p_customer_id
                    AND p.role = 'customer'::public.user_role
                    AND p.registration_completed_at IS NOT NULL)
     OR EXISTS (SELECT 1
                  FROM public.klaviyo_profile_links l
                 WHERE l.customer_id = p_customer_id)
     OR EXISTS (SELECT 1
                  FROM public.klaviyo_profile_outbox o
                 WHERE o.customer_id = p_customer_id) THEN
    RETURN false;
  END IF;

  PERFORM public.file_klaviyo_profiles(ARRAY[p_customer_id]);
  RETURN true;
END;
$$;

COMMENT ON FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) IS 'Files one registered parent in the Klaviyo profile outbox when they are neither bound in klaviyo_profile_links nor already filed, and answers whether it did; the filing kicks the sync, whose profile sync binds them. The observation point for a quiet parent synced before the binding existed, whom no event or change would file: the parent''s email marketing in Settings calls it on finding them unbound, and get_admin_klaviyo_profile_id does when an admin opens their user page. Service role only.';

REVOKE ALL ON FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.file_unbound_klaviyo_parent(p_customer_id uuid) TO service_role;

-- The event sync files a parent whose Klaviyo profile it finds out of date.
GRANT EXECUTE ON FUNCTION public.enqueue_klaviyo_profiles(p_customer_ids uuid[]) TO service_role;

COMMENT ON FUNCTION public.enqueue_klaviyo_profiles(p_customer_ids uuid[]) IS 'Files customer rows in the Klaviyo profile outbox through file_klaviyo_profiles: only ids whose profile exists with role customer, registered or not — get_klaviyo_parent_snapshots decides who reaches Klaviyo. Called by the triggers on every table the Klaviyo snapshot reads, by unbind_klaviyo_profile, and by the sync for a parent whose bound Klaviyo profile no longer holds their address. Service role only.';

-- ---------------------------------------------------------------------------
-- An event waits for its parent's binding
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_klaviyo_event_jobs(p_limit integer, p_customer_ids uuid[] DEFAULT NULL::uuid[])
RETURNS TABLE(event_id uuid, kind public.klaviyo_event_kind, customer_id uuid)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  WITH due AS (
    SELECT e.id
      FROM public.klaviyo_event_outbox e
     WHERE e.next_attempt_at <= now()
       AND (e.leased_until IS NULL OR e.leased_until <= now())
       AND (p_customer_ids IS NULL OR e.customer_id = ANY (p_customer_ids))
       AND (
             -- A parent whose Klaviyo profile is bound and current: no row in
             -- the profile outbox at all, due, leased or parked.
             (    EXISTS (SELECT 1
                            FROM public.klaviyo_profile_links l
                           WHERE l.customer_id = e.customer_id)
              AND NOT EXISTS (SELECT 1
                                FROM public.klaviyo_profile_outbox o
                               WHERE o.customer_id = e.customer_id))
             -- Or one who is no longer a parent, whose event is dropped.
             OR NOT EXISTS (SELECT 1
                              FROM public.profiles p
                             WHERE p.id = e.customer_id
                               AND p.role = 'customer'::public.user_role)
           )
     ORDER BY e.next_attempt_at, e.occurred_at, e.id
     LIMIT greatest(p_limit, 0)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.klaviyo_event_outbox e
     SET leased_until = now() + interval '2 minutes',
         attempts     = e.attempts + 1
    FROM due
   WHERE e.id = due.id
  RETURNING e.id, e.kind, e.customer_id;
$$;

COMMENT ON FUNCTION public.claim_klaviyo_event_jobs(p_limit integer, p_customer_ids uuid[]) IS 'Leases up to p_limit due rows of the Klaviyo event outbox for two minutes, oldest first, and returns each row''s id, kind and parent. p_customer_ids narrows the claim to named parents. An event is claimed only when its parent is bound in klaviyo_profile_links and has no row in klaviyo_profile_outbox, due, leased or parked — a send names the profile by its bound id and the parent''s current address, and Klaviyo rewrites the profile''s address to the one sent, so the profile must already say what the snapshot says — or when its parent is no longer a customer (deleted, or registered as a gedu), so that the sync drops it unsent. A parent who still owes their registration is neither, since bind_klaviyo_profile refuses them: a Google parent''s account opening waits for the stamp, which files them, and for the profile sync that binds them. Due, SKIP LOCKED and the attempt count work as claim_klaviyo_profile_jobs''s do. Service role only.';

REVOKE ALL ON FUNCTION public.claim_klaviyo_event_jobs(p_limit integer, p_customer_ids uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_klaviyo_event_jobs(p_limit integer, p_customer_ids uuid[]) TO service_role;

-- ---------------------------------------------------------------------------
-- A consent carry survives a retry
-- ---------------------------------------------------------------------------

ALTER TABLE public.klaviyo_profile_outbox
  ADD COLUMN consent_carry_owed boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.klaviyo_profile_outbox.consent_carry_owed IS 'Whether the parent''s Klaviyo profile owes the address it holds a subscription. Klaviyo keeps email consent with the address, so a subscribed profile moved to a new address is left never subscribed there. The profile sync sets this through record_klaviyo_consent_carry when it finds the profile subscribed at another address than the parent''s, before it moves the address; from then on every sync of the row reads the profile''s standing after its write and subscribes the address it now holds unless that address is subscribed already, unsubscribed or suppressed, and clears this through settle_klaviyo_consent_carry once it has. A parent who changes address again before then is carried to the latest one, since every sync writes the address the parent has now. A failed sync, its backoff, parking and a fresh filing leave it owed; finish_klaviyo_profile_job keeps the row while it is owed, so the row is never finished with the carry undone. A sync that deletes the parent''s Klaviyo profile, the parent being gone, settles it unsent.';

-- The claim hands the sync whether a carry is owed.
DROP FUNCTION public.claim_klaviyo_profile_jobs(p_limit integer, p_customer_ids uuid[]);

CREATE FUNCTION public.claim_klaviyo_profile_jobs(p_limit integer, p_customer_ids uuid[] DEFAULT NULL::uuid[])
RETURNS TABLE(customer_id uuid, seq bigint, consent_carry_owed boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  WITH due AS (
    SELECT o.customer_id
      FROM public.klaviyo_profile_outbox o
     WHERE o.next_attempt_at <= now()
       AND (o.leased_until IS NULL OR o.leased_until <= now())
       AND (p_customer_ids IS NULL OR o.customer_id = ANY (p_customer_ids))
     ORDER BY o.next_attempt_at, o.customer_id
     LIMIT greatest(p_limit, 0)
       FOR UPDATE SKIP LOCKED
  )
  UPDATE public.klaviyo_profile_outbox o
     SET leased_until = now() + interval '2 minutes',
         attempts     = o.attempts + 1
    FROM due
   WHERE o.customer_id = due.customer_id
  RETURNING o.customer_id, o.seq, o.consent_carry_owed;
$$;

COMMENT ON FUNCTION public.claim_klaviyo_profile_jobs(p_limit integer, p_customer_ids uuid[]) IS 'Leases up to p_limit due rows of the Klaviyo profile outbox for two minutes and returns each parent id with the seq the sync must finish against and whether a consent carry is owed (see klaviyo_profile_outbox.consent_carry_owed). Due means next_attempt_at has come and no live lease is held; SKIP LOCKED lets two syncs claim at once without waiting on each other. p_customer_ids narrows the claim to named parents. Each claim counts one attempt. Service role only.';

REVOKE ALL ON FUNCTION public.claim_klaviyo_profile_jobs(p_limit integer, p_customer_ids uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_klaviyo_profile_jobs(p_limit integer, p_customer_ids uuid[]) TO service_role;

-- A row is finished only once its carry is done.
CREATE OR REPLACE FUNCTION public.finish_klaviyo_profile_job(p_customer_id uuid, p_seq bigint, p_error text DEFAULT NULL::text)
RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  IF p_error IS NULL THEN
    DELETE FROM public.klaviyo_profile_outbox o
     WHERE o.customer_id = p_customer_id
       AND o.seq         = p_seq
       AND NOT o.consent_carry_owed;
    IF FOUND THEN
      RETURN false;
    END IF;

    -- The parent changed while the sync ran, or a consent carry is still owed
    -- — recorded by a sync that ran alongside this one once its lease lapsed:
    -- hand the row back, due now, and tell the caller to run it again. No row
    -- at all means another sync already finished it, and there is nothing left
    -- to tell.
    UPDATE public.klaviyo_profile_outbox o
       SET leased_until = NULL
     WHERE o.customer_id = p_customer_id;
    RETURN FOUND;
  END IF;

  -- Backoff of 2^attempts minutes, capped at an hour; after 12 attempts the
  -- row stops being scheduled, and stays until the parent changes again.
  UPDATE public.klaviyo_profile_outbox o
     SET leased_until    = NULL,
         last_error      = left(p_error, 2000),
         next_attempt_at = CASE
                             WHEN o.attempts >= 12 THEN 'infinity'::timestamp with time zone
                             ELSE now() + make_interval(mins => least(power(2, o.attempts), 60)::integer)
                           END
   WHERE o.customer_id = p_customer_id;
  RETURN false;
END;
$$;

COMMENT ON FUNCTION public.finish_klaviyo_profile_job(p_customer_id uuid, p_seq bigint, p_error text) IS 'Ends a sync of one claimed Klaviyo profile outbox row, and answers whether to run it again. Success (p_error null) deletes the row when its seq is still p_seq and no consent carry is owed, and answers false; when the seq moved — the parent changed while the sync ran — or a carry is still owed, it releases the lease, leaving the row due, and answers true. Failure releases the lease, records p_error (cut to 2000 characters) and pushes next_attempt_at out by 2^attempts minutes, capped at an hour; once the row has been claimed 12 times it is pushed to infinity and stays until the next enqueue resets it. Failure answers false, and leaves an owed carry owed. Service role only.';

CREATE FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid)
RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  UPDATE public.klaviyo_profile_outbox o
     SET consent_carry_owed = true
   WHERE o.customer_id = p_customer_id;
  -- The sync holds the row it is syncing; with no row there is nowhere to keep
  -- the carry, so the address must not move.
  IF NOT FOUND THEN
    RAISE EXCEPTION 'The parent has no Klaviyo profile outbox row to owe a consent carry on'
      USING ERRCODE = 'no_data_found';
  END IF;
END;
$$;

COMMENT ON FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) IS 'Marks a consent carry owed on the parent''s Klaviyo profile outbox row (klaviyo_profile_outbox.consent_carry_owed). The profile sync calls it before it moves a subscribed profile to the parent''s new address, so a sync failing after the move leaves the subscribe for a retry. Raises no_data_found when the parent has no row. Service role only.';

REVOKE ALL ON FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_klaviyo_consent_carry(p_customer_id uuid) TO service_role;

CREATE FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid)
RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  UPDATE public.klaviyo_profile_outbox o
     SET consent_carry_owed = false
   WHERE o.customer_id = p_customer_id;
$$;

COMMENT ON FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) IS 'Clears a consent carry owed on the parent''s Klaviyo profile outbox row (klaviyo_profile_outbox.consent_carry_owed): the profile sync calls it once the address the profile holds is subscribed, or was found subscribed, unsubscribed or suppressed already, and once it has deleted the Klaviyo profile of a parent who is gone. A parent with no row is left as they are. Service role only.';

REVOKE ALL ON FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_klaviyo_consent_carry(p_customer_id uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- An admin reads a parent's binding, and looking files one who has none
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid)
RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
BEGIN
  PERFORM public.assert_admin();

  -- An admin looking at a registered parent who is not bound files them, so
  -- the page answers with the profile once the sync has bound them.
  PERFORM public.file_unbound_klaviyo_parent(p_customer_id);

  RETURN (SELECT l.klaviyo_profile_id
            FROM public.klaviyo_profile_links l
           WHERE l.customer_id = p_customer_id);
END;
$$;

COMMENT ON FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) IS 'The Klaviyo profile id the parent is bound to in klaviyo_profile_links, or NULL when they are not bound, for the admin user page''s link to the profile. A registered parent it finds unbound and not yet filed it files for a profile sync through file_unbound_klaviyo_parent, so it is volatile: looking is what binds a quiet parent synced before the binding existed. Admin-only, guard-first on assert_admin; it crosses the boundary of klaviyo_profile_links and the profile outbox, which grant authenticated nothing.';

REVOKE ALL ON FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_klaviyo_profile_id(p_customer_id uuid) TO authenticated;

COMMENT ON FUNCTION public.klaviyo_parent_owes_registration(p_customer_id uuid) IS 'Whether this id is a customer row still owing its registration. bind_klaviyo_profile refuses such a parent, which is what holds their events back in claim_klaviyo_event_jobs: the finish page records a Google parent''s terms — filing account_created — a moment before it stamps the registration, and a sync claiming the event in between would find no snapshot and drop it, and with it the one subscription Sogverse ever sends. A row that is gone or not a customer answers false. Granted to nobody.';
