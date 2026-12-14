-- A seat record's gamer is their first name and birth year, no longer their
-- gender (owner ruling, 2026-12-14). The SV Seat record Klaviyo keeps for each
-- seat stopped carrying the gamer's gender, so nothing reads it out of the
-- snapshot any more. The family's gamers list keeps gender: it feeds the
-- profile's gamer genders, and the events still carry the gamer's gender.
--
-- get_klaviyo_parent_snapshots is replaced in place (CREATE OR REPLACE), so
-- its signature, volatility, security and grants are as they were; its body
-- changes only in the seat record's gamer object, and its comment only where
-- it lists that object's fields.

CREATE OR REPLACE FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) RETURNS TABLE(customer_id uuid, snapshot jsonb)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         jsonb_build_object(
           'profile', jsonb_build_object(
             'id',                p.id,
             'email',             p.email,
             'first_name',        p.first_name,
             'last_name',         p.last_name,
             'phone',             p.phone,
             'locale',            p.locale,
             'spoken_languages',  to_jsonb(p.spoken_languages),
             'currency',          p.currency,
             'created_at',        p.created_at,
             'email_verified_at', p.email_verified_at,
             'home_location', (
               SELECT jsonb_build_object(
                        'id',           l.id,
                        'name',         l.name,
                        'country_code', l.country_code
                      )
                 FROM public.locations l
                WHERE l.id = p.home_location_id
             )
           ),
           'attribution', jsonb_build_object(
             'utm_source',                     p.utm_source,
             'utm_medium',                     p.utm_medium,
             'utm_campaign',                   p.utm_campaign,
             'utm_content',                    p.utm_content,
             'utm_term',                       p.utm_term,
             'signup_intent_kind',             p.signup_intent_kind,
             'signup_intent_id',               p.signup_intent_id,
             'registration_marketing_consent', p.registration_marketing_consent
           ),
           'gamers', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'birth_year',  gp.birth_year,
                        'gender',      gp.gender,
                        'minecraft',   EXISTS (
                                         SELECT 1
                                           FROM public.minecraft_accounts m
                                          WHERE m.user_id = gp.user_id
                                            AND m.minecraft_username IS NOT NULL
                                       ),
                        'roblox',      EXISTS (
                                         SELECT 1
                                           FROM public.roblox_accounts r
                                          WHERE r.user_id = gp.user_id
                                            AND r.roblox_username IS NOT NULL
                                       )
                      )
                      ORDER BY gp.birth_year, gp.user_id
                    )
               FROM public.parent_gamer pg
               JOIN public.gamer_profiles gp ON gp.user_id = pg.gamer_id
              WHERE pg.parent_id = p.id
           ), '[]'::jsonb),
           -- The seats the parent pays for that hold their place now, started
           -- or still to start, so a trial booked weeks ahead is on the profile
           -- from booking. An ended seat is history, which the lists, the
           -- events and the seat records keep.
           'seats', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',            s.id,
                        'enrollment_id', s.enrollment_id,
                        'product',       public.klaviyo_product_document(s.product_id)
                      )
                      ORDER BY s.started_at, s.id
                    )
               FROM public.seats s
              WHERE s.customer_id = p.id
                AND public.is_held_seat(s.ended_at)
           ), '[]'::jsonb),
           -- Every seat the parent pays or paid for, held or ended: one SV Seat
           -- record each, which outlives the seat. A seat deleted before its
           -- session (a trial booking cancelled, moved to another date or
           -- demoted into a date's line) is in none, and the sync deletes its
           -- record.
           'seat_records', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',             s.id,
                        'enrollment_id',  s.enrollment_id,
                        'participant_id', s.participant_id,
                        'started_at',     s.started_at,
                        'ended_at',      s.ended_at,
                        'product',       public.klaviyo_product_document(s.product_id),
                        'gamer',         CASE
                                           WHEN s.participant_id = s.customer_id THEN NULL
                                           ELSE jsonb_build_object(
                                                  'first_name', holder.first_name,
                                                  'birth_year', gp.birth_year
                                                )
                                         END,
                        'placed',        pl.id IS NOT NULL,
                        'first_session', CASE
                                           WHEN first_planned.starts_at IS NULL THEN NULL
                                           ELSE jsonb_build_object(
                                                  'session_date', first_planned.session_date,
                                                  'starts_at',    first_planned.starts_at,
                                                  'local_start',  to_char(
                                                                    first_planned.starts_at AT TIME ZONE pr.timezone,
                                                                    'YYYY-MM-DD"T"HH24:MI:SS'
                                                                  )
                                                )
                                         END
                      )
                      ORDER BY s.started_at, s.id
                    )
               FROM public.seats s
               JOIN public.products pr ON pr.id = s.product_id
               LEFT JOIN public.profiles holder ON holder.id = s.participant_id
               LEFT JOIN public.gamer_profiles gp ON gp.user_id = s.participant_id
                    -- Placed now: the placement holding the place of a seat
                    -- that holds its own, started or still to start — the
                    -- rule group_members_now asks — so a trial is placed from
                    -- booking, in its product's one group. An ended seat's
                    -- placement ended with it.
               LEFT JOIN public.seat_placements pl
                 ON pl.seat_id = s.id
                AND public.is_held_placement(pl.ended_at)
                AND public.is_held_seat(s.ended_at)
                    -- The seat's first session. A dated seat's is the session
                    -- of the date it was booked for, whatever became of the
                    -- seat since. Any other seat's is the earliest planned one
                    -- that ends after the seat started and was not cancelled
                    -- for a group the seat was placed in during it — the
                    -- register rule, so a regroup or an end since changes
                    -- nothing about a session already past, and a seat placed
                    -- nowhere then has nothing cancelled for it. An ended
                    -- seat's first session starts before its end: a seat that
                    -- ran keeps the one it had, and one ended before any
                    -- session has none. The span runs from the product-local
                    -- day before the seat's start, so a session running past
                    -- midnight is in, to 400 days after; none there, none at
                    -- all.
               LEFT JOIN LATERAL (
                      SELECT planned.session_date, planned.starts_at
                        FROM public.planned_group_sessions(
                               pr.id,
                               COALESCE(s.session_date, (s.started_at AT TIME ZONE pr.timezone)::date - 1),
                               COALESCE(s.session_date, (s.started_at AT TIME ZONE pr.timezone)::date + 400)
                             ) AS planned
                       WHERE s.session_date IS NOT NULL
                          OR (    planned.ends_at > s.started_at
                              AND (s.ended_at IS NULL OR planned.starts_at < s.ended_at)
                              AND NOT EXISTS (
                                    SELECT 1
                                      FROM unnest(planned.cancelled_group_ids) AS cancelled(group_id)
                                     CROSS JOIN LATERAL public.group_placements_during(
                                             cancelled.group_id,
                                             public.group_session_starts_at(cancelled.group_id, planned.session_date),
                                             public.group_session_ends_at(cancelled.group_id, planned.session_date)
                                           ) AS register
                                     WHERE register.seat_id = s.id
                                  ))
                       ORDER BY planned.starts_at, planned.session_date
                       LIMIT 1
                    ) AS first_planned ON true
              WHERE s.customer_id = p.id
           ), '[]'::jsonb),
           'waitlist_entries', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'id',      w.id,
                        'product', public.klaviyo_product_document(w.product_id)
                      )
                      ORDER BY w.waitlisted_at, w.id
                    )
               FROM public.waitlist_entries w
              WHERE w.customer_id = p.id
                AND public.waitlist_entry_is_open(w.product_id, w.session_date)
           ), '[]'::jsonb),
           'subscriptions', COALESCE((
             SELECT jsonb_agg(
                      jsonb_build_object(
                        'seat_id',            fs.seat_id,
                        'current_period_end', fs.current_period_end
                      )
                      ORDER BY fs.created_at, fs.id
                    )
               FROM public.family_subscriptions fs
              WHERE fs.customer_id = p.id
                AND fs.ended_at IS NULL
           ), '[]'::jsonb),
           'payments', (
             SELECT jsonb_build_object(
                      'first_at',      min(pay.created_at),
                      'last_at',       max(pay.created_at),
                      'lifetime_cents', COALESCE((
                        SELECT jsonb_object_agg(per.currency, per.total)
                          FROM (
                            SELECT pay2.currency, sum(pay2.amount_cents) AS total
                              FROM public.payments pay2
                             WHERE pay2.customer_id = p.id
                               AND pay2.purpose <> 'reservation_duplicate'::public.payment_purpose
                             GROUP BY pay2.currency
                          ) AS per
                      ), '{}'::jsonb)
                    )
               FROM public.payments pay
              WHERE pay.customer_id = p.id
                AND pay.purpose <> 'reservation_duplicate'::public.payment_purpose
           )
         )
    FROM public.profiles p
   WHERE p.id = ANY (p_customer_ids)
     AND p.role = 'customer'::public.user_role;
