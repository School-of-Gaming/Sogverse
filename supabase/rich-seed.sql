-- =============================================================================
-- Rich example seed — a realistic catalogue for reviewing UI on a local stack
-- =============================================================================
--
-- WHAT THIS IS FOR. `seed.sql` is the deliberately minimal fixture set the DB
-- tests are written against. This file is the opposite: it fills a local
-- database with enough of a catalogue that the admin, gedu and family
-- dashboards look like a real platform — products of every type and lifecycle
-- state, families with children, certified and uncertified educators, groups
-- with sessions, reports, attendance, feedback, substitutions, a few
-- cancelled sessions, municipality clubs and the customers they are invoiced
-- to, and Library articles in every state an admin can find one in. It exists
-- so a human can look at the UI. Nothing asserts anything here.
--
-- THE TWO SEEDS NEVER SHARE A DATABASE. What makes a good fixture for a DB test
-- — a handful of accounts at fixed ids, with whole-table claims written around
-- them — is not what makes a good example for a human to look at. The local
-- stack script turns the CLI's `[db.seed]` off on a stack, so `seed.sql` never
-- runs there, and the DB tests get a database of their own that carries
-- `seed.sql` alone. Everything below therefore stands on its own: nothing here
-- reads a row `seed.sql` wrote.
--
-- CI NEVER LOADS IT. It is not named in `config.toml` — `seed.sql` is the only
-- seed the CLI itself ever loads — and no CI job applies it. The local stack
-- script applies it once the database is up; by hand that is
--
--     psql -v ON_ERROR_STOP=1 -f supabase/rich-seed.sql
--
-- against a database built from `migrations/` and nothing else. It is written to
-- be applied ONCE to such a database: the guard below refuses anything else,
-- before a single row is written.
--
-- PRICES ONLY HAVE TO RENDER. A local stack's users do not exist in Stripe's
-- test mode, so this seed creates NOTHING in Stripe: the paid seats below are
-- written through the same RPC the Stripe webhook calls, with a made-up
-- checkout-session id. Checkout and billing are still verified on staging.
--
-- IT CALLS THE REAL RPCs. Everything product-shaped goes through the admin,
-- family and gedu RPCs under impersonated claims, never a hand-INSERT — so when
-- one of those contracts changes, bringing a stack up fails loudly here and is
-- fixed then. Accounts are the one exception: they are direct `auth.users` /
-- `auth.identities` inserts exactly as `seed.sql` does them.
--
-- THE PICTURES ARE NOT IN HERE. A product's picture or a Library cover is a
-- `catalogue_images` entry naming an object in its purpose's storage bucket by
-- the sha256 of its bytes, so no amount of SQL can mint one — the bytes have to
-- be uploaded first. `scripts/local-db/rich-images.sh` does that, and the local
-- stack runs it straight after this file. Applying this file by hand leaves
-- every product on its placeholder, and every Library article without its
-- cover.
--
-- SIGNING IN. Every account this file creates has the password `password`.
-- Three are the ones to look at the app through:
--
--     admin@example.com    Admin Example    the admin who owns the catalogue
--     parent@example.com   Parent Example   four children, PIN 1111
--     gedu@example.com     Gedu Example     certified, the busiest teaching load
--
-- Every other account this file creates exists to fill lists. These are the
-- only accounts a stack carrying this file has. Among them is a second admin,
-- admin2@example.com (Anni Salonen), so the admin UI has one admin viewing and editing another's
-- profile, and three more admins who make up the public team page's
-- leadership with the owner's: juha.makela@, helena.strand@ and
-- daniel.okafor@example.com. Another is the trainee, oliver.grant@example.com
-- (Oliver Grant): uncertified, shadowing the Minecraft Java club's Ryhmä A, so
-- the trainee's workspace can be looked at. Eight certified Gedus teach only
-- the shop's breadth (16.4a) and exist to fill the public team page:
-- joonas.heinonen@, veera.laaksonen@, tuomas.rautio@, priya.nair@,
-- niklas.holmberg@, lotta.saarinen@, ben.carter@ and ronja.kallio@example.com.
--
-- ONE CLUB IS LIVE WHEN THE STACK IS BUILT. The Minecraft Bedrock Club's one
-- weekly slot is placed on the build's own weekday, starting ten minutes before
-- the build and lasting three hours (Helsinki time), so its voice room is open
-- on a fresh stack: gedu@example.com teaches it, parent@example.com's Milo sits
-- in it with Elias, Eino and Leevi, and admin@example.com joins any room. It is
-- live only on the day of the build, for about three hours after it; after
-- that it is an ordinary weekly club, and `npm run db -- reset` makes it live
-- again.
--
-- LAST MONTH HAS A SUBSTITUTION EACH WAY. In the calendar month before the
-- build, gedu@example.com was away from a Minecraft Java Club afternoon that
-- mikko.lehtinen@example.com ran, and ran an Autumn Term Game Club afternoon for
-- sofia.nieminen@example.com, so the Invoicing page for that month shows a
-- settled line of each kind, one on each subtotal (section 11).
--
-- TWO SUBSTITUTIONS ARE COMING UP FOR gedu@example.com, so their My SOG has a
-- card for each kind of wait. They cover sofia.nieminen@example.com's online
-- Roblox Builders Club about two weeks after the build, a card still locked
-- until 48 hours before it, and aino.virtanen@example.com's in-person
-- Minecraft Redstone Club at Sellon kirjasto, Espoo, a day after the build,
-- a card already open. The Redstone club's one weekly slot is placed on the
-- day after the build at the build's own time of day (Helsinki time), the way
-- the live club's is placed on the day of it, so the second card is open on
-- a fresh stack whatever day it is built (section 11).
--
-- ONE REQUEST IS STILL OPEN. lucas.moreau@example.com is away from his online
-- Youth Centre Game Club about four days after the build; mikko.lehtinen@ has
-- offered to cover it and aino.virtanen@ has declined, so the admin's
-- Substitutions page has an offer to approve, and gedu@example.com, who has
-- not answered, finds it in their pool with Offer and Decline (section 11).
--
-- ONE GROUP WAS TAKEN OFF gedu@example.com AT THE BUILD. They taught the
-- online Roblox Obby Club's Ryhmä A from its start, every Thursday written up
-- as theirs, until the admin handed the group to lucas.moreau@example.com as
-- the stack was built. Their latest session on it, within the week before,
-- was one they were expected at, so their My SOG keeps a "Former group" card
-- for it beside the groups they still teach and the substitutions they cover,
-- until that session's substitute window closes fifteen days after it (16.7).
--
-- ONE GEDU CHANGED ROLE AT THE BUILD. gedu@example.com led the Schools Game
-- Club's Ryhmä 1 from its start; as the stack was built the admin made
-- mikko.lehtinen@example.com its primary and kept gedu@example.com on as his
-- assistant. Their primary period ends at the instant the assistant one
-- begins, so their Invoicing page for the build's month has two lines for the
-- club: the Tuesdays before the build at the primary fee, the ones after it at
-- the assistant fee (16.8).
--
-- ONE CLUB IS HYBRID. The Minecraft Build Club meets at Sogverse-studio,
-- Kamppi, with gedu@example.com in its Sogverse voice room rather than in the
-- room, and parent@example.com's Milo and Otso hold seats on it, so the admin,
-- the gedu and the family each see a product with both a site and a voice room
-- (section 6, product 20).
--
-- ONE TRIAL IS BOOKED ACROSS ITS NEXT SESSIONS. The Minecraft Free Session,
-- an online trial gedu@example.com runs, meets weekly on the weekday after the
-- build's, four places a session. Its next session is full, the one after is
-- full too, holding parent@example.com's Otso and Sanni among its four, with
-- three waiting in its line, and the third holds nobody: Otso was booked into
-- it first, and the parent cancelled that booking. First in that line is
-- parent@example.com's Milo, whom the admin has offered a place over the cap,
-- so both the sessions board and the family's My SOG show a live offer. Six
-- days before the build its first session ran, written up, with Hugo there
-- and Sanni absent, which is why Sanni could book again (section 17). Two more
-- free sessions sit beside it in the shop with nothing booked: Roblox, in
-- Finnish, and Fortnite, in English (section 17a). A programming club and a
-- Pokémon GO family walk give those two topics a product each (section 17b).
--
-- TWO GROUPS HAVE NO NAME. The Minecraft Build Club's only group shows no group
-- name at all, and the Creator Studio Club's first group, beside a named Ryhmä
-- B, is labelled by its place among the club's groups; the Minecraft Bedrock
-- Club's one group keeps its name. gedu@example.com teaches all three and
-- parent@example.com's children sit in each, so the admin, the gedu and the
-- family see every case (section 18).
--
-- TWO CLUBS FOLLOW A HOLIDAY CALENDAR. "Helsinki schools" breaks for a holiday
-- week that ended a week before the build and for Christmas ahead, and the
-- Creator Studio Club (gedu@example.com's, with parent@example.com's Otso and
-- Nea) and the Youth Centre Game Club (a municipality club) follow it, so the
-- family feed, the gedu's workspace and both Invoicing pages show the breaks
-- (section 15).
--
-- THREE OF parent@example.com's CHILDREN ARE PAUSED, one in each state. Milo's
-- Minecraft Java Club subscription is paused now, planned to resume three
-- weeks after the build, so he has a first session back; Nea's Roblox Studio
-- Club subscription passed its planned resume the day before the build
-- without resuming, a payment problem; and Otso, who joined the Minecraft Java
-- Club as the stack was built, has a pause scheduled from a week after the
-- build to a month after that (section 19).
--
-- THE BUSINESS HAS A YEAR BEHIND IT. Forty-eight more families, signed up over
-- the fourteen months before the build, subscribe to clubs, leave them, buy
-- camps and fill a municipality's school-year club, and every sign-up above
-- is moved back to when it would have happened, so /admin/business draws
-- twelve full months whenever the stack is built (section 16). They fill
-- lists like the rest; none is meant to be signed in as.
--
-- THE SHOP HAS PRODUCTION'S SHAPE. Besides one example of everything, the
-- catalogue holds what the shop and /schools are built for: one club in a
-- dozen copies across days, ages and languages, smaller clubs in two or three,
-- winter-break camps in two runs, a Saturday taster four weeks running, a
-- French workshop day in four slots, and forty school clubs, thirty of them in
-- Helsinki. Some are full and three have a queue (16.4a).
--
-- IDS ARE GENERATED, NEVER WRITTEN OUT. Every account gets `gen_random_uuid()`,
-- because the avatar identicon derives its pattern from the id's hex bytes and
-- a hand-written id — all ones, all twos — draws a degenerate face that is not
-- what anyone will see in production. Nothing here may therefore name an
-- account by id: the email is the handle, and an id is read back out of
-- `public.profiles` wherever one is needed.
-- =============================================================================

\set ON_ERROR_STOP on

SET client_encoding TO 'UTF8';

-- =============================================================================
-- 0. Where this may run
-- =============================================================================
-- A database built from `migrations/` and holding no accounts at all, which is
-- one fact: `auth.users` is empty. Everyone this file is for arrives that way —
-- a local stack that gets the rich seed is created with the CLI's own seed
-- switched off — and the single check covers all three ways of being somewhere
-- else: a stack built for the DB tests carries seed.sql's fixtures, a second run
-- finds this file's own 154 accounts, and any real environment has users in it.
-- It stops the script before its first write.
--
-- It is a count and not a lookup for an account this file writes, because this
-- file writes no id it could recognise later and an email is a weaker fact than
-- an empty table: a database is either untouched or it is not this file's.

DO $$
DECLARE
  users bigint;
BEGIN
  SELECT count(*) INTO users FROM auth.users;
  IF users > 0 THEN
    RAISE EXCEPTION
      'rich-seed.sql wants a database built from migrations/ and seeded by nothing else, and this one already holds % account(s). A stack already carrying this seed, a database carrying seed.sql, and any real environment are all of them not that. Reset the database and apply it again.', users;
  END IF;
END
$$;

-- =============================================================================
-- 1. Accounts
-- =============================================================================
-- Direct auth inserts, the way seed.sql does them. An auth user alone is not
-- an account: each one gets its profile from the function its role's real
-- sign-up calls — create_parent here, create_gedu in section 2, create_gamer
-- in section 4. The admins are the exception: no function mints one, so the
-- `create-admin-account` skill's shape is what this follows, an auth user and
-- then its profile written by hand.
--
-- The ids are the helpers' to choose and nobody else's. Callers pass an email.

CREATE FUNCTION pg_temp.auth_user(p_email text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO auth.users (
    id, instance_id, aud, role, email,
    encrypted_password, email_confirmed_at, last_sign_in_at,
    raw_app_meta_data, raw_user_meta_data,
    confirmation_token, email_change, email_change_token_new, recovery_token,
    created_at, updated_at
  ) VALUES (
    v_id,
    '00000000-0000-0000-0000-000000000000',
    'authenticated', 'authenticated', p_email,
    extensions.crypt('password', extensions.gen_salt('bf')),
    now(), now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    '', '', '', '',
    now(), now()
  );

  INSERT INTO auth.identities (
    id, user_id, identity_data, provider, provider_id,
    last_sign_in_at, created_at, updated_at
  ) VALUES (
    v_id, v_id,
    jsonb_build_object('sub', v_id::text, 'email', p_email),
    'email', v_id::text,
    now(), now(), now()
  );

  RETURN v_id;
END;
$$;

-- A parent, as the register route makes one: the auth user, then
-- create_parent with the terms the sign-up form has them accept. `p_utm`
-- carries a parent's attribution, keyed by the column names.
CREATE FUNCTION pg_temp.parent(
  p_email text, p_first text, p_last text, p_locale text, p_phone text,
  p_utm jsonb DEFAULT '{}'
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := pg_temp.auth_user(p_email);
BEGIN
  PERFORM public.create_parent(
    p_user_id              => v_id,
    p_first_name           => p_first,
    p_last_name            => p_last,
    p_locale               => p_locale,
    p_phone                => p_phone,
    p_marketing_consent    => false,
    p_utm_source           => p_utm->>'utm_source',
    p_utm_medium           => p_utm->>'utm_medium',
    p_utm_campaign         => p_utm->>'utm_campaign',
    p_utm_content          => p_utm->>'utm_content',
    p_utm_term             => p_utm->>'utm_term',
    p_consent_document_slugs => ARRAY['terms-and-conditions']
  );
  RETURN v_id;
END;
$$;

-- An admin: the auth user and its profile, written by hand.
CREATE FUNCTION pg_temp.admin(
  p_email text, p_first text, p_last text, p_locale text,
  p_languages public.spoken_language[] DEFAULT '{}'
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid := pg_temp.auth_user(p_email);
BEGIN
  INSERT INTO public.profiles (
    id, email, role, first_name, last_name, locale, spoken_languages,
    email_verified_at
  ) VALUES (
    v_id, p_email, 'admin', p_first, p_last, p_locale, p_languages, now()
  );
  RETURN v_id;
END;
$$;

BEGIN;

-- The owner's admin, and the first account on the database. Everything
-- admin-gated below runs as it, so the catalogue, the venues, the groups and
-- the comped seats all read as one person's work.
SELECT pg_temp.admin('admin@example.com', 'Admin', 'Example', 'en');

-- A second admin, so the admin UI has one admin's profile for another admin
-- to view and edit.
SELECT pg_temp.admin('admin2@example.com', 'Anni', 'Salonen', 'fi');

-- Three more admins, whose public team profiles (section 13) make up the team
-- page's leadership with the owner's. Made the same way, with the locale and
-- spoken languages their profiles show.
DO $$
DECLARE
  r    record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('juha.makela@example.com',   'Juha',   'Mäkelä', 'fi', ARRAY['fi','en']::public.spoken_language[]),
    ('helena.strand@example.com', 'Helena', 'Strand', 'sv', ARRAY['sv','fi','en']::public.spoken_language[]),
    ('daniel.okafor@example.com', 'Daniel', 'Okafor', 'en', ARRAY['en']::public.spoken_language[])
  ) AS t(email, first_name, last_name, locale, languages)
  LOOP
    PERFORM pg_temp.admin(r.email, r.first_name, r.last_name, r.locale, r.languages);
  END LOOP;
END;
$$;

-- Educators. Thirteen are certified below, two are not: a brand-new hire whose
-- record check is in and an applicant with nothing recorded yet. The owner's
-- gedu is first and carries the heaviest teaching load. The last eight teach
-- only the shop's breadth (16.4a); they are here for the public team page.
-- Only the auth user is made here; create_gedu makes the account in section 2.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('gedu@example.com',           'Gedu',   'Example', 'en'),
    ('aino.virtanen@example.com',  'Aino',   'Virtanen', 'fi'),
    ('mikko.lehtinen@example.com', 'Mikko',  'Lehtinen', 'fi'),
    ('sofia.nieminen@example.com', 'Sofia',  'Nieminen', 'fi'),
    ('lucas.moreau@example.com',   'Lucas',  'Moreau', 'en'),
    ('emma.koskinen@example.com',  'Emma',   'Koskinen', 'fi'),
    ('oliver.grant@example.com',   'Oliver', 'Grant', 'en'),
    ('joonas.heinonen@example.com', 'Joonas', 'Heinonen', 'fi'),
    ('veera.laaksonen@example.com', 'Veera',  'Laaksonen', 'fi'),
    ('tuomas.rautio@example.com',   'Tuomas', 'Rautio', 'fi'),
    ('priya.nair@example.com',      'Priya',  'Nair', 'en'),
    ('niklas.holmberg@example.com', 'Niklas', 'Holmberg', 'fi'),
    ('lotta.saarinen@example.com',  'Lotta',  'Saarinen', 'fi'),
    ('ben.carter@example.com',      'Ben',    'Carter', 'en'),
    ('ronja.kallio@example.com',    'Ronja',  'Kallio', 'fi')
  ) AS t(email, first_name, last_name, locale)
  LOOP
    PERFORM pg_temp.auth_user(r.email);
  END LOOP;
END;
$$;

-- Parents. The owner's is first, and is the one with children on the most
-- products.
--
-- Four arrived through a tagged link, each the shape a different channel
-- leaves: a Google search ad (all five fields), a Lynx newsletter (no term), a
-- Meta ad (no term), and a bare `?utm_source=` (one field). The two `lynx-`
-- campaigns are what the partner API's `/campaigns` counts. Everyone else
-- carries none, which is the common case. A tag is stored whole, as the
-- sign-up route sends it: a part the link did not carry is ''.
DO $$
DECLARE
  r      record;
  v_id   uuid;
  v_utm  jsonb;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('parent@example.com',          'Parent',  'Example',   'en', ARRAY['en','fi']::public.spoken_language[], '358401000000'),
    ('laura.korhonen@example.com',  'Laura',   'Korhonen',  'fi', ARRAY['fi','en']::public.spoken_language[], '358401000001'),
    ('petri.makinen@example.com',   'Petri',   'Mäkinen',   'fi', ARRAY['fi']::public.spoken_language[],      '358401000002'),
    ('hanna.salminen@example.com',  'Hanna',   'Salminen',  'fi', ARRAY['fi','sv']::public.spoken_language[], '358401000003'),
    ('jussi.heikkinen@example.com', 'Jussi',   'Heikkinen', 'fi', ARRAY['fi']::public.spoken_language[],      '358401000004'),
    ('marika.laine@example.com',    'Marika',  'Laine',     'fi', ARRAY['fi','en']::public.spoken_language[], '358401000005'),
    ('anna.jarvinen@example.com',   'Anna',    'Järvinen',  'fi', ARRAY['fi']::public.spoken_language[],      '358401000006'),
    ('camille.dubois@example.com',  'Camille', 'Dubois',    'fr', ARRAY['fr','en']::public.spoken_language[], '358401000007'),
    ('james.whitfield@example.com', 'James',   'Whitfield', 'en', ARRAY['en']::public.spoken_language[],      '358401000008'),
    ('satu.rantanen@example.com',   'Satu',    'Rantanen',  'fi', ARRAY['fi','en']::public.spoken_language[], '358401000009'),
    ('tomi.hakala@example.com',     'Tomi',    'Hakala',    'fi', ARRAY['fi']::public.spoken_language[],      '358401000010')
  ) AS t(email, first_name, last_name, locale, languages, phone)
  LOOP
    v_utm := COALESCE((SELECT u.meta FROM (VALUES
      ('anna.jarvinen@example.com',   '{"utm_source":"google","utm_medium":"cpc","utm_campaign":"lynx-autumn-a","utm_content":"roblox-hero-video","utm_term":"roblox kerho lapsille"}'::jsonb),
      ('camille.dubois@example.com',  '{"utm_source":"lynx","utm_medium":"email","utm_campaign":"lynx-autumn-a","utm_content":"newsletter-button","utm_term":""}'::jsonb),
      ('james.whitfield@example.com', '{"utm_source":"facebook","utm_medium":"paid_social","utm_campaign":"autumn-clubs","utm_content":"carousel-minecraft","utm_term":""}'::jsonb),
      ('satu.rantanen@example.com',   '{"utm_source":"school-flyer","utm_medium":"","utm_campaign":"","utm_content":"","utm_term":""}'::jsonb)
    ) AS u(email, meta) WHERE u.email = r.email), '{}');

    v_id := pg_temp.parent(r.email, r.first_name, r.last_name, r.locale, r.phone, v_utm);

    -- What a parent sets in settings, and the address they verified.
    UPDATE public.profiles
       SET spoken_languages = r.languages, email_verified_at = now()
     WHERE id = v_id;
  END LOOP;
END;
$$;

-- Children. Only the auth user is made here; create_gamer makes the account in
-- section 4, once the family has a PIN. Their addresses sit under
-- `@gamer.example.com`, which is what tells a child's account from a parent's
-- wherever this file selects one set or the other.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('milo@gamer.example.com',   'Milo',   'Example', 'en'),
    ('nea@gamer.example.com',    'Nea',    'Example', 'en'),
    ('otso@gamer.example.com',   'Otso',   'Example', 'en'),
    ('maximiliana@gamer.example.com', 'Maximiliana-Josefiina', 'Example', 'en'),
    ('elias@gamer.example.com',  'Elias',  'Korhonen', 'fi'),
    ('venla@gamer.example.com',  'Venla',  'Korhonen', 'fi'),
    ('onni@gamer.example.com',   'Onni',   'Mäkinen', 'fi'),
    ('aada@gamer.example.com',   'Aada',   'Salminen', 'fi'),
    ('vaino@gamer.example.com',  'Väinö',  'Salminen', 'fi'),
    ('sanni@gamer.example.com',  'Sanni',  'Salminen', 'fi'),
    ('eino@gamer.example.com',   'Eino',   'Heikkinen', 'fi'),
    ('iida@gamer.example.com',   'Iida',   'Laine', 'fi'),
    ('leevi@gamer.example.com',  'Leevi',  'Laine', 'fi'),
    ('oskari@gamer.example.com', 'Oskari', 'Järvinen', 'fi'),
    ('lea@gamer.example.com',    'Léa',    'Dubois', 'fr'),
    ('hugo@gamer.example.com',   'Hugo',   'Dubois', 'fr'),
    ('olivia@gamer.example.com', 'Olivia', 'Whitfield', 'en'),
    ('noah@gamer.example.com',   'Noah',   'Whitfield', 'en'),
    ('pihla@gamer.example.com',  'Pihla',  'Rantanen', 'fi'),
    ('aarne@gamer.example.com',  'Aarne',  'Rantanen', 'fi'),
    ('rasmus@gamer.example.com', 'Rasmus', 'Hakala', 'fi'),
    ('sointu@gamer.example.com', 'Sointu', 'Hakala', 'fi')
  ) AS t(email, first_name, last_name, locale)
  LOOP
    PERFORM pg_temp.auth_user(r.email);
  END LOOP;
END;
$$;

COMMIT;

-- The acting admin's claims, spelled once here and pasted at the top of every
-- transaction below that writes through an admin-gated RPC. It is a `SELECT`
-- rather than a literal because the id was generated a moment ago and this file
-- never writes one out.
--
--   SELECT set_config('request.jwt.claims',
--     json_build_object('sub', (SELECT id::text FROM public.profiles
--                                WHERE email = 'admin@example.com'),
--                       'role', 'authenticated')::text, true);

-- =============================================================================
-- 2. Educators — registered, certified, record-checked, contract signed
-- =============================================================================

-- create_gedu is service_role only: it makes the educator's account on the auth
-- user section 1 left without one, found by its address through
-- leftover_auth_user_for_email, and writes the coverage areas. Coverage points at the real seeded
-- municipalities, looked up by name — the geonames rows carry generated ids.
BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  r          record;
  v_helsinki uuid := (SELECT id FROM public.locations
                       WHERE country_code = 'FI' AND type = 'municipality'
                         AND name = 'Helsinki' AND geonames_id IS NOT NULL LIMIT 1);
  v_espoo    uuid := (SELECT id FROM public.locations
                       WHERE country_code = 'FI' AND type = 'municipality'
                         AND name = 'Espoo' AND geonames_id IS NOT NULL LIMIT 1);
  v_tampere  uuid := (SELECT id FROM public.locations
                       WHERE country_code = 'FI' AND type = 'municipality'
                         AND name = 'Tampere' AND geonames_id IS NOT NULL LIMIT 1);
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('gedu@example.com',           'Gedu',   'Example',   'en', '358501000000', ARRAY['en','fi']::public.spoken_language[], ARRAY[v_helsinki, v_espoo], 'GeduExample', '',            ''),
    ('aino.virtanen@example.com',  'Aino',   'Virtanen',  'fi', '358501000001', ARRAY['fi','en']::public.spoken_language[], ARRAY[v_helsinki, v_espoo], 'AinoBuilds',  '',            ''),
    ('mikko.lehtinen@example.com', 'Mikko',  'Lehtinen',  'fi', '358501000002', ARRAY['fi']::public.spoken_language[],      ARRAY[v_helsinki],          'MikkoMC',     'MikkoBuilds', ''),
    ('sofia.nieminen@example.com', 'Sofia',  'Nieminen',  'fi', '358501000003', ARRAY['fi','sv','en']::public.spoken_language[], ARRAY[v_tampere],      '',            'SofiaStudio', ''),
    ('lucas.moreau@example.com',   'Lucas',  'Moreau',    'en', '358501000004', ARRAY['fr','en']::public.spoken_language[], ARRAY[]::uuid[],            '',            '',            ''),
    ('emma.koskinen@example.com',  'Emma',   'Koskinen',  'fi', '358501000005', ARRAY['fi','en']::public.spoken_language[], ARRAY[v_espoo],             '',            '',            ''),
    ('oliver.grant@example.com',   'Oliver', 'Grant',     'en', '358501000006', ARRAY['en']::public.spoken_language[],      ARRAY[]::uuid[],            '',            '',            ''),
    ('joonas.heinonen@example.com', 'Joonas', 'Heinonen',  'fi', '358501000007', ARRAY['fi']::public.spoken_language[],      ARRAY[v_helsinki],          '',            '',            ''),
    ('veera.laaksonen@example.com', 'Veera',  'Laaksonen', 'fi', '358501000008', ARRAY['fi','en']::public.spoken_language[], ARRAY[v_tampere],           '',            '',            ''),
    ('tuomas.rautio@example.com',   'Tuomas', 'Rautio',    'fi', '358501000009', ARRAY['fi','en']::public.spoken_language[], ARRAY[v_helsinki, v_espoo], '',            '',            ''),
    ('priya.nair@example.com',      'Priya',  'Nair',      'en', '358501000010', ARRAY['en']::public.spoken_language[],      ARRAY[v_helsinki],          '',            '',            ''),
    ('niklas.holmberg@example.com', 'Niklas', 'Holmberg',  'fi', '358501000011', ARRAY['sv','fi','en']::public.spoken_language[], ARRAY[v_espoo],         '',            '',            ''),
    ('lotta.saarinen@example.com',  'Lotta',  'Saarinen',  'fi', '358501000012', ARRAY['fi','en']::public.spoken_language[], ARRAY[v_espoo],             '',            '',            ''),
    ('ben.carter@example.com',      'Ben',    'Carter',    'en', '358501000013', ARRAY['en']::public.spoken_language[],      ARRAY[v_helsinki],          '',            '',            ''),
    ('ronja.kallio@example.com',    'Ronja',  'Kallio',    'fi', '358501000014', ARRAY['fi','en']::public.spoken_language[], ARRAY[v_tampere],           '',            '',            '')
  ) AS t(email, first_name, last_name, locale, phone, languages, coverage, minecraft, roblox, roblox_id)
  LOOP
    PERFORM public.create_gedu(
      public.leftover_auth_user_for_email(r.email),
      r.first_name, r.last_name, r.locale, r.phone, r.languages, r.coverage,
      r.minecraft, '', r.roblox, r.roblox_id);
  END LOOP;
END;
$$;
COMMIT;

-- Certification and the record check, both admin-only and both stamped
-- server-side. Thirteen certified; Emma has her record extract in but is not
-- certified yet; Oliver has neither.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE g uuid;
BEGIN
  FOR g IN SELECT id FROM public.profiles WHERE email IN (
    'gedu@example.com', 'aino.virtanen@example.com', 'mikko.lehtinen@example.com',
    'sofia.nieminen@example.com', 'lucas.moreau@example.com',
    'joonas.heinonen@example.com', 'veera.laaksonen@example.com',
    'tuomas.rautio@example.com', 'priya.nair@example.com',
    'niklas.holmberg@example.com', 'lotta.saarinen@example.com',
    'ben.carter@example.com', 'ronja.kallio@example.com')
  LOOP
    PERFORM public.set_gedu_criminal_record_check(g, true);
    PERFORM public.set_gedu_certified(g, true);
  END LOOP;

  PERFORM public.set_gedu_criminal_record_check(
    (SELECT id FROM public.profiles WHERE email = 'emma.koskinen@example.com'), true);
END;
$$;
COMMIT;

-- Qualifications, admin-granted and stamped server-side. gedu@example.com
-- holds neuroinclusive and not consumer_products, so the admin user page shows
-- one qualification granted and one not.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT public.set_gedu_qualification(
  (SELECT id FROM public.profiles WHERE email = 'gedu@example.com'),
  'neuroinclusive', true);
COMMIT;

-- The contract each educator signs for themselves. Which version exists is
-- reference data a migration publishes, so the newest is read rather than
-- named. Thirteen sign: twelve certified educators and the one still awaiting
-- certification. Lucas is certified and has NOT signed, and Oliver has neither
-- — signing and certifying are independent facts, and the admin user list has
-- to show every combination of them.
--
-- The signers are resolved under the admin's claims BEFORE any gedu's claims go
-- on: a gedu has no policy that would let them read another account's row.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE
  g uuid;
  v_version text := (SELECT version FROM public.gedu_contract_versions
                      WHERE version LIKE '%/fi' ORDER BY created_at DESC LIMIT 1);
  v_signers uuid[] := ARRAY(
    SELECT id FROM public.profiles WHERE email IN (
      'gedu@example.com', 'aino.virtanen@example.com', 'mikko.lehtinen@example.com',
      'sofia.nieminen@example.com', 'emma.koskinen@example.com',
      'joonas.heinonen@example.com', 'veera.laaksonen@example.com',
      'tuomas.rautio@example.com', 'priya.nair@example.com',
      'niklas.holmberg@example.com', 'lotta.saarinen@example.com',
      'ben.carter@example.com', 'ronja.kallio@example.com'));
BEGIN
  IF v_version IS NULL THEN
    RETURN;
  END IF;

  FOREACH g IN ARRAY v_signers LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', g::text, 'role', 'authenticated')::text, true);
    PERFORM public.accept_gedu_contract(v_version);
  END LOOP;
END;
$$;
COMMIT;

-- =============================================================================
-- 3. Parent PINs
-- =============================================================================
-- A family may not acquire a child before it holds a PIN — create_gamer refuses
-- with PIN_REQUIRED otherwise — so this runs before section 4.
--
-- Which profiles are the parents, without naming eleven addresses: a customer
-- with an `@example.com` address is a parent this file made, and nothing else
-- is (the children have no profile yet, and their addresses sit under
-- `@gamer.example.com` besides).

BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE p record;
BEGIN
  FOR p IN SELECT id, email FROM public.profiles
            WHERE role = 'customer' AND email LIKE '%@example.com' ORDER BY email
  LOOP
    PERFORM public.set_pin_for_user(
      p.id,
      CASE WHEN p.email = 'parent@example.com' THEN '1111' ELSE '1234' END);
  END LOOP;
END;
$$;
COMMIT;

-- =============================================================================
-- 4. Children
-- =============================================================================
-- create_gamer is the atomic create-and-link the gamer-creation route calls:
-- it makes the gamer's account on the auth user section 1 left without one
-- (found by its address through leftover_auth_user_for_email), records the parent's guardian declaration
-- against the current document version, and links the parent. Game handles are
-- never given at creation, so the seed adds them afterwards, as a parent or a
-- gedu would.
-- Ages are now()-relative so the catalogue stays plausible however long the
-- stack has been up, and they spread across every product's audience.

BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('milo@gamer.example.com',   'parent@example.com',          'Milo',   'Example',   10, 'boy',        'MiloBuilds',  NULL),
    ('nea@gamer.example.com',    'parent@example.com',          'Nea',    'Example',   13, 'girl',       NULL,          'NeaMakes'),
    ('otso@gamer.example.com',   'parent@example.com',          'Otso',   'Example',   8,  'boy',        'OtsoMC',      NULL),
    -- The youngest, with no seat anywhere: a long first name for the narrow
    -- layouts to wrap, and an age in the Minecraft Redstone Club's soft zone.
    ('maximiliana@gamer.example.com', 'parent@example.com',     'Maximiliana-Josefiina', 'Example', 7, 'girl', NULL, NULL),
    ('elias@gamer.example.com',  'laura.korhonen@example.com',  'Elias',  'Korhonen',  9,  'boy',        'EliasCraft',  NULL),
    ('venla@gamer.example.com',  'laura.korhonen@example.com',  'Venla',  'Korhonen',  12, 'girl',       NULL,          'VenlaBuilds'),
    ('onni@gamer.example.com',   'petri.makinen@example.com',   'Onni',   'Mäkinen',   7,  'boy',        'OnniMC',      NULL),
    ('aada@gamer.example.com',   'hanna.salminen@example.com',  'Aada',   'Salminen',  10, 'girl',       NULL,          NULL),
    ('vaino@gamer.example.com',  'hanna.salminen@example.com',  'Väinö',  'Salminen',  13, 'boy',        'VainoV',      NULL),
    ('sanni@gamer.example.com',  'hanna.salminen@example.com',  'Sanni',  'Salminen',  8,  'girl',       NULL,          NULL),
    ('eino@gamer.example.com',   'jussi.heikkinen@example.com', 'Eino',   'Heikkinen', 11, 'boy',        'EinoH',       NULL),
    ('iida@gamer.example.com',   'marika.laine@example.com',    'Iida',   'Laine',     14, 'girl',       NULL,          'IidaL'),
    ('leevi@gamer.example.com',  'marika.laine@example.com',    'Leevi',  'Laine',     10, 'boy',        'LeeviL',      NULL),
    ('oskari@gamer.example.com', 'anna.jarvinen@example.com',   'Oskari', 'Järvinen',  9,  'boy',        NULL,          NULL),
    ('lea@gamer.example.com',    'camille.dubois@example.com',  'Léa',    'Dubois',    12, 'girl',       NULL,          'LeaD'),
    ('hugo@gamer.example.com',   'camille.dubois@example.com',  'Hugo',   'Dubois',    8,  'boy',        'HugoD',       NULL),
    ('olivia@gamer.example.com', 'james.whitfield@example.com', 'Olivia', 'Whitfield', 11, 'girl',       NULL,          NULL),
    ('noah@gamer.example.com',   'james.whitfield@example.com', 'Noah',   'Whitfield', 15, 'boy',        'NoahW',       NULL),
    ('pihla@gamer.example.com',  'satu.rantanen@example.com',   'Pihla',  'Rantanen',  6,  'girl',       NULL,          NULL),
    ('aarne@gamer.example.com',  'satu.rantanen@example.com',   'Aarne',  'Rantanen',  13, 'boy',        'AarneR',      NULL),
    ('rasmus@gamer.example.com', 'tomi.hakala@example.com',     'Rasmus', 'Hakala',    12, 'boy',        NULL,          'RasmusH'),
    ('sointu@gamer.example.com', 'tomi.hakala@example.com',     'Sointu', 'Hakala',    9,  'non_binary', NULL,          NULL)
  ) AS t(email, parent_email, first_name, last_name, age, gender, minecraft, roblox)
  LOOP
    PERFORM public.create_gamer(
      public.leftover_auth_user_for_email(r.email),
      (SELECT id FROM public.profiles WHERE email = r.parent_email),
      r.first_name, r.last_name,
      -- A birth month that began more than a month ago, so the age shown is
      -- the one in the row above.
      EXTRACT(YEAR FROM current_date - make_interval(years => r.age, days => 40))::smallint,
      EXTRACT(MONTH FROM current_date - make_interval(years => r.age, days => 40))::smallint,
      r.gender::public.gender_type,
      'parent'::public.gamer_sign_in, true
    );
    IF r.minecraft IS NOT NULL THEN
      INSERT INTO public.minecraft_accounts (user_id, minecraft_username)
      VALUES ((SELECT id FROM public.profiles WHERE email = r.email), r.minecraft);
    END IF;
    IF r.roblox IS NOT NULL THEN
      INSERT INTO public.roblox_accounts (user_id, roblox_username)
      VALUES ((SELECT id FROM public.profiles WHERE email = r.email), r.roblox);
    END IF;
  END LOOP;
END;
$$;
COMMIT;

-- =============================================================================
-- 5. Venues
-- =============================================================================
-- Sites are the one location type nobody seeds: the geonames tree stops at
-- municipality, and an in-person product needs a site. `locations` and
-- `site_details` both carry admin-gated write grants, so these go in on the
-- admin's own session exactly as the admin locations page writes them.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

INSERT INTO public.locations (name, type, parent_id, country_code)
SELECT v.name, 'site'::public.location_type, m.id, 'FI'
  FROM (VALUES
    ('Sogverse-studio, Kamppi', 'Helsinki'),
    ('Sellon kirjasto',         'Espoo'),
    ('Nuorisotila Monitoimi',   'Tampere')
  ) AS v(name, municipality)
  JOIN public.locations m
    ON m.name = v.municipality AND m.type = 'municipality'
   AND m.country_code = 'FI' AND m.geonames_id IS NOT NULL;

INSERT INTO public.site_details (location_id, address, notes)
SELECT l.id, v.address, v.notes
  FROM (VALUES
    ('Sogverse-studio, Kamppi', 'Urho Kekkosen katu 1, 00100 Helsinki',
     'Third floor. Ring the intercom; the lift needs a key card after 17.00.'),
    ('Sellon kirjasto', 'Leppävaarankatu 9, 02600 Espoo',
     'Group room 2, behind the children''s section.'),
    ('Nuorisotila Monitoimi', 'Hämeenpuisto 14, 33210 Tampere',
     'Entrance from the courtyard. Machines are booked through the youth worker.')
  ) AS v(name, address, notes)
  JOIN public.locations l ON l.name = v.name AND l.type = 'site';

COMMIT;

-- =============================================================================
-- 6. The catalogue
-- =============================================================================
-- Nineteen products: every product type, every billing mode, and every lifecycle
-- state the derivation can produce — pending, running and completed, a hidden
-- draft, and one whose registration window has not opened — plus the live club,
-- whose one weekly session is in progress when the stack is built, an online
-- club small enough to need only one group, and an in-person club whose next
-- session is a day after the build. Dates are
-- now()-relative so the catalogue never goes stale. Prices are plain EUR cents
-- and exist to render; no Stripe object stands behind any of them.
--
-- A product is looked up again later by its English title, which is unique among
-- this section's and 16.3's. The shop's breadth (16.4a) repeats titles on purpose
-- and carries its products by id instead.
--
-- A NAME CARRIES NEITHER ITS DAY NOR ITS PLACE. The schedule slots say which
-- weekday a product runs and the location says where, so a name repeating
-- either is the same fact stored twice — and the copy in the name is the one
-- that goes stale when a term moves or a venue changes. Names here therefore
-- say what the product IS and nothing about when or where it happens.
--
-- THE MUNICIPALITY CLUBS ARE THERE FOR THE INVOICING PAGE. Six of them, and
-- five Fennoa customers they are invoiced to, written first so a club can name
-- its buyer as it is created. Between them they put every state of
-- /admin/municipality-invoicing on the page, and the month that shows the most
-- of it at once is the last month of the last FINISHED calendar quarter — on a
-- stack built in October, September:
--
--   * Espoo's one customer is monthly, and its file is ready: the Schools Game
--     Club's month holds sessions written up and one cancelled.
--   * Tampere is two customers, two departments under two agreements. The youth
--     services are quarterly, and the Autumn Term Game Club, which ran into
--     that quarter, makes their quarter's file ready. The education services
--     are monthly and bought a pilot whose every session that month was called
--     off (section 12), so their file is refused for having nothing to bill.
--   * Turku is quarterly and its quarter's file is refused: its Library Game
--     Club ran in the quarter's first month with no fee set, and stopped.
--   * An association buys the Vantaa club — a buyer that is not the
--     municipality — half-yearly, so the label says the half-year's file comes
--     in its last month. Nobody has written any of that club's sessions up
--     (section 9), so every past line is billed without a record.
--   * The Helsinki club has a fee and no customer.
--
-- The current month holds the upcoming lines. The periods are calendar-aligned,
-- so the clubs that have to sit inside one are dated from the start of the
-- current quarter rather than from today; the others keep their now()-relative
-- terms.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

-- The customers go through the admin RPC like every other write here. The
-- numbers and addresses are invented, plausible rather than anybody's: a page
-- naming a real customer's number looks like live data.
SELECT public.create_invoice_customer(
         v.no, v.invoice_name, v.street, v.postal_code, v.city,
         v.cadence::public.invoice_billing_cadence,
         p_your_reference => v.your_reference)
  FROM (VALUES
    ('F0204', 'Espoon kaupunki',
     'Virastokuja 1',     '02070', 'Espoo',   'monthly',     'TIL-2026-0418'),
    ('F0211', 'Tampereen kaupunki, nuorisopalvelut',
     'Kirjastokuja 5',    '33101', 'Tampere', 'quarterly',   'NUOR-2026-77'),
    ('F0212', 'Tampereen kaupunki, kasvatus- ja opetuspalvelut',
     'Opintie 14',        '33101', 'Tampere', 'monthly',     'KASVA-2026-310'),
    ('F0219', 'Föreningen Lekvänner rf',
     'Sjöstigen 12 A',    '01300', 'Vantaa',  'half_yearly', NULL),
    ('F0221', 'Turun kaupunki',
     'Raatihuoneenkuja 2','20101', 'Turku',   'quarterly',   NULL)
  ) AS v(no, invoice_name, street, postal_code, city, cadence, your_reference);

DO $$
DECLARE
  v_tz       text := 'Europe/Helsinki';
  v_helsinki uuid := (SELECT id FROM public.locations
                       WHERE type = 'site' AND name = 'Sogverse-studio, Kamppi');
  v_espoo    uuid := (SELECT id FROM public.locations
                       WHERE type = 'site' AND name = 'Sellon kirjasto');
  v_tampere  uuid := (SELECT id FROM public.locations
                       WHERE type = 'site' AND name = 'Nuorisotila Monitoimi');
  -- A day camp runs every day it is open, so one slot per weekday.
  v_daily    jsonb := (SELECT jsonb_agg(jsonb_build_object(
                         'weekday', d, 'start_time', '10:00', 'duration_minutes', 300))
                       FROM generate_series(0, 6) d);
  -- The live club's session: it started ten minutes before this ran, on the
  -- product's own clock, so its weekday and start time are read in that zone.
  v_live     timestamp := date_trunc('minute', (now() AT TIME ZONE v_tz) - interval '10 minutes');
  -- The Redstone club's next session: this time tomorrow, on the same clock.
  v_next     timestamp := date_trunc('minute', now() AT TIME ZONE v_tz) + interval '1 day';
  -- The online municipality clubs point at their municipality itself.
  v_muni_helsinki uuid := (SELECT id FROM public.locations
                            WHERE country_code = 'FI' AND type = 'municipality'
                              AND name = 'Helsinki' AND geonames_id IS NOT NULL LIMIT 1);
  v_muni_tampere  uuid := (SELECT id FROM public.locations
                            WHERE country_code = 'FI' AND type = 'municipality'
                              AND name = 'Tampere' AND geonames_id IS NOT NULL LIMIT 1);
  v_muni_turku    uuid := (SELECT id FROM public.locations
                            WHERE country_code = 'FI' AND type = 'municipality'
                              AND name = 'Turku' AND geonames_id IS NOT NULL LIMIT 1);
  v_muni_vantaa   uuid := (SELECT id FROM public.locations
                            WHERE country_code = 'FI' AND type = 'municipality'
                              AND name = 'Vantaa' AND geonames_id IS NOT NULL LIMIT 1);
  -- The last finished calendar quarter, and its last month.
  v_quarter  date := (date_trunc('quarter', current_date) - interval '3 months')::date;
  v_q_last   date := (date_trunc('quarter', current_date) - interval '1 month')::date;
BEGIN

  -- 1. Running, listed, paid consumer club. The busiest thing in the catalogue,
  --    and seven months in, like the free club below, so the feedback page's
  --    timeline has history to draw. It has no seat limit and no waitlist: the
  --    one product in the catalogue without either, so a page drawn for a
  --    product that never fills has something to show.
  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Java Club',
        'short_description','A weekly online club for building, redstone and survival.',
        'long_description','Every week our educators run a small online group on our own Java server.\n\n- Building and redstone projects the children choose themselves\n- A closed server with no strangers on it\n- Voice chat moderated by the educator throughout'),
      jsonb_build_object('locale','fi','name','Minecraft Java -kerho',
        'short_description','Viikoittainen verkkokerho rakentamiseen, redstoneen ja selviytymiseen.',
        'long_description','Ohjaajamme vetävät joka viikko pienen verkkoryhmän omalla Java-palvelimellamme.\n\n- Rakennus- ja redstone-projektit lapset valitsevat itse\n- Suljettu palvelin, jolle ei pääse ulkopuolisia\n- Ohjaaja moderoi puhekanavaa koko ajan')
    ),
    'minecraft_java', 'fi', 'online', v_tz,
    now() - interval '230 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_waitlist_enabled => false,
    p_start_date => current_date - 210,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 1, 'start_time', '16:00', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',4900)),
    p_primary_gedu_fee_cents => 6000, p_assistant_gedu_fee_cents => 4000
  );

  -- 2. Pending, registration open, in person, and the one product that asks for
  --    consent documents before a seat is taken.
  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Roblox Studio Club',
        'short_description','Make your own Roblox game, one session at a time.',
        'long_description','A term of Roblox Studio for children who want to build rather than only play. We start from a template and finish with a game each child can share with their family.'),
      jsonb_build_object('locale','fi','name','Roblox Studio -kerho',
        'short_description','Tee oma Roblox-pelisi, kerta kerrallaan.',
        'long_description','Robloxin pelinteon kausi lapsille, jotka haluavat rakentaa eivätkä vain pelata. Aloitamme pohjasta ja lopetamme peliin, jonka jokainen voi jakaa perheelleen.')
    ),
    'roblox_studio', 'fi', 'in_person', v_tz,
    now() - interval '7 days', true, false,
    p_min_age => 9, p_max_age => 14, p_is_visible => true,
    p_location_id => v_helsinki,
    p_start_date => current_date + 21,
    p_seat_count => 10,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 3, 'start_time', '17:00', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',5900)),
    p_primary_gedu_fee_cents => 6500,
    p_tag => 'beginner',
    p_required_consent_slugs => ARRAY['roblox-programme-terms','roblox-privacy-policy']
  );

  -- 3. Pending, and registration has NOT opened yet.
  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Fortnite Creative Club',
        'short_description','Level design and teamwork in Fortnite Creative.',
        'long_description','Registration opens shortly. The club builds maps together and plays them at the end of each session.'),
      jsonb_build_object('locale','fi','name','Fortnite Creative -kerho',
        'short_description','Kenttäsuunnittelua ja yhteistyötä Fortnite Creativessa.',
        'long_description','Ilmoittautuminen avautuu pian. Kerhossa rakennetaan karttoja yhdessä ja pelataan ne jokaisen kerran lopuksi.')
    ),
    'fortnite', 'en', 'online', v_tz,
    now() + interval '10 days', true, false,
    p_min_age => 10, p_max_age => 15, p_is_visible => true,
    p_start_date => current_date + 35,
    p_seat_count => 12,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 0, 'start_time', '18:00', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',5400)),
    p_primary_gedu_fee_cents => 6000
  );

  -- 4. Running and free — the club a family joins without paying anything.
  PERFORM public.create_product(
    'consumer_club', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Creator Studio Club',
        'short_description','A free, calm club for making videos, thumbnails and streams.',
        'long_description','Small groups, a predictable structure every week, and no pressure to be on camera. Designed with neurodivergent children in mind.'),
      jsonb_build_object('locale','fi','name','Sisällöntuotannon kerho',
        'short_description','Maksuton ja rauhallinen kerho videoiden, kansikuvien ja striimien tekoon.',
        'long_description','Pienet ryhmät, joka viikko sama rakenne eikä painetta näkyä kameralla. Suunniteltu erityisesti neuroepätyypillisiä lapsia ajatellen.')
    ),
    'creator_studio', 'fi', 'online', v_tz,
    now() - interval '230 days', true, false,
    p_min_age => 8, p_max_age => 13, p_is_visible => true,
    p_start_date => current_date - 210,
    p_end_date => current_date + 120,
    p_seat_count => 15,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 2, 'start_time', '16:30', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000,
    p_tag => 'neuroinclusive'
  );

  -- 5. The unlisted draft an admin is still writing.
  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Esports Academy (Spring Intake)',
        'short_description','Coached team play for older children. Draft — not published.',
        'long_description','Still being written: the coaching plan and the fee split are not settled.'),
      jsonb_build_object('locale','fi','name','Esports-akatemia (kevätkausi)',
        'short_description','Valmennettua joukkuepelaamista isommille lapsille. Luonnos, ei julkaistu.',
        'long_description','Vielä kesken: valmennussuunnitelma ja palkkiojako ovat sopimatta.')
    ),
    'esports', 'fi', 'online', v_tz,
    now() + interval '30 days', true, false,
    p_min_age => 12, p_max_age => 16, p_is_visible => false,
    p_start_date => current_date + 60,
    p_seat_count => 12,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 4, 'start_time', '17:00', 'duration_minutes', 120)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',6900)),
    p_primary_gedu_fee_cents => 8000,
    p_tag => 'advanced'
  );

  -- 6. Running municipality club, invoiced off platform, free to the family.
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Schools Game Club',
        'short_description','An after-school club run with the city of Espoo. Free to families.',
        'long_description','Minecraft Education in a school library, one afternoon a week, paid for by the city.'),
      jsonb_build_object('locale','fi','name','Koulujen pelikerho',
        'short_description','Espoon kaupungin kanssa järjestettävä iltapäiväkerho. Perheille maksuton.',
        'long_description','Minecraft Educationia koulun kirjastossa kerran viikossa iltapäivällä, kaupungin kustantamana.')
    ),
    'minecraft_education', 'fi', 'in_person', v_tz,
    now() - interval '45 days', true, false,
    p_min_age => 9, p_max_age => 12, p_is_visible => true,
    p_location_id => v_espoo,
    p_start_date => current_date - 30,
    p_end_date => current_date + 60,
    p_seat_count => 16,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 1, 'start_time', '14:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_assistant_gedu_fee_cents => 4000,
    p_municipality_fee_cents => 180000,
    p_invoice_customer_id => (SELECT id FROM public.invoice_customers
                               WHERE fennoa_customer_no = 'F0204')
  );

  -- 7. A municipality club whose term is over — the completed state.
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Autumn Term Game Club',
        'short_description','Last autumn''s club with the city of Tampere. Finished.',
        'long_description','A full term of Minecraft Bedrock at a youth centre, invoiced to the city at the end of the term.'),
      jsonb_build_object('locale','fi','name','Syyskauden pelikerho',
        'short_description','Viime syksyn kerho Tampereen kaupungin kanssa. Päättynyt.',
        'long_description','Kokonainen kausi Minecraft Bedrockia nuorisotilassa. Kaupungilta laskutettiin kauden lopussa.')
    ),
    'minecraft_bedrock', 'fi', 'in_person', v_tz,
    now() - interval '220 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_location_id => v_tampere,
    p_start_date => current_date - 200,
    p_end_date => current_date - 30,
    p_seat_count => 14,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 2, 'start_time', '13:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_municipality_fee_cents => 150000,
    p_invoice_customer_id => (SELECT id FROM public.invoice_customers
                               WHERE fennoa_customer_no = 'F0211')
  );

  -- 8. An upcoming paid camp.
  PERFORM public.create_product(
    'camp', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Summer Camp',
        'short_description','Five days of building, from ten in the morning to three.',
        'long_description','A week in our Kamppi studio. Bring lunch; snacks and drinks are provided. Each day ends with the group showing what they built.'),
      jsonb_build_object('locale','fi','name','Minecraft-kesäleiri',
        'short_description','Viisi päivää rakentamista kello kymmenestä kolmeen.',
        'long_description','Viikko Kampin studiollamme. Ota omat eväät mukaan, välipala ja juotavat saat meiltä. Jokainen päivä päättyy siihen, että ryhmä esittelee rakentamansa.')
    ),
    'minecraft_java', 'fi', 'in_person', v_tz,
    now() - interval '20 days', true, false,
    p_min_age => 8, p_max_age => 13, p_is_visible => true,
    p_location_id => v_helsinki,
    p_start_date => current_date + 40,
    p_end_date => current_date + 44,
    p_seat_count => 20,
    p_schedule_slots => v_daily,
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',21900)),
    p_primary_gedu_fee_cents => 30000, p_assistant_gedu_fee_cents => 20000
  );

  -- 9. A camp that has been and gone.
  PERFORM public.create_product(
    'camp', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Roblox Winter Camp',
        'short_description','The winter holiday camp. Finished.',
        'long_description','Four days of Roblox Studio over the winter holiday.'),
      jsonb_build_object('locale','fi','name','Roblox-talvileiri',
        'short_description','Talvilomaleiri. Päättynyt.',
        'long_description','Neljä päivää Roblox Studiota talviloman aikana.')
    ),
    'roblox_studio', 'fi', 'in_person', v_tz,
    now() - interval '160 days', true, false,
    p_min_age => 9, p_max_age => 14, p_is_visible => true,
    p_location_id => v_tampere,
    p_start_date => current_date - 120,
    p_end_date => current_date - 116,
    p_seat_count => 18,
    p_schedule_slots => v_daily,
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',19900)),
    p_primary_gedu_fee_cents => 28000
  );

  -- 10. A small free camp — four seats, so it fills and the rest queue.
  PERFORM public.create_product(
    'camp', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','AI and Game Design Camp',
        'short_description','Three free online days on how games are designed, with a little AI.',
        'long_description','Funded by a grant, so it costs families nothing. Places are limited and the queue moves as people drop out.'),
      jsonb_build_object('locale','fi','name','Tekoälyn ja pelisuunnittelun leiri',
        'short_description','Kolme maksutonta verkkopäivää pelisuunnittelusta ja tekoälystä.',
        'long_description','Leiri on apurahoitettu, joten perheille se on maksuton. Paikkoja on rajoitetusti ja jono etenee, kun joku perääntyy.')
    ),
    'ai', 'en', 'online', v_tz,
    now() - interval '10 days', true, false,
    p_min_age => 11, p_max_age => 15, p_is_visible => true,
    p_start_date => current_date + 14,
    p_end_date => current_date + 16,
    p_seat_count => 4,
    p_schedule_slots => v_daily,
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 18000
  );

  -- 11. A paid event for PARENTS — the audience with no age range.
  PERFORM public.create_product(
    'event', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Parents'' Evening: Gaming and Screen Time',
        'short_description','An online evening for parents. Ninety minutes, questions welcome.',
        'long_description','What children actually do in Minecraft and Roblox, what the age ratings mean, and what a reasonable screen-time agreement looks like at home.'),
      jsonb_build_object('locale','fi','name','Vanhempainilta: pelaaminen ja ruutuaika',
        'short_description','Verkkoilta vanhemmille. Puolitoista tuntia, kysymyksiä saa esittää.',
        'long_description','Mitä lapset oikeasti tekevät Minecraftissa ja Robloxissa, mitä ikärajat tarkoittavat ja millainen on kohtuullinen ruutuaikasopimus kotona.')
    ),
    'minecraft_java', 'fi', 'online', v_tz,
    now() - interval '5 days', false, true,
    p_is_visible => true,
    p_start_date => current_date + 10,
    p_end_date => current_date + 10,
    p_seat_count => 60,
    -- On its date's weekday, since a product with an end date has to plan a
    -- session.
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', EXTRACT(ISODOW FROM current_date + 10)::integer - 1,
                         'start_time', '18:00', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',1500)),
    p_primary_gedu_fee_cents => 12000
  );

  -- 12. A free event both children and parents attended, now past.
  PERFORM public.create_product(
    'event', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Family Game Jam',
        'short_description','A free Saturday where families made a small game together.',
        'long_description','Four hours, one game per family, and a showcase at the end.'),
      jsonb_build_object('locale','fi','name','Perheiden pelijami',
        'short_description','Maksuton lauantai, jona perheet tekivät yhdessä pienen pelin.',
        'long_description','Neljä tuntia, yksi peli perhettä kohti ja lopuksi esittely.')
    ),
    'game_studio', 'en', 'in_person', v_tz,
    now() - interval '30 days', true, true,
    p_min_age => 7, p_max_age => 15, p_is_visible => true,
    p_location_id => v_helsinki,
    -- The Saturday a week or more before the build: its slot is Saturday's,
    -- and a product with an end date has to plan a session.
    p_start_date => current_date - 7 - (EXTRACT(ISODOW FROM current_date - 7)::integer + 1) % 7,
    p_end_date => current_date - 7 - (EXTRACT(ISODOW FROM current_date - 7)::integer + 1) % 7,
    p_seat_count => 40,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 5, 'start_time', '11:00', 'duration_minutes', 240)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 15000
  );

  -- 13. The live club: running, online and free, with its one weekly slot
  --     placed on the build's own weekday, starting ten minutes before the
  --     build and lasting three hours, so a voice room is open on a fresh
  --     stack. It starts on the day of that session, which keeps section 9
  --     from writing up any history for it. On any other day it is an ordinary
  --     weekly club whose next session is days away.
  PERFORM public.create_product(
    'consumer_club', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Bedrock Club',
        'short_description','A free online club for building together on Bedrock.',
        'long_description','A small online group on Bedrock, playing on tablets, phones and consoles alike, with the educator on voice chat throughout.'),
      jsonb_build_object('locale','fi','name','Minecraft Bedrock -kerho',
        'short_description','Maksuton verkkokerho yhdessä rakentamiseen Bedrockilla.',
        'long_description','Pieni verkkoryhmä Bedrockilla tableteilla, puhelimilla ja konsoleilla, ohjaaja mukana puhekanavalla koko ajan.')
    ),
    'minecraft_bedrock', 'fi', 'online', v_tz,
    now() - interval '14 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_start_date => v_live::date,
    p_seat_count => 10,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', EXTRACT(ISODOW FROM v_live)::integer - 1,
                         'start_time', to_char(v_live, 'HH24:MI'),
                         'duration_minutes', 180)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000
  );

  -- 14. Running, paid and online, five months in, with ONE group: the admin
  --     feedback page's single-group product, whose group is the product. Its
  --     children are happy with it, against the Creator Studio Club's weak
  --     Ryhmä A.
  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Roblox Builders Club',
        'short_description','A weekly online club for building and scripting in Roblox Studio.',
        'long_description','A small online group that builds its own Roblox worlds together, from the first block to a first script.\n\n- A new building or scripting challenge every week\n- Private servers with only the group on them\n- The educator on voice chat throughout'),
      jsonb_build_object('locale','fi','name','Roblox-rakentajien kerho',
        'short_description','Viikoittainen verkkokerho Roblox Studiossa rakentamiseen ja skriptaamiseen.',
        'long_description','Pieni verkkoryhmä rakentaa yhdessä omia Roblox-maailmojaan ensimmäisestä palikasta ensimmäiseen skriptiin.\n\n- Joka viikko uusi rakennus- tai skriptaushaaste\n- Yksityiset palvelimet, joilla on vain oma ryhmä\n- Ohjaaja mukana puhekanavalla koko ajan')
    ),
    'roblox_studio', 'fi', 'online', v_tz,
    now() - interval '170 days', true, false,
    p_min_age => 10, p_max_age => 15, p_is_visible => true,
    p_start_date => current_date - 150,
    p_seat_count => 8,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 4, 'start_time', '16:00', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',4900)),
    p_primary_gedu_fee_cents => 6000
  );

  -- 15. Running, free and in person, four weeks in, with its one weekly slot
  --     placed on the day after the build at the build's own time of day, so
  --     its next session is always about a day away on a fresh stack — the
  --     session section 11 seats gedu@example.com on as the sub, inside the
  --     48 hours that open a substitution's workspace. Made for 8 to 12 with a
  --     soft limit down to 7, and none of parent@example.com's children holds
  --     a seat, so its signup panel shows every age state at once: Milo and
  --     Otso inside the range, Maximiliana-Josefiina in the soft zone and Nea
  --     past the top.
  PERFORM public.create_product(
    'consumer_club', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Redstone Club',
        'short_description','A free weekly club for building redstone machines side by side.',
        'long_description','A small group meets in person once a week to build doors, lifts and contraptions in Minecraft Java, with the educator in the room to help when a circuit will not fire.'),
      jsonb_build_object('locale','fi','name','Minecraft Redstone -kerho',
        'short_description','Maksuton viikkokerho redstone-koneiden rakentamiseen vierekkäin.',
        'long_description','Pieni ryhmä kokoontuu kerran viikossa paikan päällä rakentamaan Minecraft Javassa ovia, hissejä ja laitteita. Ohjaaja on samassa tilassa auttamassa, kun piiri ei toimi.')
    ),
    'minecraft_java', 'fi', 'in_person', v_tz,
    now() - interval '40 days', true, false,
    p_min_age => 8, p_max_age => 12, p_soft_min_age => 7, p_is_visible => true,
    p_location_id => v_espoo,
    p_start_date => v_next::date - 28,
    p_seat_count => 10,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', EXTRACT(ISODOW FROM v_next)::integer - 1,
                         'start_time', to_char(v_next, 'HH24:MI'),
                         'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000
  );

  -- 16. An online municipality club with NO FEE, for a quarterly customer. It
  --     ran from six weeks before the last finished quarter into that
  --     quarter's first month and stopped, so the quarter's file is refused
  --     naming that month. Hidden, and without a seat: the city kept its
  --     roster outside Sogverse, as a couple of real municipality clubs do, so
  --     its sessions are written up and paid with nobody seated in them.
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Library Game Club',
        'short_description','An online club run with the city of Turku. Free to families.',
        'long_description','Minecraft Education online, one afternoon a week, paid for by the city''s libraries.'),
      jsonb_build_object('locale','fi','name','Kirjaston pelikerho',
        'short_description','Turun kaupungin kanssa järjestettävä verkkokerho. Perheille maksuton.',
        'long_description','Minecraft Educationia verkossa kerran viikossa iltapäivällä, kaupungin kirjastojen kustantamana.')
    ),
    'minecraft_education', 'fi', 'online', v_tz,
    v_quarter - interval '60 days', true, false,
    p_min_age => 9, p_max_age => 12, p_is_visible => false,
    p_location_id => v_muni_turku,
    p_start_date => v_quarter - 42,
    p_end_date => v_quarter + 27,
    p_seat_count => 16,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 3, 'start_time', '15:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000,
    p_invoice_customer_id => (SELECT id FROM public.invoice_customers
                               WHERE fennoa_customer_no = 'F0221')
  );

  -- 17. A running online municipality club bought by an association that is
  --     not the municipality it runs in, invoiced half-yearly.
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Association Game Club',
        'short_description','An online club run with a Vantaa families'' association. Free to families.',
        'long_description','Minecraft Bedrock online, one afternoon a week, paid for by the association.'),
      jsonb_build_object('locale','fi','name','Yhdistyksen pelikerho',
        'short_description','Vantaalaisen perheyhdistyksen kanssa järjestettävä verkkokerho. Perheille maksuton.',
        'long_description','Minecraft Bedrockia verkossa kerran viikossa iltapäivällä, yhdistyksen kustantamana.')
    ),
    'minecraft_bedrock', 'sv', 'online', v_tz,
    v_quarter - interval '80 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_location_id => v_muni_vantaa,
    p_start_date => v_quarter - 60,
    p_end_date => current_date + 75,
    p_seat_count => 12,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 2, 'start_time', '16:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_municipality_fee_cents => 16500,
    p_invoice_customer_id => (SELECT id FROM public.invoice_customers
                               WHERE fennoa_customer_no = 'F0219')
  );

  -- 18. A one-month pilot in the last finished quarter's last month, bought by
  --     Tampere's second department. Every session it had was called off
  --     (section 12), so that month it has nothing to bill.
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Esports Pilot Club',
        'short_description','A month''s pilot with the city of Tampere''s schools. Finished.',
        'long_description','Four afternoons of esports online, to see whether the schools wanted a full term of it.'),
      jsonb_build_object('locale','fi','name','E-urheilun kokeilukerho',
        'short_description','Kuukauden kokeilu Tampereen kaupungin koulujen kanssa. Päättynyt.',
        'long_description','Neljä iltapäivää e-urheilua verkossa, jotta koulut näkivät, haluavatko ne siitä kokonaisen kauden.')
    ),
    'esports', 'fi', 'online', v_tz,
    v_q_last - interval '30 days', true, false,
    p_min_age => 10, p_max_age => 13, p_is_visible => true,
    p_location_id => v_muni_tampere,
    p_start_date => v_q_last,
    p_end_date => (v_q_last + interval '1 month')::date - 1,
    p_seat_count => 12,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 2, 'start_time', '14:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_municipality_fee_cents => 17000,
    p_invoice_customer_id => (SELECT id FROM public.invoice_customers
                               WHERE fennoa_customer_no = 'F0212')
  );

  -- 19. A running online municipality club nobody has named a customer for
  --     yet, which blocks its own file and nothing else. Its seats come with
  --     the year's families (section 16).
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Youth Centre Game Club',
        'short_description','An online club run with the city of Helsinki. Free to families.',
        'long_description','Roblox online, one afternoon a week, paid for by the city.'),
      jsonb_build_object('locale','fi','name','Nuorisotalon pelikerho',
        'short_description','Helsingin kaupungin kanssa järjestettävä verkkokerho. Perheille maksuton.',
        'long_description','Robloxia verkossa kerran viikossa iltapäivällä, kaupungin kustantamana.')
    ),
    'roblox_studio', 'fi', 'online', v_tz,
    v_quarter - interval '10 days', true, false,
    p_min_age => 9, p_max_age => 13, p_is_visible => true,
    p_location_id => v_muni_helsinki,
    p_start_date => v_quarter + 14,
    p_end_date => current_date + 60,
    p_seat_count => 14,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 3, 'start_time', '16:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_municipality_fee_cents => 15500
  );

  -- 20. Running, free and HYBRID, six weeks in: the children come to the
  --     Kamppi studio, and the educator, with any child who cannot make it,
  --     joins through the Sogverse voice room. A hybrid product holds a site
  --     like an in-person one and only ever a Sogverse room.
  PERFORM public.create_product(
    'consumer_club', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Build Club',
        'short_description','A free weekly club at the Kamppi studio, with the educator joining on voice chat.',
        'long_description','The group builds together at the studio once a week while the educator leads from the voice room. A child who cannot come in joins the same room from home.'),
      jsonb_build_object('locale','fi','name','Minecraft-rakennuskerho',
        'short_description','Maksuton viikkokerho Kampin studiolla, ohjaaja mukana puhekanavalla.',
        'long_description','Ryhmä rakentaa yhdessä studiolla kerran viikossa, ja ohjaaja vetää kerhoa puhekanavalta. Lapsi, joka ei pääse paikalle, liittyy samaan kanavaan kotoa.')
    ),
    'minecraft_java', 'fi', 'hybrid', v_tz,
    now() - interval '60 days', true, false,
    p_min_age => 7, p_max_age => 12, p_is_visible => true,
    p_location_id => v_helsinki,
    p_start_date => current_date - 42,
    p_seat_count => 10,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 3, 'start_time', '17:30', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000
  );

END;
$$;

COMMIT;

-- =============================================================================
-- 7. Groups and educator assignments
-- =============================================================================
-- One batch per product through the admin groups panel's own RPC, which mints
-- the groups and seats their educators in a single transaction. The draft club
-- deliberately gets none: an unpublished product with no groups is a real state
-- the admin UI has to render.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r          record;
  -- The owner's gedu takes the three clubs with history behind them, so the
  -- account they sign in as is the one with rosters, sessions and reports.
  v_gedu     uuid := (SELECT id FROM public.profiles WHERE email = 'gedu@example.com');
  v_aino     uuid := (SELECT id FROM public.profiles WHERE email = 'aino.virtanen@example.com');
  v_mikko    uuid := (SELECT id FROM public.profiles WHERE email = 'mikko.lehtinen@example.com');
  v_sofia    uuid := (SELECT id FROM public.profiles WHERE email = 'sofia.nieminen@example.com');
  v_lucas    uuid := (SELECT id FROM public.profiles WHERE email = 'lucas.moreau@example.com');
  v_emma     uuid := (SELECT id FROM public.profiles WHERE email = 'emma.koskinen@example.com');
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('Minecraft Java Club',                      'Ryhmä A',      v_gedu,  'primary', 'Ryhmä B',      v_aino),
    ('Roblox Studio Club',                       'Ryhmä A',      v_sofia, 'primary', NULL,           NULL),
    ('Fortnite Creative Club',                   'Crew A',       v_lucas, 'primary', NULL,           NULL),
    ('Creator Studio Club',                      'Ryhmä A',      v_gedu,  'primary', 'Ryhmä B',      v_mikko),
    ('Minecraft Bedrock Club',                   'Ryhmä A',      v_gedu,  'primary', NULL,           NULL),
    ('Roblox Builders Club',                     'Ryhmä A',      v_sofia, 'primary', NULL,           NULL),
    ('Minecraft Redstone Club',                  'Ryhmä A',      v_aino,  'primary', NULL,           NULL),
    ('Minecraft Build Club',                     'Ryhmä A',      v_gedu,  'primary', NULL,           NULL),
    ('Schools Game Club',                        'Ryhmä 1',      v_gedu,  'primary', NULL,           NULL),
    ('Autumn Term Game Club',                    'Ryhmä 1',      v_sofia, 'primary', NULL,           NULL),
    ('Library Game Club',                        'Ryhmä 1',      v_mikko, 'primary', NULL,           NULL),
    ('Association Game Club',                    'Grupp 1',      v_aino,  'primary', NULL,           NULL),
    ('Esports Pilot Club',                       'Ryhmä 1',      v_sofia, 'primary', NULL,           NULL),
    ('Youth Centre Game Club',                   'Ryhmä 1',      v_lucas, 'primary', NULL,           NULL),
    ('Minecraft Summer Camp',                    'Camp Group A', v_lucas, 'primary', 'Camp Group B', v_emma),
    ('Roblox Winter Camp',                       'Camp Group A', v_mikko, 'primary', NULL,           NULL),
    ('AI and Game Design Camp',                  'AI Camp',      v_lucas, 'primary', NULL,           NULL),
    ('Parents'' Evening: Gaming and Screen Time','Webinaari',    v_sofia, 'primary', NULL,           NULL),
    ('Family Game Jam',                          'Game Jam',     v_mikko, 'primary', NULL,           NULL)
  ) AS t(product_name, group_a, gedu_a, role_a, group_b, gedu_b)
  LOOP
    PERFORM public.apply_group_changes(
      (SELECT product_id FROM public.product_translations
        WHERE locale = 'en' AND name = r.product_name),
      p_added_groups => (
        SELECT jsonb_agg(g) FROM (
          SELECT jsonb_build_object(
                   'tempId', 'a', 'name', r.group_a,
                   'gedus', jsonb_build_array(
                     jsonb_build_object('geduId', r.gedu_a, 'role', r.role_a))) AS g
          UNION ALL
          SELECT jsonb_build_object(
                   'tempId', 'b', 'name', r.group_b,
                   'gedus', jsonb_build_array(
                     jsonb_build_object('geduId', r.gedu_b, 'role', 'primary')))
           WHERE r.group_b IS NOT NULL
        ) s
      )
    );
  END LOOP;

  -- The second educator on the Minecraft Java club is an assistant, not a primary, and
  -- she is the one still awaiting certification — the pairing an admin actually
  -- uses while somebody is being trained up.
  PERFORM public.apply_group_changes(
    (SELECT product_id FROM public.product_translations
      WHERE locale = 'en' AND name = 'Minecraft Java Club'),
    p_gedu_assignments_added => jsonb_build_array(
      jsonb_build_object(
        'groupId', (SELECT g.id FROM public.product_groups g
                      JOIN public.product_translations t
                        ON t.product_id = g.product_id AND t.locale = 'en'
                     WHERE t.name = 'Minecraft Java Club'
                       AND g.name = 'Ryhmä A'),
        'geduId', v_emma, 'role', 'assistant'))
  );

  -- And a trainee shadows the same group: Oliver, who has neither his
  -- certification nor his record check yet — a trainee seat asks for neither.
  PERFORM public.apply_group_changes(
    (SELECT product_id FROM public.product_translations
      WHERE locale = 'en' AND name = 'Minecraft Java Club'),
    p_trainees_added => jsonb_build_array(
      jsonb_build_object(
        'groupId', (SELECT g.id FROM public.product_groups g
                      JOIN public.product_translations t
                        ON t.product_id = g.product_id AND t.locale = 'en'
                     WHERE t.name = 'Minecraft Java Club'
                       AND g.name = 'Ryhmä A'),
        'geduId', (SELECT id FROM public.profiles
                    WHERE email = 'oliver.grant@example.com')))
  );
END;
$$;

-- apply_group_changes stamps a new assignment period with the moment it runs, which
-- leaves every session the seeded product already held unstaffed. Backdate the
-- periods to their product's start so the past sessions have their educator.
-- Done as the database owner, because no RPC writes a timestamp it did not take
-- itself, and with the period trigger off for the one statement, because a
-- period's start never moves once written: this is the seed saying when it was
-- written, not a period moving.
RESET ROLE;
ALTER TABLE public.gedu_group_assignments DISABLE TRIGGER trg_validate_gedu_assignment_periods;
UPDATE public.gedu_group_assignments a
   SET started_at = LEAST(a.started_at, p.start_date::timestamp AT TIME ZONE p.timezone)
  FROM public.products p
 WHERE p.id = a.product_id;
ALTER TABLE public.gedu_group_assignments ENABLE TRIGGER trg_validate_gedu_assignment_periods;

COMMIT;

-- =============================================================================
-- 8. Seats
-- =============================================================================
-- Every seat goes in through a real enrolment path, and which path depends on
-- what the product charges:
--
--   * FREE and EXTERNALLY CONTRACTED products take the family's own signup RPC.
--   * PAID products are validated by that same RPC and then written by the one
--     the Stripe webhook calls, with a made-up checkout-session id. No Stripe
--     object exists behind them and none is needed: nothing in the database
--     asks Stripe anything, and the seat renders exactly as a bought one does.
--     What a local stack therefore CANNOT show is the billing portal — a
--     subscription's next invoice, its cancellation state — because that data
--     lives in Stripe. Billing is reviewed on staging, as it is today.
--   * One past camp is comped through the ADMIN enrolment RPC, which is a
--     separate path worth having on screen.
--   * The small free camp fills and the rest of the queue joins the waitlist.

BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  r        record;
  v_result jsonb;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- product title, child email, purchase shape
    ('Minecraft Java Club', 'milo@gamer.example.com',   'subscription_monthly'),
    ('Minecraft Java Club', 'elias@gamer.example.com',  'subscription_monthly'),
    ('Minecraft Java Club', 'onni@gamer.example.com',   'subscription_monthly'),
    ('Minecraft Java Club', 'sanni@gamer.example.com',  'subscription_monthly'),
    ('Minecraft Java Club', 'oskari@gamer.example.com', 'subscription_monthly'),
    ('Minecraft Java Club', 'hugo@gamer.example.com',   'subscription_monthly'),
    ('Minecraft Java Club', 'aada@gamer.example.com',   'subscription_monthly'),
    ('Minecraft Java Club', 'leevi@gamer.example.com',  'subscription_monthly'),
    -- Joined as the stack was built, so on no register section 9 writes up;
    -- section 19 schedules his pause.
    ('Minecraft Java Club', 'otso@gamer.example.com',   'subscription_monthly'),
    ('Roblox Studio Club', 'nea@gamer.example.com',    'subscription_monthly'),
    ('Roblox Studio Club', 'venla@gamer.example.com',  'subscription_monthly'),
    ('Roblox Studio Club', 'eino@gamer.example.com',   'subscription_monthly'),
    ('Roblox Studio Club', 'lea@gamer.example.com',    'subscription_monthly'),
    ('Roblox Studio Club', 'rasmus@gamer.example.com', 'subscription_monthly'),
    ('Creator Studio Club', 'otso@gamer.example.com',   'free'),
    ('Creator Studio Club', 'nea@gamer.example.com',    'free'),
    ('Creator Studio Club', 'sointu@gamer.example.com', 'free'),
    ('Creator Studio Club', 'pihla@gamer.example.com',  'free'),
    ('Creator Studio Club', 'onni@gamer.example.com',   'free'),
    ('Creator Studio Club', 'oskari@gamer.example.com', 'free'),
    ('Creator Studio Club', 'hugo@gamer.example.com',   'free'),
    ('Creator Studio Club', 'aada@gamer.example.com',   'free'),
    ('Minecraft Bedrock Club', 'milo@gamer.example.com',  'free'),
    ('Minecraft Bedrock Club', 'elias@gamer.example.com', 'free'),
    ('Minecraft Bedrock Club', 'eino@gamer.example.com',  'free'),
    ('Minecraft Bedrock Club', 'leevi@gamer.example.com', 'free'),
    -- The six children in no other online club's group, so the Roblox
    -- Builders Club's answers are nobody else's.
    ('Roblox Builders Club', 'venla@gamer.example.com',  'subscription_monthly'),
    ('Roblox Builders Club', 'vaino@gamer.example.com',  'subscription_monthly'),
    ('Roblox Builders Club', 'lea@gamer.example.com',    'subscription_monthly'),
    ('Roblox Builders Club', 'olivia@gamer.example.com', 'subscription_monthly'),
    ('Roblox Builders Club', 'aarne@gamer.example.com',  'subscription_monthly'),
    ('Roblox Builders Club', 'rasmus@gamer.example.com', 'subscription_monthly'),
    ('Minecraft Redstone Club', 'elias@gamer.example.com',  'free'),
    ('Minecraft Redstone Club', 'aada@gamer.example.com',   'free'),
    ('Minecraft Redstone Club', 'oskari@gamer.example.com', 'free'),
    ('Minecraft Redstone Club', 'eino@gamer.example.com',   'free'),
    ('Minecraft Build Club', 'milo@gamer.example.com',  'free'),
    ('Minecraft Build Club', 'otso@gamer.example.com',  'free'),
    ('Minecraft Build Club', 'onni@gamer.example.com',  'free'),
    ('Minecraft Build Club', 'sanni@gamer.example.com', 'free'),
    ('Minecraft Build Club', 'hugo@gamer.example.com',  'free'),
    ('Schools Game Club', 'milo@gamer.example.com',   'external'),
    ('Schools Game Club', 'elias@gamer.example.com',  'external'),
    ('Schools Game Club', 'venla@gamer.example.com',  'external'),
    ('Schools Game Club', 'aada@gamer.example.com',   'external'),
    ('Schools Game Club', 'vaino@gamer.example.com',  'external'),
    ('Schools Game Club', 'eino@gamer.example.com',   'external'),
    ('Schools Game Club', 'leevi@gamer.example.com',  'external'),
    ('Schools Game Club', 'oskari@gamer.example.com', 'external'),
    ('Schools Game Club', 'lea@gamer.example.com',    'external'),
    ('Schools Game Club', 'olivia@gamer.example.com', 'external'),
    ('Schools Game Club', 'rasmus@gamer.example.com', 'external'),
    ('Minecraft Summer Camp', 'milo@gamer.example.com',   'single_payment'),
    ('Minecraft Summer Camp', 'otso@gamer.example.com',   'single_payment'),
    ('Minecraft Summer Camp', 'elias@gamer.example.com',  'single_payment'),
    ('Minecraft Summer Camp', 'sanni@gamer.example.com',  'single_payment'),
    ('Minecraft Summer Camp', 'onni@gamer.example.com',   'single_payment'),
    ('Minecraft Summer Camp', 'hugo@gamer.example.com',   'single_payment'),
    ('Minecraft Summer Camp', 'oskari@gamer.example.com', 'single_payment'),
    ('Minecraft Summer Camp', 'leevi@gamer.example.com',  'single_payment'),
    ('AI and Game Design Camp', 'iida@gamer.example.com',   'free'),
    ('AI and Game Design Camp', 'noah@gamer.example.com',   'free'),
    ('AI and Game Design Camp', 'aarne@gamer.example.com',  'free'),
    ('AI and Game Design Camp', 'venla@gamer.example.com',  'free')
  ) AS t(product_name, gamer_email, shape)
  LOOP
    DECLARE
      v_product uuid := (SELECT product_id FROM public.product_translations
                          WHERE locale = 'en' AND name = r.product_name);
      v_gamer   uuid := (SELECT id FROM public.profiles WHERE email = r.gamer_email);
      v_parent  uuid := (SELECT parent_id FROM public.parent_gamer pg
                          JOIN public.profiles p ON p.id = pg.gamer_id
                         WHERE p.email = r.gamer_email LIMIT 1);
      v_consents text[] := (SELECT array_agg(document_slug)
                              FROM public.product_required_consents
                             WHERE product_id = v_product);
      -- A made-up checkout-session id. It has to be unique per booking (the
      -- table says so), and it stands for nothing in Stripe.
      v_session text := 'cs_test_' || md5(v_product::text || v_gamer::text);
    BEGIN
      v_result := public.create_booking(
        v_product, v_gamer, v_parent, r.shape, 'eur', v_consents);

      IF v_result->>'kind' = 'pending' THEN
        -- Stored first, as the checkout route does: confirm_booking refuses a
        -- Session the booking does not hold.
        UPDATE public.bookings
           SET stripe_checkout_session_id = v_session
         WHERE id = (v_result->>'booking_id')::uuid;
        PERFORM public.confirm_booking((v_result->>'booking_id')::uuid, v_session);
      END IF;
    END;
  END LOOP;
END;
$$;

-- The adults' own seats: a parent buys a place at the parents' evening.
-- (Runs as service_role, like the checkout route that writes it.)
DO $$
DECLARE
  r         record;
  v_result  jsonb;
  v_session text;
  v_event   uuid := (SELECT product_id FROM public.product_translations
                     WHERE locale = 'en'
                       AND name = 'Parents'' Evening: Gaming and Screen Time');
BEGIN
  FOR r IN SELECT id FROM public.profiles
            WHERE email IN ('parent@example.com', 'laura.korhonen@example.com',
                            'hanna.salminen@example.com', 'camille.dubois@example.com',
                            'james.whitfield@example.com', 'tomi.hakala@example.com')
  LOOP
    v_result := public.create_booking(v_event, r.id, r.id, 'single_payment', 'eur');
    IF v_result->>'kind' = 'pending' THEN
      v_session := 'cs_test_' || md5(v_event::text || r.id::text);
      UPDATE public.bookings
         SET stripe_checkout_session_id = v_session
       WHERE id = (v_result->>'booking_id')::uuid;
      PERFORM public.confirm_booking((v_result->>'booking_id')::uuid, v_session);
    END IF;
  END LOOP;
END;
$$;

COMMIT;

-- The queue on the small free camp: four seats are gone, so these four wait.
-- The waitlist engine has no grant of its own — the guarded wrapper is the only
-- door — so each parent joins the queue for their own child, as they would.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r             record;
  v_admin_claims text := json_build_object(
    'sub', (SELECT id::text FROM public.profiles WHERE email = 'admin@example.com'),
    'role', 'authenticated')::text;
  v_camp  uuid := (SELECT product_id FROM public.product_translations
                    WHERE locale = 'en' AND name = 'AI and Game Design Camp');
BEGIN
  FOR r IN SELECT p.id AS gamer_id, pg.parent_id
             FROM public.profiles p
             JOIN public.parent_gamer pg ON pg.gamer_id = p.id
            WHERE p.email IN ('nea@gamer.example.com', 'vaino@gamer.example.com',
                              'olivia@gamer.example.com', 'rasmus@gamer.example.com')
  LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', r.parent_id::text, 'role', 'authenticated')::text, true);
    PERFORM public.join_product_waitlist(v_camp, r.gamer_id);
    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;
END;
$$;

COMMIT;

-- The two products whose seats an admin arranged off platform: last term's
-- municipality club and last winter's camp, both comped through the admin RPC.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('Autumn Term Game Club', 'milo@gamer.example.com'),
    ('Autumn Term Game Club', 'otso@gamer.example.com'),
    ('Autumn Term Game Club', 'elias@gamer.example.com'),
    ('Autumn Term Game Club', 'aada@gamer.example.com'),
    ('Autumn Term Game Club', 'sanni@gamer.example.com'),
    ('Autumn Term Game Club', 'eino@gamer.example.com'),
    ('Autumn Term Game Club', 'leevi@gamer.example.com'),
    ('Autumn Term Game Club', 'oskari@gamer.example.com'),
    ('Autumn Term Game Club', 'hugo@gamer.example.com'),
    ('Autumn Term Game Club', 'pihla@gamer.example.com'),
    ('Roblox Winter Camp',   'venla@gamer.example.com'),
    ('Roblox Winter Camp',   'vaino@gamer.example.com'),
    ('Roblox Winter Camp',   'iida@gamer.example.com'),
    ('Roblox Winter Camp',   'lea@gamer.example.com'),
    ('Roblox Winter Camp',   'aarne@gamer.example.com'),
    ('Family Game Jam',      'milo@gamer.example.com'),
    ('Family Game Jam',      'nea@gamer.example.com'),
    ('Family Game Jam',      'otso@gamer.example.com'),
    ('Family Game Jam',      'parent@example.com'),
    ('Family Game Jam',      'elias@gamer.example.com'),
    ('Family Game Jam',      'venla@gamer.example.com'),
    ('Family Game Jam',      'onni@gamer.example.com'),
    ('Family Game Jam',      'sointu@gamer.example.com'),
    ('Family Game Jam',      'laura.korhonen@example.com'),
    ('Family Game Jam',      'petri.makinen@example.com')
  ) AS t(product_name, participant_email)
  LOOP
    PERFORM public.admin_enroll_participant(
      (SELECT product_id FROM public.product_translations
        WHERE locale = 'en' AND name = r.product_name),
      (SELECT id FROM public.profiles WHERE email = r.participant_email));
  END LOOP;
END;
$$;

-- Seats on a product with more than one group, and paid seats, land in the
-- unassigned inbox by design, so an admin still has to place them. This is
-- that placement, through the same batch RPC the panel uses: alternate
-- children between the Minecraft Java club's two groups; put three of the
-- Creator Studio Club's children by name in Mikko's Ryhmä B — so Otso and Nea
-- stay together in Ryhmä A, and section 9 gives Ryhmä B sessions and
-- attendance but no feedback at all, the admin feedback page's "ran sessions,
-- heard nothing back"; and put everybody else in their product's only group.
DO $$
DECLARE
  r         record;
  v_moves   jsonb;
  v_creator uuid := (SELECT product_id FROM public.product_translations
                      WHERE locale = 'en' AND name = 'Creator Studio Club');
BEGIN
  FOR r IN SELECT DISTINCT s.product_id FROM public.seats s
            WHERE s.ended_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.seat_placements pl
                               WHERE pl.seat_id = s.id AND pl.ended_at IS NULL)
  LOOP
    WITH groups AS (
      SELECT id, name, (row_number() OVER (ORDER BY name)) - 1 AS idx,
             count(*) OVER () AS total
        FROM public.product_groups WHERE product_id = r.product_id
    ), unplaced AS (
      SELECT s.id, pr.email, (row_number() OVER (ORDER BY s.started_at, s.id)) - 1 AS idx
        FROM public.seats s
        JOIN public.profiles pr ON pr.id = s.participant_id
       WHERE s.product_id = r.product_id AND s.ended_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.seat_placements pl
                          WHERE pl.seat_id = s.id AND pl.ended_at IS NULL)
    )
    SELECT jsonb_agg(jsonb_build_object('seatId', u.id, 'toGroupId', g.id))
      INTO v_moves
      FROM unplaced u
      JOIN groups g
        ON CASE WHEN r.product_id = v_creator
                THEN g.name = CASE WHEN u.email IN ('sointu@gamer.example.com',
                                                    'pihla@gamer.example.com',
                                                    'aada@gamer.example.com')
                                   THEN 'Ryhmä B' ELSE 'Ryhmä A' END
                ELSE g.idx = u.idx % g.total END;

    IF v_moves IS NOT NULL THEN
      PERFORM public.apply_group_changes(r.product_id, p_seat_moves => v_moves);
    END IF;
  END LOOP;
END;
$$;

-- The sign-ups that are already here, moved back to when they would have
-- happened, so /admin/business draws a year behind them and sections 9 and 11
-- have registers for the sessions they write up. The paid clubs' seats are
-- placed by hand, a family at a time from each club's first weeks, because
-- each is a subscription whose months show on the page. Every other seat falls
-- somewhere after its product's registration opens, never later than an hour
-- ago: a municipality's before its first day, as the city hands its roster
-- over; a free club's within its first month; a camp's or event's up to a few
-- months into its run.
--
-- pg_temp.backdate_seat moves one seat: its start, its enrollment's creation
-- with it, its end when it has one, and its placement. Seven placements in ten
-- began the moment their seat did, the rest a few days later, when an admin
-- got round to placing them — a municipality's more often than not, since its
-- roster arrives as a list — never after the seat ended and never later than
-- a minute ago; a placement ends with its seat. Done as the database owner,
-- because no RPC writes a timestamp it did not take itself, and with the
-- tables' triggers off around it, because a period's start never moves once
-- written: this is the seed saying when it was written, not a period moving.
-- Section 16.5 moves the year's new seats back with it too.
RESET ROLE;
CREATE FUNCTION pg_temp.backdate_seat(
  p_seat_id uuid, p_started_at timestamptz, p_ended_at timestamptz
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.seats
     SET started_at = p_started_at, created_at = p_started_at, ended_at = p_ended_at
   WHERE id = p_seat_id;

  UPDATE public.enrollments e
     SET created_at = (SELECT min(s.started_at) FROM public.seats s
                        WHERE s.enrollment_id = e.id)
   WHERE e.id = (SELECT s.enrollment_id FROM public.seats s WHERE s.id = p_seat_id);

  UPDATE public.seat_placements pl
     SET started_at = LEAST(
           now() - interval '1 minute',
           COALESCE(p_ended_at - interval '1 minute', 'infinity'),
           p_started_at
             + CASE WHEN abs(hashtext('placed' || p_seat_id::text)) % 100
                         < CASE p.product_type WHEN 'municipality_club' THEN 55 ELSE 20 END
                    THEN make_interval(days => 1 + abs(hashtext('late' || p_seat_id::text)) % 6,
                                       hours => abs(hashtext('hour' || p_seat_id::text)) % 10)
                    ELSE interval '0' END),
         ended_at = p_ended_at
    FROM public.products p
   WHERE pl.seat_id = p_seat_id AND p.id = pl.product_id;
END;
$$;

ALTER TABLE public.seats DISABLE TRIGGER USER;
ALTER TABLE public.seat_placements DISABLE TRIGGER USER;

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT s.id, s.ended_at,
           now() - make_interval(days => t.days, mins => abs(hashtext(s.id::text)) % 600) AS at
      FROM (VALUES
        ('Minecraft Java Club',  'milo',   226), ('Minecraft Java Club',  'elias',  223),
        ('Minecraft Java Club',  'onni',   219), ('Minecraft Java Club',  'sanni',  214),
        ('Minecraft Java Club',  'oskari', 204), ('Minecraft Java Club',  'hugo',   190),
        ('Minecraft Java Club',  'aada',   150), ('Minecraft Java Club',  'leevi',  60),
        ('Roblox Builders Club', 'venla',  160), ('Roblox Builders Club', 'vaino',  155),
        ('Roblox Builders Club', 'lea',    140), ('Roblox Builders Club', 'olivia', 100),
        ('Roblox Builders Club', 'aarne',  60),  ('Roblox Builders Club', 'rasmus', 20),
        ('Roblox Studio Club',   'nea',    6),   ('Roblox Studio Club',   'venla',  6),
        ('Roblox Studio Club',   'eino',   5),   ('Roblox Studio Club',   'lea',    4),
        ('Roblox Studio Club',   'rasmus', 2)
      ) AS t(product_name, gamer, days)
      JOIN public.product_translations pt ON pt.locale = 'en' AND pt.name = t.product_name
      JOIN public.profiles g ON g.email = t.gamer || '@gamer.example.com'
      JOIN public.seats s ON s.product_id = pt.product_id AND s.participant_id = g.id
    UNION ALL
    SELECT s.id, s.ended_at,
           LEAST(now() - interval '1 hour',
                 w.opens + (w.closes - w.opens)
                           * ((abs(hashtext('booked' || s.id::text)) % 1000) / 1000.0))
      FROM public.seats s
      JOIN public.products p ON p.id = s.product_id
      CROSS JOIN LATERAL (
        SELECT GREATEST(p.registration_opens_at,
                        (p.start_date - 21)::timestamp AT TIME ZONE p.timezone) AS opens,
               LEAST(now() - interval '1 hour',
                     (p.start_date + CASE p.product_type
                                       WHEN 'municipality_club' THEN 0
                                       WHEN 'consumer_club'     THEN 30
                                       ELSE 120 END)::timestamp AT TIME ZONE p.timezone) AS closes
      ) w
     WHERE p.product_type <> 'consumer_club' OR p.billing_mode <> 'paid'
  LOOP
    PERFORM pg_temp.backdate_seat(r.id, r.at, r.ended_at);
  END LOOP;
END;
$$;

ALTER TABLE public.seats ENABLE TRIGGER USER;
ALTER TABLE public.seat_placements ENABLE TRIGGER USER;

COMMIT;

-- =============================================================================
-- 9. What happened in the sessions
-- =============================================================================
-- Reports, notes and attendance for every past session of the running and
-- finished clubs, written by the educator who teaches the group — impersonated
-- one at a time, so `updated_by` and `recorded_by` read the way they would in
-- production rather than all pointing at an admin. The ten most recent sessions
-- of each in-person club are written up, and the thirty-one most recent of each
-- online one — seven months, back to their start, so the admin feedback page's
-- timeline has history to draw. Two municipality clubs are left out, for the
-- invoicing page: the Association Game Club, so its sessions bill without a
-- record, and the Esports Pilot Club, whose every session was called off.
--
-- On the ONLINE and HYBRID clubs — the ones with a voice room — about seven
-- in ten of the children marked present then
-- answer the feedback screen on the way out — written as the child, the way
-- the screen writes it, under the child's own claims — and so does one in four
-- of those marked absent, who joined late or left before the register. The
-- answers are shaped so the admin feedback page has something to find: the
-- Creator Studio Club's Ryhmä A is noticeably weaker on whether the group
-- listened, the Minecraft Java club's Ryhmä B rates its educator (Aino) higher
-- week by week, and the Creator Studio Club's Ryhmä B, Mikko's, holds its
-- sessions and never answers at all. About one answer in seven carries a note,
-- a few carry only a note, and a note says what the answers do: a child who
-- answered No or Not really to something writes about what went wrong.
--
-- The Roblox Builders Club, the one-group product, is the healthy contrast and
-- is scripted rather than rolled: every answer rated, nothing below A bit
-- except two, and three notes — one of them beside a Not really.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_admin_claims text := json_build_object(
    'sub', (SELECT id::text FROM public.profiles WHERE email = 'admin@example.com'),
    'role', 'authenticated')::text;
  grp      record;
  d        date;
  v_dates  date[];
  v_people uuid[];
  v_placed timestamptz[];
  v_ends   timestamptz;
  v_person uuid;
  v_report text;
  v_n      integer;
  v_total  integer;
  v_present  boolean;
  v_starts   timestamptz;
  v_roll     integer;
  v_answers  jsonb;
  v_key      text;
  v_level    integer;
  v_progress numeric;
  v_notes    text[];
  v_scripted boolean;
  v_negative_key text;
  v_note     text;
  -- What a child writes after answering No or Not really to something.
  v_negative_notes text[] := ARRAY[
    'it was hard to hear because everyone talked at once',
    'some people kept talking over me',
    'nobody listened when i explained my idea',
    'too short, i didnt get to finish my build',
    'someone broke my house and nobody said anything',
    'kind of boring we did the same thing as last time',
    'my internet was laggy and i missed half of it'];
  -- And after a session that went well, or with no answers beside it.
  v_happy_notes text[] := ARRAY[
    'the redstone door was SO cool',
    'can we build a castle next time??',
    'i learned how to make a piston elevator',
    'the teacher helped me fix my house thanks',
    'best club ever',
    'WE WON THE BUILD BATTLE',
    'i made a new friend today'];
BEGIN
  FOR grp IN
    SELECT g.id AS group_id, a.gedu_id, p.start_date, p.end_date, s.weekday,
           p.delivery_mode IN ('online', 'hybrid') AS online, p.timezone, s.start_time, s.duration_minutes,
           -- The groups whose answers lean, or never come, as the comment above says.
           (t.name = 'Creator Studio Club' AND g.name = 'Ryhmä A') AS weak_listening,
           (t.name = 'Minecraft Java Club' AND g.name = 'Ryhmä B') AS rising_gedu,
           (t.name = 'Creator Studio Club' AND g.name = 'Ryhmä B') AS silent,
           (t.name = 'Roblox Builders Club') AS healthy
      FROM public.product_groups g
      JOIN public.products p ON p.id = g.product_id
      JOIN public.product_translations t
        ON t.product_id = p.id AND t.locale = 'en'
      JOIN public.gedu_group_assignments a
        ON a.group_id = g.id AND a.role = 'primary'
      JOIN public.schedule_slots s ON s.product_id = p.id
     WHERE p.product_type IN ('consumer_club', 'municipality_club')
       AND p.start_date <= current_date
       -- Nobody has written up the association's club, so the invoicing page
       -- bills its every past session without a record; and the Esports Pilot
       -- Club never ran — section 12 calls off its every session.
       AND t.name NOT IN ('Association Game Club', 'Esports Pilot Club')
  LOOP
    -- Both lists are read while the admin's claims are still in force; the
    -- educator's claims go on only around the writes, and come off again before
    -- the outer loop fetches its next row.
    -- Yesterday is the latest day taken: attendance marks do not open until a
    -- session's scheduled start has passed, and today's has not necessarily.
    v_dates := ARRAY(
      SELECT dd::date
        FROM generate_series(grp.start_date,
                             LEAST(current_date - 1,
                                   COALESCE(grp.end_date, current_date - 1)),
                             interval '1 day') dd
       WHERE EXTRACT(ISODOW FROM dd)::integer - 1 = grp.weekday
       ORDER BY dd DESC
       LIMIT CASE WHEN grp.online THEN 31 ELSE 10 END);
    v_total := COALESCE(array_length(v_dates, 1), 0);
    -- The group's members now, and when each was placed in it.
    SELECT array_agg(s.participant_id ORDER BY s.participant_id),
           array_agg(pl.started_at ORDER BY s.participant_id)
      INTO v_people, v_placed
      FROM public.seat_placements pl
      JOIN public.seats s ON s.id = pl.seat_id
     WHERE pl.group_id = grp.group_id AND pl.ended_at IS NULL AND s.ended_at IS NULL;

    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', grp.gedu_id::text, 'role', 'authenticated')::text, true);

    v_n := 0;
    FOREACH d IN ARRAY v_dates LOOP
      v_n := v_n + 1;
      v_ends := ((d + grp.start_time)::timestamp AT TIME ZONE grp.timezone)
                + make_interval(mins => grp.duration_minutes);
      v_report := CASE v_n % 3
        WHEN 0 THEN 'We finished the redstone door project and started planning next week''s build. Everyone had something working by the end.'
        WHEN 1 THEN 'A quieter session. Two of the group worked on their own worlds while the rest built the shared village square together.'
        ELSE 'Good session. We covered how to plan a build before starting it, and the group voted on what to make next time.'
      END;

      PERFORM public.set_group_session_notes(
        grp.group_id, d, v_report,
        CASE WHEN v_n = 1
          THEN 'Two children need a reminder about the voice-chat rules next week.'
          ELSE NULL END);

      FOREACH v_person IN ARRAY COALESCE(v_people, ARRAY[]::uuid[]) LOOP
        -- Only the session's register is marked: a member placed after the
        -- session ended was not on it, and record_attendance refuses them.
        CONTINUE WHEN v_placed[array_position(v_people, v_person)] >= v_ends;
        v_present := (v_n + abs(hashtext(v_person::text))) % 7 <> 0;
        PERFORM public.record_attendance(
          grp.group_id, d, v_person,
          CASE WHEN v_present THEN 'present' ELSE 'absent' END);

        -- The healthy group's few low answers and notes, placed by how many
        -- sessions back they are and which of the group's children (in id
        -- order) gave them. A scripted answer is given whatever the roll says.
        SELECT s.negative_key, s.note INTO v_negative_key, v_note
          FROM (VALUES
            (3,  1, 'learned',      'too short, i didnt get to finish my obby'),
            (6,  2, NULL,           'can we make a tycoon game next week??'),
            (10, 4, 'groupListens', NULL),
            (15, 5, NULL,           'i scripted a door that opens when you touch it!!')
          ) AS s(sessions_back, child, negative_key, note)
         WHERE grp.healthy AND s.sessions_back = v_n
           AND s.child = array_position(v_people, v_person);
        v_scripted := FOUND;

        CONTINUE WHEN NOT (grp.online AND NOT grp.silent
                           AND (v_scripted
                                OR abs(hashtext('answered' || v_person || d)) % 100
                                   < CASE WHEN v_present THEN 70 ELSE 25 END));

        -- 0 at the oldest session written up, 1 at the latest.
        v_progress := CASE WHEN v_total > 1
                           THEN (v_total - v_n)::numeric / (v_total - 1) ELSE 1 END;
        -- The healthy group rolls neither a note nor a note-only answer.
        v_roll := CASE WHEN grp.healthy THEN 100
                       ELSE abs(hashtext('note' || v_person || d)) % 100 END;
        v_answers := '{}'::jsonb;
        -- Under 4: a note and nothing rated. Otherwise every statement, each
        -- skipped one time in ten, a level around the group's lean.
        IF v_roll >= 4 THEN
          FOREACH v_key IN ARRAY ARRAY['learned', 'fun', 'geduKnowledgeable', 'geduKind', 'groupListens'] LOOP
            CONTINUE WHEN abs(hashtext('skip' || v_key || v_person || d)) % 10 = 0
                      AND v_key IS DISTINCT FROM v_negative_key;
            v_level := CASE
                WHEN v_key = 'groupListens' AND grp.weak_listening THEN 2
                WHEN v_key IN ('geduKnowledgeable', 'geduKind') AND grp.rising_gedu
                  THEN 2 + round(2.5 * v_progress)::integer
                WHEN v_key = 'fun' THEN 5
                ELSE 4
              END + abs(hashtext('level' || v_key || v_person || d)) % 3 - 1;
            IF v_key = v_negative_key THEN
              v_level := 2;
            END IF;
            v_answers := v_answers || jsonb_build_object(v_key, greatest(1, least(5, v_level)));
          END LOOP;
        END IF;

        -- The screen writes on the way out, keyed by the instant the voice
        -- window opened: five minutes before the start, the voice constant.
        v_starts := (d + grp.start_time) AT TIME ZONE grp.timezone;
        v_notes := CASE
          WHEN EXISTS (SELECT 1 FROM jsonb_each(v_answers) WHERE value::integer <= 2)
            THEN v_negative_notes ELSE v_happy_notes END;
        PERFORM set_config('request.jwt.claims',
          json_build_object('sub', v_person::text, 'role', 'authenticated')::text, true);
        INSERT INTO public.session_feedback
          (group_id, participant_id, session_opens_at, answers, note, created_at, updated_at)
        VALUES (
          grp.group_id, v_person, v_starts - interval '5 minutes', v_answers,
          CASE WHEN grp.healthy THEN COALESCE(v_note, '')
               WHEN v_roll < 15
               THEN v_notes[1 + abs(hashtext('which' || v_person || d)) % array_length(v_notes, 1)]
               ELSE '' END,
          v_starts + make_interval(mins => grp.duration_minutes - abs(hashtext('left' || v_person || d)) % 15),
          v_starts + make_interval(mins => grp.duration_minutes - abs(hashtext('left' || v_person || d)) % 15));
        PERFORM set_config('request.jwt.claims',
          json_build_object('sub', grp.gedu_id::text, 'role', 'authenticated')::text, true);
      END LOOP;
    END LOOP;

    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 10. Help requests
-- =============================================================================
-- Self-scoping: each row is written by the person it belongs to.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_admin_claims text := json_build_object(
    'sub', (SELECT id::text FROM public.profiles WHERE email = 'admin@example.com'),
    'role', 'authenticated')::text;
  r      record;
  v_id   uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('parent@example.com',          'Three children on three different clubs and one calendar that keeps them straight. The seat offers arriving by email are the part that changed our week.'),
    ('nea@gamer.example.com',       'im on the waiting list for the ai camp, is there a way to see how far up i am?'),
    ('laura.korhonen@example.com',  'Elias looks forward to his club all week. The report after each session is genuinely useful — thank you.'),
    ('hanna.salminen@example.com',  'Could the calendar show the session times in a slightly larger font? On a phone I keep mis-reading them.'),
    ('camille.dubois@example.com',  'Would it be possible to see the club materials in French as well? Léa reads English fine but I do not.'),
    ('venla@gamer.example.com',     'the roblox club is the best part of my week, can we do more scripting next time please'),
    ('aarne@gamer.example.com',     'I would like a way to show my builds to my friends who are not in the club.')
  ) AS t(email, message)
  LOOP
    v_id := (SELECT id FROM public.profiles WHERE email = r.email);
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_id::text, 'role', 'authenticated')::text, true);
    PERFORM public.submit_my_help_request(r.message);
    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 11. Absences, and the substitutions an admin arranged
-- =============================================================================

-- The gedu files it for themselves, for the next session they are expected at.
-- The lookups run under the admin's claims; the filing runs under the gedu's.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_group uuid := (SELECT g.id FROM public.product_groups g
                     JOIN public.product_translations t
                       ON t.product_id = g.product_id AND t.locale = 'en'
                    WHERE t.name = 'Minecraft Java Club'
                      AND g.name = 'Ryhmä A');
  v_gedu  uuid := (SELECT id FROM public.profiles WHERE email = 'gedu@example.com');
  v_date  date := (SELECT dd::date
                     FROM generate_series(current_date, current_date + 14, interval '1 day') dd
                    WHERE EXTRACT(ISODOW FROM dd) = 2
                    ORDER BY dd LIMIT 1);
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_gedu::text, 'role', 'authenticated')::text, true);
  PERFORM public.request_session_substitution(
    v_group, v_date, 'sick'::public.substitution_reason,
    'Down with flu, should be back the following week.');
END;
$$;

COMMIT;

-- The admin seats a certified substitute. Sofia teaches no group on this
-- product, which is what makes her eligible.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_group uuid := (SELECT g.id FROM public.product_groups g
                     JOIN public.product_translations t
                       ON t.product_id = g.product_id AND t.locale = 'en'
                    WHERE t.name = 'Minecraft Java Club'
                      AND g.name = 'Ryhmä A');
  -- The same date the request above was filed for, derived the same way: the
  -- requests table carries no read grant for `authenticated`, so there is
  -- nothing to look the answer up in.
  v_date  date := (SELECT dd::date
                     FROM generate_series(current_date, current_date + 14, interval '1 day') dd
                    WHERE EXTRACT(ISODOW FROM dd) = 2
                    ORDER BY dd LIMIT 1);
BEGIN
  IF v_date IS NOT NULL THEN
    PERFORM public.set_session_substitution(
      v_group, v_date,
      (SELECT id FROM public.profiles WHERE email = 'gedu@example.com'),
      (SELECT id FROM public.profiles WHERE email = 'sofia.nieminen@example.com'));
  END IF;
END;
$$;

COMMIT;

-- Two coming sessions gedu@example.com covers as the sub, arranged by the
-- office, so their My SOG has a substitution card on each side of the 48 hours
-- that open a sub's access to the group: Sofia's online Roblox Builders Club
-- about two weeks out, still locked, and Aino's in-person Minecraft Redstone
-- Club about a day out, already open. gedu@example.com teaches neither product,
-- which is what makes them eligible.
--
-- Each date is the session the product's own schedule projects whose start
-- lies nearest the build plus that lead, read on the product's clock. The
-- Builders club meets once a week, so its nearest session to two weeks out is
-- between ten and eighteen days away on any day of the build. The Redstone
-- club's one slot is the day after the build at the build's time of day, so
-- its nearest session to a day out is that one. Neither absent educator has
-- filed anything, so the admin files for them, which needs a reason.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r       record;
  v_group uuid;
  v_date  date;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('Roblox Builders Club',    'Ryhmä A', 'sofia.nieminen@example.com', interval '14 days',
     'other'::public.substitution_reason, 'At a training course in Tampere all that week.'),
    ('Minecraft Redstone Club', 'Ryhmä A', 'aino.virtanen@example.com',  interval '1 day',
     'sick'::public.substitution_reason, 'Fever since this morning, so not in tomorrow.')
  ) AS t(product_name, group_name, absent_email, ahead, reason, reason_note)
  LOOP
    v_group := (SELECT g.id FROM public.product_groups g
                  JOIN public.product_translations t
                    ON t.product_id = g.product_id AND t.locale = 'en'
                 WHERE t.name = r.product_name
                   AND g.name = r.group_name);
    v_date := (SELECT c.day
                 FROM (SELECT p.local_today + i AS day,
                              ((p.local_today + i) + s.start_time) AT TIME ZONE p.timezone AS starts
                         FROM (SELECT pp.id, pp.timezone, pp.start_date, pp.end_date,
                                      (now() AT TIME ZONE pp.timezone)::date AS local_today
                                 FROM public.products pp
                                 JOIN public.product_groups g ON g.product_id = pp.id
                                WHERE g.id = v_group) p
                         JOIN public.schedule_slots s ON s.product_id = p.id
                        CROSS JOIN generate_series(0, 28) i
                        WHERE EXTRACT(ISODOW FROM p.local_today + i)::integer - 1 = s.weekday
                          AND (p.start_date IS NULL OR p.local_today + i >= p.start_date)
                          AND (p.end_date   IS NULL OR p.local_today + i <= p.end_date)
                      ) c
                WHERE c.starts > now()
                ORDER BY abs(EXTRACT(EPOCH FROM c.starts - (now() + r.ahead)))
                LIMIT 1);

    IF v_group IS NULL OR v_date IS NULL THEN
      RAISE NOTICE 'rich-seed: no coming % session to substitute on', r.product_name;
      CONTINUE;
    END IF;

    PERFORM public.set_session_substitution(
      v_group, v_date,
      (SELECT id FROM public.profiles WHERE email = r.absent_email),
      (SELECT id FROM public.profiles WHERE email = 'gedu@example.com'),
      r.reason, r.reason_note);
  END LOOP;
END;
$$;

COMMIT;

-- One request still open, so the pool and the admin's Substitutions page each
-- have one waiting: Lucas files for his online Youth Centre Game Club session
-- nearest four days after the build, Mikko offers to take it and Aino declines,
-- and gedu@example.com has not answered. Their pool lists it with Offer and
-- Decline, and the admin's page shows Mikko's offer to approve above a
-- "Declined:" line naming Aino.
--
-- It has to be a municipality club, because those are the products that ask no
-- qualification: a consumer club, camp or event asks for one nobody seeded here
-- holds, so none of them can be in anybody's pool. gedu@example.com is in this
-- one's on all four tests — certified, not expected at the session, the club
-- run in Finnish, which they speak, and online, which every coverage area
-- reaches. So are Mikko and Aino. The date is read off the schedule the way
-- the block above reads its own: the club runs until two months after the
-- build and meets once a week, so its nearest session to four days out starts
-- between half a day and seven and a half days after the build, on any day.
--
-- Each of the three acts under their own claims: Lucas files with a reason, as
-- a gedu's own filing must, taking the role he holds on the group, and the two
-- answers go through the pool's own buttons.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_group   uuid := (SELECT g.id FROM public.product_groups g
                       JOIN public.product_translations t
                         ON t.product_id = g.product_id AND t.locale = 'en'
                      WHERE t.name = 'Youth Centre Game Club'
                        AND g.name = 'Ryhmä 1');
  -- Every account is read here, under the admin's claims: a gedu's own claims
  -- cannot see another gedu's profile.
  v_lucas   uuid := (SELECT id FROM public.profiles WHERE email = 'lucas.moreau@example.com');
  v_mikko   uuid := (SELECT id FROM public.profiles WHERE email = 'mikko.lehtinen@example.com');
  v_aino    uuid := (SELECT id FROM public.profiles WHERE email = 'aino.virtanen@example.com');
  v_date    date;
  v_request uuid;
BEGIN
  v_date := (SELECT c.day
               FROM (SELECT p.local_today + i AS day,
                            ((p.local_today + i) + s.start_time) AT TIME ZONE p.timezone AS starts
                       FROM (SELECT pp.id, pp.timezone, pp.start_date, pp.end_date,
                                    (now() AT TIME ZONE pp.timezone)::date AS local_today
                               FROM public.products pp
                               JOIN public.product_groups g ON g.product_id = pp.id
                              WHERE g.id = v_group) p
                       JOIN public.schedule_slots s ON s.product_id = p.id
                      CROSS JOIN generate_series(0, 28) i
                      WHERE EXTRACT(ISODOW FROM p.local_today + i)::integer - 1 = s.weekday
                        AND (p.start_date IS NULL OR p.local_today + i >= p.start_date)
                        AND (p.end_date   IS NULL OR p.local_today + i <= p.end_date)
                    ) c
              WHERE c.starts > now()
              ORDER BY abs(EXTRACT(EPOCH FROM c.starts - (now() + interval '4 days')))
              LIMIT 1);

  IF v_group IS NULL OR v_date IS NULL THEN
    RAISE NOTICE 'rich-seed: no coming Youth Centre Game Club session to leave open';
    RETURN;
  END IF;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_lucas::text, 'role', 'authenticated')::text, true);
  v_request := (public.request_session_substitution(
                  v_group, v_date, 'other'::public.substitution_reason,
                  'Visiting family in Lyon that week.') ->> 'id')::uuid;

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_mikko::text, 'role', 'authenticated')::text, true);
  PERFORM public.offer_session_substitution(v_request);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_aino::text, 'role', 'authenticated')::text, true);
  PERFORM public.decline_session_substitution(v_request);
END;
$$;

COMMIT;

-- Last month, a substitution each way round gedu@example.com, so their
-- Invoicing page has a settled one of each on the month before the build: an
-- afternoon they were away from and Mikko ran (an "away" line naming him, and a
-- paid line on Mikko's page), and one they ran for Sofia on the municipality
-- club (a paid line naming her, on the municipality subtotal).
--
-- Both are past, and a gedu cannot file for a past session, so the admin records
-- them the way an off-platform substitution is recorded: through the seating RPC
-- with no request in place, which files one on the absent gedu's behalf, already
-- substituted, with the reason a filing needs. Each date is the group's latest
-- session in the previous calendar month, which section 9 has already written
-- up as the group's own educator. The sub then writes the report and takes the
-- register over again, so the record reads as theirs — but only while their
-- access to the group is still open, fifteen days from the session, so a stack
-- built late in a month keeps the absent educator's record of it. The session
-- pays the sub either way: what pays is that a record exists, not who wrote it.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_admin_claims text := json_build_object(
    'sub', (SELECT id::text FROM public.profiles WHERE email = 'admin@example.com'),
    'role', 'authenticated')::text;
  v_month_start date := (date_trunc('month', current_date) - interval '1 month')::date;
  v_month_end   date := date_trunc('month', current_date)::date - 1;
  r        record;
  v_group  uuid;
  v_date   date;
  v_sub    uuid;
  v_people uuid[];
  v_person uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('Minecraft Java Club',   'Ryhmä A', 'gedu@example.com',           'mikko.lehtinen@example.com',
     'other'::public.substitution_reason, 'Family wedding abroad, booked in the spring.',
     'Mikko here, covering for Gedu. We carried on with the redstone door project and everyone got theirs opening by the end.'),
    ('Autumn Term Game Club', 'Ryhmä 1', 'sofia.nieminen@example.com', 'gedu@example.com',
     'sick'::public.substitution_reason, 'Lost her voice, back the following week.',
     'Covering for Sofia today. The group finished their shared build for the end of term and showed it to each other.')
  ) AS t(product_name, group_name, absent_email, sub_email, reason, reason_note, report)
  LOOP
    v_group := (SELECT g.id FROM public.product_groups g
                  JOIN public.product_translations t
                    ON t.product_id = g.product_id AND t.locale = 'en'
                 WHERE t.name = r.product_name
                   AND g.name = r.group_name);
    v_date := (SELECT dd::date
                 FROM public.product_groups g
                 JOIN public.products p ON p.id = g.product_id
                 JOIN public.schedule_slots s ON s.product_id = p.id
                CROSS JOIN LATERAL generate_series(
                        GREATEST(p.start_date, v_month_start),
                        LEAST(v_month_end, current_date - 1,
                              COALESCE(p.end_date, v_month_end)),
                        interval '1 day') dd
                WHERE g.id = v_group
                  AND EXTRACT(ISODOW FROM dd)::integer - 1 = s.weekday
                ORDER BY dd DESC
                LIMIT 1);

    IF v_group IS NULL OR v_date IS NULL THEN
      RAISE NOTICE 'rich-seed: no % session last month to substitute on', r.product_name;
      CONTINUE;
    END IF;

    v_sub := (SELECT id FROM public.profiles WHERE email = r.sub_email);
    PERFORM public.set_session_substitution(
      v_group, v_date,
      (SELECT id FROM public.profiles WHERE email = r.absent_email),
      v_sub, r.reason, r.reason_note);

    -- The session's register, which is who record_attendance lets be marked:
    -- the group's members placed before the session ended.
    v_people := ARRAY(
      SELECT s.participant_id
        FROM public.seat_placements pl
        JOIN public.seats s ON s.id = pl.seat_id
        JOIN public.products p ON p.id = pl.product_id
        JOIN public.schedule_slots ss
          ON ss.product_id = p.id
         AND ss.weekday = EXTRACT(ISODOW FROM v_date)::integer - 1
       WHERE pl.group_id = v_group AND pl.ended_at IS NULL AND s.ended_at IS NULL
         AND pl.started_at < ((v_date + ss.start_time)::timestamp AT TIME ZONE p.timezone)
                             + make_interval(mins => ss.duration_minutes));

    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_sub::text, 'role', 'authenticated')::text, true);

    IF public.gedu_substitutes_group(v_group) THEN
      PERFORM public.set_group_session_notes(v_group, v_date, r.report, NULL);
      FOREACH v_person IN ARRAY COALESCE(v_people, ARRAY[]::uuid[]) LOOP
        PERFORM public.record_attendance(v_group, v_date, v_person, 'present');
      END LOOP;
    ELSE
      RAISE NOTICE 'rich-seed: % % on % is past %''s access, so its record stays as the group''s educator wrote it',
        r.product_name, r.group_name, v_date, r.sub_email;
    END IF;

    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 12. Cancelled sessions
-- =============================================================================
-- Sessions an admin called off, through the admin's own RPC. Three are each on a
-- group one of parent@example.com's children sits in, so the family's My SOG,
-- the gedu's and the admin's all have one to show:
--
--   * a PAST session of the Schools Game Club that had already been written up
--     — the record is kept, frozen and hidden, and the date is never billed;
--   * an upcoming Minecraft Java Club session that is NOT the next one, so it
--     shows in its dated place on the feeds without touching the card's next
--     session (or the substitution section 11 seated on the next one);
--   * the NEXT session of the Creator Studio Club, the online club Otso and Nea
--     attend, so their cards name the session after it and say which is off.
--
-- And a fourth kind, for the municipality invoicing page: every session of the
-- Esports Pilot Club, the one-month pilot Tampere's education services bought,
-- so that customer's month has nothing to bill and its file is refused.
--
-- Every date is derived from the schedule rather than written out. `cancel_session`
-- itself refuses a date the schedule does not project and that holds no record.
-- group_sessions has no grant for `authenticated`, so the past date is derived
-- exactly as section 9 derived the dates it wrote up — the second most recent of
-- them — rather than looked up.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r       record;
  v_group uuid;
  v_date  date;
BEGIN
  -- The past one: the second most recent date up to yesterday, which section 9
  -- has already written up.
  v_group := (SELECT pl.group_id
                FROM public.seat_placements pl
                JOIN public.seats s ON s.id = pl.seat_id
                JOIN public.profiles pr ON pr.id = s.participant_id
                JOIN public.product_translations t
                  ON t.product_id = s.product_id AND t.locale = 'en'
               WHERE t.name = 'Schools Game Club'
                 AND pr.email = 'milo@gamer.example.com'
                 AND pl.ended_at IS NULL);
  v_date := (SELECT dd::date
               FROM public.product_groups g
               JOIN public.products p ON p.id = g.product_id
               JOIN public.schedule_slots s ON s.product_id = p.id
              CROSS JOIN LATERAL generate_series(
                      p.start_date,
                      LEAST(current_date - 1, COALESCE(p.end_date, current_date - 1)),
                      interval '1 day') dd
              WHERE g.id = v_group
                AND EXTRACT(ISODOW FROM dd)::integer - 1 = s.weekday
              ORDER BY dd DESC
             OFFSET 1 LIMIT 1);
  IF v_group IS NULL OR v_date IS NULL THEN
    RAISE NOTICE 'rich-seed: no written-up Schools Game Club session to cancel';
  ELSE
    PERFORM public.cancel_session(v_group, v_date,
      'The school closed for an exam day. Logged by mistake; the city was told in advance.');
  END IF;

  -- The upcoming ones: the nth session still to finish, counted from
  -- product-local today on the product's own slots and term.
  FOR r IN SELECT * FROM (VALUES
    ('Minecraft Java Club', 'milo@gamer.example.com', 2,
     'The Java server is down for an upgrade that week.'),
    ('Creator Studio Club', 'otso@gamer.example.com', 1,
     'The educator is at a training day; the group meets again the week after.')
  ) AS t(product_name, gamer_email, nth, reason)
  LOOP
    v_group := (SELECT pl.group_id
                  FROM public.seat_placements pl
                  JOIN public.seats s ON s.id = pl.seat_id
                  JOIN public.profiles pr ON pr.id = s.participant_id
                  JOIN public.product_translations t
                    ON t.product_id = s.product_id AND t.locale = 'en'
                 WHERE t.name = r.product_name
                   AND pr.email = r.gamer_email
                   AND pl.ended_at IS NULL);
    v_date := (SELECT upcoming.day
                 FROM (SELECT DISTINCT p.local_today + i AS day
                         FROM (SELECT pp.id, pp.timezone, pp.start_date, pp.end_date,
                                      (now() AT TIME ZONE pp.timezone)::date AS local_today
                                 FROM public.products pp
                                 JOIN public.product_groups g ON g.product_id = pp.id
                                WHERE g.id = v_group) p
                         JOIN public.schedule_slots s ON s.product_id = p.id
                        CROSS JOIN generate_series(0, 70) i
                        WHERE EXTRACT(ISODOW FROM p.local_today + i)::integer - 1 = s.weekday
                          AND (p.start_date IS NULL OR p.local_today + i >= p.start_date)
                          AND (p.end_date   IS NULL OR p.local_today + i <= p.end_date)
                          AND ((p.local_today + i) + s.start_time
                                 + make_interval(mins => s.duration_minutes))
                                AT TIME ZONE p.timezone > now()
                      ) upcoming
                ORDER BY upcoming.day
               OFFSET r.nth - 1 LIMIT 1);
    IF v_group IS NULL OR v_date IS NULL THEN
      RAISE NOTICE 'rich-seed: no upcoming % session to cancel', r.product_name;
    ELSE
      PERFORM public.cancel_session(v_group, v_date, r.reason);
    END IF;
  END LOOP;

  -- The pilot: every date its one group was due, all of them past.
  FOR r IN
    SELECT g.id AS group_id, dd::date AS day
      FROM public.product_groups g
      JOIN public.products p ON p.id = g.product_id
      JOIN public.product_translations t
        ON t.product_id = p.id AND t.locale = 'en'
      JOIN public.schedule_slots s ON s.product_id = p.id
     CROSS JOIN LATERAL generate_series(p.start_date, p.end_date, interval '1 day') dd
     WHERE t.name = 'Esports Pilot Club'
       AND EXTRACT(ISODOW FROM dd)::integer - 1 = s.weekday
     ORDER BY dd
  LOOP
    PERFORM public.cancel_session(r.group_id, r.day,
      'The school''s computer room was not ready; the pilot moves to next term.');
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 13. Team profiles
-- =============================================================================
-- Every admin and Gedu this file made has a profile, and all but one are
-- public, so the public team page shows four leaders and fifteen Gedus. The
-- one that is not is the second admin's, ready and waiting for an admin to
-- make it public, in English and Finnish.
-- Aino's is public, in English only and with no pick, and exists for its
-- headline: "TheRedstoneArchitect" is twenty characters, the longest nickname
-- each surface is sized for, so a local stack shows a long name wrapping with
-- the nickname whole on its own line. With no pick, her card also shows the
-- neutral frame.
-- The rest vary what a reader's locale falls back over: several are written
-- in English alone, most in English and Finnish, three in Finnish alone, one
-- in English and Swedish and one in English and French; a few have no pick
-- and a few no fun fact.
-- Each is saved by its own person through save_team_profile, marked ready,
-- and the owner's admin then makes every one but the second admin's public
-- through set_team_profile_approval, as any profile goes public.
-- save_team_profile will not
-- take a checkbox that is on without a photo, nor a photo path the bucket
-- holds no object for — so each photo's object row is put in place here,
-- empty, and `scripts/local-db/rich-images.sh` replaces it with the real
-- upload straight after this file, from the drawn silhouettes in
-- `supabase/seed-images/team/`. Applying this file by hand leaves every photo
-- without its bytes.

BEGIN;
INSERT INTO storage.objects (bucket_id, name)
SELECT 'team-photos', p.id::text || '/seed.jpg'
  FROM public.profiles p
 WHERE p.role IN ('admin', 'gedu');

SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_admin  uuid := (SELECT id FROM public.profiles WHERE email = 'admin@example.com');
  v_admin2 uuid := (SELECT id FROM public.profiles WHERE email = 'admin2@example.com');
  v_gedu   uuid := (SELECT id FROM public.profiles WHERE email = 'gedu@example.com');
  v_aino   uuid := (SELECT id FROM public.profiles WHERE email = 'aino.virtanen@example.com');
  v_id     uuid;
  r        record;
BEGIN
  PERFORM public.save_team_profile(
    p_user_id      => v_admin,
    p_translations => jsonb_build_array(jsonb_build_object(
      'locale', 'en',
      'short_description', 'I keep the catalogue, the calendar and the Gedus pointed the same way.',
      'long_description', E'I look after our clubs, camps and events from the first idea to the last session.\n\nMost of my week goes on:\n\n- **Planning** the calendar with schools and municipalities\n- **Training** new Gedus before their first session\n- **Answering** families when something needs sorting out',
      'fun_fact', 'I still have the first Minecraft world I ever built, and it still has no roof.')),
    p_nickname     => 'Blockkeeper',
    p_title        => 'Chief Engineer',
    p_pick         => 11::smallint,
    p_photo_path   => v_admin::text || '/seed.jpg',
    p_opted_in     => true);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin2::text, 'role', 'authenticated')::text, true);

  PERFORM public.save_team_profile(
    p_user_id      => v_admin2,
    p_translations => jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'I plan the club calendar and keep our two campuses running smoothly.',
        'long_description', E'I coordinate club schedules, venues and the Gedus who run them.\n\nMost days I am:\n\n- **Booking** rooms and adjusting the calendar\n- *Checking in* with Gedus before a new term starts\n- Keeping the roster tidy so nothing double-books',
        'fun_fact', 'My desk plant has outlived three office moves.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Suunnittelen kerhojen aikataulut ja pidän kaksi toimipistettämme sujuvina.',
        'long_description', E'Koordinoin kerhojen aikatauluja, tiloja ja niitä ohjaavia Geduja.\n\nUseimpina päivinä minä:\n\n- **Varaan** tiloja ja päivitän kalenteria\n- *Käyn läpi* asioita Gedujen kanssa ennen uuden kauden alkua\n- Pidän listat siistinä, ettei mikään mene päällekkäin')),
    p_nickname     => 'Slotmaster',
    p_title        => 'Head of Clubs',
    p_pick         => 3::smallint,
    p_photo_path   => v_admin2::text || '/seed.jpg',
    p_opted_in     => true);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_gedu::text, 'role', 'authenticated')::text, true);

  PERFORM public.save_team_profile(
    p_user_id      => v_gedu,
    p_translations => jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Redstone nerd, speedrun cheerleader and the Gedu with one more build challenge up his sleeve.',
        'long_description', E'I run Minecraft and Roblox sessions, mostly in Helsinki and Espoo.\n\n**In my sessions:**\n\n- Build challenges where every team finishes something they are proud of\n- Redstone doors, traps and the occasional very loud machine\n- Team games where the quiet players get the ball too',
        'fun_fact', 'I once built a working calculator out of redstone. It could add up to seven.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Punakivinörtti, speedrun-kannustaja ja Gedu, jolla on aina yksi rakennushaaste varalla.',
        'long_description', E'Vedän Minecraft- ja Roblox-sessioita, enimmäkseen Helsingissä ja Espoossa.\n\n**Sessioissani:**\n\n- Rakennushaasteita, joissa jokainen tiimi saa valmiiksi jotain, mistä on ylpeä\n- Punakiviovia, ansoja ja silloin tällöin hyvin äänekäs kone\n- Joukkuepelejä, joissa myös hiljaisemmat pelaajat pääsevät mukaan',
        'fun_fact', 'Rakensin kerran punakivestä toimivan laskimen. Se osasi laskea seitsemään asti.')),
    p_nickname     => 'Creeperhug',
    p_pick         => 6::smallint,
    p_photo_path   => v_gedu::text || '/seed.jpg',
    p_opted_in     => true);

  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_aino::text, 'role', 'authenticated')::text, true);

  PERFORM public.save_team_profile(
    p_user_id      => v_aino,
    p_translations => jsonb_build_array(jsonb_build_object(
      'locale', 'en',
      'short_description', 'I design the builds our club teams spend a whole term finishing.',
      'long_description', E'I run Minecraft build clubs in Helsinki and Espoo.\n\n**What we make together:**\n\n- Towns planned street by street before the first block goes down\n- Redstone that opens, lights up or plays a tune\n- Showcases where every builder walks the others through their part',
      'fun_fact', NULL)),
    p_nickname     => 'TheRedstoneArchitect',
    p_photo_path   => v_aino::text || '/seed.jpg',
    p_opted_in     => true);

  -- Everyone else, each saving their own: three admins with a title and
  -- twelve Gedus without one. A translation is {locale, short_description,
  -- long_description, fun_fact}, exactly as save_team_profile takes it.
  FOR r IN SELECT * FROM (VALUES
    ('juha.makela@example.com', 'Kippari', 'CEO', 1::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'I started School of Gaming because every child who loves games deserves a club where that love counts for something.',
        'long_description', E'I grew up on a farm outside Seinäjoki with a slow internet connection and a very fast Nintendo 64. Games taught me English, teamwork and how to lose gracefully, mostly to my little sister.\n\nThese days I spend my time with the people who make our clubs happen: schools, municipalities, partners and, best of all, our Gedus. I still drop in on a session whenever I can, usually to be beaten at Mario Kart by a nine-year-old.\n\n**What I care about most:**\n\n- Clubs that feel like a team, not a classroom\n- Parents knowing what their child actually does in a session\n- Growing carefully, so every new town gets clubs as good as the first ones',
        'fun_fact', 'I have finished Ocarina of Time eleven times and I still get lost in the Water Temple.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Perustin School of Gamingin, koska jokainen pelejä rakastava lapsi ansaitsee kerhon, jossa se innostus otetaan tosissaan.',
        'long_description', E'Kasvoin maatilalla Seinäjoen lähellä hitaan nettiyhteyden ja hyvin nopean Nintendo 64:n parissa. Pelit opettivat minulle englantia, tiimityötä ja häviämisen taitoa, enimmäkseen pikkusiskoani vastaan.\n\nNykyään vietän aikani niiden ihmisten kanssa, jotka tekevät kerhoistamme totta: koulujen, kuntien, kumppaneiden ja ennen kaikkea Gedujemme. Piipahdan sessioissa aina kun ehdin, yleensä hävitäkseni Mario Kartissa yhdeksänvuotiaalle.\n\n**Mikä minulle on tärkeintä:**\n\n- Kerhot, jotka tuntuvat joukkueelta eivätkä luokkahuoneelta\n- Vanhemmat, jotka tietävät, mitä lapsi sessiossa oikeasti tekee\n- Harkittu kasvu, jotta jokainen uusi paikkakunta saa yhtä hyvät kerhot kuin ensimmäiset',
        'fun_fact', 'Olen pelannut Ocarina of Timen läpi yksitoista kertaa, ja eksyn silti Water Templeen.'))),
    ('helena.strand@example.com', 'Fyren', 'Head of Education', 9::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'I make sure what happens in a session is worth a child''s afternoon.',
        'long_description', E'Before School of Gaming I taught maths and crafts at a Swedish-speaking school in Vaasa for twelve years. The day a pupil explained fractions to me with Minecraft slabs, I knew where I wanted to work next.\n\nI write the session plans our Gedus run, and I keep improving them with everything Gedus and families tell us.\n\n- Every session has one thing to learn and plenty to play\n- Plans work just as well in Finnish, Swedish and English\n- Quieter gamers get a role that suits them, not whatever is left over',
        'fun_fact', 'I am knitting a scarf in the colours of every club I have visited. It is four metres long so far.'),
      jsonb_build_object(
        'locale', 'sv',
        'short_description', 'Jag ser till att det som händer under en session är värt ett barns eftermiddag.',
        'long_description', E'Innan School of Gaming undervisade jag i matematik och slöjd vid en svenskspråkig skola i Vasa i tolv år. Den dagen en elev förklarade bråk för mig med Minecraft-plattor visste jag var jag ville jobba härnäst.\n\nJag skriver sessionsplanerna som våra Geduer använder, och jag förbättrar dem hela tiden utifrån det som Geduer och familjer berättar för oss.\n\n- Varje session har en sak att lära sig och massor att spela\n- Planerna fungerar lika bra på finska, svenska och engelska\n- Tystare gamers får en roll som passar dem, inte det som blir över',
        'fun_fact', 'Jag stickar en halsduk i färgerna från varje klubb jag har besökt. Hittills är den fyra meter lång.'))),
    ('daniel.okafor@example.com', 'Loremaster', 'Community Lead', NULL::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'I look after our Discord, our events and the people who make both worth turning up to.',
        'long_description', E'I moved to Helsinki from Manchester for a job in mobile games and stayed for the saunas. Community has always been my thing: I ran a Pokémon league at my local library when I was fourteen and never really stopped organising.\n\nAt School of Gaming I run our online community and the events families come to in person, from LAN days to parents'' evenings.\n\n**Come and say hello at:**\n\n- Our seasonal tournaments, where I am usually on commentary\n- Parents'' evenings, where I promise to explain what a battle pass is\n- The Discord, where I read every suggestion, even the ones asking for a pizza channel',
        'fun_fact', 'My Pokémon card binder is older than most of our gamers, and I still know where every card is.'))),
    ('mikko.lehtinen@example.com', 'Revontuli', NULL, 2::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Rakennan mieluiten isoja juttuja yhdessä: linnoja, kaupunkeja ja joskus kokonaisen saariston.',
        'long_description', E'Olen vetänyt Minecraft-kerhoja Helsingissä kolme vuotta. Parasta on hetki, kun ryhmä huomaa, että yhteinen rakennelma on paljon hienompi kuin kenenkään oma.\n\n**Sessioissani:**\n\n- Suunnitellaan ensin paperilla ja rakennetaan sitten\n- Jokainen saa oman vastuualueen, vaikka se olisi vain kaivon katto\n- Lopuksi kierretään katsomassa, mitä muut saivat aikaan',
        'fun_fact', 'Olen pelannut samaa Minecraft-maailmaa vuodesta 2013. Sen keskellä seisoo yhä ensimmäinen multamajani.'))),
    ('sofia.nieminen@example.com', 'Paintbucket', NULL, 13::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Pixel artist, Roblox builder and the Gedu who will always ask what colour your castle should be.',
        'long_description', E'I studied graphic design in Tampere and found my way to School of Gaming through a summer camp. Now I run creative sessions where the art matters as much as the gameplay.\n\n- Pixel art and textures for our own resource packs\n- Roblox Studio builds with a proper colour palette\n- Showcases where everyone explains one choice they made',
        'fun_fact', 'I have a sticker on my laptop for every game jam I have entered. There are nineteen.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Pikselitaiteilija, Roblox-rakentaja ja se Gedu, joka kysyy aina, minkä värinen linnasi pitäisi olla.',
        'long_description', E'Opiskelin graafista suunnittelua Tampereella ja päädyin School of Gamingiin kesäleirin kautta. Nyt vedän luovia sessioita, joissa grafiikka on yhtä tärkeää kuin pelattavuus.\n\n- Pikselitaidetta ja tekstuureja omiin resurssipaketteihimme\n- Roblox Studio -rakennelmia kunnollisella väripaletilla\n- Esittelyjä, joissa jokainen kertoo yhdestä tekemästään valinnasta',
        'fun_fact', 'Läppärissäni on tarra jokaisesta game jamista, johon olen osallistunut. Niitä on yhdeksäntoista.'))),
    ('lucas.moreau@example.com', 'Wallrunner', NULL, 4::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Parkour maps, speedruns and terrible puns, in English or French.',
        'long_description', E'I grew up in Lyon and came to Finland to study game design. I run Minecraft parkour and Roblox obby sessions, which mostly means building jumps that are hard but fair, then watching gamers clear them faster than I can.\n\n**Expect:**\n\n- Courses we design and test together\n- Timed runs where everyone chases their own best time\n- A little French, if you want to learn how to say "one more go"',
        'fun_fact', 'I once finished a parkour map with my eyes closed. It was a very short map.'),
      jsonb_build_object(
        'locale', 'fr',
        'short_description', 'Des cartes de parkour, du speedrun et de très mauvais jeux de mots, en français ou en anglais.',
        'long_description', E'J’ai grandi à Lyon et je suis venu en Finlande pour étudier le game design. J’anime des sessions de parkour sur Minecraft et d’obby sur Roblox : je construis des sauts difficiles mais justes, puis je regarde les joueurs les franchir plus vite que moi.\n\n**Au programme :**\n\n- Des parcours que l’on imagine et teste ensemble\n- Des courses chronométrées où chacun bat son propre record\n- Un peu de français, si tu veux apprendre à dire « on refait un essai »',
        'fun_fact', 'J’ai terminé une carte de parkour les yeux fermés. C’était une toute petite carte.'))),
    ('emma.koskinen@example.com', 'Kettu', NULL, NULL::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'New to the team and already outnumbered by axolotls.',
        'long_description', E'I am studying to be a primary school teacher in Espoo and joined School of Gaming this autumn. I love cosy games: farming, building and looking after animals.\n\nIn my sessions we take it slowly, help each other out and always leave time to show off what we made.',
        'fun_fact', NULL),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Uusi tiimissä ja jo nyt aksolotlien piirittämä.',
        'long_description', E'Opiskelen luokanopettajaksi Espoossa ja aloitin School of Gamingissa tänä syksynä. Rakastan rauhallisia pelejä: maanviljelyä, rakentamista ja eläinten hoitamista.\n\nSessioissani edetään rauhassa, autetaan toisia ja jätetään aina aikaa esitellä, mitä saatiin aikaan.',
        'fun_fact', NULL))),
    ('oliver.grant@example.com', 'OllieOops', NULL, 8::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Helping out in the Minecraft Java club this term and learning something new from the gamers every week.',
        'long_description', E'I moved to Finland from Bristol last year and joined School of Gaming as a trainee. Right now I help out in the Minecraft Java club, where the gamers are very patient with my redstone.\n\nAt home I play a lot of Mario Kart and Stardew Valley, and I am slowly building a pixel art version of my street.',
        'fun_fact', 'I can name every Mario Kart track since the SNES, in order.'))),
    ('joonas.heinonen@example.com', 'Joonatron', NULL, 5::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Fortnite-rakentaja ja joukkuepelien ystävä. Minun sessioissani kukaan ei jää penkille.',
        'long_description', E'Olen pelannut Fortnitea sen ensimmäisestä kaudesta asti, ja nykyään rakennan Creative-tilassa omia kenttiä kerholaisille.\n\n**Mitä teemme:**\n\n- Joukkuepelejä, joissa voitetaan yhdessä ja hävitään yhdessä\n- Omia kenttiä, joita testataan ja parannetaan viikko viikolta\n- Reilua peliä: hyvä pelikaveri on tärkeämpi kuin voitto',
        'fun_fact', 'Olen pelannut salibandyä maalivahtina viisitoista vuotta, mikä selittää refleksini.'))),
    ('veera.laaksonen@example.com', 'Myrskylyhty', NULL, 15::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Vedän Minecraft Education -sessioita, joissa matikka ja historia piiloutuvat rakennushaasteisiin.',
        'long_description', E'Olen koulutukseltani historian opettaja, ja Minecraft Education on minulle paras tapa herättää menneisyys henkiin. Olemme rakentaneet keskiaikaisen linnan, viikinkikylän ja kerran koko Turun tuomiokirkon.\n\nSessioissani jokainen löytää oman tapansa osallistua: joku rakentaa, joku suunnittelee ja joku keksii tarinan, joka sitoo kaiken yhteen.',
        'fun_fact', NULL))),
    ('tuomas.rautio@example.com', 'Boostpad', NULL, 7::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Rocket League, racing games and anything with a scoreboard. I coach teamwork, not just aim.',
        'long_description', E'I have played Rocket League since 2016 and coached school esports teams in Vantaa for the last three seasons.\n\n**What we practise:**\n\n- Calling out plays so the whole team knows the plan\n- Rotating, so nobody is stuck in goal all match\n- Losing a game, shaking hands and queueing again',
        'fun_fact', 'I have spent more hours in Rocket League training packs than in actual matches.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Rocket League, ajopelit ja kaikki, missä on tulostaulu. Valmennan tiimityötä, en pelkkää tähtäämistä.',
        'long_description', E'Olen pelannut Rocket Leaguea vuodesta 2016 ja valmentanut koulujen e-urheilujoukkueita Vantaalla kolmen kauden ajan.\n\n**Mitä harjoittelemme:**\n\n- Pelikutsuja, jotta koko joukkue tietää suunnitelman\n- Kiertoa, ettei kukaan jumitu maaliin koko otteluksi\n- Häviämistä, kättelyä ja uutta yritystä',
        'fun_fact', 'Olen viettänyt Rocket Leaguen harjoituspakettien parissa enemmän tunteja kuin oikeissa otteluissa.'))),
    ('priya.nair@example.com', 'Nebula', NULL, 12::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Coder, game designer and proud space nerd. I help gamers turn the idea they keep doodling in class into a real game they can actually play.',
        'long_description', E'I came to Helsinki from Bangalore to study computer science, and I have been making small games ever since: puzzle games, a very buggy space shooter and one about a cat who runs a bakery.\n\nAt School of Gaming I run our Game Studio and AI sessions. We start with an idea on paper, turn it into rules and then into code, in Roblox Studio, Minecraft Education''s Code Builder or Scratch, depending on who is in the room.\n\n**What gamers leave with:**\n\n- A game they designed themselves, however small\n- The confidence to read an error message instead of panicking\n- A feel for how the games they love are actually made\n\nI also love talking to parents about where an interest in games can lead, so do come and say hello after a session.',
        'fun_fact', 'I have named every houseplant I own after a moon of Jupiter. There are nine so far.'))),
    ('niklas.holmberg@example.com', 'Holmy', NULL, 10::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Map maker, Minecraft Bedrock fan and the person to ask about command blocks.',
        'long_description', E'I make adventure maps in Minecraft Bedrock: hidden levers, secret rooms and a story you only understand at the end. In my sessions gamers build their own, then swap and play each other''s.\n\nI speak Finnish, Swedish and English, so ask me for help in whichever feels easiest.',
        'fun_fact', 'The final boss of my first adventure map was a very angry chicken.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Karttojen tekijä, Minecraft Bedrock -fani ja se, jolta kannattaa kysyä komentokuutioista.',
        'long_description', E'Teen Minecraft Bedrockiin seikkailukarttoja: piilotettuja vipuja, salahuoneita ja tarinan, jonka ymmärtää vasta lopussa. Sessioissani pelaajat rakentavat omansa ja pelaavat sitten toistensa karttoja.\n\nPuhun suomea, ruotsia ja englantia, joten voit pyytää apua sillä kielellä, joka tuntuu helpoimmalta.',
        'fun_fact', 'Ensimmäisen seikkailukarttani loppuvastus oli hyvin vihainen kana.'))),
    ('lotta.saarinen@example.com', 'Lumipallo', NULL, NULL::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Roblox obbies, Minecraft mini-games and a lot of cheering.',
        'long_description', E'I run Roblox and Minecraft sessions in Espoo, mostly for our younger gamers. We play together first, then build our own version and see whose turned out the trickiest.\n\nMy favourite moment is when a gamer who was too shy to talk in the first week is showing everyone their build by the last one.',
        'fun_fact', 'I have a cat called Creeper. She is exactly as sneaky as the name suggests.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Roblox-obbyja, Minecraft-minipelejä ja paljon kannustusta.',
        'long_description', E'Vedän Roblox- ja Minecraft-sessioita Espoossa, enimmäkseen nuorimmille pelaajillemme. Pelaamme ensin yhdessä, sitten rakennamme oman version ja katsomme, kenen radasta tuli kaikkein kinkkisin.\n\nLempihetkeni on se, kun ensimmäisellä viikolla liian ujo pelaaja esittelee viimeisellä kerralla rakennelmaansa kaikille.',
        'fun_fact', 'Minulla on Creeper-niminen kissa. Se on juuri niin salakavala kuin nimestä voi päätellä.'))),
    ('ben.carter@example.com', 'Benchmark', NULL, 14::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Fortnite, esports and good sportsmanship.',
        'long_description', E'I grew up in Leeds playing every football game going, and now I run esports sessions in Helsinki.\n\n- Squad tactics in Fortnite\n- Warm-ups that are actually fun\n- Saying "good game" and meaning it',
        'fun_fact', 'There is a framed screenshot of my first Victory Royale on my living room wall.'))),
    ('ronja.kallio@example.com', 'Ukkonen', NULL, 16::smallint, jsonb_build_array(
      jsonb_build_object(
        'locale', 'en',
        'short_description', 'Pixel art, music and indie games. I will help you make a game that sounds as good as it looks.',
        'long_description', E'I make chiptune music and pixel art, and I have released two tiny games of my own. In Game Studio sessions I help gamers give their games a look and a sound that are all theirs.\n\n**We try out:**\n\n- Drawing sprites one pixel at a time\n- Recording sound effects with our own voices\n- Building a short level that tells a story without words',
        'fun_fact', 'My band only plays songs from game soundtracks. Our best crowd ever was a school disco.'),
      jsonb_build_object(
        'locale', 'fi',
        'short_description', 'Pikselitaidetta, musiikkia ja indiepelejä. Autan tekemään pelin, joka kuulostaa yhtä hyvältä kuin näyttää.',
        'long_description', E'Teen chiptune-musiikkia ja pikselitaidetta, ja olen julkaissut kaksi omaa pientä peliä. Game Studio -sessioissa autan pelaajia antamaan peleilleen ihan oman näköisensä ilmeen ja äänen.\n\n**Kokeilemme:**\n\n- Hahmojen piirtämistä pikseli kerrallaan\n- Ääniefektien äänittämistä omalla äänellä\n- Lyhyttä tasoa, joka kertoo tarinan ilman sanoja',
        'fun_fact', 'Bändini soittaa pelkkiä pelien tunnusmusiikkeja. Paras yleisömme oli koulun disko.')))
  ) AS t(email, nickname, title, pick, translations)
  LOOP
    -- The id is read under the owner admin's claims: the previous person's
    -- would not let it see anyone else's profile row.
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);
    v_id := (SELECT id FROM public.profiles WHERE email = r.email);
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', v_id::text, 'role', 'authenticated')::text, true);
    PERFORM public.save_team_profile(
      p_user_id      => v_id,
      p_translations => r.translations,
      p_nickname     => r.nickname,
      p_title        => r.title,
      p_pick         => r.pick,
      p_photo_path   => v_id::text || '/seed.jpg',
      p_opted_in     => true);
  END LOOP;

  -- The owner's admin makes every profile public but three, which stay
  -- waiting: the second admin's, so the user page shows Make public live, and
  -- two Gedus', so the dashboard's Gedus card lists a profile to review on an
  -- uncertified Gedu (the trainee) and on a certified one.
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', v_admin::text, 'role', 'authenticated')::text, true);

  FOR v_id IN SELECT tp.user_id FROM public.team_profiles tp
                JOIN public.profiles p ON p.id = tp.user_id
               WHERE tp.user_id <> v_admin2
                 AND p.email NOT IN ('oliver.grant@example.com',
                                     'ronja.kallio@example.com')
  LOOP
    PERFORM public.set_team_profile_approval(v_id, true);
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 14. The Library
-- =============================================================================
-- Six articles, one per state the admin list and editor can show, and the
-- language versions a reader's fallback has to choose between:
--
--   Talking with your child about who they meet online   live, unchanged since;
--                                                        English and Finnish
--   Playing together: how to join your child's game     live, with unpublished changes
--   Minecraft, Roblox and Fortnite: what's the difference?   live, no cover;
--                                                        English and Finnish
--   What children learn when they build together        draft, ready to publish;
--                                                        Finnish begun, not complete
--   Getting ready for your child's first club session   draft, missing summary,
--                                                        category and cover
--   Pelikerho koulupäivän jälkeen                       live, Finnish only
--
-- Written through the admin RPCs, so each published copy is exactly what
-- publish_library_article makes of its working copy. The covers are not here,
-- for the reason the products' pictures are not: `rich-images.sh` uploads
-- them and links each to both copies of the articles in its category.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_id uuid;
BEGIN
  -- 1. Live, and the working copy is what readers see.
  v_id := public.create_library_article(
    p_category => 'online_safety',
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale',  'en',
      'title',   'Talking with your child about who they meet online',
      'summary', 'Most of what children meet in online games is ordinary play. A few calm conversations help them spot the part that isn''t, and tell you about it.',
      'body',    $md$
Minecraft, Roblox, Fortnite and most of the games children love are social places. Your child may play alongside friends from school, and alongside people they have never met. That is not something to fear, but it is something to talk about: early, calmly and more than once.

## Start with curiosity, not rules

Ask your child to show you what they play and who they play with. **Watching a session together** tells you more than any settings menu, and it tells your child that games are something they can talk to you about.

## Three things every child should know

- **A stranger online is still a stranger**, however friendly they seem and however long they have shared a server.
- **Personal details stay private**: full name, school, address, phone number and photos.
- **They can always tell you** when something feels wrong, and telling you will not cost them their games.

That last point matters most. Children often keep quiet about a bad experience because they expect the console to be taken away. Say out loud that telling you will never be what gets them into trouble.

## Use the tools the platforms give you

### Parental controls

Consoles, and most games, have settings for chat, friend requests and spending. Set them up together with your child, so they understand what each one does and why it is there.

### Age ratings

A PEGI label tells you the age a game's content suits, and its descriptors say whether the game has in-game purchases. The [PEGI website](https://pegi.info/) explains every label.

## If something does go wrong

Stay calm, take a screenshot, and use the game's own report and block tools. The [UK Safer Internet Centre](https://saferinternet.org.uk/) has practical guides for parents on reporting and on what to do next. How we handle behaviour in our own clubs is set out in our [anti-bullying and discipline policy](/anti-bullying-and-discipline).
$md$), jsonb_build_object(
      'locale',  'fi',
      'title',   'Puhu lapsesi kanssa siitä, keitä hän tapaa verkossa',
      'summary', 'Suurin osa siitä, mitä lapset kohtaavat verkkopeleissä, on tavallista leikkiä. Muutama rauhallinen keskustelu auttaa heitä tunnistamaan sen, mikä ei ole, ja kertomaan siitä sinulle.',
      'body',    $md$
Minecraft, Roblox, Fortnite ja useimmat muut lasten suosikkipelit ovat sosiaalisia paikkoja. Lapsesi voi pelata koulukavereidensa kanssa ja myös sellaisten ihmisten kanssa, joita hän ei ole koskaan tavannut. Sitä ei tarvitse pelätä, mutta siitä kannattaa puhua: ajoissa, rauhallisesti ja useammin kuin kerran.

## Aloita uteliaisuudesta, älä säännöistä

Pyydä lastasi näyttämään, mitä hän pelaa ja kenen kanssa. **Yhdessä katsottu pelikerta** kertoo enemmän kuin mikään asetusvalikko, ja samalla lapsesi huomaa, että peleistä voi puhua kanssasi.

## Kolme asiaa, jotka jokaisen lapsen kannattaa tietää

- **Vieras verkossa on yhä vieras**, vaikka hän vaikuttaisi ystävälliseltä ja olisi pelannut samalla palvelimella pitkään.
- **Henkilötiedot pidetään omana tietona**: koko nimi, koulu, osoite, puhelinnumero ja kuvat.
- **Sinulle saa aina kertoa**, jos jokin tuntuu pahalta, eikä kertominen vie pelejä pois.

Viimeinen kohta on tärkein. Lapset jättävät usein ikävän kokemuksen kertomatta, koska pelkäävät menettävänsä konsolin. Sano ääneen, ettei kertominen koskaan ole se, mistä hän joutuu vaikeuksiin.

## Käytä pelialustojen omia työkaluja

Konsoleissa ja useimmissa peleissä on asetukset chatille, kaveripyynnöille ja ostoksille. Ottakaa ne käyttöön yhdessä, niin lapsesi ymmärtää, mitä kukin asetus tekee ja miksi.

## Jos jotain sattuu

Pysy rauhallisena, ota kuvakaappaus ja käytä pelin omia ilmoitus- ja estotoimintoja. Se, miten käytökseen puututaan omissa kerhoissamme, kerrotaan [kiusaamisen ja kurinpidon periaatteissamme](/anti-bullying-and-discipline).
$md$)));
  PERFORM public.publish_library_article(v_id);

  -- 2. Live, then retitled and extended without publishing again.
  v_id := public.create_library_article(
    p_category => 'screen_time',
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale',  'en',
      'title',   'Playing together: a parent''s guide to joining in',
      'summary', 'You don''t need to be good at your child''s favourite game to share it. Here is how an hour on a screen becomes an hour spent together.',
      'body',    $md$
Much of the advice about screens is about how long. This guide is about something else: what happens during that time, and who shares it.

## Ask for a tour

Let your child be the expert. Ask them to show you their world in Minecraft, their favourite experience in Roblox or the island they have been building in Fortnite. **Children love teaching adults**, and explaining a game out loud is real practice at explaining anything.

## Play, even badly

You do not need to be good at the game. Being terrible at it is often the best part: your child gets to help you, and you get to see how patient and inventive they can be.

- Pick a game with a co-operative mode, so you are on the same side
- Let your child set the goal for the session
- Agree beforehand how and when you will stop

## Talk about what happened

Afterwards, ask what they enjoyed, what was hard and what they would build next time. Those questions are what turn time on a screen into time together.

If your child would enjoy playing alongside other children with a Game Educator, have a look at our [clubs, camps and events](/shop).
$md$)));
  PERFORM public.publish_library_article(v_id);

  PERFORM public.save_library_article(
    p_id       => v_id,
    p_category => 'screen_time',
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale',  'en',
      'title',   'Playing together: how to join your child''s game',
      'summary', 'You don''t need to be good at your child''s favourite game to share it. Here is how an hour on a screen becomes an hour spent together.',
      'body',    $md$
Much of the advice about screens is about how long. This guide is about something else: what happens during that time, and who shares it.

## Ask for a tour

Let your child be the expert. Ask them to show you their world in Minecraft, their favourite experience in Roblox or the island they have been building in Fortnite. **Children love teaching adults**, and explaining a game out loud is real practice at explaining anything.

## Play, even badly

You do not need to be good at the game. Being terrible at it is often the best part: your child gets to help you, and you get to see how patient and inventive they can be.

- Pick a game with a co-operative mode, so you are on the same side
- Let your child set the goal for the session
- Agree beforehand how and when you will stop

## Make it a habit

### Keep a regular slot

The same evening each week gives everyone something to look forward to, and it is much easier to protect than a slot you have to negotiate every time.

### Take turns choosing

Let each person in the family pick the game in turn. **A parent's choice counts too**, even if it is a board game.

## Talk about what happened

Afterwards, ask what they enjoyed, what was hard and what they would build next time. Those questions are what turn time on a screen into time together.

If your child would enjoy playing alongside other children with a Game Educator, have a look at our [clubs, camps and events](/shop).
$md$)));

  -- 3. Live without a cover, so readers see the placeholder.
  v_id := public.create_library_article(
    p_category => 'games_explained',
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale',  'en',
      'title',   'Minecraft, Roblox and Fortnite: what''s the difference?',
      'summary', 'Three games your child probably talks about, what each one actually is, and what children do in them.',
      'body',    $md$
If your child's conversation is full of creepers, obbies and victory royales, this is a quick guide to the three games behind the words.

## Minecraft

A world made of blocks that players mine, gather and build with. In **Survival** mode they collect resources and keep themselves alive; in **Creative** mode they have unlimited blocks and simply build. There are two main editions, Java and Bedrock, which cannot always play together, and a version for classrooms, [Minecraft Education](https://education.minecraft.net/).

## Roblox

Less one game than a place full of them. Players join **experiences** that other players have made, from obstacle courses (obbies) to role-play towns, and can make their own in Roblox Studio. Its currency, Robux, is bought with real money, so it is worth agreeing on spending early.

## Fortnite

Best known for **Battle Royale**, where players drop onto an island and the last player or team standing wins. It also has creative and building modes where players make their own islands and games.

## What they have in common

- All three are played online with other people
- All three have settings for chat and spending
- All three reward building, planning and teamwork

Before your child starts a new game, check its label on the [PEGI website](https://pegi.info/). It tells you the age the content suits, not how difficult the game is.
$md$), jsonb_build_object(
      'locale',  'fi',
      'title',   'Minecraft, Roblox ja Fortnite: mitä eroa niillä on?',
      'summary', 'Kolme peliä, joista lapsesi luultavasti puhuu: mitä kukin niistä on ja mitä lapset niissä tekevät.',
      'body',    $md$
Jos lapsesi puheet ovat täynnä creepereitä, obbyja ja victory royaleja, tästä oppaasta näet nopeasti, mitkä kolme peliä sanojen takana ovat.

## Minecraft

Kuutioista koostuva maailma, jossa pelaajat louhivat, keräävät ja rakentavat. **Survival**-tilassa kerätään materiaaleja ja pidetään itsensä hengissä, **Creative**-tilassa kuutioita on rajattomasti ja keskitytään rakentamiseen. Peliä on kaksi pääversiota, Java ja Bedrock, jotka eivät aina toimi keskenään, sekä luokkahuoneisiin tehty [Minecraft Education](https://education.minecraft.net/).

## Roblox

Ennemmin paikka täynnä pelejä kuin yksi peli. Pelaajat liittyvät toisten pelaajien tekemiin **kokemuksiin**, esteradoista (obbyt) roolipelikaupunkeihin, ja voivat tehdä omiaan Roblox Studiossa. Sen valuutta Robux ostetaan oikealla rahalla, joten rahankäytöstä kannattaa sopia ajoissa.

## Fortnite

Tunnetuin pelimuodostaan **Battle Royale**, jossa pelaajat hyppäävät saarelle ja viimeinen pelaaja tai joukkue voittaa. Siinä on myös luovia ja rakentavia tiloja, joissa pelaajat tekevät omia saariaan ja pelejään.

## Mitä yhteistä niillä on

- Kaikkia kolmea pelataan verkossa muiden kanssa
- Kaikissa kolmessa on asetukset chatille ja rahankäytölle
- Kaikki kolme palkitsevat rakentamisesta, suunnittelusta ja yhteistyöstä

Ennen kuin lapsesi aloittaa uuden pelin, tarkista sen merkintä [PEGIn verkkosivuilta](https://pegi.info/). Merkintä kertoo, minkä ikäisille sisältö sopii, ei sitä, kuinka vaikea peli on.
$md$)));
  PERFORM public.publish_library_article(v_id);

  -- 4. A complete draft, ready to publish, with a Finnish version begun.
  PERFORM public.create_library_article(
    p_category => 'learning',
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale',  'en',
      'title',   'What children learn when they build together',
      'summary', 'Building in a shared world asks for planning, compromise and patience. Here is what that looks like, and how to notice it at home.',
      'body',    $md$
When children build together in Minecraft, Roblox Studio or Fortnite's creative modes, they are practising things that are hard to teach from the front of a room.

## Planning before building

A shared build falls apart without a plan. Children quickly learn to **agree on a goal**, divide the work and decide who builds what.

## Compromise

Two players rarely want the same castle. Building together means listening to an idea that isn't yours and finding a version everyone can live with.

## Solving problems

### When something breaks

A bridge collapses, a machine doesn't work, a door opens the wrong way. Working out why, and trying again, is the same loop engineers use.

### When someone is stuck

Children who have just solved a problem are often the best at explaining it to a friend.

## How to notice it at home

- Ask your child who did what in their last build
- Ask what went wrong, and how they fixed it
- Ask what they would do differently next time

If your child would enjoy building with others, have a look at our [clubs, camps and events](/shop).
$md$), jsonb_build_object(
      'locale',  'fi',
      'title',   'Mitä lapset oppivat rakentaessaan yhdessä',
      'summary', 'Yhteisessä maailmassa rakentaminen vaatii suunnittelua, kompromisseja ja kärsivällisyyttä. Näin se näkyy, ja näin huomaat sen kotona.')));

  -- 5. A draft begun and left: a title and half a body, nothing else.
  PERFORM public.create_library_article(
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale', 'en',
      'title',  'Getting ready for your child''s first club session',
      'body',   $md$
A first session in one of our [clubs](/shop) goes more smoothly with a little preparation.

## The day before

- Check the device is charged and its game is up to date
- Make sure your child knows their username
- **Find a quiet spot** with a table and good light

## On the day

Log in a few minutes early, so there is time for a last-minute update.
$md$)));

  -- 6. Live in Finnish alone, so every other locale's reader meets the
  --    fallback's last step: the first version written.
  v_id := public.create_library_article(
    p_category => 'for_schools',
    p_versions => jsonb_build_array(jsonb_build_object(
      'locale',  'fi',
      'title',   'Pelikerho koulupäivän jälkeen',
      'summary', 'Koulun tiloissa kokoontuva pelikerho tarvitsee vähemmän valmistelua kuin moni luulee. Tähän on koottu, mitä koululta tarvitaan.',
      'body',    $md$
Iltapäivän pelikerho sopii koulun omiin tiloihin: atk-luokkaan, kirjastoon tai mihin tahansa tilaan, jossa on pöydät ja sähköpistokkeet.

## Mitä koululta tarvitaan

- **Tila** samana iltapäivänä joka viikko
- **Laitteet**, joilla peliä pelataan, tai lupa käyttää koulun koneita
- **Verkkoyhteys**, joka päästää pelin palvelimille

## Ennen ensimmäistä kertaa

Kokeilkaa yhteyttä ja kirjautumista etukäteen samalla koneella, jota kerhossa käytetään. Päivitykset vievät usein enemmän aikaa kuin itse kirjautuminen.

Lisätietoa kouluille tarjoamistamme kerhoista löydät [kerhojen sivulta](/shop).
$md$)));
  PERFORM public.publish_library_article(v_id);
END;
$$;
COMMIT;

-- The RPCs stamp every copy with this moment, so the dates are moved back
-- over the past four weeks: the list then reads in the order the articles
-- were written. updated_at's trigger would stamp the backdating itself as a
-- save, so it is held off for that one statement.
BEGIN;
ALTER TABLE public.library_articles DISABLE TRIGGER library_articles_updated_at;

UPDATE public.library_articles a
   SET created_at = d.created_at, updated_at = d.updated_at
  FROM public.library_article_translations t
  JOIN (VALUES
    ('Talking with your child about who they meet online',     timestamptz '2026-09-01 09:20+03', timestamptz '2026-09-03 08:45+03'),
    ('Minecraft, Roblox and Fortnite: what''s the difference?', timestamptz '2026-09-08 13:10+03', timestamptz '2026-09-10 14:05+03'),
    ('Playing together: how to join your child''s game',       timestamptz '2026-09-12 10:30+03', timestamptz '2026-09-24 16:20+03'),
    ('What children learn when they build together',          timestamptz '2026-09-20 11:00+03', timestamptz '2026-09-26 11:05+03'),
    ('Getting ready for your child''s first club session',     timestamptz '2026-09-27 15:40+03', timestamptz '2026-09-28 10:15+03'),
    ('Pelikerho koulupäivän jälkeen',                          timestamptz '2026-09-29 09:10+03', timestamptz '2026-09-29 09:40+03')
  ) AS d(title, created_at, updated_at) ON d.title = t.title
 WHERE t.article_id = a.id;

ALTER TABLE public.library_articles ENABLE TRIGGER library_articles_updated_at;

UPDATE public.library_article_publications p
   SET first_published_at = d.published_at, published_at = d.published_at
  FROM public.library_article_translations t
  JOIN (VALUES
    ('Talking with your child about who they meet online',     timestamptz '2026-09-03 09:00+03'),
    ('Minecraft, Roblox and Fortnite: what''s the difference?', timestamptz '2026-09-10 14:30+03'),
    ('Playing together: how to join your child''s game',       timestamptz '2026-09-15 09:00+03'),
    ('Pelikerho koulupäivän jälkeen',                          timestamptz '2026-09-29 10:00+03')
  ) AS d(title, published_at) ON d.title = t.title
 WHERE p.article_id = t.article_id;

DO $$
BEGIN
  IF (SELECT count(*) FROM public.library_articles
       WHERE created_at > now() - interval '1 hour') > 0 THEN
    RAISE EXCEPTION 'A Library article kept its seeding date: its title no longer matches the backdating above.';
  END IF;
  IF (SELECT count(*) FROM public.library_article_publications
       WHERE published_at > now() - interval '1 hour') > 0 THEN
    RAISE EXCEPTION 'A published Library article kept its seeding date: its title no longer matches the backdating above.';
  END IF;
END;
$$;
COMMIT;

-- =============================================================================
-- 14a. A linked Discord account
-- =============================================================================
-- mikko.lehtinen@example.com has his Discord account linked, so a fresh stack
-- shows the linked state on his settings and on the admin user page.
-- gedu@example.com is left unlinked on purpose: it is the account for trying the
-- /link flow by hand.
--
-- The bot writes the token row with the service role, so the direct insert (as
-- the seed's own role, before any impersonation) is the real path; the link
-- itself is made by the RPC under Mikko's claims. The token is stored as the
-- hex SHA-256 of the raw token.

INSERT INTO public.discord_link_tokens (token_hash, discord_user_id, discord_username)
VALUES (encode(extensions.digest('rich-seed-mikko-link-token', 'sha256'), 'hex'),
        '412345678901234567', 'mikko.lehtinen');

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'mikko.lehtinen@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

SELECT public.consume_discord_link_token('rich-seed-mikko-link-token');

COMMIT;

-- =============================================================================
-- 14b. Spotlights
-- =============================================================================
-- Two spotlights, each in English and Finnish, the newer one with a link in its
-- body — what every parent's session report email appends. Written through the admin
-- RPC, each created switched off and with no picture: the pictures are not
-- here, for the reason the products' are not.
-- `rich-images.sh` uploads supabase/seed-images/spotlight-<n>.jpg, links the
-- nth to the nth spotlight oldest first, and switches each on.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

SELECT public.create_spotlight(jsonb_build_array(
  jsonb_build_object(
    'locale', 'en',
    'title',  'Building together, one block at a time',
    'body',   'Every session ends with something the group made together. Ask your child to show you what they built this week.'),
  jsonb_build_object(
    'locale', 'fi',
    'title',  'Yhdessä rakentaen, palikka kerrallaan',
    'body',   'Jokainen sessio päättyy johonkin, minkä ryhmä teki yhdessä. Pyydä lastasi näyttämään, mitä hän rakensi tällä viikolla.')
), false);

SELECT public.create_spotlight(jsonb_build_array(
  jsonb_build_object(
    'locale', 'en',
    'title',  'Clubs for schools',
    'body',   'We run clubs in schools across Finland, in the school day or straight after it. [See the clubs on offer](/shop) and tell your school about them.'),
  jsonb_build_object(
    'locale', 'fi',
    'title',  'Kerhot kouluille',
    'body',   'Pidämme kerhoja kouluissa ympäri Suomen, koulupäivän aikana tai heti sen jälkeen. [Katso tarjolla olevat kerhot](/shop) ja kerro niistä koulullesi.')
), false);

COMMIT;

-- The RPC stamps both with this moment, so they are set a week apart: the
-- second is the newer and comes first in every mail.
UPDATE public.spotlights s
   SET created_at = d.created_at
  FROM public.spotlight_translations t
  JOIN (VALUES
    ('Building together, one block at a time', timestamptz '2026-09-21 10:00+03'),
    ('Clubs for schools',                      timestamptz '2026-09-28 10:00+03')
  ) AS d(title, created_at) ON d.title = t.title
 WHERE t.spotlight_id = s.id AND t.locale = 'en';

DO $$
BEGIN
  IF (SELECT count(*) FROM public.spotlights
       WHERE created_at > now() - interval '1 hour') > 0 THEN
    RAISE EXCEPTION 'A spotlight kept its seeding date: its English title no longer matches the backdating above.';
  END IF;
END;
$$;

-- =============================================================================
-- 15. Holiday calendars
-- =============================================================================
-- One calendar, "Helsinki schools", with two breaks named in every locale: a
-- holiday week that ended a week before the build, and the Christmas break
-- ahead. Two clubs follow it: the Creator Studio Club, which gedu@example.com
-- teaches and parent@example.com's Otso and Nea attend, so the family's feed,
-- the gedu's workspace and the gedu's Invoicing page each show both breaks;
-- and the Youth Centre Game Club, a municipality club, for the municipality
-- invoicing page's holiday lines.
--
-- It runs after everything else on purpose, as an admin attaching a calendar
-- to a running club would: whatever sections 9 to 12 stored on the holiday
-- week now counts as not running, and is shown as its break rather than as a
-- session. The holiday week is seven days, so it takes exactly one session
-- from each weekly club. The Christmas break is this year's, or next year's
-- when this year's would touch the holiday week — the breaks of one calendar
-- may not overlap. A stack built in the second half of December may find
-- the Creator Studio Club's cancelled next session (section 12) on a Christmas
-- date, where it shows as the break rather than as cancelled.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_week_start date := current_date - 13;
  v_week_end   date := current_date - 7;
  v_christmas  date := make_date(EXTRACT(YEAR FROM current_date)::integer, 12, 22);
  v_calendar   uuid;
  v_product    uuid;
BEGIN
  IF v_christmas <= v_week_end THEN
    v_christmas := (v_christmas + interval '1 year')::date;
  END IF;

  v_calendar := public.create_holiday_calendar(
    'Helsinki schools',
    jsonb_build_array(
      jsonb_build_object(
        'start_date', v_week_start,
        'end_date',   v_week_end,
        'names', jsonb_build_array(
          jsonb_build_object('locale', 'en', 'name', 'Holiday week'),
          jsonb_build_object('locale', 'fi', 'name', 'Lomaviikko'),
          jsonb_build_object('locale', 'sv', 'name', 'Lovvecka'),
          jsonb_build_object('locale', 'fr', 'name', 'Semaine de vacances'))),
      jsonb_build_object(
        'start_date', v_christmas,
        'end_date',   make_date(EXTRACT(YEAR FROM v_christmas)::integer + 1, 1, 6),
        'names', jsonb_build_array(
          jsonb_build_object('locale', 'en', 'name', 'Christmas break'),
          jsonb_build_object('locale', 'fi', 'name', 'Joululoma'),
          jsonb_build_object('locale', 'sv', 'name', 'Jullov'),
          jsonb_build_object('locale', 'fr', 'name', 'Vacances de Noël')))
    ));

  FOR v_product IN
    SELECT t.product_id
      FROM public.product_translations t
     WHERE t.locale = 'en'
       AND t.name IN ('Creator Studio Club', 'Youth Centre Game Club')
  LOOP
    PERFORM public.set_product_holiday_calendars(v_product, ARRAY[v_calendar]);
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 16. A year of business
-- =============================================================================
-- Everything above happens on the day the stack is built, which is right for
-- every page but one: /admin/business draws twelve months, and a business
-- whose every family, seat and subscription is a few minutes old draws one
-- blip in the current month. This section gives it a year behind it — a small
-- business growing slowly — dated back from the build, so the window is full
-- whenever the stack is built.
--
-- WHAT IT ADDS:
--
--   * Forty-eight more parent accounts, created over the fourteen months
--     before the build, a few more each month as it goes on. Most enrol, and
--     most of those within a week of signing up; some never do, two of them
--     after adding a child, four only join a waitlist, and nine are the
--     families of a municipality's club and hold nothing else.
--   * Two consumer clubs running all year, the Minecraft Survival Club and the
--     Roblox Obby Club, which families subscribe to and leave from across the
--     year — seven families stop, one keeps a second child's subscription
--     after cancelling the first, one subscription is cancelling.
--   * Four camps and events that have been and gone — a holiday camp in
--     December, a tournament day in spring, two summer camps — bought with a
--     single payment each.
--   * A school-year municipality club and its follow-up for a new customer,
--     Lahden kaupunki, so the municipality invoicing page bills every month of
--     the year, not only the months section 6's clubs run in.
--   * Every session of the new products written up by its gedu, so gedu
--     invoicing pays someone in every month and the number who taught moves
--     with the season.
--   * The shop's breadth (16.4a): eighty-two more products, a club in several
--     copies across days, ages and languages, a winter break's camps, a run
--     of tasters and a French workshop day, and forty school clubs in
--     Helsinki and Espoo, so the shop and /schools have production's shape.
--
-- AND IT DATES WHAT IS ALREADY HERE. The families, seats and bookings above
-- were all written a moment ago; here their sign-ups move back to when they
-- would have happened — a paid club's seats spread from its first weeks
-- onward, a free or municipality seat near its product's start, a camp's in
-- the weeks before it — and each parent account to a few days before the
-- family's first booking. Every seat's group join follows its booking: most
-- the same moment, the rest a few days later, as an admin places them, and a
-- municipality's seats more often late than not. Reports and everything else
-- above keep the times they were written at.
--
-- THE GROUPS ARE THE SIZE A REAL GROUP IS. The year's children also fill
-- section 6's free and municipality clubs, and some of them hold two clubs at
-- once, so a gedu has six to ten gamers in front of them in most sessions, and
-- the Gamers per Gedu line runs level across the year. The Library Game
-- Club (section 6) is part of that picture too: hidden and rostered outside
-- Sogverse, its sessions count with nobody in them.
--
-- MONEY. Every paid seat booked through checkout gets what the Stripe webhook
-- would have written for it: a club seat its `family_subscriptions` row and
-- one `subscription_invoice` payment for every month it was live, at the
-- club's EUR price, the first on the later of the booking and the club's first
-- day; a camp or event seat one `single_payment` on its booking. A comped seat
-- (admin-enrolled) has no booking and pays nothing. The Stripe ids are made up,
-- as section 8's checkout sessions are.
--
-- WHAT THE REAL FLOW CANNOT DO HERE, and how it is stood in for:
--
--   * A seat booked months ago on a camp that has since run cannot be booked
--     today — create_booking refuses a completed product. The past camps and
--     events are therefore created ahead of today, booked while they are open
--     to sign-ups, exactly as a family found them, and only then have their
--     dates moved back to when they ran. The date is the one thing an RPC
--     cannot turn back.
--   * A seat that ended months ago ends through end_seat, and its
--     stamp is then moved back. A subscription that ended with it cannot be
--     treated the same way: once `ended_at` is set, the terminal-subscription
--     trigger refuses to move it. So an ended seat's subscription row is
--     written after the seat has ended, directly in the terminal state
--     end_seat would have left it in — cancelled, with the seat's
--     own end as its `ended_at`.

-- The plan, as rows. Days are counted back from the build. Temporary tables,
-- because the transactions below read them under three different roles.
CREATE TEMP TABLE history_family (
  email text PRIMARY KEY, first_name text, last_name text, locale text,
  created_days integer
);
CREATE TEMP TABLE history_child (
  email text PRIMARY KEY, parent_email text, first_name text, last_name text,
  age integer
);
-- One seat: what it was on, whose, when it was booked and, if it has ended,
-- when. `sub_status` is the subscription's status while it is live; `grp` the
-- group it is placed in, when not its product's first.
CREATE TEMP TABLE history_seat (
  product text, participant text, booked_days integer, ended_days integer,
  sub_status text NOT NULL DEFAULT 'active', grp text
);
GRANT SELECT ON history_family, history_child, history_seat
   TO service_role, authenticated;

INSERT INTO history_family VALUES
  ('riikka.lehto@example.com',      'Riikka',   'Lehto',      'fi', 440),
  ('mikael.nurmi@example.com',      'Mikael',   'Nurmi',      'fi', 425),
  ('tarja.aaltonen@example.com',    'Tarja',    'Aaltonen',   'fi', 418),
  ('kimmo.laakso@example.com',      'Kimmo',    'Laakso',     'fi', 414),
  ('piia.hirvonen@example.com',     'Piia',     'Hirvonen',   'fi', 412),
  ('rami.suominen@example.com',     'Rami',     'Suominen',   'fi', 409),
  ('krista.virta@example.com',      'Krista',   'Virta',      'fi', 406),
  ('janne.holopainen@example.com',  'Janne',    'Holopainen', 'fi', 404),
  ('kaisa.koivisto@example.com',    'Kaisa',    'Koivisto',   'fi', 390),
  ('antti.peltonen@example.com',    'Antti',    'Peltonen',   'fi', 360),
  ('sari.lindholm@example.com',     'Sari',     'Lindholm',   'fi', 345),
  ('elina.huttunen@example.com',    'Elina',    'Huttunen',   'fi', 335),
  ('jari.manninen@example.com',     'Jari',     'Manninen',   'fi', 330),
  ('markus.toivonen@example.com',   'Markus',   'Toivonen',   'fi', 300),
  ('paula.saarela@example.com',     'Paula',    'Saarela',    'fi', 290),
  ('tuomo.heikkinen@example.com',   'Tuomo',    'Heikkinen',  'fi', 260),
  ('ville.karjalainen@example.com', 'Ville',    'Karjalainen','fi', 270),
  ('johanna.miettinen@example.com', 'Johanna',  'Miettinen',  'fi', 255),
  ('harri.kettunen@example.com',    'Harri',    'Kettunen',   'fi', 240),
  ('minna.ahonen@example.com',      'Minna',    'Ahonen',     'fi', 225),
  ('pekka.rasanen@example.com',     'Pekka',    'Räsänen',    'fi', 210),
  ('heidi.vainio@example.com',      'Heidi',    'Vainio',     'fi', 200),
  ('tero.leinonen@example.com',     'Tero',     'Leinonen',   'fi', 190),
  ('outi.halonen@example.com',      'Outi',     'Halonen',    'fi', 180),
  ('juho.kivela@example.com',       'Juho',     'Kivelä',     'fi', 170),
  ('anne.hiltunen@example.com',     'Anne',     'Hiltunen',   'fi', 160),
  ('sami.korpela@example.com',      'Sami',     'Korpela',    'fi', 150),
  ('noora.seppala@example.com',     'Noora',    'Seppälä',    'fi', 140),
  ('olli.jokinen@example.com',      'Olli',     'Jokinen',    'fi', 125),
  ('tiina.nyman@example.com',       'Tiina',    'Nyman',      'fi', 110),
  ('marko.heino@example.com',       'Marko',    'Heino',      'fi', 95),
  ('jaana.ruotsalainen@example.com','Jaana',    'Ruotsalainen','fi', 92),
  ('katja.ojala@example.com',       'Katja',    'Ojala',      'fi', 85),
  ('milla.aho@example.com',         'Milla',    'Aho',        'fi', 85),
  ('timo.parkkinen@example.com',    'Timo',     'Parkkinen',  'fi', 80),
  ('sini.heiskanen@example.com',    'Sini',     'Heiskanen',  'fi', 76),
  ('henri.lahtinen@example.com',    'Henri',    'Lahtinen',   'fi', 75),
  ('eveliina.rinne@example.com',    'Eveliina', 'Rinne',      'fi', 62),
  ('mathias.berg@example.com',      'Mathias',  'Berg',       'sv', 50),
  ('jenni.vuorinen@example.com',    'Jenni',    'Vuorinen',   'fi', 40),
  ('lauri.mustonen@example.com',    'Lauri',    'Mustonen',   'fi', 15),
  ('reetta.salo@example.com',       'Reetta',   'Salo',       'fi', 22),
  ('laura.kangas@example.com',      'Laura',    'Kangas',     'fi', 14),
  ('petteri.oksanen@example.com',   'Petteri',  'Oksanen',    'fi', 10),
  ('maria.lindqvist@example.com',   'Maria',    'Lindqvist',  'sv', 9),
  ('jussi.ylinen@example.com',      'Jussi',    'Ylinen',     'fi', 6),
  ('eero.hamalainen@example.com',   'Eero',     'Hämäläinen', 'fi', 4),
  ('sanna.koski@example.com',       'Sanna',    'Koski',      'fi', 1);

INSERT INTO history_child VALUES
  ('aatu@gamer.example.com',     'riikka.lehto@example.com',      'Aatu',     'Lehto',      10),
  ('eetu@gamer.example.com',     'mikael.nurmi@example.com',      'Eetu',     'Nurmi',      11),
  ('lilja@gamer.example.com',    'mikael.nurmi@example.com',      'Lilja',    'Nurmi',      9),
  ('miro@gamer.example.com',     'tarja.aaltonen@example.com',    'Miro',     'Aaltonen',   10),
  ('jenna@gamer.example.com',    'kimmo.laakso@example.com',      'Jenna',    'Laakso',     9),
  ('roope@gamer.example.com',    'piia.hirvonen@example.com',     'Roope',    'Hirvonen',   11),
  ('nella@gamer.example.com',    'piia.hirvonen@example.com',     'Nella',    'Hirvonen',   8),
  ('sisu@gamer.example.com',     'rami.suominen@example.com',     'Sisu',     'Suominen',   9),
  ('inka@gamer.example.com',     'krista.virta@example.com',      'Inka',     'Virta',      10),
  ('valtteri@gamer.example.com', 'janne.holopainen@example.com',  'Valtteri', 'Holopainen', 12),
  ('minea@gamer.example.com',    'janne.holopainen@example.com',  'Minea',    'Holopainen', 9),
  ('ilmari@gamer.example.com',   'kaisa.koivisto@example.com',    'Ilmari',   'Koivisto',   9),
  ('kerttu@gamer.example.com',   'antti.peltonen@example.com',    'Kerttu',   'Peltonen',   12),
  ('topias@gamer.example.com',   'sari.lindholm@example.com',     'Topias',   'Lindholm',   8),
  ('niilo@gamer.example.com',    'elina.huttunen@example.com',    'Niilo',    'Huttunen',   9),
  ('vilja@gamer.example.com',    'elina.huttunen@example.com',    'Vilja',    'Huttunen',   11),
  ('helmi@gamer.example.com',    'jari.manninen@example.com',     'Helmi',    'Manninen',   10),
  ('joel@gamer.example.com',     'markus.toivonen@example.com',   'Joel',     'Toivonen',   11),
  ('aleksi@gamer.example.com',   'ville.karjalainen@example.com', 'Aleksi',   'Karjalainen',13),
  ('emilia@gamer.example.com',   'johanna.miettinen@example.com', 'Emilia',   'Miettinen',  10),
  ('eemil@gamer.example.com',    'harri.kettunen@example.com',    'Eemil',    'Kettunen',   8),
  ('ella@gamer.example.com',     'minna.ahonen@example.com',      'Ella',     'Ahonen',     12),
  ('siiri@gamer.example.com',    'pekka.rasanen@example.com',     'Siiri',    'Räsänen',    9),
  ('lumi@gamer.example.com',     'heidi.vainio@example.com',      'Lumi',     'Vainio',     12),
  ('vilho@gamer.example.com',    'tero.leinonen@example.com',     'Vilho',    'Leinonen',   10),
  ('aliisa@gamer.example.com',   'outi.halonen@example.com',      'Aliisa',   'Halonen',    11),
  ('elmo@gamer.example.com',     'juho.kivela@example.com',       'Elmo',     'Kivelä',     9),
  ('veeti@gamer.example.com',    'anne.hiltunen@example.com',     'Veeti',    'Hiltunen',   12),
  ('kaapo@gamer.example.com',    'anne.hiltunen@example.com',     'Kaapo',    'Hiltunen',   8),
  ('iiris@gamer.example.com',    'noora.seppala@example.com',     'Iiris',    'Seppälä',    10),
  ('luka@gamer.example.com',     'olli.jokinen@example.com',      'Luka',     'Jokinen',    9),
  ('saga@gamer.example.com',     'tiina.nyman@example.com',       'Saga',     'Nyman',      11),
  ('aukusti@gamer.example.com',  'marko.heino@example.com',       'Aukusti',  'Heino',      12),
  ('selma@gamer.example.com',    'katja.ojala@example.com',       'Selma',    'Ojala',      8),
  ('urho@gamer.example.com',     'katja.ojala@example.com',       'Urho',     'Ojala',      10),
  ('patrik@gamer.example.com',   'milla.aho@example.com',         'Patrik',   'Aho',        10),
  ('oona@gamer.example.com',     'timo.parkkinen@example.com',    'Oona',     'Parkkinen',  9),
  ('lenni@gamer.example.com',    'sini.heiskanen@example.com',    'Lenni',    'Heiskanen',  11),
  ('hilla@gamer.example.com',    'eveliina.rinne@example.com',    'Hilla',    'Rinne',      9),
  ('elsa@gamer.example.com',     'mathias.berg@example.com',      'Elsa',     'Berg',       10),
  ('peppi@gamer.example.com',    'jenni.vuorinen@example.com',    'Peppi',    'Vuorinen',   8),
  ('oiva@gamer.example.com',     'lauri.mustonen@example.com',    'Oiva',     'Mustonen',   11),
  ('taimi@gamer.example.com',    'petteri.oksanen@example.com',   'Taimi',    'Oksanen',    9),
  ('kasper@gamer.example.com',   'eero.hamalainen@example.com',   'Kasper',   'Hämäläinen', 12),
  ('wilma@gamer.example.com',    'laura.kangas@example.com',      'Wilma',    'Kangas',     10),
  ('minja@gamer.example.com',    'jussi.ylinen@example.com',      'Minja',    'Ylinen',     11),
  -- Younger brothers and sisters in the municipality's club.
  ('kalle@gamer.example.com',    'tarja.aaltonen@example.com',    'Kalle',    'Aaltonen',   8),
  ('pinja@gamer.example.com',    'kimmo.laakso@example.com',      'Pinja',    'Laakso',     11),
  ('eevi@gamer.example.com',     'rami.suominen@example.com',     'Eevi',     'Suominen',   11),
  ('tuukka@gamer.example.com',   'krista.virta@example.com',      'Tuukka',   'Virta',      8),
  ('aapo@gamer.example.com',     'janne.holopainen@example.com',  'Aapo',     'Holopainen', 10),
  -- Two families who added a child and never booked anything.
  ('veikko@gamer.example.com',   'tuomo.heikkinen@example.com',   'Veikko',   'Heikkinen',  9),
  ('aava@gamer.example.com',     'jaana.ruotsalainen@example.com','Aava',     'Ruotsalainen', 10);

-- Section 8's children appear here too (Milo, Nea, Elias, Venla, Väinö, Eino):
-- families already on the platform buying the year's camps.
INSERT INTO history_seat (product, participant, booked_days, ended_days, sub_status) VALUES
  ('Minecraft Survival Club', 'aatu',    436, 250,  'active'),
  ('Minecraft Survival Club', 'eetu',    420, NULL, 'active'),
  ('Minecraft Survival Club', 'ilmari',  385, 300,  'active'),
  ('Roblox Obby Club',        'lilja',   380, 200,  'active'),
  ('Roblox Obby Club',        'kerttu',  355, NULL, 'active'),
  ('Holiday Minecraft Camp',  'lilja',   345, NULL, 'active'),
  ('Minecraft Survival Club', 'topias',  340, 160,  'active'),
  ('Holiday Minecraft Camp',  'eetu',    340, NULL, 'active'),
  ('Holiday Minecraft Camp',  'vilja',   333, NULL, 'active'),
  ('Holiday Minecraft Camp',  'helmi',   328, NULL, 'active'),
  ('Minecraft Survival Club', 'niilo',   312, NULL, 'active'),
  ('Roblox Obby Club',        'joel',    296, 120,  'active'),
  ('Roblox Obby Club',        'aleksi',  265, NULL, 'canceling'),
  ('Esports Tournament Day',  'emilia',  250, NULL, 'active'),
  ('Minecraft Survival Club', 'emilia',  240, 60,   'active'),
  ('Esports Tournament Day',  'ella',    220, NULL, 'active'),
  ('Minecraft Survival Club', 'ella',    218, NULL, 'active'),
  ('Esports Tournament Day',  'milo',    212, NULL, 'active'),
  ('Minecraft Java Club',     'siiri',   205, 90,   'active'),
  ('Esports Tournament Day',  'elias',   205, NULL, 'active'),
  ('Creator Studio Club',     'eemil',   205, NULL, 'active'),
  ('Game Design Summer Camp', 'vilho',   180, NULL, 'active'),
  ('Minecraft Survival Club', 'aliisa',  175, NULL, 'active'),
  ('Game Design Summer Camp', 'aatu',    170, NULL, 'active'),
  ('Creator Studio Club',     'elmo',    168, NULL, 'active'),
  ('Game Design Summer Camp', 'nea',     165, NULL, 'active'),
  ('Roblox Obby Club',        'veeti',   158, NULL, 'active'),
  ('Game Design Summer Camp', 'kaapo',   157, NULL, 'active'),
  ('Roblox Summer Camp',      'vilho',   150, NULL, 'active'),
  ('Game Design Summer Camp', 'venla',   150, NULL, 'active'),
  ('Roblox Builders Club',    'iiris',   135, NULL, 'active'),
  ('Roblox Summer Camp',      'vaino',   130, NULL, 'active'),
  ('Roblox Summer Camp',      'luka',    120, NULL, 'active'),
  ('Roblox Summer Camp',      'eino',    118, NULL, 'active'),
  ('Minecraft Survival Club', 'saga',    105, 25,   'active'),
  ('Minecraft Java Club',     'aukusti', 92,  NULL, 'active'),
  ('Roblox Obby Club',        'hilla',   58,  NULL, 'active'),
  ('Minecraft Java Club',     'elsa',    48,  NULL, 'active'),
  ('Minecraft Build Club',    'selma',   41,  NULL, 'active'),
  ('Minecraft Build Club',    'urho',    41,  NULL, 'active'),
  ('Minecraft Summer Camp',   'oiva',    12,  NULL, 'active'),
  ('Minecraft Bedrock Club',  'peppi',   8,   NULL, 'active'),
  ('Roblox Studio Club',      'taimi',   5,   NULL, 'active'),
  -- The municipality's clubs: the school year, then its autumn follow-up,
  -- which four of the children carried on to and three new ones joined.
  ('School Year Game Club',     'miro',     403, NULL, 'active'),
  ('School Year Game Club',     'jenna',    403, NULL, 'active'),
  ('School Year Game Club',     'roope',    403, NULL, 'active'),
  ('School Year Game Club',     'nella',    403, NULL, 'active'),
  ('School Year Game Club',     'sisu',     403, NULL, 'active'),
  ('School Year Game Club',     'inka',     403, NULL, 'active'),
  ('School Year Game Club',     'valtteri', 403, NULL, 'active'),
  ('School Year Game Club',     'minea',    403, NULL, 'active'),
  ('After-School Esports Club', 'miro',     72,  NULL, 'active'),
  ('After-School Esports Club', 'jenna',    72,  NULL, 'active'),
  ('After-School Esports Club', 'nella',    72,  NULL, 'active'),
  ('After-School Esports Club', 'inka',     72,  NULL, 'active'),
  ('After-School Esports Club', 'patrik',   72,  NULL, 'active'),
  ('After-School Esports Club', 'oona',     70,  NULL, 'active'),
  ('After-School Esports Club', 'lenni',    70,  NULL, 'active'),
  -- Their brothers and sisters, in both terms.
  ('School Year Game Club',     'kalle',    403, NULL, 'active'),
  ('School Year Game Club',     'pinja',    403, NULL, 'active'),
  ('School Year Game Club',     'eevi',     403, NULL, 'active'),
  ('School Year Game Club',     'tuukka',   403, NULL, 'active'),
  ('School Year Game Club',     'aapo',     403, NULL, 'active'),
  ('After-School Esports Club', 'kalle',    72,  NULL, 'active'),
  ('After-School Esports Club', 'pinja',    72,  NULL, 'active'),
  ('After-School Esports Club', 'eevi',     72,  NULL, 'active'),
  ('After-School Esports Club', 'tuukka',   72,  NULL, 'active'),
  ('After-School Esports Club', 'sisu',     72,  NULL, 'active'),
  ('After-School Esports Club', 'roope',    72,  NULL, 'active');

-- Children already in a club taking another, so the groups are the size real
-- ones are: more seats on the year-long clubs, the Java club and the summer
-- camps, and section 6's free and municipality clubs topped up from the
-- year's families. Every family here already pays, or only ever held a
-- municipality's seat, so none of them changes what kind of family it is.
INSERT INTO history_seat (product, participant, booked_days, ended_days, sub_status, grp) VALUES
  ('Minecraft Survival Club', 'kerttu',  340, 230,  'active', NULL),
  ('Minecraft Survival Club', 'helmi',   318, 110,  'active', NULL),
  ('Minecraft Survival Club', 'vilja',   300, NULL, 'active', NULL),
  ('Minecraft Survival Club', 'joel',    208, 75,   'active', NULL),
  ('Minecraft Survival Club', 'lilja',   195, 85,   'active', NULL),
  ('Roblox Obby Club',        'ilmari',  370, 260,  'active', NULL),
  ('Roblox Obby Club',        'topias',  330, 180,  'active', NULL),
  ('Roblox Obby Club',        'kaapo',   150, NULL, 'active', NULL),
  ('Roblox Obby Club',        'vilja',   212, 100,  'active', NULL),
  ('Creator Studio Club',     'aatu',    215, NULL, 'active', 'Ryhmä B'),
  ('Creator Studio Club',     'emilia',  206, NULL, 'active', 'Ryhmä B'),
  ('Creator Studio Club',     'joel',    200, NULL, 'active', 'Ryhmä B'),
  ('Creator Studio Club',     'vilho',   185, NULL, 'active', 'Ryhmä B'),
  ('Creator Studio Club',     'luka',    115, NULL, 'active', 'Ryhmä B'),
  ('Minecraft Build Club',    'eetu',    40,  NULL, 'active', NULL),
  ('Minecraft Build Club',    'veeti',   38,  NULL, 'active', NULL),
  ('Minecraft Build Club',    'siiri',   36,  NULL, 'active', NULL),
  ('Minecraft Redstone Club', 'niilo',   30,  NULL, 'active', NULL),
  ('Minecraft Redstone Club', 'aliisa',  28,  NULL, 'active', NULL),
  ('Minecraft Redstone Club', 'ella',    26,  NULL, 'active', NULL),
  ('Minecraft Redstone Club', 'kerttu',  24,  NULL, 'active', NULL),
  ('Minecraft Java Club',     'kerttu',  205, NULL, 'active', 'Ryhmä B'),
  ('Roblox Obby Club',        'eetu',    240, 70,   'active', NULL),
  ('Roblox Obby Club',        'aliisa',  170, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'lilja',   160, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'topias',  158, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'joel',    154, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'siiri',   149, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'emilia',  145, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'aliisa',  160, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'ella',    152, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'helmi',   150, NULL, 'active', NULL),
  ('Game Design Summer Camp', 'niilo',   148, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'veeti',   128, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'iiris',   126, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'kerttu',  122, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'aleksi',  119, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'ella',    116, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'vilja',   121, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'kaapo',   124, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'eetu',    120, NULL, 'active', NULL),
  ('Roblox Summer Camp',      'aatu',    118, NULL, 'active', NULL),
  -- Two more of section 6's municipality clubs, whose terms are dated from
  -- the quarter: their seats are booked in the weeks before each starts.
  ('Autumn Term Game Club',   'valtteri', NULL, NULL, 'active', NULL),
  ('Autumn Term Game Club',   'jenna',    NULL, NULL, 'active', NULL),
  ('Autumn Term Game Club',   'aapo',     NULL, NULL, 'active', NULL),
  ('Autumn Term Game Club',   'minea',    NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'miro',     NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'roope',    NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'sisu',     NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'inka',     NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'minea',    NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'pinja',    NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'eevi',     NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'lilja',    NULL, NULL, 'active', NULL),
  ('Youth Centre Game Club',  'emilia',   NULL, NULL, 'active', NULL);

-- 16.1 The sign-ups that were already here were moved back at the end of
-- section 8, before section 9 took their registers.

-- 16.2 The new families: their accounts, PINs and children, exactly as
-- sections 1, 3 and 4 make them.
BEGIN;
DO $$
DECLARE
  r    record;
  v_id uuid;
  v_n  integer := 0;
BEGIN
  FOR r IN SELECT * FROM history_family ORDER BY created_days DESC LOOP
    v_n := v_n + 1;
    v_id := pg_temp.parent(r.email, r.first_name, r.last_name, r.locale,
                           '35840200' || lpad(v_n::text, 4, '0'));
    UPDATE public.profiles
       SET spoken_languages = CASE r.locale WHEN 'sv' THEN ARRAY['sv','fi']
                                            ELSE ARRAY['fi'] END::public.spoken_language[],
           email_verified_at = now()
     WHERE id = v_id;
  END LOOP;
  FOR r IN SELECT c.*, f.locale
             FROM history_child c
             JOIN history_family f ON f.email = c.parent_email LOOP
    PERFORM pg_temp.auth_user(r.email);
  END LOOP;
END;
$$;
COMMIT;

BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.id FROM public.profiles p JOIN history_family f ON f.email = p.email LOOP
    PERFORM public.set_pin_for_user(r.id, '1234');
  END LOOP;

  FOR r IN SELECT * FROM history_child LOOP
    PERFORM public.create_gamer(
      public.leftover_auth_user_for_email(r.email),
      (SELECT id FROM public.profiles WHERE email = r.parent_email),
      r.first_name, r.last_name,
      EXTRACT(YEAR FROM current_date - make_interval(years => r.age, days => 40))::smallint,
      EXTRACT(MONTH FROM current_date - make_interval(years => r.age, days => 40))::smallint,
      NULL, 'parent'::public.gamer_sign_in, true);
  END LOOP;
END;
$$;
COMMIT;

-- 16.3 The year's products, their customer and their groups. The four past
-- camps and events are created ahead of today, open to sign-ups, and moved
-- back to when they ran once they are booked (16.5); everything else carries
-- its real dates from the start.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

SELECT public.create_invoice_customer(
  'F0230', 'Lahden kaupunki, sivistyspalvelut', 'Vesijärvenkatu 11', '15140', 'Lahti',
  'monthly'::public.invoice_billing_cadence, p_your_reference => 'SIVI-2025-114');

DO $$
DECLARE
  v_tz       text := 'Europe/Helsinki';
  v_helsinki uuid := (SELECT id FROM public.locations
                       WHERE type = 'site' AND name = 'Sogverse-studio, Kamppi');
  v_tampere  uuid := (SELECT id FROM public.locations
                       WHERE type = 'site' AND name = 'Nuorisotila Monitoimi');
  v_lahti    uuid := (SELECT id FROM public.locations
                       WHERE country_code = 'FI' AND type = 'municipality'
                         AND name = 'Lahti' AND geonames_id IS NOT NULL LIMIT 1);
  v_customer uuid := (SELECT id FROM public.invoice_customers
                       WHERE fennoa_customer_no = 'F0230');
  v_daily    jsonb := (SELECT jsonb_agg(jsonb_build_object(
                         'weekday', d, 'start_time', '10:00', 'duration_minutes', 300))
                       FROM generate_series(0, 6) d);
  v_mikko    uuid := (SELECT id FROM public.profiles WHERE email = 'mikko.lehtinen@example.com');
  v_lucas    uuid := (SELECT id FROM public.profiles WHERE email = 'lucas.moreau@example.com');
  v_sofia    uuid := (SELECT id FROM public.profiles WHERE email = 'sofia.nieminen@example.com');
  v_aino     uuid := (SELECT id FROM public.profiles WHERE email = 'aino.virtanen@example.com');
  v_gedu     uuid := (SELECT id FROM public.profiles WHERE email = 'gedu@example.com');
  r          record;
BEGIN
  -- Two consumer clubs that have run for longer than the page looks back.
  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Survival Club',
        'short_description','A weekly online survival world, built and defended together.',
        'long_description','Our longest-running club: a shared survival world on our own server that the group keeps building, season after season.'),
      jsonb_build_object('locale','fi','name','Minecraft Survival -kerho',
        'short_description','Viikoittainen verkkokerho yhteisessä selviytymismaailmassa.',
        'long_description','Pisimpään toiminut kerhomme: yhteinen selviytymismaailma omalla palvelimellamme, jota ryhmä rakentaa kausi toisensa jälkeen.')
    ),
    'minecraft_java', 'fi', 'online', v_tz,
    now() - interval '450 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_start_date => current_date - 430,
    p_seat_count => 14,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 1, 'start_time', '17:00', 'duration_minutes', 90)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',4900)),
    p_primary_gedu_fee_cents => 6000, p_assistant_gedu_fee_cents => 4000
  );

  PERFORM public.create_product(
    'consumer_club', 'paid',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Roblox Obby Club',
        'short_description','Design obstacle courses and play each other''s.',
        'long_description','Each week the group builds an obby in Roblox Studio and finishes by racing through the others'' courses.'),
      jsonb_build_object('locale','fi','name','Roblox Obby -kerho',
        'short_description','Suunnittele esteratoja ja pelaa muiden ratoja.',
        'long_description','Joka viikko ryhmä rakentaa esteradan Roblox Studiossa ja kerran lopuksi kisataan toisten radoilla.')
    ),
    'roblox_studio', 'fi', 'online', v_tz,
    now() - interval '410 days', true, false,
    p_min_age => 8, p_max_age => 13, p_is_visible => true,
    p_start_date => current_date - 390,
    p_seat_count => 12,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 3, 'start_time', '17:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',4500)),
    p_primary_gedu_fee_cents => 5500, p_assistant_gedu_fee_cents => 4000
  );

  -- The past camps and events, at the dates they are booked under. 16.5
  -- moves each to the dates in its comment.
  FOR r IN SELECT * FROM (VALUES
    -- Runs 322-320 days before the build: the December holidays.
    ('camp', 'Holiday Minecraft Camp', 'Minecraft-lomaleiri',
     'Three days of Minecraft over the holidays.', 'Kolme päivää Minecraftia loman aikana.',
     'minecraft_java', 'in_person', v_tampere, 8, 13, 16, 14900, 28000, v_sofia, 30, 32),
    -- 200 days before the build: a spring Saturday.
    ('event', 'Esports Tournament Day', 'Esports-turnauspäivä',
     'A day of friendly tournaments, finals on the big screen.', 'Päivä leikkimielisiä turnauksia, finaalit isolla kankaalla.',
     'esports', 'in_person', v_helsinki, 9, 15, 30, 2500, 18000, v_gedu, 31, 31),
    -- 140-136 days before the build: June.
    ('camp', 'Game Design Summer Camp', 'Pelisuunnittelun kesäleiri',
     'A week of designing and testing games of your own.', 'Viikko omien pelien suunnittelua ja testausta.',
     'game_studio', 'in_person', v_helsinki, 8, 14, 16, 24900, 30000, v_aino, 33, 37),
    -- 112-108 days before the build: July.
    ('camp', 'Roblox Summer Camp', 'Roblox-kesäleiri',
     'Five summer days of building in Roblox Studio.', 'Viisi kesäpäivää rakentamista Roblox Studiossa.',
     'roblox_studio', 'in_person', v_tampere, 9, 14, 16, 21900, 30000, v_sofia, 38, 42)
  ) AS t(kind, name_en, name_fi, short_en, short_fi, topic, delivery, site,
         min_age, max_age, seats, price, gedu_fee, gedu, starts_in, ends_in)
  LOOP
    PERFORM public.create_product(
      r.kind::public.product_type, 'paid',
      jsonb_build_array(
        jsonb_build_object('locale','en','name', r.name_en,
          'short_description', r.short_en, 'long_description', r.short_en),
        jsonb_build_object('locale','fi','name', r.name_fi,
          'short_description', r.short_fi, 'long_description', r.short_fi)),
      r.topic::public.product_topic, 'fi', r.delivery::public.delivery_mode, v_tz,
      now() - interval '30 days', true, false,
      p_min_age => r.min_age, p_max_age => r.max_age, p_is_visible => true,
      p_location_id => r.site,
      p_start_date => current_date + r.starts_in,
      p_end_date => current_date + r.ends_in,
      p_seat_count => r.seats,
      p_schedule_slots => v_daily,
      p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents', r.price)),
      p_primary_gedu_fee_cents => r.gedu_fee
    );
  END LOOP;

  -- A municipality's school year, and the autumn club that followed it. Both
  -- online, so they point at the municipality itself.
  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','School Year Game Club',
        'short_description','A school-year club with the city of Lahti. Free to families.',
        'long_description','Minecraft Education online, one afternoon a week through the school year, paid for by the city.'),
      jsonb_build_object('locale','fi','name','Lukuvuoden pelikerho',
        'short_description','Lukuvuoden mittainen kerho Lahden kaupungin kanssa. Perheille maksuton.',
        'long_description','Minecraft Educationia verkossa kerran viikossa koko lukuvuoden, kaupungin kustantamana.')
    ),
    'minecraft_education', 'fi', 'online', v_tz,
    now() - interval '420 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_location_id => v_lahti,
    p_start_date => current_date - 400,
    p_end_date => current_date - 155,
    p_seat_count => 16,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 2, 'start_time', '14:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_municipality_fee_cents => 120000,
    p_invoice_customer_id => v_customer
  );

  PERFORM public.create_product(
    'municipality_club', 'external_contract',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','After-School Esports Club',
        'short_description','An autumn club with the city of Lahti. Free to families.',
        'long_description','Team games and fair play online, one afternoon a week, paid for by the city.'),
      jsonb_build_object('locale','fi','name','Iltapäivän esports-kerho',
        'short_description','Syyskauden kerho Lahden kaupungin kanssa. Perheille maksuton.',
        'long_description','Joukkuepelejä ja reilua peliä verkossa kerran viikossa, kaupungin kustantamana.')
    ),
    'esports', 'fi', 'online', v_tz,
    now() - interval '90 days', true, false,
    p_min_age => 8, p_max_age => 12, p_is_visible => true,
    p_location_id => v_lahti,
    p_start_date => current_date - 70,
    p_end_date => current_date + 45,
    p_seat_count => 14,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', 3, 'start_time', '14:30', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000, p_municipality_fee_cents => 120000,
    p_invoice_customer_id => v_customer
  );

  -- One group each, with the gedu who teaches it. The Roblox Obby Club's is
  -- gedu@example.com until 16.7 hands the group to Lucas.
  FOR r IN SELECT * FROM (VALUES
    ('Minecraft Survival Club',   'Ryhmä A',      v_mikko),
    ('Roblox Obby Club',          'Ryhmä A',      v_gedu),
    ('Holiday Minecraft Camp',    'Camp Group A', v_sofia),
    ('Esports Tournament Day',    'Turnaus',      v_gedu),
    ('Game Design Summer Camp',   'Camp Group A', v_aino),
    ('Roblox Summer Camp',        'Camp Group A', v_sofia),
    ('School Year Game Club',     'Ryhmä 1',      v_aino),
    ('After-School Esports Club', 'Ryhmä 1',      v_mikko)
  ) AS t(product_name, group_name, gedu)
  LOOP
    PERFORM public.apply_group_changes(
      (SELECT product_id FROM public.product_translations
        WHERE locale = 'en' AND name = r.product_name),
      p_added_groups => jsonb_build_array(jsonb_build_object(
        'tempId', 'a', 'name', r.group_name,
        'gedus', jsonb_build_array(jsonb_build_object('geduId', r.gedu, 'role', 'primary')))));
  END LOOP;
END;
$$;

COMMIT;

-- 16.4 The bookings, through section 8's checkout path, in the order the
-- families made them.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  r        record;
  v_result jsonb;
BEGIN
  FOR r IN SELECT s.*, p.id AS product_id, p.billing_mode, p.product_type
             FROM history_seat s
             JOIN public.product_translations t ON t.locale = 'en' AND t.name = s.product
             JOIN public.products p ON p.id = t.product_id
            WHERE p.billing_mode <> 'external_contract'
            ORDER BY s.booked_days DESC, s.participant
  LOOP
    DECLARE
      v_gamer   uuid := (SELECT id FROM public.profiles
                          WHERE email = r.participant || '@gamer.example.com');
      v_parent  uuid := (SELECT parent_id FROM public.parent_gamer pg
                          JOIN public.profiles p ON p.id = pg.gamer_id
                         WHERE p.email = r.participant || '@gamer.example.com' LIMIT 1);
      v_consents text[] := (SELECT array_agg(document_slug)
                              FROM public.product_required_consents
                             WHERE product_id = r.product_id);
      v_session text := 'cs_test_' || md5(r.product_id::text || r.participant);
    BEGIN
      v_result := public.create_booking(
        r.product_id, v_gamer, v_parent,
        CASE WHEN r.billing_mode = 'free' THEN 'free'
             WHEN r.product_type = 'consumer_club' THEN 'subscription_monthly'
             ELSE 'single_payment' END,
        'eur', v_consents);
      IF v_result->>'kind' = 'full' THEN
        RAISE EXCEPTION 'rich-seed: % is full before % could book', r.product, r.participant;
      END IF;
      IF v_result->>'kind' = 'pending' THEN
        UPDATE public.bookings
           SET stripe_checkout_session_id = v_session
         WHERE id = (v_result->>'booking_id')::uuid;
        PERFORM public.confirm_booking((v_result->>'booking_id')::uuid, v_session);
      END IF;
    END;
  END LOOP;
END;
$$;

COMMIT;

-- The municipality seats, arranged by an admin as section 8's are; the four
-- families who only ever joined a waitlist; and every seat still waiting for
-- a group placed in the one its row names, or else its product's first, as
-- section 8 places its own.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r      record;
  v_admin_claims text := current_setting('request.jwt.claims');
  v_camp uuid := (SELECT product_id FROM public.product_translations
                   WHERE locale = 'en' AND name = 'AI and Game Design Camp');
  v_moves jsonb;
BEGIN
  FOR r IN SELECT s.product, s.participant
             FROM history_seat s
             JOIN public.product_translations t ON t.locale = 'en' AND t.name = s.product
             JOIN public.products p ON p.id = t.product_id
            WHERE p.billing_mode = 'external_contract'
            ORDER BY s.booked_days DESC, s.participant
  LOOP
    PERFORM public.admin_enroll_participant(
      (SELECT product_id FROM public.product_translations
        WHERE locale = 'en' AND name = r.product),
      (SELECT id FROM public.profiles WHERE email = r.participant || '@gamer.example.com'));
  END LOOP;

  FOR r IN SELECT p.id AS gamer_id, pg.parent_id
             FROM public.profiles p
             JOIN public.parent_gamer pg ON pg.gamer_id = p.id
            WHERE p.email IN ('lumi@gamer.example.com', 'kasper@gamer.example.com',
                              'wilma@gamer.example.com', 'minja@gamer.example.com')
  LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', r.parent_id::text, 'role', 'authenticated')::text, true);
    PERFORM public.join_product_waitlist(v_camp, r.gamer_id);
    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;

  FOR r IN SELECT DISTINCT st.product_id FROM public.seats st
            WHERE st.ended_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.seat_placements pl
                               WHERE pl.seat_id = st.id AND pl.ended_at IS NULL)
  LOOP
    SELECT jsonb_agg(jsonb_build_object(
             'seatId', st.id,
             'toGroupId', COALESCE(
               (SELECT g.id FROM history_seat s
                  JOIN public.product_translations t
                    ON t.locale = 'en' AND t.name = s.product AND t.product_id = r.product_id
                  JOIN public.product_groups g
                    ON g.product_id = r.product_id AND g.name = s.grp
                  JOIN public.profiles pr ON pr.email = s.participant || '@gamer.example.com'
                 WHERE pr.id = st.participant_id),
               (SELECT g.id FROM public.product_groups g
                 WHERE g.product_id = r.product_id ORDER BY g.name LIMIT 1))))
      INTO v_moves
      FROM public.seats st
     WHERE st.product_id = r.product_id AND st.ended_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.seat_placements pl
                        WHERE pl.seat_id = st.id AND pl.ended_at IS NULL);
    PERFORM public.apply_group_changes(r.product_id, p_seat_moves => v_moves);
  END LOOP;
END;
$$;

COMMIT;

-- The seats that ended, ended the one way a seat ends.
BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT st.id
             FROM history_seat s
             JOIN public.product_translations t ON t.locale = 'en' AND t.name = s.product
             JOIN public.profiles g ON g.email = s.participant || '@gamer.example.com'
             JOIN public.seats st
               ON st.product_id = t.product_id AND st.participant_id = g.id
            WHERE s.ended_days IS NOT NULL
  LOOP
    PERFORM public.end_seat(r.id, 'subscription_cancelled');
  END LOOP;
END;
$$;
COMMIT;

-- 16.4a The shop's breadth. Everything above gives each product type and
-- state an example or two, but the shop and the /schools pages are built for
-- the catalogue production has, where one club runs as several copies: the
-- same club on different days, for different ages, in Finnish, Swedish and
-- English, some of them tagged and priced differently. This step adds that
-- shape, every name, school and venue in it invented:
--
--   * Weekly clubs. The flagship, the Minecraft Adventure Club, in ten online
--     copies across the weekday afternoons and evenings (the two
--     neuroinclusive ones dearer) and two at the Kamppi studio; Roblox Game
--     Makers in three copies, one of them advanced; Coding with Minecraft in
--     two; a teens' club; a cheap monthly pass to the server's open
--     evenings; and a club that has ended.
--   * Camps. Two winter-holiday camps, each run twice over two weeks, a
--     four-day and a three-day run priced by length, in Finnish and English.
--   * Events. A free taster on each of the next four Saturdays in Finnish and
--     English; a French workshop day in Lyon in four time slots, with a
--     parents' workshop at the same venue that evening; and a Finnish online
--     parents' evening.
--   * School clubs. Thirty in Helsinki across eight schools and youth
--     centres, with no customer named, like section 6's Helsinki club; and ten
--     in Espoo across three, invoiced to Espoo's customer. Their term starts a
--     week into the current quarter, so the last finished quarter's invoicing
--     (section 6) reads as it did.
--
-- A few are full, three of those with a queue, and two open their
-- registration a few days after the build.
--
-- It sits after the year's bookings and before the clock is turned back for
-- two reasons. Its seats go to children who already hold a seat on a club,
-- camp or event, the year's families' among them, each only on a product
-- made for their age; parent@example.com's children are left out, so that
-- family's pages stay as section 8 describes them. And 16.5 and 16.6 then
-- treat everything here as they treat the rest: the paid seats get their
-- money, every group's gedu period its backdate, and every session that has
-- been held its write-up. Only the seats are moved back here, since 16.5
-- moves back only the seats its own rows name.
--
-- THESE PRODUCTS SHARE THEIR TITLES, which is the point of them, so none is
-- ever looked up by title the way section 6's are: `shop_breadth` carries
-- each one's id with the seats it has taken, how many queue, and its gedu.

-- The words, one row per club, in every language its copies are written in.
CREATE FUNCTION pg_temp.tr(p_locale text, p_name text, p_short text, p_long text)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_object('locale', p_locale, 'name', p_name,
                            'short_description', p_short, 'long_description', p_long)
$$;

-- One weekly slot.
CREATE FUNCTION pg_temp.weekly(p_weekday integer, p_start text, p_minutes integer)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_build_array(jsonb_build_object(
           'weekday', p_weekday, 'start_time', p_start, 'duration_minutes', p_minutes))
$$;

CREATE TEMP TABLE shop_copy (copy text PRIMARY KEY, translations jsonb NOT NULL);
CREATE TEMP TABLE shop_breadth (
  product_id uuid PRIMARY KEY, taken integer NOT NULL, waitlisted integer NOT NULL,
  gedu text NOT NULL, group_name text NOT NULL
);

-- The children who may take these seats: everyone holding a seat on a club,
-- camp or event once 16.4 has booked and ended, but parent@example.com's.
-- Read as the owner, once, with the parent who booked their first.
CREATE TEMP TABLE shop_pool AS
SELECT DISTINCT ON (st.participant_id)
       st.participant_id AS gamer_id, st.customer_id AS parent_id,
       EXTRACT(YEAR FROM age(current_date, make_date(gp.birth_year, gp.birth_month, 1)))::integer AS age
  FROM public.seats st
  JOIN public.products p ON p.id = st.product_id
  JOIN public.gamer_profiles gp ON gp.user_id = st.participant_id
 WHERE public.is_held_seat(st.ended_at)
   AND p.product_type IN ('consumer_club', 'camp', 'event')
   AND NOT EXISTS (SELECT 1 FROM public.parent_gamer pg
                     JOIN public.profiles par ON par.id = pg.parent_id
                    WHERE pg.gamer_id = st.participant_id
                      AND par.email = 'parent@example.com')
 ORDER BY st.participant_id, st.started_at;

GRANT SELECT ON shop_copy, shop_pool TO service_role, authenticated;
GRANT SELECT, INSERT ON shop_breadth TO service_role, authenticated;

INSERT INTO shop_copy (copy, translations) VALUES
  ('adventure', jsonb_build_array(
    pg_temp.tr('en', 'Minecraft Adventure Club',
      'Explore, build and solve challenges together in a small online group.',
      'Each week the group sets off on a new adventure on our own Minecraft server: a build challenge, a puzzle to crack or a new world to explore together.\n\n- Small groups with the same educator every week\n- A closed server with no strangers on it\n- Voice chat moderated by the educator throughout'),
    pg_temp.tr('fi', 'Minecraft-seikkailukerho',
      'Tutkitaan, rakennetaan ja ratkotaan haasteita yhdessä pienessä verkkoryhmässä.',
      'Joka viikko ryhmä lähtee uuteen seikkailuun omalla Minecraft-palvelimellamme: vuorossa on rakennushaaste, ratkaistava arvoitus tai yhdessä tutkittava uusi maailma.\n\n- Pienet ryhmät ja joka viikko sama ohjaaja\n- Suljettu palvelin, jolle ei pääse ulkopuolisia\n- Ohjaaja moderoi puhekanavaa koko ajan'),
    pg_temp.tr('sv', 'Minecraft-äventyrsklubben',
      'Utforska, bygg och lös utmaningar tillsammans i en liten grupp på nätet.',
      'Varje vecka ger sig gruppen ut på ett nytt äventyr på vår egen Minecraft-server: en byggutmaning, en gåta att lösa eller en ny värld att utforska tillsammans.\n\n- Små grupper med samma ledare varje vecka\n- En stängd server utan främlingar\n- Ledaren modererar röstchatten hela tiden'))),
  ('adventure_calm', jsonb_build_array(
    pg_temp.tr('en', 'Minecraft Adventure Club',
      'A calmer, smaller group with the same structure every week.',
      'The Minecraft Adventure Club in a smaller group, designed with neurodivergent children in mind: every session follows the same structure, the educator says what comes next before it comes, and nobody has to speak on voice chat.\n\n- At most six children\n- The same educator and the same routine every week\n- Typing in the chat is always fine instead of speaking'),
    pg_temp.tr('fi', 'Minecraft-seikkailukerho',
      'Rauhallisempi ja pienempi ryhmä, jossa kerta etenee joka viikko samalla tavalla.',
      'Minecraft-seikkailukerho pienemmässä ryhmässä, suunniteltu erityisesti neuroepätyypillisiä lapsia ajatellen: kerta etenee joka viikko samalla rakenteella, ohjaaja kertoo etukäteen, mitä seuraavaksi tehdään, eikä kenenkään tarvitse puhua puhekanavalla.\n\n- Enintään kuusi lasta\n- Joka viikko sama ohjaaja ja sama rytmi\n- Puhumisen sijaan voi aina kirjoittaa chattiin'),
    pg_temp.tr('sv', 'Minecraft-äventyrsklubben',
      'En lugnare, mindre grupp med samma upplägg varje vecka.',
      'Minecraft-äventyrsklubben i en mindre grupp, utformad med neurodivergenta barn i åtanke: varje träff följer samma upplägg, ledaren berättar vad som kommer härnäst och ingen behöver prata i röstchatten.\n\n- Högst sex barn\n- Samma ledare och samma rutin varje vecka\n- Det går alltid bra att skriva i stället för att prata'))),
  ('adventure_studio', jsonb_build_array(
    pg_temp.tr('en', 'Minecraft Adventure Club',
      'Explore, build and solve challenges together, side by side at the studio.',
      'The Minecraft Adventure Club in person: the group meets at our Kamppi studio once a week, plays on the studio''s computers and takes on a new adventure together, with the educator in the room.'),
    pg_temp.tr('fi', 'Minecraft-seikkailukerho',
      'Tutkitaan, rakennetaan ja ratkotaan haasteita yhdessä, vierekkäin studiolla.',
      'Minecraft-seikkailukerho paikan päällä: ryhmä kokoontuu kerran viikossa Kampin studiollamme, pelaa studion koneilla ja lähtee yhdessä uuteen seikkailuun ohjaajan ollessa samassa tilassa.'))),
  ('game_makers', jsonb_build_array(
    pg_temp.tr('en', 'Roblox Game Makers',
      'Design, build and script your own Roblox games.',
      'From the first part to a published game: the group learns Roblox Studio step by step and plays each other''s games at the end of every session.'),
    pg_temp.tr('fi', 'Roblox-pelintekijät',
      'Suunnittele, rakenna ja ohjelmoi omia Roblox-pelejä.',
      'Ensimmäisestä palikasta julkaistuun peliin: ryhmä opettelee Roblox Studion käytön askel kerrallaan ja pelaa toistensa pelejä jokaisen kerran lopuksi.'))),
  ('coding', jsonb_build_array(
    pg_temp.tr('en', 'Coding with Minecraft',
      'First steps in programming with Minecraft Education''s code builder.',
      'Children learn the basics of programming by letting the game do the work: loops build towers, conditions open doors and functions plant whole forests.'),
    pg_temp.tr('fi', 'Ohjelmointia Minecraftilla',
      'Ensiaskeleet ohjelmointiin Minecraft Educationin koodityökalulla.',
      'Lapset oppivat ohjelmoinnin perusteet antamalla pelin tehdä työn: silmukat rakentavat torneja, ehtolauseet avaavat ovia ja funktiot istuttavat kokonaisia metsiä.'),
    pg_temp.tr('sv', 'Programmering med Minecraft',
      'De första stegen i programmering med Minecraft Educations kodverktyg.',
      'Barnen lär sig grunderna i programmering genom att låta spelet göra jobbet: loopar bygger torn, villkor öppnar dörrar och funktioner planterar hela skogar.'))),
  ('teen_studio', jsonb_build_array(
    pg_temp.tr('en', 'Teen Game Studio',
      'For teenagers who want to make games, not only play them.',
      'A relaxed weekly session for 13 to 17-year-olds: game ideas, level design and playtesting, with a small team project running through the term.'),
    pg_temp.tr('fi', 'Nuorten pelistudio',
      'Nuorille, jotka haluavat tehdä pelejä eivätkä vain pelata niitä.',
      'Rento viikkotapaaminen 13–17-vuotiaille: peli-ideoita, kenttäsuunnittelua ja testipelaamista sekä pieni tiimiprojekti koko kauden ajan.'))),
  ('server_pass', jsonb_build_array(
    pg_temp.tr('en', 'Minecraft Server Pass',
      'A month of open evenings on our moderated Minecraft server.',
      'No lessons and no group to keep up with: for a month the pass lets your child onto our moderated server on its open evenings, to play with friends somewhere safe. Our team keeps an eye on the server and its chat.'),
    pg_temp.tr('fi', 'Minecraft-palvelinpassi',
      'Kuukausi avoimia iltoja valvotulla Minecraft-palvelimellamme.',
      'Ei oppitunteja eikä ryhmää, jonka tahdissa pitää pysyä: passilla lapsesi pääsee kuukauden ajan valvotulle palvelimellemme sen avoimina iltoina pelaamaan kavereiden kanssa turvallisessa paikassa. Tiimimme pitää silmällä palvelinta ja sen chattia.'))),
  ('fortnite_build', jsonb_build_array(
    pg_temp.tr('en', 'Fortnite Build Club',
      'Building and level design in Fortnite Creative. Finished.',
      'A term of building maps together in Fortnite Creative and playing them at the end of each session.'),
    pg_temp.tr('fi', 'Fortnite-rakennuskerho',
      'Rakentamista ja kenttäsuunnittelua Fortnite Creativessa. Päättynyt.',
      'Kauden verran karttojen rakentamista yhdessä Fortnite Creativessa ja niiden pelaamista jokaisen kerran lopuksi.'))),
  ('winter_camp', jsonb_build_array(
    pg_temp.tr('en', 'Minecraft Winter Camp',
      'Winter holiday days of building at the studio, from ten to three.',
      'A small group spends the winter holiday building one big shared world, with a new challenge every morning and a show-and-tell every afternoon. Bring a packed lunch; snacks and drinks are on us.'),
    pg_temp.tr('fi', 'Minecraft-talvileiri',
      'Talviloman rakennuspäiviä studiolla kymmenestä kolmeen.',
      'Pieni ryhmä rakentaa talviloman aikana yhden ison yhteisen maailman. Joka aamu on uusi haaste, ja joka iltapäivä esitellään, mitä on saatu aikaan. Ota omat eväät mukaan, välipalan ja juotavaa saat meiltä.'))),
  ('creator_camp', jsonb_build_array(
    pg_temp.tr('en', 'Roblox Creator Camp',
      'Make a Roblox game of your own over the winter holiday, online.',
      'Three hours a day online with an educator. By the last day every child has a small game of their own to share with friends and family.'),
    pg_temp.tr('fi', 'Roblox-tekijäleiri',
      'Tee oma Roblox-peli talviloman aikana verkossa.',
      'Kolme tuntia päivässä verkossa ohjaajan kanssa. Viimeisenä päivänä jokaisella on oma pieni peli, jonka voi jakaa kavereille ja perheelle.'))),
  ('taster', jsonb_build_array(
    pg_temp.tr('en', 'Minecraft Taster Session',
      'A free hour online to try a club session before signing up.',
      'Meet an educator and a few other children on our server and see what a club session is like. Free, and nothing to commit to.'),
    pg_temp.tr('fi', 'Minecraft-maistiainen',
      'Maksuton tunti verkossa: kokeile kerhokertaa ennen ilmoittautumista.',
      'Tapaa ohjaaja ja muutama muu lapsi palvelimellamme ja katso, millainen kerhokerta on. Maksuton, eikä sido mihinkään.'))),
  ('workshop_fr', jsonb_build_array(
    pg_temp.tr('en', 'Roblox Studio Workshop',
      'Ninety minutes of making your first Roblox game, free, with an educator.',
      'A free small-group workshop at the Maison des Jeux Numériques: build a level in Roblox Studio, test it together and show it off at the end. Computers provided.'),
    pg_temp.tr('fr', 'Atelier Roblox Studio',
      'Une heure et demie pour créer ton premier jeu Roblox, gratuitement, avec un animateur.',
      'Un atelier gratuit en petit groupe à la Maison des Jeux Numériques : construis un niveau dans Roblox Studio, testez-le ensemble et présente-le à la fin. Ordinateurs fournis.'))),
  ('parents_fr', jsonb_build_array(
    pg_temp.tr('en', 'Parents'' Workshop: Gaming as a Family',
      'Understand the games your children play, and talk about them together.',
      'A workshop for parents: what children actually do in Minecraft and Roblox, what the age ratings say, and how to agree on rules that last.'),
    pg_temp.tr('fr', 'Atelier parents : jouer en famille',
      'Comprendre les jeux de vos enfants et en parler ensemble.',
      'Un atelier pour les parents : ce que les enfants font vraiment dans Minecraft et Roblox, ce que disent les classifications d''âge et comment fixer des règles qui tiennent.'))),
  ('parents_roblox', jsonb_build_array(
    pg_temp.tr('en', 'Parents'' Evening: Roblox Explained',
      'An online evening for parents on what children do in Roblox and how to keep it safe.',
      'How Roblox works, what is bought inside its games and which settings are worth getting right, with time for questions at the end.'),
    pg_temp.tr('fi', 'Vanhempainilta: Roblox tutuksi',
      'Verkkoilta vanhemmille siitä, mitä lapset Robloxissa tekevät ja miten pelata turvallisesti.',
      'Käydään läpi, miten Roblox toimii, mitä peleissä ostetaan ja mitkä asetukset kannattaa laittaa kuntoon. Lopuksi on aikaa kysymyksille.'))),
  ('school_minecraft', jsonb_build_array(
    pg_temp.tr('en', 'School Minecraft Club',
      'An after-school Minecraft Education club. Free to families.',
      'One afternoon a week at school: building projects, teamwork and a little coding in Minecraft Education, paid for by the city.'),
    pg_temp.tr('fi', 'Koulun Minecraft-kerho',
      'Koulun iltapäiväkerho Minecraft Educationin parissa. Perheille maksuton.',
      'Kerran viikossa iltapäivällä koululla: rakennusprojekteja, yhteistyötä ja vähän ohjelmointia Minecraft Educationissa, kaupungin kustantamana.'),
    pg_temp.tr('sv', 'Skolans Minecraft-klubb',
      'En eftermiddagsklubb med Minecraft Education i skolan. Gratis för familjer.',
      'En eftermiddag i veckan i skolan: byggprojekt, samarbete och lite programmering i Minecraft Education, betalt av staden.'))),
  ('school_roblox', jsonb_build_array(
    pg_temp.tr('en', 'School Roblox Club',
      'An after-school club for building games in Roblox Studio. Free to families.',
      'One afternoon a week the group builds and tests its own Roblox games, paid for by the city.'),
    pg_temp.tr('fi', 'Koulun Roblox-kerho',
      'Iltapäiväkerho pelien rakentamiseen Roblox Studiossa. Perheille maksuton.',
      'Kerran viikossa iltapäivällä ryhmä rakentaa ja testaa omia Roblox-pelejään, kaupungin kustantamana.'),
    pg_temp.tr('sv', 'Skolans Roblox-klubb',
      'En eftermiddagsklubb för att bygga spel i Roblox Studio. Gratis för familjer.',
      'En eftermiddag i veckan bygger och testar gruppen egna Roblox-spel, betalt av staden.'))),
  ('school_design', jsonb_build_array(
    pg_temp.tr('en', 'School Game Design Club',
      'From a paper prototype to a playable game, after school. Free to families.',
      'The group designs its games on paper first, then builds and playtests them, one afternoon a week at school, paid for by the city.'),
    pg_temp.tr('fi', 'Koulun pelisuunnittelukerho',
      'Paperiprototyypistä pelattavaksi peliksi koulupäivän jälkeen. Perheille maksuton.',
      'Ryhmä suunnittelee pelinsä ensin paperilla ja sitten rakentaa ja testaa ne, kerran viikossa iltapäivällä koululla, kaupungin kustantamana.'),
    pg_temp.tr('sv', 'Skolans speldesignklubb',
      'Från pappersprototyp till spelbart spel efter skolan. Gratis för familjer.',
      'Gruppen designar sina spel först på papper och bygger och testar dem sedan, en eftermiddag i veckan i skolan, betalt av staden.'))),
  ('youth_esports', jsonb_build_array(
    pg_temp.tr('en', 'Youth Centre Esports Club',
      'Team play and fair play at the youth centre. Free to families.',
      'Coached team games once a week at the youth centre, paid for by the city, with as much attention on playing fair as on playing well.'),
    pg_temp.tr('fi', 'Nuorisotalon e-urheilukerho',
      'Joukkuepelaamista ja reilua peliä nuorisotalolla. Perheille maksuton.',
      'Valmennettuja joukkuepelejä kerran viikossa nuorisotalolla, kaupungin kustantamana. Reilu peli on yhtä tärkeää kuin hyvä peli.'),
    pg_temp.tr('sv', 'Ungdomsgårdens e-sportklubb',
      'Lagspel och schysst spel på ungdomsgården. Gratis för familjer.',
      'Lagspel med tränare en gång i veckan på ungdomsgården, betalt av staden. Att spela schysst är lika viktigt som att spela bra.'))),
  ('youth_creator', jsonb_build_array(
    pg_temp.tr('en', 'Youth Centre Creator Club',
      'Videos, thumbnails and streams, made together at the youth centre. Free to families.',
      'A weekly club for making content, paid for by the city: filming and editing gameplay videos, designing thumbnails and trying out a safe practice stream.'),
    pg_temp.tr('fi', 'Nuorisotalon sisällöntuotantokerho',
      'Videoita, kansikuvia ja striimejä yhdessä nuorisotalolla. Perheille maksuton.',
      'Viikkokerho sisällön tekemiseen, kaupungin kustantamana: pelivideoiden kuvaamista ja editointia, kansikuvien suunnittelua ja turvallinen harjoitusstriimi.'),
    pg_temp.tr('sv', 'Ungdomsgårdens kreatörsklubb',
      'Videor, miniatyrbilder och streamar tillsammans på ungdomsgården. Gratis för familjer.',
      'En klubb varje vecka för att skapa innehåll, betald av staden: filma och redigera spelvideor, designa miniatyrbilder och prova en trygg övningsstream.')));

-- One product through the admin RPC, and its row in `shop_breadth`. Every
-- one is listed and carries one EUR price (0 when it charges nothing); the
-- audience is the children unless the product is for parents, who have no
-- ages. Called under the admin's claims.
CREATE FUNCTION pg_temp.shop_product(
  p_copy text, p_type public.product_type, p_billing public.billing_mode,
  p_topic public.product_topic, p_lang public.spoken_language,
  p_delivery public.delivery_mode, p_location uuid, p_tz text,
  p_opens timestamptz, p_start date, p_end date,
  p_min integer, p_max integer, p_tag public.product_tag,
  p_seats integer, p_slots jsonb, p_price integer, p_gedu_fee integer,
  p_gedu text, p_taken integer, p_waitlisted integer DEFAULT 0,
  p_for_parents boolean DEFAULT false, p_muni_fee integer DEFAULT NULL,
  p_customer text DEFAULT NULL
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  v_id := public.create_product(
    p_type, p_billing, (SELECT translations FROM shop_copy WHERE copy = p_copy),
    p_topic, p_lang, p_delivery, p_tz, p_opens, NOT p_for_parents, p_for_parents,
    p_min_age => p_min, p_max_age => p_max, p_is_visible => true,
    p_location_id => p_location,
    p_start_date => p_start, p_end_date => p_end,
    p_seat_count => p_seats, p_schedule_slots => p_slots,
    p_prices => jsonb_build_array(jsonb_build_object('currency', 'eur', 'price_cents', p_price)),
    p_primary_gedu_fee_cents => p_gedu_fee,
    p_municipality_fee_cents => p_muni_fee,
    p_tag => p_tag,
    p_invoice_customer_id => (SELECT id FROM public.invoice_customers
                               WHERE fennoa_customer_no = p_customer));
  INSERT INTO shop_breadth VALUES (
    v_id, p_taken, p_waitlisted, p_gedu || '@example.com',
    CASE p_lang WHEN 'fi' THEN 'Ryhmä A' WHEN 'sv' THEN 'Grupp A'
                WHEN 'fr' THEN 'Groupe A' ELSE 'Group A' END);
END;
$$;

-- The venues, the products and their groups, on the admin's session.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

INSERT INTO public.locations (name, type, parent_id, country_code)
SELECT v.name, 'site'::public.location_type, m.id, v.country
  FROM (VALUES
    ('Tähtikallion koulu',            'Helsinki', 'FI'),
    ('Merituulen koulu',              'Helsinki', 'FI'),
    ('Kuusiniemen koulu',             'Helsinki', 'FI'),
    ('Lehtorinteen koulu',            'Helsinki', 'FI'),
    ('Havsdals svenska skola',        'Helsinki', 'FI'),
    ('Nuorisotalo Kipinä',            'Helsinki', 'FI'),
    ('Nuorisotalo Pajakulma',         'Helsinki', 'FI'),
    ('Lakeview International School', 'Helsinki', 'FI'),
    ('Kivikummun koulu',              'Espoo',    'FI'),
    ('Lehtovaaran koulu',             'Espoo',    'FI'),
    ('Nuorisotila Aallokko',          'Espoo',    'FI'),
    ('Maison des Jeux Numériques',    'Lyon',     'FR')
  ) AS v(name, municipality, country)
  JOIN public.locations m
    ON m.name = v.municipality AND m.type = 'municipality'
   AND m.country_code = v.country AND m.geonames_id IS NOT NULL;

INSERT INTO public.site_details (location_id, address, notes)
SELECT l.id, v.address, v.notes
  FROM (VALUES
    ('Tähtikallion koulu', 'Tähtikalliontie 4, 00840 Helsinki',
     'Computer room 2, first floor. Sign in at the school office.'),
    ('Merituulen koulu', 'Merituulentie 12, 00980 Helsinki',
     'The library, through the main entrance and left.'),
    ('Kuusiniemen koulu', 'Kuusiniemenkuja 2, 00650 Helsinki',
     'Room B104. The laptops are in the trolley by the door.'),
    ('Lehtorinteen koulu', 'Lehtorinne 7, 00760 Helsinki',
     'Computer room on the ground floor, beside the gym.'),
    ('Havsdals svenska skola', 'Havsdalsvägen 3, 00570 Helsingfors',
     'Datasalen, andra våningen.'),
    ('Nuorisotalo Kipinä', 'Kipinäkatu 9, 00510 Helsinki',
     'The gaming room upstairs. The youth worker on duty has the keys.'),
    ('Nuorisotalo Pajakulma', 'Pajakulma 1, 00700 Helsinki',
     'Entrance from the yard. Consoles and PCs are in the back room.'),
    ('Lakeview International School', 'Järvinäkymä 5, 00330 Helsinki',
     'ICT room 3. Visitors sign in at reception.'),
    ('Kivikummun koulu', 'Kivikumpu 3, 02230 Espoo',
     'Computer room, second floor.'),
    ('Lehtovaaran koulu', 'Lehtovaarantie 6, 02760 Espoo',
     'The school library. Ask the caretaker for the laptop cabinet.'),
    ('Nuorisotila Aallokko', 'Aallokonkuja 2, 02320 Espoo',
     'Downstairs gaming room; the door code is with the youth worker.'),
    ('Maison des Jeux Numériques', '14 rue des Artisans, 69007 Lyon',
     'Salle 2, au premier étage. Accueil au rez-de-chaussée.')
  ) AS v(name, address, notes)
  JOIN public.locations l ON l.name = v.name AND l.type = 'site';

-- Two more Gedus may run the neuroinclusive copies.
SELECT public.set_gedu_qualification(
  (SELECT id FROM public.profiles WHERE email = e), 'neuroinclusive', true)
  FROM unnest(ARRAY['aino.virtanen@example.com', 'veera.laaksonen@example.com']) AS e;

DO $$
DECLARE
  v_tz     text := 'Europe/Helsinki';
  -- This week's Monday, which every term below is counted from.
  v_mon    date := date_trunc('week', current_date)::date;
  v_run    date := date_trunc('week', current_date)::date - 35;
  v_next   date := date_trunc('week', current_date)::date + 35;
  -- The school clubs' term: a week into the current quarter, through the
  -- spring; the spring intake starts six weeks on.
  v_term   date := (date_trunc('quarter', current_date) + interval '7 days')::date;
  v_spring date := date_trunc('week', current_date)::date + 42;
  v_term_end date := date_trunc('week', current_date)::date + 180;
  -- The next Saturday after today.
  v_sat    date := current_date + 7 - (EXTRACT(ISODOW FROM current_date)::integer + 1) % 7;
  -- The winter holiday: the Monday about ten weeks on, and the week after.
  v_break  date := date_trunc('week', current_date + 70)::date;
  v_fr_day date := current_date + 7 - (EXTRACT(ISODOW FROM current_date)::integer + 1) % 7 + 35;
  v_studio uuid := (SELECT id FROM public.locations
                     WHERE type = 'site' AND name = 'Sogverse-studio, Kamppi');
  v_lyon   uuid := (SELECT id FROM public.locations
                     WHERE type = 'site' AND name = 'Maison des Jeux Numériques');
  r        record;
BEGIN
  -- The weekly clubs. `phase` is running (five weeks in), next_term (starts
  -- in five weeks, open now), opens_later (the same, registration a few days
  -- off) or ended.
  FOR r IN SELECT * FROM (VALUES
    ('adventure',        'minecraft_java',      'fi', 'online',    0,    '16:00', 90,   7,  9, 'beginner',       5900, 'running',     8,    5, 0, 'mikko.lehtinen'),
    ('adventure',        'minecraft_java',      'fi', 'online',    0,    '18:00', 90,   9, 12, NULL,             5900, 'running',     8,    8, 2, 'joonas.heinonen'),
    ('adventure',        'minecraft_java',      'sv', 'online',    1,    '16:00', 90,   7,  9, NULL,             5900, 'running',     8,    3, 0, 'sofia.nieminen'),
    ('adventure_calm',   'minecraft_java',      'fi', 'online',    1,    '17:30', 90,   9, 12, 'neuroinclusive', 8900, 'running',     6,    6, 1, 'aino.virtanen'),
    ('adventure',        'minecraft_java',      'en', 'online',    2,    '16:00', 90,   9, 12, NULL,             5900, 'running',     8,    4, 0, 'lucas.moreau'),
    ('adventure_calm',   'minecraft_java',      'fi', 'online',    2,    '18:00', 90,   7,  9, 'neuroinclusive', 8900, 'next_term',   6,    2, 0, 'veera.laaksonen'),
    ('adventure',        'minecraft_java',      'fi', 'online',    3,    '16:30', 90,   7,  9, 'beginner',       5900, 'running',     8,    6, 0, 'ronja.kallio'),
    ('adventure',        'minecraft_java',      'en', 'online',    3,    '18:00', 90,   7,  9, 'beginner',       5900, 'next_term',   8,    1, 0, 'ben.carter'),
    ('adventure',        'minecraft_java',      'sv', 'online',    4,    '16:00', 90,   9, 12, NULL,             5900, 'opens_later', 8,    0, 0, 'sofia.nieminen'),
    ('adventure',        'minecraft_java',      'fi', 'online',    4,    '17:30', 90,   9, 12, NULL,             5900, 'running',     8,    4, 0, 'mikko.lehtinen'),
    ('adventure_studio', 'minecraft_java',      'fi', 'in_person', 1,    '17:00', 90,   7,  9, NULL,             6900, 'running',     10,   5, 0, 'tuomas.rautio'),
    ('adventure_studio', 'minecraft_java',      'fi', 'in_person', 3,    '17:00', 90,   9, 12, NULL,             6900, 'running',     10,   7, 0, 'joonas.heinonen'),
    ('game_makers',      'roblox_studio',       'fi', 'online',    0,    '17:00', 90,  10, 13, NULL,             5900, 'running',     8,    4, 0, 'ronja.kallio'),
    ('game_makers',      'roblox_studio',       'en', 'online',    2,    '17:00', 90,  10, 13, NULL,             5900, 'running',     8,    3, 0, 'ben.carter'),
    ('game_makers',      'roblox_studio',       'fi', 'online',    5,    '10:00', 120, 12, 15, 'advanced',       6500, 'next_term',   8,    2, 0, 'veera.laaksonen'),
    ('coding',           'minecraft_education', 'fi', 'online',    1,    '16:00', 60,   8, 11, NULL,             5900, 'running',     8,    5, 0, 'aino.virtanen'),
    ('coding',           'minecraft_education', 'sv', 'online',    3,    '16:00', 60,   8, 11, NULL,             5900, 'running',     8,    2, 0, 'niklas.holmberg'),
    ('teen_studio',      'game_studio',         'en', 'online',    4,    '18:00', 90,  13, 17, NULL,             5900, 'running',     10,   3, 0, 'priya.nair'),
    ('server_pass',      'minecraft_java',      'fi', 'online',    2,    '17:00', 180,  7, 17, NULL,             1500, 'running',     NULL, 9, 0, 'mikko.lehtinen'),
    ('fortnite_build',   'fortnite',            'en', 'online',    4,    '17:00', 90,  10, 14, NULL,             5900, 'ended',       10,   0, 0, 'lucas.moreau')
  ) AS t(copy, topic, lang, delivery, weekday, starts, minutes, min_age, max_age, tag,
         price, phase, seats, taken, waits, gedu)
  LOOP
    PERFORM pg_temp.shop_product(
      p_copy => r.copy, p_type => 'consumer_club', p_billing => 'paid',
      p_topic => r.topic::public.product_topic, p_lang => r.lang::public.spoken_language,
      p_delivery => r.delivery::public.delivery_mode,
      p_location => CASE WHEN r.delivery = 'online' THEN NULL ELSE v_studio END,
      p_tz => v_tz,
      p_opens => CASE r.phase WHEN 'running'     THEN now() - interval '50 days'
                              WHEN 'ended'       THEN now() - interval '170 days'
                              WHEN 'opens_later' THEN now() + interval '5 days'
                              ELSE now() - interval '6 days' END,
      p_start => CASE r.phase WHEN 'running' THEN v_run
                              WHEN 'ended'   THEN v_mon - 150
                              ELSE v_next END,
      p_end => CASE WHEN r.phase = 'ended' THEN current_date - 14 END,
      p_min => r.min_age, p_max => r.max_age, p_tag => r.tag::public.product_tag,
      p_seats => r.seats, p_slots => pg_temp.weekly(r.weekday, r.starts, r.minutes),
      p_price => r.price, p_gedu_fee => 6000,
      p_gedu => r.gedu, p_taken => r.taken, p_waitlisted => r.waits);
  END LOOP;

  -- The winter-holiday camps: the first run Monday to Thursday, the second
  -- Monday to Wednesday of the week after, each priced by its length.
  FOR r IN SELECT * FROM (VALUES
    ('winter_camp',  'minecraft_java', 'fi', 'in_person', 1, 21900, 14, 14, 'tuomas.rautio'),
    ('winter_camp',  'minecraft_java', 'fi', 'in_person', 2, 16900, 14,  6, 'tuomas.rautio'),
    ('winter_camp',  'minecraft_java', 'en', 'in_person', 1, 21900, 14,  4, 'ben.carter'),
    ('winter_camp',  'minecraft_java', 'en', 'in_person', 2, 16900, 14,  2, 'ben.carter'),
    ('creator_camp', 'roblox_studio',  'fi', 'online',    1, 14900, 10,  5, 'ronja.kallio'),
    ('creator_camp', 'roblox_studio',  'fi', 'online',    2, 11900, 10,  3, 'ronja.kallio'),
    ('creator_camp', 'roblox_studio',  'en', 'online',    1, 14900, 10,  2, 'lucas.moreau'),
    ('creator_camp', 'roblox_studio',  'en', 'online',    2, 11900, 10,  1, 'lucas.moreau')
  ) AS t(copy, topic, lang, delivery, run, price, seats, taken, gedu)
  LOOP
    PERFORM pg_temp.shop_product(
      p_copy => r.copy, p_type => 'camp', p_billing => 'paid',
      p_topic => r.topic::public.product_topic, p_lang => r.lang::public.spoken_language,
      p_delivery => r.delivery::public.delivery_mode,
      p_location => CASE WHEN r.delivery = 'online' THEN NULL ELSE v_studio END,
      p_tz => v_tz, p_opens => now() - interval '3 days',
      p_start => v_break + (r.run - 1) * 7,
      p_end => v_break + (r.run - 1) * 7 + CASE r.run WHEN 1 THEN 3 ELSE 2 END,
      p_min => CASE r.copy WHEN 'winter_camp' THEN 8 ELSE 9 END,
      p_max => CASE r.copy WHEN 'winter_camp' THEN 12 ELSE 13 END,
      p_tag => NULL, p_seats => r.seats,
      p_slots => (SELECT jsonb_agg(jsonb_build_object(
                     'weekday', d, 'start_time', '10:00',
                     'duration_minutes', CASE r.delivery WHEN 'online' THEN 180 ELSE 300 END))
                    FROM generate_series(0, CASE r.run WHEN 1 THEN 3 ELSE 2 END) d),
      p_price => r.price,
      p_gedu_fee => CASE r.delivery WHEN 'online' THEN 20000 ELSE 30000 END,
      p_gedu => r.gedu, p_taken => r.taken);
  END LOOP;

  -- The events, each on one date, its slot on that date's weekday. The
  -- tasters run on the next four Saturdays; the French day five weeks after
  -- the first, in four slots and a parents' workshop that evening; the
  -- parents' evening on the Tuesday after next.
  FOR r IN SELECT * FROM (VALUES
    ('taster',         'minecraft_java', 'fi', 'online',    'Europe/Helsinki', v_sat,      '11:00', 60,  7,    12,   0,    10, 10, 'joonas.heinonen', false),
    ('taster',         'minecraft_java', 'en', 'online',    'Europe/Helsinki', v_sat,      '13:00', 60,  7,    12,   0,    10,  4, 'ben.carter',      false),
    ('taster',         'minecraft_java', 'fi', 'online',    'Europe/Helsinki', v_sat + 7,  '11:00', 60,  7,    12,   0,    10,  6, 'joonas.heinonen', false),
    ('taster',         'minecraft_java', 'en', 'online',    'Europe/Helsinki', v_sat + 7,  '13:00', 60,  7,    12,   0,    10,  2, 'ben.carter',      false),
    ('taster',         'minecraft_java', 'fi', 'online',    'Europe/Helsinki', v_sat + 14, '11:00', 60,  7,    12,   0,    10,  3, 'joonas.heinonen', false),
    ('taster',         'minecraft_java', 'en', 'online',    'Europe/Helsinki', v_sat + 14, '13:00', 60,  7,    12,   0,    10,  1, 'ben.carter',      false),
    ('taster',         'minecraft_java', 'fi', 'online',    'Europe/Helsinki', v_sat + 21, '11:00', 60,  7,    12,   0,    10,  1, 'joonas.heinonen', false),
    ('taster',         'minecraft_java', 'en', 'online',    'Europe/Helsinki', v_sat + 21, '13:00', 60,  7,    12,   0,    10,  0, 'ben.carter',      false),
    ('workshop_fr',    'roblox_studio',  'fr', 'in_person', 'Europe/Paris',    v_fr_day,   '10:00', 90,  13,   17,   0,    10,  3, 'lucas.moreau',    false),
    ('workshop_fr',    'roblox_studio',  'fr', 'in_person', 'Europe/Paris',    v_fr_day,   '11:45', 90,  13,   17,   0,    10,  5, 'lucas.moreau',    false),
    ('workshop_fr',    'roblox_studio',  'fr', 'in_person', 'Europe/Paris',    v_fr_day,   '14:00', 90,  13,   17,   0,    10,  2, 'lucas.moreau',    false),
    ('workshop_fr',    'roblox_studio',  'fr', 'in_person', 'Europe/Paris',    v_fr_day,   '15:45', 90,  13,   17,   0,    10,  0, 'lucas.moreau',    false),
    ('parents_fr',     'game_studio',    'fr', 'in_person', 'Europe/Paris',    v_fr_day,   '17:30', 90,  NULL, NULL, 0,    30,  3, 'lucas.moreau',    true),
    ('parents_roblox', 'roblox_studio',  'fi', 'online',    'Europe/Helsinki', v_mon + 15, '18:30', 90,  NULL, NULL, 0,    80,  6, 'sofia.nieminen',  true)
  ) AS t(copy, topic, lang, delivery, tz, day, starts, minutes, min_age, max_age,
         price, seats, taken, gedu, for_parents)
  LOOP
    PERFORM pg_temp.shop_product(
      p_copy => r.copy, p_type => 'event',
      p_billing => CASE WHEN r.price = 0 THEN 'free' ELSE 'paid' END::public.billing_mode,
      p_topic => r.topic::public.product_topic, p_lang => r.lang::public.spoken_language,
      p_delivery => r.delivery::public.delivery_mode,
      p_location => CASE WHEN r.delivery = 'online' THEN NULL ELSE v_lyon END,
      p_tz => r.tz, p_opens => now() - interval '10 days',
      p_start => r.day, p_end => r.day,
      p_min => r.min_age, p_max => r.max_age, p_tag => NULL, p_seats => r.seats,
      p_slots => pg_temp.weekly(EXTRACT(ISODOW FROM r.day)::integer - 1, r.starts, r.minutes),
      p_price => r.price,
      p_gedu_fee => CASE WHEN r.for_parents THEN 12000 WHEN r.price = 0 THEN 3000 ELSE 9000 END,
      p_gedu => r.gedu, p_taken => r.taken, p_for_parents => r.for_parents);
  END LOOP;

  -- The school clubs. `phase` is term (from a week into the quarter), spring
  -- (open now, starting six weeks on) or opens_later (the spring intake,
  -- registration a few days off). Espoo's are invoiced to its customer.
  FOR r IN SELECT * FROM (VALUES
    ('Tähtikallion koulu',            'school_minecraft', 'minecraft_education', 'fi', 0, '14:00', 60,  7,  9, NULL,             'term',        14,  6, 0, 'joonas.heinonen'),
    ('Tähtikallion koulu',            'school_minecraft', 'minecraft_education', 'fi', 2, '14:00', 60,  9, 12, NULL,             'term',        14,  9, 0, 'joonas.heinonen'),
    ('Tähtikallion koulu',            'school_roblox',    'roblox_studio',       'fi', 3, '14:30', 60, 10, 12, NULL,             'term',        12,  5, 0, 'joonas.heinonen'),
    ('Tähtikallion koulu',            'school_design',    'game_studio',         'fi', 1, '14:00', 60,  9, 12, NULL,             'term',        12,  4, 0, 'joonas.heinonen'),
    ('Merituulen koulu',              'school_minecraft', 'minecraft_education', 'fi', 1, '14:00', 60,  7,  9, NULL,             'term',        10, 10, 0, 'mikko.lehtinen'),
    ('Merituulen koulu',              'school_minecraft', 'minecraft_education', 'fi', 3, '14:00', 60,  9, 12, NULL,             'term',        14,  7, 0, 'mikko.lehtinen'),
    ('Merituulen koulu',              'school_roblox',    'roblox_studio',       'fi', 0, '14:30', 60, 10, 12, NULL,             'term',        12,  3, 0, 'mikko.lehtinen'),
    ('Kuusiniemen koulu',             'school_minecraft', 'minecraft_education', 'fi', 0, '13:30', 60,  7,  9, 'beginner',       'term',        14,  4, 0, 'tuomas.rautio'),
    ('Kuusiniemen koulu',             'school_minecraft', 'minecraft_education', 'fi', 2, '13:30', 60,  9, 12, NULL,             'term',        14,  8, 0, 'tuomas.rautio'),
    ('Kuusiniemen koulu',             'school_design',    'game_studio',         'fi', 4, '13:30', 60, 10, 12, NULL,             'term',        12,  3, 0, 'tuomas.rautio'),
    ('Kuusiniemen koulu',             'school_roblox',    'roblox_studio',       'fi', 1, '14:00', 60,  9, 12, NULL,             'term',        12,  5, 0, 'tuomas.rautio'),
    ('Lehtorinteen koulu',            'school_minecraft', 'minecraft_education', 'fi', 1, '14:15', 60,  7,  9, NULL,             'term',        14,  5, 0, 'aino.virtanen'),
    ('Lehtorinteen koulu',            'school_minecraft', 'minecraft_education', 'fi', 3, '14:15', 60,  9, 12, 'neuroinclusive', 'term',         8,  6, 0, 'aino.virtanen'),
    ('Lehtorinteen koulu',            'school_roblox',    'roblox_studio',       'fi', 2, '14:15', 60, 10, 12, NULL,             'term',        12,  4, 0, 'aino.virtanen'),
    ('Havsdals svenska skola',        'school_minecraft', 'minecraft_education', 'sv', 0, '14:00', 60,  7,  9, NULL,             'term',        12,  3, 0, 'niklas.holmberg'),
    ('Havsdals svenska skola',        'school_minecraft', 'minecraft_education', 'sv', 2, '14:00', 60,  9, 12, NULL,             'term',        12,  4, 0, 'niklas.holmberg'),
    ('Havsdals svenska skola',        'school_roblox',    'roblox_studio',       'sv', 3, '14:00', 60, 10, 12, NULL,             'term',        12,  2, 0, 'niklas.holmberg'),
    ('Havsdals svenska skola',        'school_design',    'game_studio',         'sv', 1, '14:00', 60,  9, 12, NULL,             'term',        12,  3, 0, 'niklas.holmberg'),
    ('Nuorisotalo Kipinä',            'youth_esports',    'esports',             'fi', 0, '16:00', 90, 10, 15, NULL,             'term',        14,  6, 0, 'veera.laaksonen'),
    ('Nuorisotalo Kipinä',            'youth_creator',    'creator_studio',      'fi', 2, '16:00', 90, 10, 15, NULL,             'term',        12,  4, 0, 'veera.laaksonen'),
    ('Nuorisotalo Kipinä',            'school_roblox',    'roblox_studio',       'fi', 4, '15:00', 60,  9, 12, NULL,             'term',        12,  3, 0, 'veera.laaksonen'),
    ('Nuorisotalo Kipinä',            'youth_esports',    'esports',             'fi', 3, '16:00', 90, 12, 15, NULL,             'term',        14,  4, 0, 'veera.laaksonen'),
    ('Nuorisotalo Pajakulma',         'youth_esports',    'esports',             'fi', 1, '16:00', 90, 10, 13, NULL,             'term',        10, 10, 2, 'ronja.kallio'),
    ('Nuorisotalo Pajakulma',         'youth_creator',    'creator_studio',      'fi', 2, '16:00', 90, 10, 13, NULL,             'term',        12,  5, 0, 'ronja.kallio'),
    ('Nuorisotalo Pajakulma',         'school_minecraft', 'minecraft_education', 'fi', 4, '15:00', 60,  9, 12, NULL,             'term',        14,  6, 0, 'ronja.kallio'),
    ('Lakeview International School', 'school_minecraft', 'minecraft_education', 'en', 0, '14:30', 60,  7,  9, NULL,             'term',        14,  4, 0, 'priya.nair'),
    ('Lakeview International School', 'school_minecraft', 'minecraft_education', 'en', 2, '14:30', 60,  9, 12, NULL,             'term',        14,  5, 0, 'priya.nair'),
    ('Lakeview International School', 'school_roblox',    'roblox_studio',       'en', 1, '14:30', 60, 10, 12, NULL,             'term',        12,  3, 0, 'ben.carter'),
    ('Lakeview International School', 'school_design',    'game_studio',         'en', 3, '14:30', 60,  9, 12, NULL,             'term',        12,  2, 0, 'ben.carter'),
    ('Lakeview International School', 'school_minecraft', 'minecraft_education', 'en', 4, '14:30', 60,  7,  9, NULL,             'opens_later', 14,  0, 0, 'priya.nair'),
    ('Kivikummun koulu',              'school_minecraft', 'minecraft_education', 'fi', 0, '14:00', 60,  7,  9, NULL,             'term',        14,  5, 0, 'lotta.saarinen'),
    ('Kivikummun koulu',              'school_minecraft', 'minecraft_education', 'fi', 2, '14:00', 60,  9, 12, NULL,             'term',        14,  7, 0, 'lotta.saarinen'),
    ('Kivikummun koulu',              'school_roblox',    'roblox_studio',       'fi', 3, '14:00', 60, 10, 12, NULL,             'term',        12,  4, 0, 'lotta.saarinen'),
    ('Lehtovaaran koulu',             'school_minecraft', 'minecraft_education', 'fi', 1, '14:00', 60,  7,  9, NULL,             'term',        14,  4, 0, 'lotta.saarinen'),
    ('Lehtovaaran koulu',             'school_design',    'game_studio',         'fi', 3, '14:00', 60,  9, 12, NULL,             'term',         8,  8, 0, 'tuomas.rautio'),
    ('Lehtovaaran koulu',             'school_minecraft', 'minecraft_education', 'en', 4, '13:30', 60,  9, 12, NULL,             'spring',      14,  2, 0, 'priya.nair'),
    ('Nuorisotila Aallokko',          'youth_esports',    'esports',             'fi', 0, '16:00', 90, 10, 15, NULL,             'term',        14,  5, 0, 'niklas.holmberg'),
    ('Nuorisotila Aallokko',          'youth_creator',    'creator_studio',      'fi', 2, '16:00', 90, 10, 15, NULL,             'term',        12,  3, 0, 'niklas.holmberg'),
    ('Nuorisotila Aallokko',          'school_roblox',    'roblox_studio',       'fi', 1, '16:00', 60,  9, 12, NULL,             'term',        12,  3, 0, 'niklas.holmberg'),
    ('Nuorisotila Aallokko',          'youth_esports',    'esports',             'fi', 4, '16:00', 90, 12, 15, NULL,             'term',        14,  3, 0, 'niklas.holmberg')
  ) AS t(site, copy, topic, lang, weekday, starts, minutes, min_age, max_age, tag,
         phase, seats, taken, waits, gedu)
  LOOP
    PERFORM pg_temp.shop_product(
      p_copy => r.copy, p_type => 'municipality_club', p_billing => 'external_contract',
      p_topic => r.topic::public.product_topic, p_lang => r.lang::public.spoken_language,
      p_delivery => 'in_person',
      p_location => (SELECT id FROM public.locations WHERE type = 'site' AND name = r.site),
      p_tz => v_tz,
      p_opens => CASE r.phase
                   WHEN 'term'   THEN (v_term - 28)::timestamp AT TIME ZONE v_tz
                   WHEN 'spring' THEN now() - interval '5 days'
                   ELSE now() + interval '5 days' END,
      p_start => CASE r.phase WHEN 'term' THEN v_term ELSE v_spring END,
      p_end => v_term_end,
      p_min => r.min_age, p_max => r.max_age, p_tag => r.tag::public.product_tag,
      p_seats => r.seats, p_slots => pg_temp.weekly(r.weekday, r.starts, r.minutes),
      p_price => 0, p_gedu_fee => 6000,
      p_gedu => r.gedu, p_taken => r.taken, p_waitlisted => r.waits,
      p_muni_fee => 16000,
      p_customer => CASE WHEN EXISTS (
                      SELECT 1 FROM public.locations s
                        JOIN public.locations m ON m.id = s.parent_id
                       WHERE s.type = 'site' AND s.name = r.site AND m.name = 'Espoo')
                    THEN 'F0204' END);
  END LOOP;

  -- One group each, with its Gedu, through the groups panel's RPC.
  FOR r IN SELECT * FROM shop_breadth LOOP
    PERFORM public.apply_group_changes(
      r.product_id,
      p_added_groups => jsonb_build_array(jsonb_build_object(
        'tempId', 'a', 'name', r.group_name,
        'gedus', jsonb_build_array(jsonb_build_object(
          'geduId', (SELECT id FROM public.profiles WHERE email = r.gedu),
          'role', 'primary')))));
  END LOOP;
END;
$$;

COMMIT;

-- The seats, through section 8's checkout path: each product's children in
-- a stable order of their own, of the product's ages only, or for a
-- parents' event the parents themselves. A product that cannot fill what it
-- asks for fails the build by name rather than coming up short.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  r        record;
  c        record;
  v_result jsonb;
  v_session text;
BEGIN
  FOR r IN SELECT sb.product_id, sb.taken, p.product_type, p.billing_mode,
                  p.for_parents, p.min_age, p.max_age, t.name
             FROM shop_breadth sb
             JOIN public.products p ON p.id = sb.product_id
             JOIN public.product_translations t ON t.product_id = p.id AND t.locale = 'en'
            WHERE sb.taken > 0
  LOOP
    FOR c IN
      SELECT * FROM (
        SELECT gamer_id AS participant, parent_id AS customer
          FROM shop_pool
         WHERE NOT r.for_parents AND age BETWEEN r.min_age AND r.max_age
        UNION
        SELECT parent_id, parent_id FROM shop_pool WHERE r.for_parents
      ) s
      ORDER BY md5(r.product_id::text || s.participant::text)
      LIMIT r.taken
    LOOP
      v_result := public.create_booking(
        r.product_id, c.participant, c.customer,
        CASE WHEN r.billing_mode = 'free' THEN 'free'
             WHEN r.billing_mode = 'external_contract' THEN 'external'
             WHEN r.product_type = 'consumer_club' THEN 'subscription_monthly'
             ELSE 'single_payment' END,
        'eur',
        (SELECT array_agg(document_slug) FROM public.product_required_consents
          WHERE product_id = r.product_id));
      IF v_result->>'kind' = 'full' THEN
        RAISE EXCEPTION 'rich-seed: % is full before its % seats are taken', r.name, r.taken;
      END IF;
      IF v_result->>'kind' = 'pending' THEN
        v_session := 'cs_test_' || md5(r.product_id::text || c.participant::text);
        UPDATE public.bookings
           SET stripe_checkout_session_id = v_session
         WHERE id = (v_result->>'booking_id')::uuid;
        PERFORM public.confirm_booking((v_result->>'booking_id')::uuid, v_session);
      END IF;
    END LOOP;

    IF (SELECT count(*) FROM public.seats
         WHERE product_id = r.product_id AND public.is_held_seat(ended_at)) < r.taken THEN
      RAISE EXCEPTION 'rich-seed: too few children of % to % for the % seats taken on %',
        r.min_age, r.max_age, r.taken, r.name;
    END IF;
  END LOOP;
END;
$$;

COMMIT;

-- The queues on the full ones, each parent joining for their own child, and
-- every paid seat placed in its product's one group, as an admin would.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_admin_claims text := current_setting('request.jwt.claims');
  v_queue jsonb;
  q       jsonb;
  r       record;
BEGIN
  -- Who queues, read under the admin's claims before any parent's go on.
  SELECT jsonb_agg(jsonb_build_object('product', w.product_id, 'gamer', w.gamer_id,
                                      'parent', w.parent_id) ORDER BY w.product_id, w.ord)
    INTO v_queue
    FROM (
      SELECT sb.product_id, s.gamer_id, s.parent_id,
             row_number() OVER (PARTITION BY sb.product_id
                                ORDER BY md5(sb.product_id::text || s.gamer_id::text)) AS ord,
             sb.waitlisted
        FROM shop_breadth sb
        JOIN public.products p ON p.id = sb.product_id
        JOIN shop_pool s ON s.age BETWEEN p.min_age AND p.max_age
       WHERE sb.waitlisted > 0
         AND NOT EXISTS (SELECT 1 FROM public.enrollments e
                          WHERE e.product_id = sb.product_id
                            AND e.participant_id = s.gamer_id)
    ) w
   WHERE w.ord <= w.waitlisted;

  FOR q IN SELECT * FROM jsonb_array_elements(COALESCE(v_queue, '[]'::jsonb)) LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', q->>'parent', 'role', 'authenticated')::text, true);
    PERFORM public.join_product_waitlist((q->>'product')::uuid, (q->>'gamer')::uuid);
    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;

  FOR r IN SELECT DISTINCT st.product_id
             FROM public.seats st
             JOIN shop_breadth sb ON sb.product_id = st.product_id
            WHERE st.ended_at IS NULL
              AND NOT EXISTS (SELECT 1 FROM public.seat_placements pl
                               WHERE pl.seat_id = st.id AND pl.ended_at IS NULL)
  LOOP
    PERFORM public.apply_group_changes(
      r.product_id,
      p_seat_moves => (
        SELECT jsonb_agg(jsonb_build_object(
                 'seatId', st.id,
                 'toGroupId', (SELECT g.id FROM public.product_groups g
                                WHERE g.product_id = r.product_id)))
          FROM public.seats st
         WHERE st.product_id = r.product_id AND st.ended_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM public.seat_placements pl
                            WHERE pl.seat_id = st.id AND pl.ended_at IS NULL)));
  END LOOP;
END;
$$;

COMMIT;

-- The seats moved back, as section 8 and 16.5 move the ones before them,
-- through the same pg_temp.backdate_seat, which takes the enrollment and the
-- placement along: each after its product's registration opened and after
-- its family's account did, and before the product's first day, or within a
-- club's first month, never later than an hour ago; each booking with its
-- seat. Done as the database owner, because no RPC writes a timestamp it did
-- not take itself, with the seats' and placements' triggers off around it.
BEGIN;
ALTER TABLE public.seats DISABLE TRIGGER USER;
ALTER TABLE public.seat_placements DISABLE TRIGGER USER;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT st.id, st.ended_at,
           LEAST(now() - interval '1 hour',
                 w.lo + (GREATEST(w.lo, w.hi) - w.lo)
                        * ((abs(hashtext('booked' || st.id::text)) % 1000) / 1000.0)) AS at
      FROM public.seats st
      JOIN shop_breadth sb ON sb.product_id = st.product_id
      JOIN public.products p ON p.id = st.product_id
      JOIN public.profiles c ON c.id = st.customer_id
      LEFT JOIN history_family f ON f.email = c.email
      CROSS JOIN LATERAL (
        SELECT GREATEST(p.registration_opens_at,
                        now() - make_interval(days => f.created_days - 2)) AS lo,
               LEAST(now() - interval '1 hour',
                     (p.start_date + CASE p.product_type WHEN 'consumer_club' THEN 30
                                                         ELSE 0 END)::timestamp
                       AT TIME ZONE p.timezone) AS hi
      ) w
  LOOP
    PERFORM pg_temp.backdate_seat(r.id, r.at, r.ended_at);
  END LOOP;

  UPDATE public.bookings b
     SET created_at = st.started_at
    FROM public.seats st
    JOIN shop_breadth sb ON sb.product_id = st.product_id
   WHERE b.id = st.booking_id;
END;
$$;
ALTER TABLE public.seats ENABLE TRIGGER USER;
ALTER TABLE public.seat_placements ENABLE TRIGGER USER;
COMMIT;

DO $$
DECLARE r record;
BEGIN
  RAISE NOTICE 'rich-seed: the shop''s breadth, by type, municipality and derived status';
  FOR r IN SELECT p.product_type::text || ' / '
                  || COALESCE((SELECT m.name FROM public.locations s
                                 JOIN public.locations m ON m.id = s.parent_id
                                WHERE s.id = p.location_id AND p.product_type = 'municipality_club'),
                              '-')
                  || ' / ' || public.effective_status(p.id)::text AS k,
                  count(*) || ' products, ' || sum(sb.taken) || ' seats taken' AS n
             FROM shop_breadth sb
             JOIN public.products p ON p.id = sb.product_id
            GROUP BY 1 ORDER BY 1
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;
END;
$$;

-- 16.5 Turning the clock back on what 16.3 and 16.4 wrote: the new seats'
-- bookings and ends, the past camps' dates, then the money, then the
-- accounts. Done as the database owner, because no RPC writes a timestamp
-- it did not take itself, with the seats' and placements' triggers off around
-- it, as at the end of section 8.
BEGIN;
ALTER TABLE public.seats DISABLE TRIGGER USER;
ALTER TABLE public.seat_placements DISABLE TRIGGER USER;
DO $$
DECLARE
  r         record;
  v_at      timestamptz;
  v_first   timestamptz;
  v_until   timestamptz;
  v_n       integer;
BEGIN
  -- The new seats' bookings, starts, ends and placements. A seat with no day
  -- of its own is on a section 6 club dated from the quarter rather than from
  -- today, and is booked as section 8 moves a municipality's back: in the
  -- weeks before its first day.
  FOR r IN SELECT st.id, st.booking_id, s.booked_days, s.ended_days,
                  GREATEST(p.registration_opens_at,
                           (p.start_date - 21)::timestamp AT TIME ZONE p.timezone) AS opens,
                  LEAST(now() - interval '1 hour',
                        p.start_date::timestamp AT TIME ZONE p.timezone) AS closes
             FROM history_seat s
             JOIN public.product_translations t ON t.locale = 'en' AND t.name = s.product
             JOIN public.products p ON p.id = t.product_id
             JOIN public.profiles g ON g.email = s.participant || '@gamer.example.com'
             JOIN public.seats st
               ON st.product_id = t.product_id AND st.participant_id = g.id
  LOOP
    v_at := CASE WHEN r.booked_days IS NULL
                 THEN LEAST(r.closes, r.opens + (r.closes - r.opens)
                                      * ((abs(hashtext('booked' || r.id::text)) % 1000) / 1000.0))
                 ELSE now() - make_interval(days => r.booked_days,
                                            mins => abs(hashtext(r.id::text)) % 600) END;
    PERFORM pg_temp.backdate_seat(
      r.id, v_at,
      CASE WHEN r.ended_days IS NULL THEN NULL
           ELSE now() - make_interval(days => r.ended_days,
                                      mins => abs(hashtext('ended' || r.id::text)) % 600)
      END);
    UPDATE public.bookings SET created_at = v_at WHERE id = r.booking_id;
  END LOOP;

  -- The past camps and events, back to when they ran.
  FOR r IN SELECT * FROM (VALUES
    ('Holiday Minecraft Camp',  322, 320),
    ('Esports Tournament Day',  200, 200),
    ('Game Design Summer Camp', 140, 136),
    ('Roblox Summer Camp',      112, 108)
  ) AS t(product_name, starts_days, ends_days)
  LOOP
    UPDATE public.products
       SET start_date = current_date - r.starts_days,
           end_date   = current_date - r.ends_days,
           registration_opens_at = now() - make_interval(days => r.starts_days + 50)
     WHERE id = (SELECT product_id FROM public.product_translations
                  WHERE locale = 'en' AND name = r.product_name);
  END LOOP;

  -- The money, for every paid seat a family checked out — this section's and
  -- section 8's alike.
  FOR r IN SELECT st.id, st.customer_id, st.participant_id, st.product_id,
                  st.started_at, st.ended_at, b.purchase_shape,
                  p.start_date, p.timezone, pr.price_cents,
                  COALESCE(s.sub_status, 'active') AS sub_status
             FROM public.seats st
             JOIN public.bookings b ON b.id = st.booking_id
             JOIN public.products p ON p.id = st.product_id
             JOIN public.product_prices pr ON pr.product_id = p.id AND pr.currency = 'eur'
             LEFT JOIN public.profiles g ON g.id = st.participant_id
             LEFT JOIN public.product_translations t ON t.product_id = p.id AND t.locale = 'en'
             LEFT JOIN history_seat s
               ON s.product = t.name AND s.participant || '@gamer.example.com' = g.email
            WHERE b.purchase_shape IN ('subscription_monthly', 'single_payment')
            ORDER BY st.started_at
  LOOP
    IF r.purchase_shape = 'single_payment' THEN
      INSERT INTO public.payments
        (customer_id, amount_cents, currency, purpose, stripe_payment_intent_id,
         stripe_event_id, metadata, created_at, seat_id, product_id)
      VALUES
        (r.customer_id, r.price_cents, 'eur', 'single_payment',
         'pi_seed_' || md5(r.id::text), 'evt_seed_' || md5(r.id::text),
         jsonb_build_object('gamerId', r.participant_id, 'productId', r.product_id,
                            'purchaseShape', 'single_payment', 'participationId', r.id),
         r.started_at + interval '2 minutes', r.id, r.product_id);
      CONTINUE;
    END IF;

    -- A club bought before its first day is charged nothing at checkout and
    -- first charged on that day; one bought while running, at checkout.
    v_first := GREATEST(r.started_at + interval '2 minutes',
                        (r.start_date + time '09:00') AT TIME ZONE r.timezone);
    v_until := COALESCE(r.ended_at, now());

    INSERT INTO public.family_subscriptions
      (customer_id, seat_id, stripe_subscription_id, stripe_customer_id,
       currency, status, current_period_end, cancel_at, created_at, updated_at, ended_at)
    SELECT r.customer_id, r.id, 'sub_seed_' || md5(r.id::text),
           'cus_seed_' || md5(r.customer_id::text), 'eur',
           CASE WHEN r.ended_at IS NOT NULL THEN 'cancelled' ELSE r.sub_status END,
           period.period_end,
           -- A seeded cancellation is one made in the portal, which ends the
           -- subscription at the end of its paid period.
           CASE WHEN r.ended_at IS NULL AND r.sub_status = 'canceling'
                THEN period.period_end END,
           r.started_at, COALESCE(r.ended_at, r.started_at), r.ended_at
      FROM (SELECT CASE WHEN r.ended_at IS NOT NULL THEN NULL
                        ELSE (SELECT min(v_first + make_interval(months => k))
                                FROM generate_series(0, 24) k
                               WHERE v_first + make_interval(months => k) > now()) END
                     AS period_end) AS period;

    v_n := 0;
    WHILE v_first + make_interval(months => v_n) < v_until LOOP
      INSERT INTO public.payments
        (customer_id, amount_cents, currency, purpose, stripe_invoice_id,
         stripe_event_id, metadata, created_at, seat_id, product_id)
      VALUES
        (r.customer_id, r.price_cents, 'eur', 'subscription_invoice',
         'in_seed_' || md5(r.id::text || v_n), 'evt_seed_' || md5(r.id::text || v_n),
         jsonb_build_object('stripeSubscriptionId', 'sub_seed_' || md5(r.id::text),
                            'billingReason',
                            CASE WHEN v_n = 0 AND r.started_at >= (r.start_date::timestamp AT TIME ZONE r.timezone)
                                 THEN 'subscription_create' ELSE 'subscription_cycle' END),
         v_first + make_interval(months => v_n), r.id, r.product_id);
      v_n := v_n + 1;
    END LOOP;
  END LOOP;

  -- The accounts: a new family when its row says, a family from section 1 a
  -- few days before its first booking; each child a day after its parent.
  UPDATE public.profiles p
     SET created_at = now() - make_interval(days => f.created_days,
                                            mins => abs(hashtext(p.email)) % 600)
    FROM history_family f
   WHERE f.email = p.email;

  -- The four families' waitlist places, joined a day or two after the account
  -- was opened, or when the camp's registration opened if that came later.
  -- Only the entry's creation and its join booking move: `waitlisted_at` is
  -- the place in the line, and the line stays in the order section 8 and this
  -- section joined it.
  UPDATE public.waitlist_entries w
     SET created_at = LEAST(now() - interval '1 hour',
                            GREATEST(pr.registration_opens_at,
                                     c.created_at + make_interval(days => 1,
                                       hours => abs(hashtext('line' || w.id::text)) % 20)))
    FROM public.profiles c, public.products pr, history_family f
   WHERE c.id = w.customer_id AND c.email = f.email
     AND pr.id = w.product_id;
  UPDATE public.bookings b
     SET created_at = w.created_at
    FROM public.waitlist_entries w
   WHERE b.id = w.booking_id;

  UPDATE public.profiles p
     SET created_at = v.first_booking
                      - make_interval(days => 2 + abs(hashtext(p.email)) % 12,
                                      mins => abs(hashtext('at' || p.email)) % 600)
    FROM (SELECT customer_id, min(at) AS first_booking
            FROM (SELECT customer_id, started_at AS at FROM public.seats
                  UNION ALL
                  SELECT customer_id, created_at FROM public.waitlist_entries) booked
           GROUP BY customer_id) v
   WHERE v.customer_id = p.id
     AND p.role = 'customer'
     AND p.email LIKE '%@example.com'
     AND NOT EXISTS (SELECT 1 FROM history_family f WHERE f.email = p.email);

  UPDATE public.profiles c
     SET created_at = p.created_at + interval '1 day'
    FROM public.parent_gamer pg
    JOIN public.profiles p ON p.id = pg.parent_id
   WHERE pg.gamer_id = c.id;

  UPDATE auth.users u
     SET created_at = p.created_at, updated_at = p.created_at
    FROM public.profiles p
   WHERE p.id = u.id AND p.role IN ('customer', 'gamer');
END;
$$;
ALTER TABLE public.seats ENABLE TRIGGER USER;
ALTER TABLE public.seat_placements ENABLE TRIGGER USER;
COMMIT;

-- apply_group_changes stamped 16.3's assignment periods with the moment it
-- ran, which leaves every session the seeded products already held unstaffed.
-- Backdate the periods to their product's start so the past sessions have their
-- educator — here, after 16.5 has moved the past camps and events back to when
-- they ran, so their periods reach their sessions too. Done as the database
-- owner, because no RPC writes a timestamp it did not take itself, and with the
-- period trigger off for the one statement, because a period's start never
-- moves once written: this is the seed saying when it was written, not a period
-- moving.
BEGIN;
RESET ROLE;
ALTER TABLE public.gedu_group_assignments DISABLE TRIGGER trg_validate_gedu_assignment_periods;
UPDATE public.gedu_group_assignments a
   SET started_at = LEAST(a.started_at, p.start_date::timestamp AT TIME ZONE p.timezone)
  FROM public.products p
 WHERE p.id = a.product_id;
ALTER TABLE public.gedu_group_assignments ENABLE TRIGGER trg_validate_gedu_assignment_periods;
COMMIT;

-- 16.6 Every session of the year's products and the shop's breadth (16.4a)
-- written up by the gedu who teaches it, as section 9 writes its own, so gedu
-- invoicing pays for them. The camps and events ran every day they were
-- open; the clubs every week.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_admin_claims text := current_setting('request.jwt.claims');
  grp     record;
  d       date;
  v_dates date[];
  v_n     integer;
BEGIN
  FOR grp IN
    SELECT g.id AS group_id, a.gedu_id, p.start_date, p.end_date,
           array_agg(s.weekday) AS weekdays
      FROM public.product_groups g
      JOIN public.products p ON p.id = g.product_id
      JOIN public.product_translations t ON t.product_id = p.id AND t.locale = 'en'
      JOIN public.gedu_group_assignments a ON a.group_id = g.id AND a.role = 'primary'
      JOIN public.schedule_slots s ON s.product_id = p.id
     WHERE t.name IN ('Minecraft Survival Club', 'Roblox Obby Club',
                      'Holiday Minecraft Camp', 'Esports Tournament Day',
                      'Game Design Summer Camp', 'Roblox Summer Camp',
                      'School Year Game Club', 'After-School Esports Club')
        OR p.id IN (SELECT product_id FROM shop_breadth)
     GROUP BY g.id, a.gedu_id, p.start_date, p.end_date
  LOOP
    v_dates := ARRAY(
      SELECT dd::date
        FROM generate_series(grp.start_date,
                             LEAST(current_date - 1, COALESCE(grp.end_date, current_date - 1)),
                             interval '1 day') dd
       WHERE EXTRACT(ISODOW FROM dd)::integer - 1 = ANY (grp.weekdays)
       ORDER BY dd);

    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', grp.gedu_id::text, 'role', 'authenticated')::text, true);
    v_n := 0;
    FOREACH d IN ARRAY v_dates LOOP
      v_n := v_n + 1;
      PERFORM public.set_group_session_notes(
        grp.group_id, d,
        CASE v_n % 3
          WHEN 0 THEN 'Everyone finished what they started today, and we showed each other our work at the end.'
          WHEN 1 THEN 'A busy session. We split into pairs for the first half and came back together for a group build.'
          ELSE 'Good session. We planned the next project together and made a start on it.'
        END,
        NULL);
    END LOOP;
    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;
END;
$$;

COMMIT;

-- 16.7 gedu@example.com taken off the Roblox Obby Club. They taught its
-- Ryhmä A from the start, and 16.6 wrote up its every weekly session as theirs;
-- now the admin moves them off it and seats Lucas in their place, in one batch
-- of the groups panel, so their period ends at the instant his begins. It runs
-- after every backdate above, which would otherwise pull Lucas's new period
-- back to the product's start.
--
-- The club meets on Thursdays, so its latest session to have started lies
-- within a week before the build, inside the period that ended, and
-- gedu@example.com filed no absence for it. A seed mails no report, so that
-- session's substitute window runs fifteen product-local days from it, and
-- their My SOG keeps a "Former group" card for the club for eight to fifteen
-- days after the build.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_product uuid := (SELECT product_id FROM public.product_translations
                      WHERE locale = 'en' AND name = 'Roblox Obby Club');
  v_group   uuid := (SELECT id FROM public.product_groups
                      WHERE product_id = v_product AND name = 'Ryhmä A');
BEGIN
  PERFORM public.apply_group_changes(
    v_product,
    p_gedu_assignments_removed => jsonb_build_array(jsonb_build_object(
      'groupId', v_group,
      'geduId', (SELECT id FROM public.profiles WHERE email = 'gedu@example.com'))),
    p_gedu_assignments_added => jsonb_build_array(jsonb_build_object(
      'groupId', v_group,
      'geduId', (SELECT id FROM public.profiles WHERE email = 'lucas.moreau@example.com'),
      'role', 'primary')));
END;
$$;

COMMIT;

-- 16.8 gedu@example.com stepping down to assistant on the Schools Game Club.
-- They have led its Ryhmä 1 since it started; now the admin seats Mikko as the
-- group's primary and changes gedu@example.com's role to assistant, in one
-- batch of the groups panel. A role change ends the primary period and starts
-- the assistant one at the same instant, so the Tuesdays already taught keep
-- the primary fee and the ones from the build on pay the assistant fee: the
-- club meets weekly, so the build's month holds sessions on both sides of it.
-- Like 16.7 it runs after every backdate, which would otherwise pull the new
-- periods back to the product's start.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_product uuid := (SELECT product_id FROM public.product_translations
                      WHERE locale = 'en' AND name = 'Schools Game Club');
  v_group   uuid := (SELECT id FROM public.product_groups
                      WHERE product_id = v_product AND name = 'Ryhmä 1');
BEGIN
  PERFORM public.apply_group_changes(
    v_product,
    p_gedu_assignments_added => jsonb_build_array(
      jsonb_build_object(
        'groupId', v_group,
        'geduId', (SELECT id FROM public.profiles WHERE email = 'mikko.lehtinen@example.com'),
        'role', 'primary'),
      jsonb_build_object(
        'groupId', v_group,
        'geduId', (SELECT id FROM public.profiles WHERE email = 'gedu@example.com'),
        'role', 'assistant')));
END;
$$;

COMMIT;

-- 16.9 Why four families cancelled, as admin Feedback reads it: two whose
-- seats have since ended, one whose subscription is cancelling, and one who
-- was sent to Stripe and backed out, so the place is still held. Each answer
-- is given a little before its seat ended, as a parent cancelling a
-- subscription does. Written as the database owner, because the one writer,
-- cancel_my_enrolment, stamps the answer now and refuses a seat that has
-- already ended.
BEGIN;
RESET ROLE;
INSERT INTO public.leaving_feedback (seat_id, reason, comment, given_by, created_at)
SELECT st.id, a.reason::public.leaving_reason, a.comment, st.customer_id,
       COALESCE(st.ended_at - interval '18 days', now() - make_interval(days => a.days_ago))
  FROM (VALUES
    ('Roblox Obby Club',        'joel',   'schedule_doesnt_fit',
     'Hockey moved to Thursdays, so he can''t make it any more.', NULL),
    ('Minecraft Survival Club', 'saga',   'not_what_we_expected',
     'We hoped for more building together. She mostly played on her own.', NULL),
    ('Roblox Obby Club',        'aleksi', 'outgrown', NULL, 9),
    ('Roblox Obby Club',        'hilla',  NULL,
     'A bit much with two children in clubs. Thinking it over.', 4)
  ) AS a(product, participant, reason, comment, days_ago)
  JOIN public.product_translations t ON t.locale = 'en' AND t.name = a.product
  JOIN public.profiles g ON g.email = a.participant || '@gamer.example.com'
  JOIN public.seats st ON st.product_id = t.product_id AND st.participant_id = g.id;
COMMIT;

-- 16.10 What the year adds up to, a line per Helsinki month: sign-ups, seats
-- booked, subscriptions ended, and the EUR charged.
DO $$
DECLARE r record;
BEGIN
  RAISE NOTICE 'rich-seed: a year of business, by Helsinki month';
  FOR r IN
    WITH months AS (
      SELECT generate_series(
               date_trunc('month', (now() AT TIME ZONE 'Europe/Helsinki')) - interval '11 months',
               date_trunc('month', (now() AT TIME ZONE 'Europe/Helsinki')),
               interval '1 month')::date AS m
    )
    SELECT to_char(m, 'YYYY-MM') AS k,
           format('sign-ups %s, seats booked %s, subscriptions ended %s, charged EUR %s',
             (SELECT count(*) FROM public.profiles p
               WHERE p.role = 'customer'
                 AND date_trunc('month', p.created_at AT TIME ZONE 'Europe/Helsinki')::date = m),
             (SELECT count(*) FROM public.seats st
               WHERE date_trunc('month', st.started_at AT TIME ZONE 'Europe/Helsinki')::date = m),
             (SELECT count(*) FROM public.family_subscriptions fs
               WHERE date_trunc('month', fs.ended_at AT TIME ZONE 'Europe/Helsinki')::date = m),
             (SELECT COALESCE(sum(amount_cents), 0) / 100 FROM public.payments py
               WHERE date_trunc('month', py.created_at AT TIME ZONE 'Europe/Helsinki')::date = m)
           ) AS n
      FROM months ORDER BY m
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;
END;
$$;

-- =============================================================================
-- 17. A trial
-- =============================================================================
-- The Minecraft Free Session: a free online trial with one weekly slot, four
-- places a session, a waitlist for each full one, and one group taught by
-- gedu@example.com. Families book one
-- date of it, and its seat is that date's whole day. It comes last of the products
-- so that nothing above, the clock-turning of sections 8 and 16 above all,
-- moves its seats: each is exactly the session it was booked for.
--
-- Its slot is on the weekday after the build's, at 17.00 Helsinki time, and it
-- started six days before the build, so its first session is the only one
-- behind it and the next four are all inside the families' four-week booking
-- horizon, whatever day the stack is built. Counting the first as 0:
--
--   0  six days before the build: Hugo was there and Sanni was not, and the
--      gedu wrote it up. Nobody can book a session that has started, so the two
--      booked session 1 and were moved back to it, as the database owner with
--      the seat tables' triggers off, as section 8 moves seats.
--   1  the day after the build: full, Onni, Aada, Oskari and Sointu, and
--      nobody waiting.
--   2  full: Otso (parent@example.com's), Elias, Leevi and Sanni, whose absence
--      from session 0 lets her book again; Hugo, marked present, has had his
--      try. Three wait in its line, joined by their parents: Milo
--      (parent@example.com's), Eino and Venla. The admin has offered Milo a
--      place over the cap, and the offer is live for five days.
--   3  nobody. Otso was booked into it first, and the parent cancelled that
--      booking from My SOG, so the session has a cancelled booking and no seat.
--
-- It follows no holiday calendar. "Helsinki schools" (section 15) takes the
-- Christmas fortnight, and on a stack built in December that leaves the
-- booking horizon two sessions or fewer, with no empty one to choose.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_tz    text := 'Europe/Helsinki';
  v_first date := (now() AT TIME ZONE 'Europe/Helsinki')::date - 6;
  v_trial uuid;
BEGIN
  v_trial := public.create_product(
    'trial', 'free',
    jsonb_build_array(
      jsonb_build_object('locale','en','name','Minecraft Free Session',
        'short_description','Try one online Minecraft session with a small group, free.',
        'long_description','One hour on our own Bedrock server with an educator and a few other children. Book the date that suits you: it is one session, with nothing to cancel afterwards.'),
      jsonb_build_object('locale','fi','name','Minecraft-kokeilukerta',
        'short_description','Kokeile yhtä Minecraft-verkkokertaa pienessä ryhmässä maksutta.',
        'long_description','Tunti omalla Bedrock-palvelimellamme ohjaajan ja muutaman muun lapsen kanssa. Varaa sopiva päivä: kyse on yhdestä kerrasta, eikä mitään tarvitse perua jälkikäteen.')
    ),
    'minecraft_bedrock', 'fi', 'online', v_tz,
    now() - interval '14 days', true, false,
    p_min_age => 7, p_max_age => 12, p_is_visible => true,
    p_waitlist_enabled => true,
    p_start_date => v_first,
    p_seat_count => 4,
    p_schedule_slots => jsonb_build_array(
      jsonb_build_object('weekday', EXTRACT(ISODOW FROM v_first)::integer - 1,
                         'start_time', '17:00', 'duration_minutes', 60)),
    p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
    p_primary_gedu_fee_cents => 6000
  );

  -- A trial is born with its one group, so the group editor names it as a
  -- Finnish admin would and staffs it; it adds no group to a trial.
  PERFORM public.apply_group_changes(
    v_trial,
    p_renamed_groups => (
      SELECT jsonb_agg(jsonb_build_object('groupId', g.id, 'name', 'Ryhmä A'))
        FROM public.product_groups g
       WHERE g.product_id = v_trial),
    p_gedu_assignments_added => (
      SELECT jsonb_agg(jsonb_build_object(
               'groupId', g.id,
               'geduId', (SELECT id FROM public.profiles WHERE email = 'gedu@example.com'),
               'role', 'primary'))
        FROM public.product_groups g
       WHERE g.product_id = v_trial)
  );
END;
$$;

-- The gedu's period backdated to the trial's start, as section 7 does, so
-- session 0 has its educator.
RESET ROLE;
ALTER TABLE public.gedu_group_assignments DISABLE TRIGGER trg_validate_gedu_assignment_periods;
UPDATE public.gedu_group_assignments a
   SET started_at = p.start_date::timestamp AT TIME ZONE p.timezone
  FROM public.products p
 WHERE p.id = a.product_id AND p.product_type = 'trial';
ALTER TABLE public.gedu_group_assignments ENABLE TRIGGER trg_validate_gedu_assignment_periods;

COMMIT;

-- Session 0's two: booked into session 1 by their parents, then moved back.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_trial uuid := (SELECT id FROM public.products WHERE product_type = 'trial');
  v_date  date := (SELECT pl.session_date
                     FROM public.products p
                    CROSS JOIN LATERAL public.planned_session_dates(
                            p.id, p.start_date, p.start_date + 35) pl
                    WHERE p.id = v_trial
                    ORDER BY pl.starts_at OFFSET 1 LIMIT 1);
  v_gamer text;
BEGIN
  FOREACH v_gamer IN ARRAY ARRAY['hugo', 'sanni'] LOOP
    PERFORM public.create_booking(
      v_trial,
      (SELECT id FROM public.profiles WHERE email = v_gamer || '@gamer.example.com'),
      (SELECT pg.parent_id FROM public.parent_gamer pg
         JOIN public.profiles p ON p.id = pg.gamer_id
        WHERE p.email = v_gamer || '@gamer.example.com' LIMIT 1),
      'free', 'eur', p_session_date => v_date);
  END LOOP;
END;
$$;

RESET ROLE;
ALTER TABLE public.seats DISABLE TRIGGER USER;
ALTER TABLE public.seat_placements DISABLE TRIGGER USER;

DO $$
DECLARE
  v_trial uuid := (SELECT id FROM public.products WHERE product_type = 'trial');
  v_past  record;
BEGIN
  SELECT pl.session_date, pl.starts_at, pl.ends_at INTO v_past
    FROM public.products p
   CROSS JOIN LATERAL public.planned_session_dates(p.id, p.start_date, p.start_date) pl
   WHERE p.id = v_trial;

  -- Booked three days before the session, the seat that session's whole day.
  UPDATE public.seats s
     SET session_date = v_past.session_date,
         started_at = d.starts_at, ended_at = d.ends_at,
         created_at = v_past.starts_at - interval '3 days'
    FROM public.dated_seat_period(v_trial, v_past.session_date) d
   WHERE s.product_id = v_trial;
  UPDATE public.seat_placements pl
     SET started_at = d.starts_at, ended_at = d.ends_at,
         created_at = v_past.starts_at - interval '3 days'
    FROM public.dated_seat_period(v_trial, v_past.session_date) d
   WHERE pl.product_id = v_trial;
  UPDATE public.bookings
     SET session_date = v_past.session_date,
         created_at = v_past.starts_at - interval '3 days',
         settled_at = v_past.starts_at - interval '3 days'
   WHERE product_id = v_trial;
  UPDATE public.enrollments
     SET created_at = v_past.starts_at - interval '3 days'
   WHERE product_id = v_trial;
END;
$$;

ALTER TABLE public.seats ENABLE TRIGGER USER;
ALTER TABLE public.seat_placements ENABLE TRIGGER USER;

COMMIT;

-- Session 0 written up and marked by its gedu, as section 9 does a club's: the
-- ids are read under the admin's claims, since a gedu no longer sees a gamer
-- whose seat has ended, and the gedu's claims go on only around the writes.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_group uuid := (SELECT g.id FROM public.product_groups g
                     JOIN public.products p ON p.id = g.product_id
                    WHERE p.product_type = 'trial');
  v_date  date := (SELECT p.start_date FROM public.products p
                    WHERE p.product_type = 'trial');
  v_hugo  uuid := (SELECT id FROM public.profiles WHERE email = 'hugo@gamer.example.com');
  v_sanni uuid := (SELECT id FROM public.profiles WHERE email = 'sanni@gamer.example.com');
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', (SELECT id::text FROM public.profiles
                               WHERE email = 'gedu@example.com'),
                      'role', 'authenticated')::text, true);
  PERFORM public.set_group_session_notes(
    v_group, v_date,
    'A first look at Bedrock: we built a small village together and everyone tried the creative tools. Hugo finished a lighthouse by the end.',
    'Sanni did not join. Worth a gentle reminder to the family if she books again.');
  PERFORM public.record_attendance(v_group, v_date, v_hugo, 'present');
  PERFORM public.record_attendance(v_group, v_date, v_sanni, 'absent');
END;
$$;

COMMIT;

-- The sessions to come, booked by the families through the signup RPC, as
-- section 8 books a free club.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  r        record;
  v_result jsonb;
  v_trial  uuid := (SELECT id FROM public.products WHERE product_type = 'trial');
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('onni', 1), ('aada', 1), ('oskari', 1), ('sointu', 1),
    ('sanni', 2), ('elias', 2), ('leevi', 2),
    ('otso', 3)
  ) AS t(gamer, session)
  LOOP
    v_result := public.create_booking(
      v_trial,
      (SELECT id FROM public.profiles WHERE email = r.gamer || '@gamer.example.com'),
      (SELECT pg.parent_id FROM public.parent_gamer pg
         JOIN public.profiles p ON p.id = pg.gamer_id
        WHERE p.email = r.gamer || '@gamer.example.com' LIMIT 1),
      'free', 'eur',
      p_session_date => (SELECT pl.session_date
                           FROM public.products p
                          CROSS JOIN LATERAL public.planned_session_dates(
                                  p.id, p.start_date, p.start_date + 35) pl
                          WHERE p.id = v_trial
                          ORDER BY pl.starts_at OFFSET r.session LIMIT 1));
    IF v_result->>'kind' <> 'free_active' THEN
      RAISE EXCEPTION 'rich-seed: % could not book session % of the trial: %',
        r.gamer, r.session, v_result;
    END IF;
  END LOOP;
END;
$$;

COMMIT;

-- parent@example.com cancels Otso's booking from My SOG, before its session.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'parent@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_result jsonb;
BEGIN
  v_result := public.cancel_my_enrollment(
    (SELECT e.id FROM public.enrollments e
       JOIN public.products p ON p.id = e.product_id
       JOIN public.profiles g ON g.id = e.participant_id
      WHERE p.product_type = 'trial' AND g.email = 'otso@gamer.example.com'));
  IF v_result->>'kind' <> 'booking_cancelled' THEN
    RAISE EXCEPTION 'rich-seed: Otso''s trial booking was not cancelled: %', v_result;
  END IF;
END;
$$;

COMMIT;

-- And books session 2 instead.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_trial  uuid := (SELECT id FROM public.products WHERE product_type = 'trial');
  v_result jsonb;
BEGIN
  v_result := public.create_booking(
    v_trial,
    (SELECT id FROM public.profiles WHERE email = 'otso@gamer.example.com'),
    (SELECT id FROM public.profiles WHERE email = 'parent@example.com'),
    'free', 'eur',
    p_session_date => (SELECT pl.session_date
                         FROM public.products p
                        CROSS JOIN LATERAL public.planned_session_dates(
                                p.id, p.start_date, p.start_date + 35) pl
                        WHERE p.id = v_trial
                        ORDER BY pl.starts_at OFFSET 2 LIMIT 1));
  IF v_result->>'kind' <> 'free_active' THEN
    RAISE EXCEPTION 'rich-seed: Otso could not book session 2 of the trial: %', v_result;
  END IF;
END;
$$;

COMMIT;

-- Session 2 is full now, so three families join its line, each parent for
-- their own child through the guarded wrapper, as the camp's queue is joined:
-- Milo (parent@example.com's) first, then Eino, then Venla.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  r              record;
  v_result       jsonb;
  v_admin_claims text := current_setting('request.jwt.claims');
  v_trial        uuid := (SELECT id FROM public.products WHERE product_type = 'trial');
  v_date         date := (SELECT pl.session_date
                            FROM public.products p
                           CROSS JOIN LATERAL public.planned_session_dates(
                                   p.id, p.start_date, p.start_date + 35) pl
                           WHERE p.id = v_trial
                           ORDER BY pl.starts_at OFFSET 2 LIMIT 1);
BEGIN
  FOR r IN SELECT p.id AS gamer_id, pg.parent_id, t.gamer
             FROM (VALUES (1, 'milo'), (2, 'eino'), (3, 'venla')) AS t(n, gamer)
             JOIN public.profiles p ON p.email = t.gamer || '@gamer.example.com'
             JOIN public.parent_gamer pg ON pg.gamer_id = p.id
            ORDER BY t.n
  LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', r.parent_id::text, 'role', 'authenticated')::text, true);
    v_result := public.join_product_waitlist(v_trial, r.gamer_id, p_session_date => v_date);
    IF v_result->>'status' <> 'waitlisted' OR (v_result->>'idempotent')::boolean THEN
      RAISE EXCEPTION 'rich-seed: % could not join the line for session 2 of the trial: %',
        r.gamer, v_result;
    END IF;
    PERFORM set_config('request.jwt.claims', v_admin_claims, true);
  END LOOP;
END;
$$;

COMMIT;

-- The admin offers Milo, first in line, a place over the cap: the offer route's
-- write, as the service role, without its mail. It stays live for five days,
-- inside session 2's booking window, so the family's My SOG has an offer to
-- answer and the admin's board an offer standing.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_result jsonb;
BEGIN
  v_result := public.send_seat_offer(
    (SELECT w.id FROM public.waitlist_entries w
       JOIN public.products p ON p.id = w.product_id
       JOIN public.profiles g ON g.id = w.participant_id
      WHERE p.product_type = 'trial' AND g.email = 'milo@gamer.example.com'));
  IF v_result->>'kind' <> 'offered' OR (v_result->>'idempotent')::boolean THEN
    RAISE EXCEPTION 'rich-seed: Milo was not offered a place on the trial: %', v_result;
  END IF;
END;
$$;

COMMIT;

-- What the trial holds, a line per session.
DO $$
DECLARE r record;
BEGIN
  RAISE NOTICE 'rich-seed: trial Minecraft Free Session, by session';
  FOR r IN
    SELECT to_char(pl.session_date, 'Dy DD Mon') AS k,
           format('booked %s, cancelled %s, present %s, absent %s, waiting %s, offered %s',
             (SELECT count(*) FROM public.seats s
               WHERE s.product_id = p.id AND s.started_at = pl.starts_at),
             (SELECT count(*) FROM public.bookings b
               WHERE b.product_id = p.id AND b.session_date = pl.session_date
                 AND b.cancelled_at IS NOT NULL),
             (SELECT count(*) FROM public.session_attendance a
                JOIN public.group_sessions gs ON gs.id = a.session_id
                JOIN public.product_groups g ON g.id = gs.group_id
               WHERE g.product_id = p.id AND gs.session_date = pl.session_date
                 AND a.status = 'present'),
             (SELECT count(*) FROM public.session_attendance a
                JOIN public.group_sessions gs ON gs.id = a.session_id
                JOIN public.product_groups g ON g.id = gs.group_id
               WHERE g.product_id = p.id AND gs.session_date = pl.session_date
                 AND a.status = 'absent'),
             (SELECT count(*) FROM public.waitlist_entries w
               WHERE w.product_id = p.id AND w.session_date = pl.session_date),
             (SELECT count(*) FROM public.waitlist_entries w
               WHERE w.product_id = p.id AND w.session_date = pl.session_date
                 AND public.seat_offer_deadline(w) > now())) AS n
      FROM public.products p
     CROSS JOIN LATERAL public.planned_session_dates(
             p.id, p.start_date, p.start_date + 28) pl
     WHERE p.product_type = 'trial'
     ORDER BY pl.starts_at
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;
END;
$$;

-- =============================================================================
-- 17a. Two more trials
-- =============================================================================
-- A Roblox Free Session, in Finnish, and a Fortnite Free Session, in English,
-- so the shop's free sessions are more than one card and differ in game,
-- language, age, weekday and time. Nothing is booked on either: their seat
-- bars show the whole cap free. Both start on the build's own day, on weekdays
-- two and four days after it, so every session they hold is still ahead.
-- After section 17, whose lookups find "the" trial by its type.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_tz    text := 'Europe/Helsinki';
  v_today date := (now() AT TIME ZONE 'Europe/Helsinki')::date;
  r       record;
  v_trial uuid;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('roblox_studio'::text, 'fi'::text, 8, 12, 6, true, 2, '16:00'::text,
     'joonas.heinonen@example.com'::text, 'Ryhmä A'::text,
     jsonb_build_array(
       jsonb_build_object('locale','en','name','Roblox Free Session',
         'short_description','Try one online Roblox Studio session with a small group, free.',
         'long_description','One hour in Roblox Studio with a Game Educator and a few other gamers, building a first game together. Book the date that suits you: it is one session, with nothing to cancel afterwards.'),
       jsonb_build_object('locale','fi','name','Roblox-kokeilukerta',
         'short_description','Kokeile yhtä Roblox Studio -verkkokertaa pienessä ryhmässä maksutta.',
         'long_description','Tunti Roblox Studiossa pelikasvattajan ja muutaman muun gamerin kanssa, ja rakennetaan yhdessä ensimmäinen peli. Varaa sopiva päivä: kyse on yhdestä kerrasta, eikä mitään tarvitse perua jälkikäteen.'))),
    ('fortnite', 'en', 10, 15, 5, false, 4, '18:00',
     'ben.carter@example.com', 'Group A',
     jsonb_build_array(
       jsonb_build_object('locale','en','name','Fortnite Free Session',
         'short_description','Try one online Fortnite Creative session with a small group, free.',
         'long_description','One hour of Fortnite Creative with a Game Educator and a few other gamers, in English. Book the date that suits you: it is one session, with nothing to cancel afterwards.'),
       jsonb_build_object('locale','fi','name','Fortnite-kokeilukerta',
         'short_description','Kokeile yhtä englanninkielistä Fortnite Creative -verkkokertaa maksutta.',
         'long_description','Tunti Fortnite Creativea pelikasvattajan ja muutaman muun gamerin kanssa, englanniksi. Varaa sopiva päivä: kyse on yhdestä kerrasta, eikä mitään tarvitse perua jälkikäteen.')))
  ) AS t(topic, lang, min_age, max_age, seats, waitlist, days_ahead, start_time,
         gedu, group_name, copy)
  LOOP
    v_trial := public.create_product(
      'trial', 'free', r.copy,
      r.topic::public.product_topic, r.lang::public.spoken_language, 'online', v_tz,
      now() - interval '7 days', true, false,
      p_min_age => r.min_age, p_max_age => r.max_age, p_is_visible => true,
      p_waitlist_enabled => r.waitlist,
      p_start_date => v_today,
      p_seat_count => r.seats,
      p_schedule_slots => jsonb_build_array(
        jsonb_build_object('weekday', EXTRACT(ISODOW FROM v_today + r.days_ahead)::integer - 1,
                           'start_time', r.start_time, 'duration_minutes', 60)),
      p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',0)),
      p_primary_gedu_fee_cents => 6000
    );

    -- Born with its one group, named and staffed as section 17's is.
    PERFORM public.apply_group_changes(
      v_trial,
      p_renamed_groups => (
        SELECT jsonb_agg(jsonb_build_object('groupId', g.id, 'name', r.group_name))
          FROM public.product_groups g
         WHERE g.product_id = v_trial),
      p_gedu_assignments_added => (
        SELECT jsonb_agg(jsonb_build_object(
                 'groupId', g.id,
                 'geduId', (SELECT id FROM public.profiles WHERE email = r.gedu),
                 'role', 'primary'))
          FROM public.product_groups g
         WHERE g.product_id = v_trial)
    );
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 17b. Two more topics
-- =============================================================================
-- A programming club and a Pokémon GO family walk, so the two topics no other
-- product has carry their seed pictures and the shop's Topic filter has
-- something behind those chips. Both lie ahead of the build with nothing
-- booked: the club starts next week, the walk is the Saturday after next.

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_tz       text := 'Europe/Helsinki';
  v_today    date := (now() AT TIME ZONE 'Europe/Helsinki')::date;
  v_walk     date := (now() AT TIME ZONE 'Europe/Helsinki')::date + 8
                     + (13 - EXTRACT(ISODOW FROM (now() AT TIME ZONE 'Europe/Helsinki')::date + 8)::integer) % 7;
  v_helsinki uuid := (SELECT id FROM public.locations
                       WHERE type = 'site' AND name = 'Sogverse-studio, Kamppi');
  v_product  uuid;
  r          record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('club'::text), ('walk')) AS t(kind) LOOP
    IF r.kind = 'club' THEN
      v_product := public.create_product(
        'consumer_club', 'paid',
        jsonb_build_array(
          jsonb_build_object('locale','en','name','Game Coding Club',
            'short_description','Write the code behind small games of your own, online.',
            'long_description','Each week the group codes a small game in a beginner-friendly language and plays each other''s versions at the end. No experience needed, only curiosity.'),
          jsonb_build_object('locale','fi','name','Pelikoodauskerho',
            'short_description','Koodaa omia pieniä pelejä verkossa.',
            'long_description','Joka viikko ryhmä koodaa pienen pelin aloittelijaystävällisellä kielellä ja pelaa lopuksi toistensa versioita. Kokemusta ei tarvita, uteliaisuus riittää.')),
        'programming', 'fi', 'online', v_tz,
        now() - interval '3 days', true, false,
        p_min_age => 10, p_max_age => 14, p_is_visible => true,
        p_start_date => v_today + 7,
        p_seat_count => 10,
        p_schedule_slots => jsonb_build_array(
          jsonb_build_object('weekday', 3, 'start_time', '17:00', 'duration_minutes', 90)),
        p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',5900)),
        p_primary_gedu_fee_cents => 6000);
    ELSE
      v_product := public.create_product(
        'event', 'paid',
        jsonb_build_array(
          jsonb_build_object('locale','en','name','Pokémon GO Family Walk',
            'short_description','A Saturday walk through the city for gamers and their parents.',
            'long_description','Two hours on foot from the Kamppi studio with a Game Educator, playing Pokémon GO together as families. Bring a charged phone and shoes for walking.'),
          jsonb_build_object('locale','fi','name','Pokémon GO -perhekävely',
            'short_description','Lauantaikävely kaupungilla gamereille ja heidän vanhemmilleen.',
            'long_description','Kaksi tuntia jalan Kampin studiolta pelikasvattajan kanssa, ja pelataan Pokémon GO:ta yhdessä perheittäin. Ota mukaan ladattu puhelin ja kävelykengät.')),
        'pokemon_go', 'fi', 'in_person', v_tz,
        now() - interval '3 days', true, true,
        p_min_age => 7, p_max_age => 12, p_is_visible => true,
        p_location_id => v_helsinki,
        p_start_date => v_walk,
        p_end_date => v_walk,
        p_seat_count => 20,
        p_schedule_slots => jsonb_build_array(
          jsonb_build_object('weekday', 5, 'start_time', '11:00', 'duration_minutes', 120)),
        p_prices => jsonb_build_array(jsonb_build_object('currency','eur','price_cents',1000)),
        p_primary_gedu_fee_cents => 8000);
    END IF;

    -- One group, staffed by one of the breadth's gedus, as 16.3 adds them.
    PERFORM public.apply_group_changes(
      v_product,
      p_added_groups => jsonb_build_array(jsonb_build_object(
        'tempId', 'a', 'name', 'Ryhmä A',
        'gedus', jsonb_build_array(jsonb_build_object(
          'geduId', (SELECT id FROM public.profiles
                      WHERE email = CASE r.kind WHEN 'club' THEN 'tuomas.rautio@example.com'
                                                ELSE 'veera.laaksonen@example.com' END),
          'role', 'primary')))));
  END LOOP;
END;
$$;

COMMIT;

-- =============================================================================
-- 18. Two groups with no name
-- =============================================================================

-- Through the groups panel's own rename to null. The Minecraft Build Club's
-- only group, which therefore shows no group name anywhere; and the Creator
-- Studio Club's Ryhmä A, beside Mikko's named Ryhmä B, which is labelled by
-- its place among the club's groups instead ("Group A"). gedu@example.com
-- teaches both, and parent@example.com's Milo and Otso sit in the first, Otso
-- and Nea in the second. The Minecraft Bedrock Club keeps its one named group
-- beside them, and the trial keeps the name section 17 gave its group. Done
-- last, because the sections above find these groups by the names they were
-- created with.
BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', (SELECT id::text FROM public.profiles
                             WHERE email = 'admin@example.com'),
                    'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT g.product_id, g.id
             FROM public.product_groups g
             JOIN public.product_translations t
               ON t.product_id = g.product_id AND t.locale = 'en'
            WHERE (t.name, g.name) IN (('Minecraft Build Club', 'Ryhmä A'),
                                       ('Creator Studio Club', 'Ryhmä A'))
  LOOP
    PERFORM public.apply_group_changes(
      r.product_id,
      p_renamed_groups => jsonb_build_array(
        jsonb_build_object('groupId', r.id, 'name', NULL)));
  END LOOP;

  IF (SELECT count(*) FROM public.product_groups WHERE name IS NULL) <> 2 THEN
    RAISE EXCEPTION 'rich-seed: expected two unnamed groups';
  END IF;
END;
$$;

COMMIT;

-- =============================================================================
-- 19. Three paused children
-- =============================================================================
-- parent@example.com paused three subscriptions in Stripe's customer portal,
-- one of each state a pause can be read in. Each is written through
-- sync_seat_pause, the Stripe webhook's own writer, as Stripe would report it;
-- each seat's family_subscriptions row stays active, as a paused
-- subscription's does (16.5 wrote it).
--
--   * Milo's Minecraft Java Club seat is paused now, from the end of his
--     group's latest session written up (section 9), so no register already
--     marked is one he was paused for, until a planned resume three weeks
--     ahead: he has a first session back.
--   * Nea's Roblox Studio Club seat was paused five days ago, planned to resume
--     yesterday, and has not: the resumption payment is outstanding. The club
--     has not met yet, so no register is touched.
--   * Otso's Minecraft Java Club seat, taken as the stack was built, has a
--     pause scheduled to start in a week and resume a month after that.
BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  v_java   uuid := (SELECT product_id FROM public.product_translations
                     WHERE locale = 'en' AND name = 'Minecraft Java Club');
  v_studio uuid := (SELECT product_id FROM public.product_translations
                     WHERE locale = 'en' AND name = 'Roblox Studio Club');
  v_milo   uuid;
  v_nea    uuid;
  v_otso   uuid;
  v_since  timestamptz;
BEGIN
  SELECT s.id INTO STRICT v_milo
    FROM public.seats s JOIN public.profiles p ON p.id = s.participant_id
   WHERE s.product_id = v_java AND p.email = 'milo@gamer.example.com';
  SELECT s.id INTO STRICT v_nea
    FROM public.seats s JOIN public.profiles p ON p.id = s.participant_id
   WHERE s.product_id = v_studio AND p.email = 'nea@gamer.example.com';
  SELECT s.id INTO STRICT v_otso
    FROM public.seats s JOIN public.profiles p ON p.id = s.participant_id
   WHERE s.product_id = v_java AND p.email = 'otso@gamer.example.com';

  SELECT max(gs.ends_at) INTO STRICT v_since
    FROM public.group_sessions gs
    JOIN public.seat_placements pl
      ON pl.group_id = gs.group_id AND pl.seat_id = v_milo AND pl.ended_at IS NULL
   WHERE gs.ends_at <= now();

  PERFORM public.sync_seat_pause(v_milo, p_paused_since => v_since,
                                 p_resumes_at => now() + interval '21 days');
  PERFORM public.sync_seat_pause(v_nea, p_paused_since => now() - interval '5 days',
                                 p_resumes_at => now() - interval '1 day');
  PERFORM public.sync_seat_pause(v_otso, p_scheduled_for => now() + interval '7 days',
                                 p_resumes_at => now() + interval '37 days');
END;
$$;

COMMIT;

-- =============================================================================
-- 20. What landed
-- =============================================================================

DO $$
DECLARE
  r record;
  live_club record;
BEGIN
  RAISE NOTICE 'rich-seed: profiles by role';
  FOR r IN SELECT role::text AS k, count(*) AS n FROM public.profiles
            GROUP BY 1 ORDER BY 1
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;

  RAISE NOTICE 'rich-seed: products by type and derived status';
  FOR r IN SELECT p.product_type::text || ' / ' || p.billing_mode::text || ' / '
                  || public.effective_status(p.id)::text
                  || CASE WHEN p.is_visible THEN '' ELSE ' (hidden)' END AS k,
                  count(*) AS n
             FROM public.products p GROUP BY 1 ORDER BY 1
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;

  RAISE NOTICE 'rich-seed: groups %, sessions %, attendance marks %, feedback answers %, seats live %, seats ended %, waitlisted %, substitutions %, cancelled sessions %',
    (SELECT count(*) FROM public.product_groups),
    (SELECT count(*) FROM public.group_sessions),
    (SELECT count(*) FROM public.session_attendance),
    (SELECT count(*) FROM public.session_feedback),
    (SELECT count(*) FROM public.seats WHERE ended_at IS NULL),
    (SELECT count(*) FROM public.seats WHERE ended_at IS NOT NULL),
    (SELECT count(*) FROM public.waitlist_entries),
    (SELECT count(*) FROM public.session_substitution_requests),
    (SELECT count(*) FROM public.session_cancellations);

  RAISE NOTICE 'rich-seed: coming sessions gedu@example.com covers as the sub';
  FOR r IN SELECT concat_ws(' ', t.name, g.name) || ', ' || to_char(sr.session_date, 'Dy DD Mon')
                  || ' at ' || to_char(s.start_time, 'HH24:MI') AS k,
                  'for ' || ab.email AS n
             FROM public.session_substitution_requests sr
             JOIN public.profiles sub ON sub.id = sr.substitute_id
             JOIN public.profiles ab  ON ab.id = sr.requested_by
             JOIN public.product_groups g ON g.id = sr.group_id
             JOIN public.product_translations t
               ON t.product_id = g.product_id AND t.locale = 'en'
             JOIN public.schedule_slots s
               ON s.product_id = g.product_id
              AND s.weekday = EXTRACT(ISODOW FROM sr.session_date)::integer - 1
            WHERE sub.email = 'gedu@example.com'
              AND sr.status = 'substituted'
              AND sr.session_date >= current_date
            ORDER BY sr.session_date
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;

  RAISE NOTICE 'rich-seed: groups gedu@example.com was taken off, still on their My SOG';
  FOR r IN SELECT concat_ws(' ', t.name, g.name) AS k,
                  'card until the window of ' || to_char(max(d.session_date), 'Dy DD Mon')
                  || ' closes' AS n
             FROM public.gedu_group_assignments a
             JOIN public.profiles pr ON pr.id = a.gedu_id
             JOIN public.product_groups g ON g.id = a.group_id
             JOIN public.product_translations t
               ON t.product_id = g.product_id AND t.locale = 'en'
            CROSS JOIN LATERAL public.gedu_unexpired_ended_assignment_dates(a.gedu_id, a.group_id) d
            WHERE pr.email = 'gedu@example.com'
              AND a.ended_at IS NOT NULL
            GROUP BY t.name, g.name
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;

  RAISE NOTICE 'rich-seed: requests still open, in gedu@example.com''s pool';
  FOR r IN SELECT concat_ws(' ', t.name, g.name) || ', ' || to_char(sr.session_date, 'Dy DD Mon')
                  || ' at ' || to_char(s.start_time, 'HH24:MI') AS k,
                  'for ' || ab.email AS n
             FROM public.session_substitution_requests sr
             JOIN public.profiles ab  ON ab.id = sr.requested_by
             JOIN public.product_groups g ON g.id = sr.group_id
             JOIN public.product_translations t
               ON t.product_id = g.product_id AND t.locale = 'en'
             JOIN public.schedule_slots s
               ON s.product_id = g.product_id
              AND s.weekday = EXTRACT(ISODOW FROM sr.session_date)::integer - 1
            WHERE sr.status = 'open'
            ORDER BY sr.session_date
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;

  SELECT to_char(DATE '2024-01-01' + s.weekday, 'FMDay') AS weekday,
         to_char(s.start_time, 'HH24:MI') AS starts,
         s.duration_minutes,
         p.timezone,
         to_char(s.start_time + make_interval(mins => s.duration_minutes + 5), 'HH24:MI') AS open_until
    INTO live_club
    FROM public.schedule_slots s
    JOIN public.products p ON p.id = s.product_id
    JOIN public.product_translations t ON t.product_id = p.id AND t.locale = 'en'
   WHERE t.name = 'Minecraft Bedrock Club';
  RAISE NOTICE 'rich-seed: live club Minecraft Bedrock Club, % % for % minutes (%), voice room open until about % today',
    live_club.weekday, live_club.starts, live_club.duration_minutes,
    live_club.timezone, live_club.open_until;

  RAISE NOTICE 'rich-seed: library articles %, live %, drafts %, versions by language %, live versions by language %',
    (SELECT count(*) FROM public.library_articles),
    (SELECT count(*) FROM public.library_article_publications),
    (SELECT count(*) FROM public.library_articles a
      WHERE NOT EXISTS (SELECT 1 FROM public.library_article_publications p
                         WHERE p.article_id = a.id)),
    (SELECT string_agg(locale || ' ' || n, ', ' ORDER BY locale)
       FROM (SELECT locale, count(*) AS n FROM public.library_article_translations
              GROUP BY locale) v),
    (SELECT string_agg(locale || ' ' || n, ', ' ORDER BY locale)
       FROM (SELECT locale, count(*) AS n FROM public.library_article_publication_translations
              GROUP BY locale) v);

  RAISE NOTICE 'rich-seed: holiday breaks, and the clubs that follow them';
  FOR r IN SELECT c.name || ': ' || string_agg(DISTINCT t.name, ', ') AS k,
                  string_agg(DISTINCT to_char(b.start_date, 'DD Mon YYYY') || ' – '
                             || to_char(b.end_date, 'DD Mon YYYY'), ', ') AS n
             FROM public.holiday_calendars c
             JOIN public.holiday_breaks b ON b.calendar_id = c.id
             JOIN public.product_holiday_calendars phc ON phc.calendar_id = c.id
             JOIN public.product_translations t
               ON t.product_id = phc.product_id AND t.locale = 'en'
            GROUP BY c.name
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;

  RAISE NOTICE 'rich-seed: team profiles';
  FOR r IN SELECT p.email || ' (' || p.role::text || ')' AS k,
                  CASE WHEN tp.approved THEN 'public'
                       WHEN tp.opted_in THEN 'ready, waiting to be made public'
                       ELSE 'private' END AS n
             FROM public.team_profiles tp
             JOIN public.profiles p ON p.id = tp.user_id
            ORDER BY p.email
  LOOP RAISE NOTICE '  % : %', r.k, r.n; END LOOP;
END;
$$;
