-- =============================================================================
-- Seed data for local Supabase (supabase db reset)
-- Uses deterministic UUIDs in the 00000000-0000-0000-0000-0000000000xx range
-- that never collide with real user data.
--
-- Nothing makes a profile from an auth.users insert: section 1 inserts the
-- auth rows, and section 2 inserts each account's profile and its role's
-- extension row, as the create functions would. An auth user with no profile
-- is not an account, and section 1 holds some of those on purpose.
-- =============================================================================

-- All test users use this password: testpassword123

-- =============================================================================
-- 1. Test Users (auth.users + auth.identities)
-- =============================================================================

-- Admin
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'admin@test.local',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('first_name', 'Test', 'last_name', 'Admin', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000001',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000001', 'email', 'admin@test.local'),
  'email', '00000000-0000-0000-0000-000000000001',
  NOW(), NOW(), NOW()
);

-- Customer 1
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000002',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'customer@test.local',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('role', 'customer', 'first_name', 'Test', 'last_name', 'Customer', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000002',
  '00000000-0000-0000-0000-000000000002',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000002', 'email', 'customer@test.local'),
  'email', '00000000-0000-0000-0000-000000000002',
  NOW(), NOW(), NOW()
);

-- Gedu
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000003',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'gedu@test.local',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('first_name', 'Test', 'last_name', 'Gedu', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000003',
  '00000000-0000-0000-0000-000000000003',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000003', 'email', 'gedu@test.local'),
  'email', '00000000-0000-0000-0000-000000000003',
  NOW(), NOW(), NOW()
);

-- Gamer
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000004',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'testgamer@gamer.sogverse.internal',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('first_name', 'Test', 'last_name', 'Gamer', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000004',
  '00000000-0000-0000-0000-000000000004',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000004', 'email', 'testgamer@gamer.sogverse.internal'),
  'email', '00000000-0000-0000-0000-000000000004',
  NOW(), NOW(), NOW()
);

-- Customer 2 (for cross-customer auth tests)
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000005',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'customer2@test.local',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('role', 'customer', 'first_name', 'Test', 'last_name', 'Customer 2', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000005',
  '00000000-0000-0000-0000-000000000005',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000005', 'email', 'customer2@test.local'),
  'email', '00000000-0000-0000-0000-000000000005',
  NOW(), NOW(), NOW()
);

-- Gamer 2 (second gamer linked to customer 1 — needed for v2 race / waitlist
-- monotonicity tests where two distinct (customer, gamer) pairs are required.
-- Linked to customer 1 because the join_waitlist_v2 idempotency check is keyed
-- on participant_id alone, so distinct gamers — not distinct customers — are what
-- yields independent rows.)
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000006',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'testgamer-c1@gamer.sogverse.internal',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('first_name', 'Test', 'last_name', 'Gamer 2', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000006',
  '00000000-0000-0000-0000-000000000006',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000006', 'email', 'testgamer-c1@gamer.sogverse.internal'),
  'email', '00000000-0000-0000-0000-000000000006',
  NOW(), NOW(), NOW()
);

-- A Google sign-in that never finished signing up: an auth user with a Google
-- identity and no profile, so no account — the leftover a sign-up can build
-- on. The one auth user here whose provider is not `email`, which the Admin
-- API cannot make (it creates every user as `email`). It carries what Google
-- sends — a whole name and no locale — and no password.
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000007',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'google-customer@test.local',
  '',
  NOW(), NOW(),
  '{"provider":"google","providers":["google"]}',
  jsonb_build_object(
    'iss', 'https://accounts.google.com',
    'sub', '100000000000000000007',
    'provider_id', '100000000000000000007',
    'email', 'google-customer@test.local',
    'email_verified', true,
    'full_name', 'Test Google',
    'name', 'Test Google'
  ),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000007',
  '00000000-0000-0000-0000-000000000007',
  jsonb_build_object(
    'iss', 'https://accounts.google.com',
    'sub', '100000000000000000007',
    'email', 'google-customer@test.local',
    'email_verified', true,
    'full_name', 'Test Google',
    'name', 'Test Google'
  ),
  'google', '100000000000000000007',
  NOW(), NOW(), NOW()
);