$$;

COMMENT ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) IS 'The single definition of what Klaviyo is told about a parent: one row per named id that is a parent (role customer), and none for any other — a parent deleted, an account promoted to gedu, or one that was never a parent — which tells the sync to delete that Klaviyo profile, or never create it. `profile`: id, email, names, phone, locale, spoken_languages, currency, created_at, email_verified_at and home_location ({id, name, country_code}, null when unset; the canonical name only). `attribution`: the five utm_* values, signup_intent_kind and signup_intent_id, and registration_marketing_consent — all write-once. `gamers`: every linked gamer as {birth_year, gender, minecraft, roblox}, the last two whether a username is linked. `seats`: every seat the parent pays for that holds its place now (is_held_seat), started or still to start, so a trial booked ahead is on the profile from booking, as {id, enrollment_id, product}, product being klaviyo_product_document; an ended seat is left out. `seat_records`: every seat the parent pays or paid for, held or ended, in start order, as {id, enrollment_id, participant_id, started_at, ended_at, product, gamer, placed, first_session}: participant_id the seat holder, which the sync records beside the record it writes and never sends; ended_at as stored, an instant still to come on a dated seat whose day has not ended; gamer is null on the parent''s own seat and otherwise {first_name, birth_year} of the participant; placed is whether a placement holding its place (is_held_placement), started or still to start, belongs to a seat holding its place (is_held_seat); first_session is, on a dated seat (seats.session_date), the session the plan holds on its date, and on any other seat the earliest planned session (planned_group_sessions: holidays left out) ending after the seat started, starting before it ended (if it has), and not cancelled for a group the seat was placed in during it (group_placements_during over group_session_starts_at and group_session_ends_at: the session''s register, so a regroup or an end since changes nothing, and a seat placed nowhere then has nothing cancelled for it), searched from the product-local day before its start to 400 days after — as {session_date, starts_at, local_start}, local_start the product-local wall clock without an offset, or null when there is none. A seat deleted before its session is in neither list. A gamer is never more than their first name, birth year, gender and linked games: no last name and no birth month. `waitlist_entries`: every open place in line the parent holds (waitlist_entry_is_open: an entry whose date''s session has ended is left out) as {id, product}, in line order. `subscriptions`: every subscription that has not ended with its seat as {seat_id, current_period_end}. `payments`: {first_at, last_at, lifetime_cents}, lifetime_cents an object of summed amount_cents per currency, refunded duplicates (reservation_duplicate) left out of all three. Gamer facts and the parent''s phone are in it, so it is for the service role alone.';

REVOKE ALL ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_klaviyo_parent_snapshots(p_customer_ids uuid[]) TO service_role;
