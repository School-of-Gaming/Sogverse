--
-- Name: billing_mode; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.billing_mode AS ENUM (
    'paid',
    'free',
    'external_contract'
);


--
-- Name: booking_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.booking_status AS ENUM (
    'pending',
    'settled',
    'duplicate'
);


--
-- Name: TYPE booking_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.booking_status IS 'Where a booking stands: pending (still being processed: for a paid shape, waiting for the money), settled (processing finished and produced its seat or place in line) or duplicate (processing finished, but the participant already held a seat on the product). Whether a pending booking is abandoned is derived when read, never stored.';


--
-- Name: catalogue_image_purpose; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.catalogue_image_purpose AS ENUM (
    'product',
    'library_cover',
    'landing_image',
    'landing_square_image',
    'landing_portrait_image',
    'spotlight_image'
);


--
-- Name: TYPE catalogue_image_purpose; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.catalogue_image_purpose IS 'What a catalogue picture is for: ''product'', a product''s picture; ''library_cover'', a Library article''s cover; ''landing_image'', ''landing_square_image'' and ''landing_portrait_image'', a picture on a landing page, wide 16:9, square 1:1 or portrait 4:5; or ''spotlight_image'', a spotlight''s picture. Each purpose has its own storage bucket (product-images, library-covers, landing-images, landing-square-images, landing-portrait-images, spotlight-images) and its own exact stored size; both live in the application''s one purpose map, and the size is enforced by the upload routes, which measure the bytes. No size or ratio is stored beside it: the purpose is the shape.';


--
-- Name: chat_channel_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.chat_channel_type AS ENUM (
    'group_session'
);


--
-- Name: TYPE chat_channel_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.chat_channel_type IS 'What a chat channel IS, and therefore which membership rule answers "who can read it". `group_session` is the chat of one scheduled voice-room session window. The seam a later direct-message or staff channel extends: add a value here and a branch to is_chat_channel_member / is_chat_channel_moderator, and every table, policy and RPC below is unchanged.';


--
-- Name: consent_answer; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.consent_answer AS ENUM (
    'all',
    'analytics_only',
    'marketing_only',
    'none'
);


--
-- Name: TYPE consent_answer; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.consent_answer IS 'One answer to the cookie banner, from the two purposes it asks about: all (analytics and marketing), analytics_only, marketing_only, none (both refused).';


--
-- Name: delivery_mode; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.delivery_mode AS ENUM (
    'online',
    'in_person',
    'hybrid'
);


--
-- Name: TYPE delivery_mode; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.delivery_mode IS 'How a product is delivered. online: everybody joins through a voice room and there is no site — an online municipality club still carries a location, the municipality it serves, but no building. in_person: gamers and the gedu meet at a site, and there is no voice room. hybrid: gamers attend a site in person, and the gedu, with perhaps a few gamers, joins through the Sogverse voice room; everybody on the product, gamer, parent and gedu alike, is shown both the room and the site. A reader asks one of three questions of it: is there a voice room (online or hybrid), do gamers attend a site (in_person or hybrid, the two that require a site location), or does the gedu attend a site (in_person alone, which is why gedu_covers_product_site asks no coverage of a hybrid product).';


--
-- Name: effective_product_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.effective_product_status AS ENUM (
    'pending',
    'running',
    'completed'
);


--
-- Name: TYPE effective_product_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.effective_product_status IS 'The lifecycle a reader sees, computed at read time and stored nowhere: pending (the start date has not arrived), running (it has, and the end date has not passed), completed (it has, and the end date has passed). Derived from start_date and end_date alone, each compared against today in the product''s own timezone. There is no state for a product whose end date passed while it was still pending: start_date is NOT NULL and chk_products_date_range keeps end_date on or after it, so a product that has not started cannot have ended.';


--
-- Name: gamer_photo_consent_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.gamer_photo_consent_type AS ENUM (
    'lynx_educate'
);


--
-- Name: TYPE gamer_photo_consent_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.gamer_photo_consent_type IS 'The photo permissions a parent can hold on behalf of a gamer. One value, lynx_educate: School of Gaming does not use children''s photographs on its own products and so does not ask, and the Roblox Programme delivered with Lynx Educate is the one place real photographs of children arise. Named for the PARTY exactly as marketing_consent_type is, rather than for the activity — because an enum value here is a standing permission over a child''s image and, like a marketing consent and unlike a consent DOCUMENT, it has no text to version and no republication for a stored row to outlive. A future partner is a new value and a new sentence; what the enum buys is that a typo cannot become a permission nobody can find to revoke.';


--
-- Name: gamer_sign_in; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.gamer_sign_in AS ENUM (
    'parent',
    'username',
    'email'
);


--
-- Name: gedu_assignment_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.gedu_assignment_role AS ENUM (
    'primary',
    'assistant'
);


--
-- Name: gedu_qualification; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.gedu_qualification AS ENUM (
    'neuroinclusive',
    'consumer_products'
);