-- Pending Google sign-ups a sign-up must not build on as they are, one shape
-- each, none with a profile. The Admin API cannot make any of them.
--   …09  its Google identity reports a new address the row never took (GoTrue
--        moves an identity on a later sign-in, never the row).
--   …10  two provider identities.
--   …11  a Google identity and a password.
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
)
SELECT f.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', f.email,
       f.password, NOW(), NOW(),
       '{"provider":"google","providers":["google"]}',
       jsonb_build_object('email', f.email, 'email_verified', true),
       '', '', '', '',
       NOW(), NOW()
  FROM (VALUES
    ('00000000-0000-0000-0000-000000000009'::uuid, 'google-stale-old@test.local', ''),
    ('00000000-0000-0000-0000-000000000010'::uuid, 'google-two@test.local', ''),
    ('00000000-0000-0000-0000-000000000011'::uuid, 'google-password@test.local', crypt('testpassword123', gen_salt('bf')))
  ) AS f(id, email, password);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
)
SELECT gen_random_uuid(), f.user_id,
       jsonb_build_object('sub', f.provider_id, 'email', f.email, 'email_verified', true),
       f.provider, f.provider_id,
       NOW(), NOW(), NOW()
  FROM (VALUES
    ('00000000-0000-0000-0000-000000000009'::uuid, 'google', '100000000000000000009', 'google-stale-new@test.local'),
    ('00000000-0000-0000-0000-000000000010'::uuid, 'google', '100000000000000000010', 'google-two@test.local'),
    ('00000000-0000-0000-0000-000000000010'::uuid, 'apple',  '000010.apple',          'google-two@test.local'),
    ('00000000-0000-0000-0000-000000000011'::uuid, 'google', '100000000000000000011', 'google-password@test.local')
  ) AS f(user_id, provider, provider_id, email);

-- An auth user with a password and no profile: what a direct GoTrue sign-up
-- with the public key leaves behind. It can sign in, and must reach nothing.
INSERT INTO auth.users (
  id, instance_id, aud, role, email,
  encrypted_password, email_confirmed_at, last_sign_in_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, email_change, email_change_token_new, recovery_token,
  created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000008',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'profileless@test.local',
  crypt('testpassword123', gen_salt('bf')),
  NOW(), NOW(),
  '{"provider":"email","providers":["email"]}',
  jsonb_build_object('first_name', 'No', 'last_name', 'Profile', 'locale', 'en'),
  '', '', '', '',
  NOW(), NOW()
);
INSERT INTO auth.identities (
  id, user_id, identity_data, provider, provider_id, last_sign_in_at, created_at, updated_at
) VALUES (
  '00000000-0000-0000-0000-000000000008',
  '00000000-0000-0000-0000-000000000008',
  jsonb_build_object('sub', '00000000-0000-0000-0000-000000000008', 'email', 'profileless@test.local'),
  'email', '00000000-0000-0000-0000-000000000008',
  NOW(), NOW(), NOW()
);

-- =============================================================================
-- 2. Profiles and their role's extension rows
-- =============================================================================

INSERT INTO profiles (id, email, role, first_name, last_name, locale) VALUES
  ('00000000-0000-0000-0000-000000000001', 'admin@test.local',                     'admin',    'Test', 'Admin',      'en'),
  ('00000000-0000-0000-0000-000000000002', 'customer@test.local',                  'customer', 'Test', 'Customer',   'en'),
  ('00000000-0000-0000-0000-000000000003', 'gedu@test.local',                      'gedu',     'Test', 'Gedu',       'en'),
  ('00000000-0000-0000-0000-000000000004', 'testgamer@gamer.sogverse.internal',    'gamer',    'Test', 'Gamer',      'en'),
  ('00000000-0000-0000-0000-000000000005', 'customer2@test.local',                 'customer', 'Test', 'Customer 2', 'en'),
  ('00000000-0000-0000-0000-000000000006', 'testgamer-c1@gamer.sogverse.internal', 'gamer',    'Test', 'Gamer 2',    'en');

INSERT INTO customer_profiles (user_id) VALUES
  ('00000000-0000-0000-0000-000000000002'),
  ('00000000-0000-0000-0000-000000000005');

