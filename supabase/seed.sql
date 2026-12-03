-- =============================================================================
-- Seed data for local Supabase (supabase db reset)
-- Uses deterministic UUIDs in the 00000000-0000-0000-0000-0000000000xx range
-- that never collide with real user data.
--
-- The handle_new_user() trigger auto-creates profiles + extension tables
-- from auth.users inserts, so we only need to insert into auth.users here,
-- then patch any extra fields (gamer details) afterward.
-- =============================================================================

-- All test users use this password: testpassword123

-- =============================================================================
-- 1. Test Users (auth.users → triggers handle_new_user → profiles + extensions)
-- =============================================================================

-- Admin (trigger assigns customer; promoted below in section 2)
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

-- Gedu (trigger assigns customer; promoted below in section 2)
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

-- Gamer (trigger assigns customer; promoted below in section 2)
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

-- A parent who signed in with Google and has not finished registering: the one
-- account here whose provider is not `email`, which the Admin API cannot make
-- (it creates every user as `email`). It carries what Google sends — a whole
-- name and no locale — and no password, so nothing signs in as it.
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

-- =============================================================================
-- 2. Promote non-customer roles (trigger defaults ALL users to customer)
-- =============================================================================

-- Promote admin: update role, remove customer_profiles row the trigger created
UPDATE profiles SET role = 'admin' WHERE id = '00000000-0000-0000-0000-000000000001';
DELETE FROM customer_profiles WHERE user_id = '00000000-0000-0000-0000-000000000001';

-- Promote gedu: update role, swap extension tables. Seed the gedu_profiles row
-- as certified, so the account is trusted from its first sign-in rather than
-- waiting on an admin to certify it.
UPDATE profiles SET role = 'gedu' WHERE id = '00000000-0000-0000-0000-000000000003';
DELETE FROM customer_profiles WHERE user_id = '00000000-0000-0000-0000-000000000003';
INSERT INTO gedu_profiles (user_id, certified, certified_at)
VALUES ('00000000-0000-0000-0000-000000000003', true, now());

-- Promote gamer: set role, swap extension tables. Keep the synthetic email the
-- trigger seeded (testgamer@gamer.sogverse.internal) — gamers are email-first
-- and profiles.email is NOT NULL; there is no separate username anymore.
UPDATE profiles SET role = 'gamer'
WHERE id = '00000000-0000-0000-0000-000000000004';
DELETE FROM customer_profiles WHERE user_id = '00000000-0000-0000-0000-000000000004';
INSERT INTO gamer_profiles (user_id, birth_year, birth_month, gender)
VALUES ('00000000-0000-0000-0000-000000000004', 2015, 6, 'boy');

-- Promote gamer 2 (mirrors gamer 1 promotion)
UPDATE profiles SET role = 'gamer'
WHERE id = '00000000-0000-0000-0000-000000000006';
DELETE FROM customer_profiles WHERE user_id = '00000000-0000-0000-0000-000000000006';
INSERT INTO gamer_profiles (user_id, birth_year, birth_month, gender)
VALUES ('00000000-0000-0000-0000-000000000006', 2016, 3, 'girl');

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
CREATE FUNCTION public._test_create_product(p_product jsonb, p_slots jsonb)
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

  RETURN v_product_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._test_create_product(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._test_create_product(jsonb, jsonb) TO service_role;