--
-- Name: TYPE gedu_qualification; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.gedu_qualification IS 'A qualification an admin grants a game educator. neuroinclusive: qualified to run groups in products tagged neuroinclusive (product_tag). consumer_products: cleared to run the products families pay for themselves, which are the consumer_club, camp and event product types, everything except municipality_club. The name is broader than "consumer" on purpose: in this codebase "consumer" alone means the consumer_club product type, and this qualification also covers camps and events. What a product requires is product_required_qualifications. A gedu lacking one cannot see or offer on a substitution request for such a product; an admin assigning or seating them is warned and may proceed. The app lists them in the order declared here, so a new value goes where it should appear.';


--
-- Name: gender_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.gender_type AS ENUM (
    'boy',
    'girl',
    'non_binary'
);


--
-- Name: invoice_billing_cadence; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.invoice_billing_cadence AS ENUM (
    'monthly',
    'quarterly',
    'half_yearly'
);


--
-- Name: TYPE invoice_billing_cadence; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.invoice_billing_cadence IS 'How often an invoice customer is invoiced: every calendar month, every calendar quarter (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec), or every calendar half-year (Jan–Jun, Jul–Dec). A period is a run of whole calendar months, and its invoice is produced in the period''s last month.';


--
-- Name: klaviyo_event_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.klaviyo_event_kind AS ENUM (
    'account_created',
    'enrolled',
    'waitlisted',
    'seat_offered',
    'cancelled',
    'session'
);


--
-- Name: TYPE klaviyo_event_kind; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.klaviyo_event_kind IS 'What happened to a parent, as a Klaviyo event: account_created (they accepted the terms for the first time, which only a parent''s registration does), enrolled (a participation on a product of any billing mode became active, or a held one moved onto the product), waitlisted (a participation joined a waitlist), seat_offered (a waitlisted participation was offered a seat), cancelled (a participation on a product of any billing mode ended, or a held one moved off the product) and session (an attendance mark was written, or its status changed). The sync sends each with the unique id stored on its outbox row, so a retry, or the same transition happening twice, is never counted twice.';


--
-- Name: leaving_reason; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.leaving_reason AS ENUM (
    'too_expensive',
    'no_time',
    'schedule_doesnt_fit',
    'lost_interest',
    'too_demanding',
    'friends_left',
    'not_good_enough',
    'too_far',
    'gedu_mismatch',
    'moving_away',
    'not_what_we_expected',
    'moving_to_another_club',
    'other'
);


--
-- Name: TYPE leaving_reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.leaving_reason IS 'The reasons a parent picks from when cancelling an enrolment, stored on leaving_feedback.';


--
-- Name: library_article_category; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.library_article_category AS ENUM (
    'online_safety',
    'screen_time',
    'learning',
    'games_explained',
    'for_schools'
);


--
-- Name: TYPE library_article_category; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.library_article_category IS 'The Library''s five categories; every published article is in exactly one. The app uses these values as they are, in the index''s ?category= links and as the keys of its category labels, so there is one spelling everywhere. There is no news category on purpose: the Library holds what a parent can still use next year, and a dated announcement is not that.';


--
-- Name: location_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.location_type AS ENUM (
    'country',
    'region',
    'municipality',
    'district',
    'site'
);


--
-- Name: marketing_consent_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.marketing_consent_type AS ENUM (
    'school_of_gaming',
    'lynx_educate'
);


--
-- Name: TYPE marketing_consent_type; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.marketing_consent_type IS 'The marketing permissions a parent can be asked for in Sogverse. lynx_educate is our partner''s list, asked for only on products an admin has attached it to — see product_marketing_consents — and the only type marketing_consents and marketing_consent_events hold. school_of_gaming is our own mailing list, whose current answer lives in Klaviyo: a product can still ask for it, and that answer is stored on the booking and sent there, while Sogverse keeps what the parent answered at registration (profiles.registration_marketing_consent) and no account-level answer of its own. An enum rather than a whitelist table because a marketing consent, unlike a consent DOCUMENT, has no text to version and no republication for a stored row to outlive: it is a standing permission to mail, and the party it names is the whole of it.';


--
-- Name: notification_channel; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.notification_channel AS ENUM (
    'email'
);


--
-- Name: TYPE notification_channel; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.notification_channel IS 'How a notification reaches a person. email: a mail to the address on their profile. The settings page groups its toggles by channel, in the order declared here.';


--
-- Name: notification_kind; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.notification_kind AS ENUM (
    'session_report_copy'
);


--
-- Name: TYPE notification_kind; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.notification_kind IS 'What a notification a person can opt into is about. session_report_copy: the copy of a session report mailed to its sender when a gedu or an admin emails the report to the group''s families; an admin who opted in on the email channel is in its CC. Every kind is off on every channel until the person turns it on. The app lists them in the order declared here, so a new value goes where it should appear.';


--
-- Name: participation_end_reason; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.participation_end_reason AS ENUM (
    'subscription_cancelled',
    'admin_removed',
    'parent_left'
);