-- The gedu is seeded certified, so the account is trusted from its first
-- sign-in rather than waiting on an admin to certify it.
INSERT INTO gedu_profiles (user_id, certified, certified_at)
VALUES ('00000000-0000-0000-0000-000000000003', true, now());

-- Gamers are email-first: each keeps the synthetic address its auth user has.
INSERT INTO gamer_profiles (user_id, birth_year, birth_month, gender) VALUES
  ('00000000-0000-0000-0000-000000000004', 2015, 6, 'boy'),
  ('00000000-0000-0000-0000-000000000006', 2016, 3, 'girl');

-- =============================================================================
-- 4. Parent-Gamer Link
-- =============================================================================

INSERT INTO parent_gamer (id, parent_id, gamer_id) VALUES (
  '00000000-0000-0000-0000-000000000100',
  '00000000-0000-0000-0000-000000000002', -- customer 1
  '00000000-0000-0000-0000-000000000004'  -- gamer
);

INSERT INTO parent_gamer (id, parent_id, gamer_id) VALUES (
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000002', -- customer 1
  '00000000-0000-0000-0000-000000000006'  -- gamer 2
);

-- =============================================================================
-- 5. Locations (for product-location and gedu-coverage tests)
-- =============================================================================
-- Finland -> Uusimaa (region) -> Helsinki (municipality) -> Test School (site).
-- The site is the leaf referenced by product-location tests.

-- name_i18n mirrors the seeded classification: regions/municipalities carry
-- their official Swedish name, and the country carries its native name plus the
-- published translations. Sites fall back to `name` — a site has one
-- name, whoever is reading.
--
-- These are their own rows, not the seeded classification: the country here is
-- a fixture with a fixed id, so it does not inherit anything a migration does
-- to the real Finland row. Keeping the two spelled the same is deliberate, so a
-- test reading a fixture chain and one reading the real one can assert the same
-- thing — which is exactly what caught this when they disagreed.
INSERT INTO locations (id, name, type, parent_id, country_code, name_i18n) VALUES
  ('00000000-0000-0000-0000-000000000200', 'Suomi',       'country',      NULL,                                   'FI', '{"sv": "Finland", "en": "Finland", "fr": "Finlande"}'),
  ('00000000-0000-0000-0000-000000000201', 'Uusimaa',     'region',       '00000000-0000-0000-0000-000000000200', 'FI', '{"sv": "Nyland"}'),
  ('00000000-0000-0000-0000-000000000202', 'Helsinki',    'municipality', '00000000-0000-0000-0000-000000000201', 'FI', '{"sv": "Helsingfors"}'),
  ('00000000-0000-0000-0000-000000000203', 'Test School', 'site',         '00000000-0000-0000-0000-000000000202', 'FI', NULL);

-- =============================================================================
-- 6. Help Requests
-- =============================================================================

INSERT INTO help_requests (user_id, message) VALUES
  ('00000000-0000-0000-0000-000000000002', 'Test help request from customer');

-- =============================================================================
-- 7. Fixture functions
-- =============================================================================
-- Functions the DB tests call and nothing else may. They are defined here and
-- never in a migration, so they exist only in the tests' database: never on
-- staging or prod, and never in the generated types. Each is granted to
-- service_role alone, so no signed-in caller can reach one and the
-- authorization spine, which classifies what `authenticated` can call, never
-- sees them.