--
-- Name: TYPE participation_end_reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.participation_end_reason IS 'Why a seat ended. subscription_cancelled: its Stripe subscription was deleted (customer.subscription.deleted), whether the family cancelled in the portal or Stripe gave up on the payments. admin_removed: an admin took the seat away (admin_remove_participation). parent_left: the parent who holds the seat cancelled it from My SOG, on a seat with no live subscription to cancel (cancel_my_enrolment).';


--
-- Name: participation_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.participation_status AS ENUM (
    'active',
    'waitlisted',
    'ended'
);


--
-- Name: TYPE participation_status; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.participation_status IS 'Where a participation stands. active: it holds a seat now. waitlisted: a place in line, not a seat; leaving the line deletes the row. ended: it held a seat and does not any more, kept so who was in which club, when, and why they left survives, with ended_at and end_reason saying when and why (end_participation is the one writer). Whether the product itself has finished is derived from its dates and never stored here.';


--
-- Name: payment_purpose; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.payment_purpose AS ENUM (
    'bundle',
    'subscription_invoice',
    'single_payment',
    'reservation_duplicate'
);


--
-- Name: product_tag; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.product_tag AS ENUM (
    'neuroinclusive',
    'beginner',
    'advanced'
);


--
-- Name: TYPE product_tag; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.product_tag IS 'Who a product was DESIGNED for, as opposed to who may hold a seat on it (that is the audience — for_gamers/for_parents). Exactly one per product or none at all. The label copy lives in messages/, not here: this enum stores the value and nothing else, the same arrangement product_topic has. ''neuroinclusive'' is deliberately not ''neurodivergent-friendly'' — the -friendly suffix implies every unlabelled club is unfriendly, where this states a design property without ranking the rest of the catalogue.';


--
-- Name: product_topic; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.product_topic AS ENUM (
    'minecraft_java',
    'minecraft_education',
    'minecraft_bedrock',
    'fortnite',
    'roblox_studio',
    'pokemon_go',
    'rocket_league',
    'creator_studio',
    'programming',
    'ai',
    'esports',
    'game_studio',
    'digital_safety'
);


--
-- Name: product_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.product_type AS ENUM (
    'consumer_club',
    'municipality_club',
    'camp',
    'event'
);


--
-- Name: spoken_language; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.spoken_language AS ENUM (
    'fi',
    'sv',
    'en',
    'fr'
);


--
-- Name: TYPE spoken_language; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.spoken_language IS 'A human language a club is delivered in, or that a person speaks. Distinct from profiles.locale, which is which translation of the app someone sees: a Finnish-speaking parent may read the app in Finnish and want their child in an English club. Display names are never stored — the UI asks Intl.DisplayNames for the name in the reader''s own locale — so this type carries codes and nothing else. Adding a value is a code change as well as a migration: the flag map in src/components/ui/language-flag.tsx is keyed by this enum and will not compile without an entry. The vocabulary only grows: a language is added with ALTER TYPE ... ADD VALUE, but PostgreSQL cannot drop an enum value, so one we stop delivering in is retired by no longer offering it and remains listed here.';


--
-- Name: substitution_notification_state; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.substitution_notification_state AS ENUM (
    'open',
    'filled',
    'withdrawn',
    'cancelled',
    'past'
);


--
-- Name: TYPE substitution_notification_state; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.substitution_notification_state IS 'Where a substitution request stands, as its notifications tell it: open (taking offers), filled, withdrawn, cancelled (its session is) or past (still open, its product-local date gone by). The app derives it from the notification snapshot; the database only stores the one last drawn.';


--
-- Name: substitution_offer_response; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.substitution_offer_response AS ENUM (
    'offer',
    'decline'
);


--
-- Name: TYPE substitution_offer_response; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.substitution_offer_response IS 'A gedu''s answer to an open substitution request: `offer` (I can stand in) or `decline` (I cannot). Stored on session_substitution_offers.response.';


--
-- Name: substitution_reason; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.substitution_reason AS ENUM (
    'sick',
    'other'
);


--
-- Name: substitution_request_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.substitution_request_status AS ENUM (
    'open',
    'substituted',
    'withdrawn'
);


--
-- Name: user_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.user_role AS ENUM (
    'admin',
    'customer',
    'gamer',
    'gedu'
);


--
-- Name: voice_room_mode; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.voice_room_mode AS ENUM (
    'sogverse',
    'external',
    'none'
);


--
-- Name: TYPE voice_room_mode; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TYPE public.voice_room_mode IS 'How an online product''s sessions are joined. sogverse: the Sogverse voice room, opened during each session''s window — the default, and the only value an in-person or a hybrid product may hold. external: a meeting held on another service, at products.external_voice_url. none: no room of any kind; a family is shown the product''s join instructions instead, written per locale in product_translations.voice_join_instructions. external and none are a STOPGAP for audiences larger than a Sogverse room holds (50 people), to be removed once Sogverse rooms can hold more — see docs/investigations/voice-room-scale.md.';