-- A product and its schedule slots, in one transaction.
--
-- Every product must have a slot by commit, and the tests reach the database
-- only through the Data API, where each request is its own transaction: a
-- product inserted in one request and its slots in the next is refused at the
-- first commit. create_product writes both in one go but is admin-gated and
-- mints its own id, while a fixture wants a fixed id and columns the admin form
-- never sets. So this inserts the product row as given — p_product is an object
-- of products columns, and only the columns it names are written, so every
-- other one keeps its default — then each slot in p_slots, an array of
-- { weekday, start_time, duration_minutes } as create_product takes them, and
-- returns the product's id.
--
-- A product that sells seats by session is born with its one group, which the
-- product's insert writes with a minted id; p_group_id, given, is the id that
-- group takes instead, so a fixture can name it like any other row. Given for
-- any other product, which is born with no group, it is refused.
CREATE FUNCTION public._test_create_product(p_product jsonb, p_slots jsonb, p_group_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_columns    text;
  v_product_id uuid;
BEGIN
  SELECT string_agg(quote_ident(key), ', ')
    INTO v_columns
    FROM jsonb_object_keys(p_product) AS key;

  EXECUTE format(
    'INSERT INTO public.products (%1$s) '
    'SELECT %1$s FROM jsonb_populate_record(NULL::public.products, $1) '
    'RETURNING id',
    v_columns
  )
  INTO v_product_id
  USING p_product;

  INSERT INTO public.schedule_slots (product_id, weekday, start_time, duration_minutes)
  SELECT v_product_id, s.weekday, s.start_time, s.duration_minutes
    FROM jsonb_to_recordset(p_slots)
      AS s(weekday smallint, start_time time, duration_minutes integer);

  IF p_group_id IS NOT NULL THEN
    UPDATE public.product_groups
       SET id = p_group_id
     WHERE product_id = v_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'product % is born with no group to name %', v_product_id, p_group_id;
    END IF;
  END IF;

  RETURN v_product_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._test_create_product(jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._test_create_product(jsonb, jsonb, uuid) TO service_role;

-- A writer whose transaction began before another writer ended a seat, asking
-- whether that seat still holds its place.
--
-- Each Data API request is its own transaction, so the order is built from two
-- functions. The watcher takes an advisory lock keyed to the seat as its first
-- act, which other sessions can see in pg_locks before it commits anything,
-- then reads the seat again statement by statement until another transaction
-- has ended it and committed, and answers what this transaction sees: its own
-- start, the seat's end, whether the seat holds its place, and the product's
-- held seats. The waiter answers true once the watcher's lock is visible, so a
-- writer called after it begins after the watcher did.
CREATE FUNCTION public._test_seat_watcher_key(p_seat_id uuid)
RETURNS bigint
LANGUAGE sql IMMUTABLE
SET search_path TO ''
AS $$
  SELECT hashtextextended('test_seat_watcher:' || p_seat_id::text, 0);
$$;

CREATE FUNCTION public._test_seat_held_once_ended(p_seat_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_ended_at   timestamptz;
  v_product_id uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(public._test_seat_watcher_key(p_seat_id));
  LOOP
    SELECT s.ended_at, s.product_id
      INTO v_ended_at, v_product_id
      FROM public.seats s
     WHERE s.id = p_seat_id;
    EXIT WHEN v_ended_at IS NOT NULL;
    IF clock_timestamp() - now() > interval '30 seconds' THEN
      RAISE EXCEPTION 'seat % was not ended while the watcher waited', p_seat_id;
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;

  RETURN jsonb_build_object(
    'transaction_began_at', now(),
    'ended_at',             v_ended_at,
    'held',                 public.is_held_seat(v_ended_at),
    'held_seats',           public.count_held_seats(v_product_id, now())
  );
END;
$$;

CREATE FUNCTION public._test_await_seat_watcher(p_seat_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_key bigint := public._test_seat_watcher_key(p_seat_id);
BEGIN
  LOOP
    -- An advisory lock on a bigint shows its high half as classid and its low
    -- half as objid.
    EXIT WHEN EXISTS (
      SELECT 1
        FROM pg_catalog.pg_locks l
       WHERE l.locktype = 'advisory'
         AND l.granted
         AND l.classid  = ((v_key >> 32) & 4294967295)::oid
         AND l.objid    = (v_key & 4294967295)::oid
         AND l.objsubid = 1
    );
    IF clock_timestamp() - now() > interval '30 seconds' THEN
      RAISE EXCEPTION 'no watcher began on seat %', p_seat_id;
    END IF;
    PERFORM pg_sleep(0.01);
  END LOOP;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._test_seat_watcher_key(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._test_seat_held_once_ended(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public._test_await_seat_watcher(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._test_seat_watcher_key(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._test_seat_held_once_ended(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public._test_await_seat_watcher(uuid) TO service_role;
