import { describe, it, expect } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import type { UserRole } from "@/types";

/**
 * The route verification spine — docs/architecture/route-boundary.md §3.3.
 *
 * The HTTP route boundary has the same shape of problem the database
 * authorization layer had: the right way to write a route exists and is mostly
 * followed, but a deviation fails no automated check. Nothing distinguishes a
 * deliberately public route from a route whose author forgot the gate.
 *
 * The fix is the same shape too. Every handler on the surface carries exactly
 * one machine-readable classification in the registry below, and four checks
 * keep that registry honest:
 *
 *   1. Completeness — the route files on disk and the registry agree in both
 *      directions, and each file's declared handlers are the methods it really
 *      exports. A new unclassified route fails CI.
 *   2. Static conformance — a handler that authenticates its caller must
 *      contain the boundary primitive. A file containing neither the primitive
 *      nor the role gate has to be a reasoned carve-out.
 *   3. Admin-client pinning — the set of files reaching for the service-role
 *      client equals the set that justified it. A new import site without a
 *      written justification fails CI.
 *   4. Test linkage — every classified handler names an integration test, and
 *      that test really exists and really exercises the route.
 *
 * They interlock: 1 forces a classification to exist, 2 and 3 force the
 * classification to match what the file actually does, 4 forces something to be
 * verifying the behaviour. Allowlist growth is the failure mode of every
 * allowlist design, and check 1 is what polices it — so the registry is
 * deliberately verbose, and every carve-out costs its author a sentence.
 *
 * The registry seeds REALITY AS IT IS, warts included: the route that hand-rolls
 * its session check instead of using the shared gate, the webhook challenge that
 * compares its secret with a plain `===`, and the handlers with no integration
 * test at all are all recorded as what they are rather than quietly excused.
 * Recording a wart is what makes it a tracked item instead of an invisible one.
 */

// ---------------------------------------------------------------------------
// Classification vocabulary
// ---------------------------------------------------------------------------

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

const METHODS: readonly Method[] = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
];

/**
 * The auth posture taxonomy. It is exhaustive over the current surface by
 * construction — a route that fits none of these is the first finding, not a
 * reason to widen a case silently.
 *
 * Every posture except `role-gated` carries a mandatory `reason`: role-gated is
 * the default and needs no defence, and everything else is a decision someone
 * made that the next reader deserves to see.
 */
type Posture =
  /** The shared role gate: a named set of roles, plus its two extra gates. */
  | {
      kind: "role-gated";
      roles: readonly UserRole[];
      /** Skips the parent-PIN gate, for routes a locked customer must reach. */
      allowUnverified?: true;
      /** Refuses an uncertified educator, for gedu actions that are a boundary. */
      requireCertifiedGedu?: true;
    }
  /** Any signed-in caller, no role check. */
  | { kind: "any-authenticated"; reason: string }
  /** Reachable with no session at all. */
  | { kind: "public"; reason: string }
  /** Public, and its whole purpose is to change the session cookies. */
  | { kind: "session-mutating-public"; reason: string }
  /** A signed token in the request IS the authorization; session-agnostic. */
  | { kind: "signed-token"; reason: string }
  /** Public, but silently elevates a recognized caller. Must fail closed. */
  | { kind: "optional-auth"; reason: string }
  /** A third party's signature over the raw body is the authorization. */
  | { kind: "webhook"; verifier: WebhookVerifier; reason: string }
  /**
   * Server-to-server, authorized by a shared secret rather than a session.
   *
   * `primitive` names the symbol the file must contain to be running that
   * check at all — the api-key twin of `defineRoute` / `requireRole` below. A
   * shared helper is the answer wherever one exists; a file still comparing
   * its own secret inline names the compare it uses, which records the
   * hand-roll as a wart rather than excusing it.
   */
  | { kind: "api-key"; reason: string; primitive: string }
  /**
   * An OAuth access token from the project's own Auth server, presented as a
   * bearer by a client an admin approved — the MCP endpoint. No cookie session
   * is involved, so neither `defineRoute` nor the bare role gate applies;
   * `primitive` names the gate the file must call, and `roles` the roles that
   * gate admits, re-read on every request.
   */
  | {
      kind: "oauth-bearer";
      roles: readonly UserRole[];
      primitive: string;
      reason: string;
    };

/**
 * Webhook verifier strategies, recorded per handler because their error
 * contracts diverge and the divergence is load-bearing: Stripe wants a 5xx so
 * it retries, and Meta disables an endpoint that answers 5xx persistently.
 */
type WebhookVerifier =
  | "stripe-signature"
  | "meta-hmac-sha256"
  | "meta-challenge-timing-safe"
  | "discord-ed25519"
  | "slack-signature";

/**
 * How the handler takes its request payload. `schema: null` on a `json` entry
 * records a body parsed without a schema — a hand-rolled shape check, or none
 * at all. There are none left, and the `null` stays in the type as the slot a
 * regression would have to occupy: recording one is what makes it countable,
 * and check 1 asserts the count is still zero.
 */
type BodyDiscipline =
  | { kind: "json"; schema: string | null }
  | { kind: "multipart"; schema: string }
  | { kind: "raw"; reason: string }
  | { kind: "none" };

interface HandlerEntry {
  posture: Posture;
  body: BodyDiscipline;
  /**
   * The integration test that exercises this handler, repo-relative. `null`
   * records a handler with no test at all — allowed only while the registry is
   * seeding reality; the sweep ends with none left.
   */
  test: string | null;
}

interface RouteEntry {
  handlers: Partial<Record<Method, HandlerEntry>>;
  /**
   * Why this file may construct the service-role client. Seeded from the
   * database-authorization refactor's triage, which classified every module
   * that used that client with a one-clause justification.
   */
  adminClient?: string;
  /**
   * Why this file contains neither the boundary primitive nor the shared role
   * gate despite authenticating its caller. A recorded exception, not a
   * permanent allowance — check 2 fails if the file later gains the primitive
   * and the exception is left behind.
   */
  offPrimitive?: string;
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

const API_DIR = join("src", "app", "api");

const TESTS = {
  adminGuidesFile: "tests/integration/api/admin-guides-file.test.ts",
  adminGuidesUpload: "tests/integration/api/admin-guides-upload.test.ts",
  adminLocations: "tests/integration/api/admin-locations.test.ts",
  adminSiteNotes: "tests/integration/api/admin-site-notes.test.ts",
  billingPortal: "tests/integration/api/billing-portal.test.ts",
  parentEmailMarketing: "tests/integration/api/parent-email-marketing.test.ts",
  callback: "tests/integration/auth/callback.test.ts",
  cancelEnrollment: "tests/integration/api/enrollments-cancel.test.ts",
  chatImageRead: "tests/integration/api/chat-image-read.test.ts",
  chatImageUpload: "tests/integration/api/chat-image-upload.test.ts",
  checkout: "tests/integration/api/checkout-products-create.test.ts",
  discordInteractions: "tests/integration/api/discord-interactions.test.ts",
  discordLink: "tests/integration/api/discord-link.test.ts",
  familyList: "tests/integration/api/family-list.test.ts",
  forgotPassword: "tests/integration/auth/forgot-password.test.ts",
  gamersCreate: "tests/integration/api/gamers-create.test.ts",
  gamersUpdate: "tests/integration/api/gamers-update.test.ts",
  gamersVerificationSend:
    "tests/integration/api/gamers-verification-send.test.ts",
  geduGamerMinecraft: "tests/integration/api/gedu-gamer-minecraft.test.ts",
  geduGamerRoblox: "tests/integration/api/gedu-gamer-roblox.test.ts",
  geduInvoicingExport: "tests/integration/api/gedu-invoicing-export.test.ts",
  geduRegister: "tests/integration/api/gedu-register.test.ts",
  geduSessionEmailReport:
    "tests/integration/api/gedu-session-email-report.test.ts",
  geduSessionImageAdd: "tests/integration/api/gedu-session-image-add.test.ts",
  geduSessionImageRemove:
    "tests/integration/api/gedu-session-image-remove.test.ts",
  guideDownload: "tests/integration/api/guide-download.test.ts",
  helpRequests: "tests/integration/api/help-requests.test.ts",
  klaviyoSyncSync: "tests/integration/api/klaviyo-sync-sync.test.ts",
  landingSubscribe: "tests/integration/api/landing-pages-subscribe.test.ts",
  locationsSearch: "tests/integration/api/locations-search.test.ts",
  minecraftAccount: "tests/integration/api/minecraft-account.test.ts",
  minecraftPasswordReset:
    "tests/integration/api/tools-minecraft-password-reset.test.ts",
  minecraftJoinCheck: "tests/integration/api/minecraft-join-check.test.ts",
  minecraftVerify: "tests/integration/api/minecraft-verify.test.ts",
  mcp: "tests/integration/api/mcp.test.ts",
  municipalityInvoicingFinvoice:
    "tests/integration/api/municipality-invoicing-finvoice.test.ts",
  // The partner API: one suite for what its resources share (the key, query
  // validation, the envelope, the catch-all), and one per resource for what
  // that resource answers. A resource entry names its own suite once that
  // suite exists; the shared suite exercises every route either way.
  partnerApi: "tests/integration/api/partner-api.test.ts",
  partnerCampaigns: "tests/integration/api/partner-campaigns.test.ts",
  partnerConsent: "tests/integration/api/partner-consent.test.ts",
  partnerEnrolments: "tests/integration/api/partner-enrolments.test.ts",
  partnerFamilies: "tests/integration/api/partner-families.test.ts",
  partnerFeedback: "tests/integration/api/partner-feedback.test.ts",
  partnerProducts: "tests/integration/api/partner-products.test.ts",
  partnerRobloxResearch: "tests/integration/api/partner-roblox-research.test.ts",
  partnerSessions: "tests/integration/api/partner-sessions.test.ts",
  partnerTraffic: "tests/integration/api/partner-traffic.test.ts",
  oauthConsent: "tests/integration/api/oauth-consent.test.ts",
  pageEvents: "tests/integration/api/page-events.test.ts",
  purchaseEvents: "tests/integration/api/purchase-events.test.ts",
  consentAnswers: "tests/integration/api/consent-answers.test.ts",
  pin: "tests/integration/auth/pin.test.ts",
  adminPublication: "tests/integration/api/admin-publication.test.ts",
  indexNowKey: "tests/integration/api/indexnow-key.test.ts",
  catalogueImagesManage: "tests/integration/api/catalogue-images-manage.test.ts",
  catalogueImagesReplace: "tests/integration/api/catalogue-images-replace.test.ts",
  catalogueImagesUpload: "tests/integration/api/catalogue-images-upload.test.ts",
  productsCreate: "tests/integration/api/products-create.test.ts",
  productsGroupsApply: "tests/integration/api/products-groups-apply.test.ts",
  productsSeats: "tests/integration/api/products-seats.test.ts",
  productsSeatsAndWaitlistDelete:
    "tests/integration/api/products-seats-and-waitlist-delete.test.ts",
  productsSeatsAndWaitlistTransition:
    "tests/integration/api/products-seats-and-waitlist-transition.test.ts",
  productsSeatsDate: "tests/integration/api/products-seats-date.test.ts",
  productsSeatsSwitch: "tests/integration/api/admin-switch-club.test.ts",
  productsWaitlistAdd: "tests/integration/api/products-waitlist-add.test.ts",
  productsUpdate: "tests/integration/api/products-update.test.ts",
  register: "tests/integration/auth/register.test.ts",
  adminUserEmail: "tests/integration/api/admin-user-email.test.ts",
  adminUserGameAccount: "tests/integration/api/admin-user-game-account.test.ts",
  robloxAccount: "tests/integration/api/roblox-account.test.ts",
  robloxAvatars: "tests/integration/api/roblox-avatars.test.ts",
  robloxVerify: "tests/integration/api/roblox-verify.test.ts",
  seatOfferRespond: "tests/integration/api/seat-offer-respond.test.ts",
  seatOfferSweep: "tests/integration/api/admin-seat-offers-sweep.test.ts",
  seatOfferInApp: "tests/integration/api/waitlist-seat-offer.test.ts",
  teamPhotos: "tests/integration/api/team-photos.test.ts",
  teamPhotoUpload: "tests/integration/api/team-photo-upload.test.ts",
  sendTestDiscordMessage: "tests/integration/api/send-test-discord-message.test.ts",
  sendTestEmail: "tests/integration/api/send-test-email.test.ts",
  sendTestSlackMessage: "tests/integration/api/send-test-slack-message.test.ts",
  signout: "tests/integration/auth/signout.test.ts",
  signUp: "tests/integration/auth/sign-up.test.ts",
  signUpCancel: "tests/integration/auth/sign-up-cancel.test.ts",
  slackInteractions: "tests/integration/api/slack-interactions.test.ts",
  slackLink: "tests/integration/api/slack-link.test.ts",
  substitutionNotificationsObserve:
    "tests/integration/api/substitution-notifications-observe.test.ts",
  substitutionNotificationsSync:
    "tests/integration/api/substitution-notifications-sync.test.ts",
  stripeWebhook: "tests/integration/api/stripe-webhook-products.test.ts",
  switchAccount: "tests/integration/auth/switch-account.test.ts",
  userLocale: "tests/integration/api/user-locale.test.ts",
  verifyEmailSend: "tests/integration/auth/verify-email-send.test.ts",
  voiceInstantCreate: "tests/integration/api/voice-instant-create.test.ts",
  voiceInstantEnd: "tests/integration/api/voice-instant-end.test.ts",
  voiceInstantExists: "tests/integration/api/voice-instant-exists.test.ts",
  voiceInstantToken: "tests/integration/api/voice-instant-token.test.ts",
  voiceToken: "tests/integration/api/voice-token.test.ts",
  waitlist: "tests/integration/api/waitlist.test.ts",
  whatsappSend: "tests/integration/api/whatsapp-send.test.ts",
  whatsappWebhook: "tests/integration/api/whatsapp-webhook.test.ts",
} as const;

const ADMIN_ONLY: Posture = { kind: "role-gated", roles: ["admin"] };

/**
 * The Lynx Educate partner API's one posture, shared by its eight read-only
 * resources and the catch-all beneath them because the key is what scopes all
 * of them: one key, one partner, one Programme.
 */
const PARTNER_KEY: Posture = {
  kind: "api-key",
  primitive: "requirePartnerKey",
  reason:
    "Lynx Educate's own tooling pulls the Programme's data server-to-server on a schedule; there is no person in the loop and no Sogverse session to present. The issued bearer token, compared in constant time, is both the partner's identity and the whole of its scope. Every handler is read-only: it reads families' and children's Programme data through the service-role client (there is no session for a row policy to evaluate), bounded by the Programme scope the partner read modules apply and by response schemas that admit no field the published documentation does not describe, and it writes nothing",
};

const ROUTE_REGISTRY: Record<string, RouteEntry> = {
  // --- Admin surfaces ------------------------------------------------------

  "src/app/api/admin/locations/[id]/route.ts": {
    handlers: {
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "updateLocationBody" },
        test: TESTS.adminLocations,
      },
    },
  },

  "src/app/api/admin/locations/create/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "createLocationBody" },
        test: TESTS.adminLocations,
      },
    },
  },

  "src/app/api/admin/users/[id]/email/route.ts": {
    adminClient:
      "the Auth Admin API, which alone moves auth.users and auth.identities together and enforces the address's uniqueness, and the profiles.email write that follows it, which authenticated holds no UPDATE grant on; and a read of the target gamer's gamer_profiles.sign_in, which decides whether the account admits a mailbox, a username or neither and so must come from the authoritative row. The caller is established as an admin by this route's own role gate, and the target's profile is read on the user client first; a profile-less leftover auth user holding the target address is deleted (never adopted) and the move retried once",
    handlers: {
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "adminUserSignInAddressBody" },
        test: TESTS.adminUserEmail,
      },
    },
  },

  "src/app/api/admin/users/[id]/game-account/route.ts": {
    handlers: {
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "adminGameAccountBody" },
        test: TESTS.adminUserGameAccount,
      },
    },
  },

  // The one route on this surface that answers with a document rather than a
  // payload: a Finvoice XML file, as an attachment. Query-only by nature — a
  // download is a navigation the ledger links to, so there is no body to
  // discipline and nothing is written, which is also why it is a GET.
  "src/app/api/admin/municipality-invoicing/finvoice/route.ts": {
    handlers: {
      GET: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.municipalityInvoicingFinvoice,
      },
    },
  },

  "src/app/api/admin/products/[id]/groups/apply/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "groupChangeSet" },
        test: TESTS.productsGroupsApply,
      },
    },
  },

  "src/app/api/admin/products/[id]/seats/[seatId]/route.ts": {
    handlers: {
      DELETE: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.productsSeatsAndWaitlistDelete,
      },
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "seatActionBody" },
        test: TESTS.productsSeatsAndWaitlistTransition,
      },
    },
  },

  "src/app/api/admin/products/[id]/seats/[seatId]/date/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "moveDatedSeatBody" },
        test: TESTS.productsSeatsDate,
      },
    },
  },

  "src/app/api/admin/products/[id]/waitlist/[waitlistEntryId]/route.ts": {
    adminClient:
      "the `invite` action alone; send_seat_offer is granted to service_role only because its two siblings answer a family with no session at all, and the three seat-offer functions share one authorization model. The admin's identity is established by this route's own role gate, and the promote action and the removal still run on the user client",
    handlers: {
      DELETE: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.productsSeatsAndWaitlistDelete,
      },
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "waitlistEntryActionBody" },
        test: TESTS.productsSeatsAndWaitlistTransition,
      },
    },
  },

  // The admin seat move: a subscribed seat and its Stripe subscription move
  // together (the club switch); a seat nothing bills monthly moves alone. Both
  // handlers read on the CALLER's client — every table involved carries an
  // admin-full-access policy, and both move RPCs re-check the role internally,
  // so a service-role call would have no auth.uid() to read.
  "src/app/api/admin/products/[id]/seats/[seatId]/switch/route.ts":
    {
      adminClient:
        "the subscription price cache alone, on the commit: getOrCreateSubscriptionPrice writes product_subscription_prices and reconciles the Stripe Product behind it, and takes the service-role client by signature. The check mints nothing and touches it not at all, and the RPC that ends the seat and starts the next runs on the user client",
      handlers: {
        GET: {
          posture: ADMIN_ONLY,
          // The check takes its target as a query parameter, not a body: it is
          // a read the dialog re-runs per picked target.
          body: { kind: "none" },
          test: TESTS.productsSeatsSwitch,
        },
        POST: {
          posture: ADMIN_ONLY,
          body: { kind: "json", schema: "switchClubCommitBody" },
          test: TESTS.productsSeatsSwitch,
        },
      },
    },

  // The lazy expiry sweep. There is no cron job behind seat offers: expiry is
  // observed by somebody opening a page that would care, and this is that call.
  "src/app/api/admin/seat-offers/sweep/route.ts": {
    adminClient:
      "claim_expired_seat_offer_notifications is service_role-only, along with the rest of the seat-offer trio, and the staff mails it feeds read a family whose row the caller has no policy on",
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.seatOfferSweep,
      },
    },
  },

  "src/app/api/admin/products/[id]/waitlist/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "adminAddToWaitlistBody" },
        test: TESTS.productsWaitlistAdd,
      },
    },
  },

  "src/app/api/admin/products/[id]/seats/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "adminEnrollParticipantBody" },
        test: TESTS.productsSeats,
      },
    },
  },

  // The catalogue routes. All three write the `catalogue_images` table on the
  // caller's own session — an admin-only RLS policy is what decides there — and
  // reach for the service-role client for the entry's purpose's storage bucket
  // alone, the one writer the buckets' guarantees are kept behind.
  "src/app/api/admin/catalogue-images/route.ts": {
    adminClient:
      "privileged-bucket storage upload only, into the purpose's bucket; the catalogue row is inserted on the user client",
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: {
          kind: "multipart",
          schema:
            "inline: one `file`, its required `purpose` (parsed by the catalogueImagePurpose enum) and an optional `label`, read by readImageUpload — the file's size is measured against the purpose by refuseUnlessPurposeSize, and the label is capped rather than refused (catalogueImageLabel governs the rename route, where the label is the request)",
        },
        test: TESTS.catalogueImagesUpload,
      },
    },
  },

  "src/app/api/admin/guides/route.ts": {
    adminClient:
      "privileged-bucket storage only, in the private guides bucket: the new object's upload, and the delete of the object a replace lets go of or a refused write leaves behind, all inside storeGuideFile; the guide's rows are written by the admin-guarded create_guide and save_guide_file on the user client",
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: {
          kind: "multipart",
          schema:
            "inline: one `file`, checked as a PDF by its first bytes and against GUIDE_UPLOAD_MAX_BYTES by storeGuideFile; its `locale`, parsed by the guideLocale enum; and exactly one of `guideId` (a uuid, the guide the file goes to) or `label` (a new guide's, parsed by the guideLabel schema inside storeGuideFile)",
        },
        test: TESTS.adminGuidesUpload,
      },
    },
  },

  "src/app/api/admin/guides/[id]/file/route.ts": {
    handlers: {
      GET: {
        posture: ADMIN_ONLY,
        // The language is a query parameter, parsed by the guideLocale enum.
        body: { kind: "none" },
        test: TESTS.adminGuidesFile,
      },
    },
  },

  "src/app/api/admin/landing-pages/[id]/publication/route.ts": {
    handlers: {
      PUT: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.adminPublication,
      },
      DELETE: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.adminPublication,
      },
    },
  },

  "src/app/api/admin/library/[id]/publication/route.ts": {
    handlers: {
      PUT: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.adminPublication,
      },
      DELETE: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.adminPublication,
      },
    },
  },

  "src/app/api/admin/catalogue-images/[id]/route.ts": {
    adminClient:
      "privileged-bucket object removal only, from the entry's purpose's bucket; the row delete and the linked-product count run on the user client",
    handlers: {
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "renameCatalogueImageBody" },
        test: TESTS.catalogueImagesManage,
      },
      DELETE: {
        posture: ADMIN_ONLY,
        body: { kind: "none" },
        test: TESTS.catalogueImagesManage,
      },
    },
  },

  "src/app/api/admin/catalogue-images/[id]/replace/route.ts": {
    adminClient:
      "privileged-bucket storage upload only, into the replaced entry's purpose's bucket; the catalogue row and the one-statement repoint of every linked product run on the user client",
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: {
          kind: "multipart",
          schema:
            "inline: one `file`, read by readImageUpload — the replaced entry supplies the label and the purpose the file is measured against, so the form carries nothing else that is read",
        },
        test: TESTS.catalogueImagesReplace,
      },
    },
  },

  // Both product routes are plain JSON because a product's picture is a
  // catalogue entry it points at: no file rides along, so there is no
  // multipart form to read and no storage for these routes to touch.
  "src/app/api/admin/products/[id]/update/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "updateProductData" },
        test: TESTS.productsUpdate,
      },
    },
  },

  "src/app/api/admin/products/create/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "createProductData" },
        test: TESTS.productsCreate,
      },
    },
  },

  "src/app/api/admin/send-test-discord-message/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "sendTestDiscordMessageBody" },
        test: TESTS.sendTestDiscordMessage,
      },
    },
  },

  "src/app/api/admin/send-test-email/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: {
          kind: "json",
          schema: "inline: requestSchema (declared on the primitive)",
        },
        test: TESTS.sendTestEmail,
      },
    },
  },

  "src/app/api/admin/send-test-slack-message/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "sendTestSlackMessageBody" },
        test: TESTS.sendTestSlackMessage,
      },
    },
  },

  "src/app/api/admin/site-notes/route.ts": {
    handlers: {
      PATCH: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "updateSiteNotesBody" },
        test: TESTS.adminSiteNotes,
      },
    },
  },

  "src/app/api/admin/whatsapp/send/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: {
          kind: "json",
          schema: "inline: requestSchema (declared on the primitive)",
        },
        test: TESTS.whatsappSend,
      },
    },
  },

  // --- Auth ----------------------------------------------------------------

  "src/app/api/auth/callback/route.ts": {
    adminClient:
      "two uses. First, an account that exists: one write on the signed-in caller's own profile, email_verified_at, which authenticated has no UPDATE grant on, plus forfeit_password. This happens when the account's address was never proven and a provider identity on the account reports that same address verified. The revoke of every other session runs first, on the session's own client, and the stamp is written only after it and the forfeit succeed. Second, a sign-in that found no profile: auth_user_sign_up_state reads the exchanged user's auth row, which no API role can read, and delete_leftover_auth_user_by_id removes that same user when the row has no address or is not clean (a password, more or fewer than one identity, an email identity, or an address its identity no longer reports). It may be a squatter's row that the victim's Google identity was linked into, and deleting it also ends the squatter's sessions. The delete is one locked step that keeps a row that has gained a profile.",
    handlers: {
      GET: {
        posture: {
          kind: "session-mutating-public",
          reason:
            "the Google sign-in redirect target: it exchanges the provider's code for a session, so it must be reachable before one exists. Returns only redirects, on the trusted origin. Its caller-supplied return target (`redirect`) is read through resolveReturnTarget(), which keeps only a same-origin page that is not an auth step; `as` is read as gedu only when it says so exactly, and `locale` only when it is a supported locale. Any session whose profile cannot be read is signed out and refused, and a gamer account's freshly minted session is signed out and refused. A sign-in that finds no profile never keeps its session: it is signed out on the response. A clean auth row (no password, exactly one non-email identity, an address) is handed to the sign-up page with a signed, httpOnly, SameSite=Lax pending sign-up cookie (HMAC under PIN_COOKIE_SECRET, 30 minutes) carrying the user id, `as` and the resolved return target. Any other row is deleted and the person is sent back to login to try again. A non-gamer account whose address was never verified, with a provider identity that verified the same address, has every other session revoked, its password forfeited and the address stamped verified.",
        },
        body: { kind: "none" },
        test: TESTS.callback,
      },
    },
  },

  "src/app/api/auth/forgot-password/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "a password reset is requested by someone who cannot sign in — and, from the settings page, by someone who is signed in and wants a new password anyway; it is gateless because the first caller has no session to gate, not because the second is exempt from one. Always answers 200 regardless of whether the address exists, which is the enumeration defence",
        },
        body: {
          kind: "json",
          // Parsed inside the handler rather than through the primitive's body
          // slot: the slot answers 400 on a schema failure, and this route must
          // answer 200 whatever happens or the answer itself enumerates.
          schema: "inline: requestSchema (parsed in-handler)",
        },
        test: TESTS.forgotPassword,
      },
    },
  },

  "src/app/api/auth/register/route.ts": {
    adminClient:
      "Auth Admin API (self-registration creates the auth user before any session exists, and deletes the new one again when the account cannot be created), plus create_parent — granted to service_role alone because it grants the customer role and writes, in one transaction, the profile, the write-once registration marketing answer authenticated has no UPDATE grant on, the terms against their current versions, and the Klaviyo filing; plus delete_leftover_auth_user, which deletes a profile-less leftover auth user holding the address in one locked step, service_role only because it writes auth.users",
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "parents self-register, so no session can exist yet. It creates an account and mails a verification link to the address that account was created with — the same creation power as the educator registration route. The exposure is one step wider, on purpose: an address that already has an account gets a distinct 409, where the educator route collapses every refusal into one 400. That confirms account existence to anyone who asks, and it is accepted because registration has to tell the parent which of the two problems they have, and because the client-side flow this replaced leaked the same fact through the empty identities array signUp() returns. Unlike forgot-password, which answers 200 whatever it finds because nobody needs to be told anything by it. The account it creates is never privileged: create_parent writes the customer role itself and takes no role argument, so no key in the body can influence what is granted",
        },
        body: { kind: "json", schema: "registerParentBody" },
        test: TESTS.register,
      },
    },
  },

  "src/app/api/auth/pin/forgot/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["customer"],
          allowUnverified: true,
        },
        body: { kind: "none" },
        test: TESTS.pin,
      },
    },
  },

  "src/app/api/auth/pin/reset/route.ts": {
    adminClient:
      "resolves its user from a signed token rather than a session, so there is no caller to act as",
    handlers: {
      POST: {
        posture: {
          kind: "signed-token",
          reason:
            "completes a PIN reset from an emailed link. The signed, single-use token delivered to the parent's inbox IS the authorization; a session cannot be required because the parent is locked out of the one they have",
        },
        body: { kind: "json", schema: "inline: { token, pin }" },
        test: TESTS.pin,
      },
    },
  },

  "src/app/api/auth/pin/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["customer"],
          allowUnverified: true,
        },
        body: { kind: "json", schema: "pinBody" },
        test: TESTS.pin,
      },
    },
  },

  "src/app/api/auth/pin/status/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "role-gated",
          roles: ["customer"],
          allowUnverified: true,
        },
        body: { kind: "none" },
        test: TESTS.pin,
      },
    },
  },

  "src/app/api/auth/pin/verify/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["customer"],
          allowUnverified: true,
        },
        body: { kind: "json", schema: "pinBody" },
        test: TESTS.pin,
      },
    },
  },

  "src/app/api/auth/verify-email/send/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          // Every role, because the real question is about the ADDRESS rather
          // than the role and the handler is where it can be asked: a gamer
          // holds a real inbox only in sign-in mode `email`, which lives one
          // table over. The other two modes carry a synthetic
          // `@gamer.sogverse.internal` handle with nobody to write to and
          // nothing a stamp on it would mean, and the handler answers those 403.
          roles: ["customer", "gamer", "gedu", "admin"],
        },
        body: { kind: "none" },
        test: TESTS.verifyEmailSend,
      },
    },
  },

  "src/app/api/auth/signout/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "session-mutating-public",
          reason:
            "clearing a session must work even when the session is already unusable, so requiring a valid one would strand exactly the callers who need it. POST-only is the CSRF control: a cross-origin top-level POST carries no SameSite=Lax cookie, so a hostile page cannot force a sign-out. Answers a 303 the browser follows as a full-page GET",
        },
        body: {
          kind: "raw",
          reason:
            "an HTML form post carrying at most one urlencoded field, `next`, the internal path to land on; it is resolved through resolveInternalPath() with '/' as the fallback, and there is nothing else to validate, so no schema",
        },
        test: TESTS.signout,
      },
    },
  },

  "src/app/api/auth/switch-account/route.ts": {
    adminClient: "Auth Admin API (user lookup and magic-link generation)",
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["customer", "gamer"],
          allowUnverified: true,
        },
        body: { kind: "json", schema: "switchAccountBody" },
        test: TESTS.switchAccount,
      },
    },
  },

  "src/app/api/auth/sign-up/route.ts": {
    adminClient:
      "the pending sign-up's auth-state read (auth_user_sign_up_state, which reads auth.users, readable by no API role) and the auth user read for the provider's names, both in the shared pending sign-up module; create_parent and create_gedu, granted to service_role alone because they grant a role and write, in one transaction, the profile and the columns authenticated has no write grant on, holding the auth row to the clean rule under a lock; delete_leftover_auth_user_by_id for a row that is not clean, through the same module; generateLink, which mints the new account's magic link server-side so its session can be verified onto this response once the create has succeeded; and the read-backs after the response: email_verified_at for the welcome mail, and the new parent's account for the conversion report",
    handlers: {
      POST: {
        posture: {
          kind: "signed-token",
          reason:
            "creates the account a provider sign-in found missing, so no session can exist: the OAuth callback signs the provider's session out and sets a signed, httpOnly, SameSite=Lax pending sign-up cookie (HMAC under PIN_COOKIE_SECRET, 30 minutes) naming the auth user, and that cookie is the whole authorization. The auth row it names is read again before anything is written: a missing, forged or expired cookie or a vanished row answers 401, a row that has gained a profile 409, and a row that is not clean (no address, a password, more or fewer than one identity, an email identity) is deleted and answered 401. The account takes the row's own address, never one from the body, and only when it equals the provider identity's address (403 otherwise). A session is minted only by the request whose create succeeded. `as` chooses a parent or a Gedu account, both of which anyone may open, so the body cannot influence the role beyond that choice",
        },
        body: { kind: "json", schema: "providerSignUpBody" },
        test: TESTS.signUp,
      },
    },
  },

  "src/app/api/auth/sign-up/cancel/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "the sign-up page's way out for someone signed out by definition: it only expires the pending sign-up cookie and answers a 303 to the login page. Ending a sign-up costs its owner one more press of the provider's button, and nothing else is read or written",
        },
        body: {
          kind: "raw",
          reason:
            "an HTML form post carrying at most two urlencoded fields: `locale`, the language the login page opens in, narrowed with isSupportedLocale() so anything else sends the bare path; and `redirect`, the return target the login page carries on, read through resolveReturnTarget() so anything that is not a page to return to is dropped. There is nothing else to validate and no schema",
        },
        test: TESTS.signUpCancel,
      },
    },
  },

  // --- Checkout and billing ------------------------------------------------

  "src/app/api/checkout/products/create/route.ts": {
    adminClient:
      "caches a Stripe customer id onto the grant-locked billing table; an authenticated write path there would let a user point their billing row at someone else's Stripe customer",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "createCheckoutBody" },
        test: TESTS.checkout,
      },
    },
  },

  "src/app/api/parent/billing-portal/route.ts": {
    adminClient: "same Stripe-customer helper as checkout",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "billingPortalBody" },
        test: TESTS.billingPortal,
      },
    },
  },

  "src/app/api/parent/email-marketing/route.ts": {
    handlers: {
      GET: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "none" },
        test: TESTS.parentEmailMarketing,
      },
      PUT: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "emailMarketingStanding" },
        test: TESTS.parentEmailMarketing,
      },
    },
  },

  // --- Chat ----------------------------------------------------------------

  "src/app/api/chat/images/route.ts": {
    adminClient:
      "the storage write alone — the private `chat-images` bucket grants SELECT to `authenticated` and nothing else, deliberately, because its one policy is the whole READ boundary (it joins the object's name back to the message row and asks the channel-membership predicate) and no client role may write there at all. The row is created first by send_chat_image_message on the caller's own client, where the membership and lock guards are the real authorization; the same user client also flips image_stored_at through mark_chat_image_stored once the object lands (the realtime event every other viewer's fetch waits for — a 200 means row, object and flag all committed) and runs the compensating hide when either late step fails, so nothing privileged decides who may send a picture or into which channel",
    handlers: {
      POST: {
        posture: {
          kind: "any-authenticated",
          reason:
            "any member of the channel may send a picture, and 'member of this channel' is a question about a row rather than about a role — the guarded send RPC on the caller's own client answers it, along with whether a moderator has locked them. A role gate would be the wrong shape twice over: a gamer, a parent, a gedu and an admin are all equally entitled, and none of them is entitled in a channel they are not in. So the session is what this gate checks and the RPC is the boundary — the same posture the session-photo route would carry if its uploaders were not a fixed staff set",
        },
        body: {
          kind: "multipart",
          schema:
            "chatImageUploadFields for the three form fields (the client-generated message id, the channel, an optional reply target), read beside one `file` the route verifies by magic bytes and byte cap and then re-encodes. There is deliberately no dimensions field: the route measures them from its own re-encode, so a client-claimed pair has nowhere to arrive",
        },
        test: TESTS.chatImageUpload,
      },
    },
  },

  "src/app/api/chat/images/[id]/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "any-authenticated",
          reason:
            "any member of the channel may read its pictures — the same row-not-role shape as the upload route. The real boundary is the chat-images bucket's one storage SELECT policy, which the handler exercises by calling storage.download on the CALLER'S OWN client: membership, the family time bound and the hidden retraction are decided there, per fetch, and this gate only establishes there is a session to ask as. No admin client on the read path, no signed URL minted anywhere — an <img> cannot carry an auth header, so this route is the translation from session cookies to policy answer, and a refusal and an absent object answer identically with 404 so nothing here is an oracle for message ids or hidden state",
        },
        body: { kind: "none" },
        test: TESTS.chatImageRead,
      },
    },
  },

  // --- IndexNow --------------------------------------------------------------

  "src/app/api/indexnow/key/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "public",
          reason:
            "the IndexNow key file, which search engines fetch with no session to check that a submission naming the key came from this site; the protocol publishes the key on the site it vouches for, so the answer — the key as plain text, or a 404 with none configured — discloses nothing that is not meant to be public, and the handler reads no cookie, no database and no input",
        },
        body: { kind: "none" },
        test: TESTS.indexNowKey,
      },
    },
  },

  // --- Discord -------------------------------------------------------------

  "src/app/api/discord/interactions/route.ts": {
    adminClient:
      "webhook; no session by construction. `/link` inserts the hash of a one-time account-linking token into discord_link_tokens, which only the service role can write, for the Discord user Discord's signed payload names; the token links nothing until a signed-in Gedu or admin spends it through consume_discord_link_token on their own session. `/sub` reads a gedu's seats and files their absence, and a substitution DM's Offer and Decline buttons answer a request, through functions granted to service_role alone, each of which resolves the gedu from the Discord id the signed payload names and refuses an id with no gedu linked. After a DM press it reads the request's notification snapshot to redraw that DM, which shows the presser only the pool's session facts and their own answer, and runs the notification sync for that one request",
    handlers: {
      POST: {
        posture: {
          kind: "webhook",
          verifier: "discord-ed25519",
          reason:
            "Discord's interaction endpoint. There is no session — the Ed25519 signature over the timestamp and raw body is the authorization, and Discord de-registers an endpoint that fails its verification handshake",
        },
        body: {
          kind: "raw",
          reason: "the signature is computed over the exact bytes sent",
        },
        test: TESTS.discordInteractions,
      },
    },
  },

  "src/app/api/discord/link/route.ts": {
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["admin", "gedu"] },
        body: { kind: "json", schema: "discordLinkBody" },
        test: TESTS.discordLink,
      },
    },
  },

  // --- Family and help -----------------------------------------------------

  "src/app/api/family/list/route.ts": {
    adminClient:
      "a gamer legitimately reads siblings beyond their own row-level view; the resolver is scoped to the verified caller's family",
    handlers: {
      GET: {
        posture: {
          kind: "role-gated",
          roles: ["customer", "gamer"],
          allowUnverified: true,
        },
        body: { kind: "none" },
        test: TESTS.familyList,
      },
    },
  },

  "src/app/api/help-requests/route.ts": {
    adminClient:
      "the submission write runs on the user client; the admin client survives only to resolve a gamer's reply-to (their parent's address), which is not in the submitter's view and must not be returnable",
    handlers: {
      POST: {
        // Every role, which is the shared gate's way of spelling "any
        // authenticated caller". Recorded as role-gated rather than
        // any-authenticated because that is what the code does — it loads the
        // profile and applies the parent-PIN gate along the way.
        posture: {
          kind: "role-gated",
          roles: ["admin", "customer", "gamer", "gedu"],
        },
        body: { kind: "json", schema: "inline: helpRequestSchema" },
        test: TESTS.helpRequests,
      },
    },
  },

  // --- Gamer accounts ------------------------------------------------------

  "src/app/api/gamers/[id]/route.ts": {
    adminClient:
      "Auth Admin API (metadata and password updates) interleaved with writes to a LINKED user's rows; a profile-less leftover auth user holding the target address is deleted (never adopted) and the move retried once",
    handlers: {
      PATCH: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "updateGamerBody" },
        test: TESTS.gamersUpdate,
      },
    },
  },

  "src/app/api/gamers/create/route.ts": {
    adminClient:
      "Auth Admin API (user creation, deleting a profile-less leftover auth user holding the address so a direct sign-up cannot squat a username, with delete-on-failure compensation), plus the create-and-link RPC — create_gamer is granted to service_role alone because it takes both the gamer and the parent as parameters (the child has no session and the parent's own client cannot create another account's profile), and it is what records the parent's guardian declaration about this child in the same transaction",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "createGamerBody" },
        test: TESTS.gamersCreate,
      },
    },
  },

  "src/app/api/gamers/[id]/verification/send/route.ts": {
    adminClient:
      "reads the child's sign-in mode, and the shared sender reads the child's own address — none of which the parent's own client is granted, while the two things that decide entitlement (the parent_gamer link and the rate-limit RPC's is_parent_of guard) both run on the caller's client",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "none" },
        test: TESTS.gamersVerificationSend,
      },
    },
  },

  // --- Educator surfaces ---------------------------------------------------

  // The role gate only establishes that the caller is staff. WHICH children
  // they may edit is decided by the RPC underneath, which re-derives the caller
  // from auth.uid() and refuses any gamer who is not actively participating in
  // a group that caller is assigned to — so the gamer id in the path names a
  // target and grants nothing.
  //
  // `admin` is among the roles because the admin group details page
  // renders the gedu workspace's roster body unchanged, inline username
  // editor included: a surface that shows the control has to serve it. This
  // aligns two surfaces rather than granting a power — an admin already holds
  // this exact edit on /admin/users/[id], so nothing here is reachable to them
  // that is not reachable elsewhere. The RPC is still the authorization: an admin
  // passes its "and you teach this group" half by role, exactly as they do on
  // the session writers, and every other refusal in the
  // function — the target must be a gamer, a customer or a gamer is refused on
  // the first statement — binds them identically.
  "src/app/api/gedu/gamers/[gamerId]/minecraft/route.ts": {
    handlers: {
      PATCH: {
        posture: { kind: "role-gated", roles: ["gedu", "admin"] },
        body: { kind: "json", schema: "updateGroupMemberMinecraftBody" },
        test: TESTS.geduGamerMinecraft,
      },
    },
  },

  // The Roblox twin of the route above, and the same reasoning applies verbatim:
  // the role gate says "an educator or an admin", and `set_group_member_roblox`
  // says which children that caller may touch, re-deriving them from auth.uid()
  // and letting an admin past the group half alone. It admits an admin alongside
  // its twin — the editor the admin page renders is one component serving both
  // platforms, so one of the two routes admitting an admin would ship a
  // control that works on Minecraft groups and 403s on Roblox ones.
  "src/app/api/gedu/gamers/[gamerId]/roblox/route.ts": {
    handlers: {
      PATCH: {
        posture: { kind: "role-gated", roles: ["gedu", "admin"] },
        body: { kind: "json", schema: "updateGroupMemberRobloxBody" },
        test: TESTS.geduGamerRoblox,
      },
    },
  },

  // --- Educator self-registration ------------------------------------------

  "src/app/api/gedu/register/route.ts": {
    adminClient:
      "Auth Admin API (self-registration creates the auth user before any session exists, and deletes the new one again when the account cannot be created), plus create_gedu — service_role only because it grants the gedu role; plus delete_leftover_auth_user, which deletes a profile-less leftover auth user holding the address in one locked step, service_role only because it writes auth.users",
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "educators self-register, so no session can exist yet. The highest-value public route on the surface: it creates an account, and the account it creates is unverified until an admin approves it",
        },
        body: { kind: "json", schema: "registerGeduBody" },
        test: TESTS.geduRegister,
      },
    },
  },

  // --- Educator invoicing --------------------------------------------------

  // The gedu's own month as a CSV or PDF attachment — a read, so a GET the page
  // links to, with no body. Which seats reach the file is decided by the RPC
  // underneath, on the gedu's own client: it answers for auth.uid() alone and
  // is guard-first on the gedu role, so this gate is the first of two layers.
  "src/app/api/gedu/invoicing/export/route.ts": {
    handlers: {
      GET: {
        posture: { kind: "role-gated", roles: ["gedu"] },
        body: { kind: "none" },
        test: TESTS.geduInvoicingExport,
      },
    },
  },

  // --- Educator sessions ---------------------------------------------------

  // Mailing every family in a group is a trust boundary, so the gate asks for a
  // certified educator on top of the role — group assignment already implies
  // certification, so this declares the posture rather than narrowing who
  // passes, and the gate applies that test only to a caller whose role is
  // `gedu`, so the admin below is unaffected by it. WHICH group may be mailed is
  // decided by the claim RPC underneath, which re-derives the caller from
  // auth.uid(), refuses a gedu a group they do not teach, and refuses anybody a
  // session with no report or one already sent.
  //
  // `admin` is among the roles because the same session panel sits on
  // the admin product page over the same feed component and the same claim. The
  // claim is still the authorization: an admin passes its group half by role,
  // exactly as they do on the four other session writers, and every other
  // refusal binds them identically.
  "src/app/api/gedu/sessions/email-report/route.ts": {
    adminClient:
      "the claim runs on the user client and is the authorization; the admin client resolves parents' addresses and locales and the admin list, which are not in a gedu's view and are never returned to either role",
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["gedu", "admin"],
          requireCertifiedGedu: true,
        },
        body: { kind: "json", schema: "emailSessionReportBody" },
        test: TESTS.geduSessionEmailReport,
      },
    },
  },

  // The two session-photo routes. Both are gated on the same two roles and both
  // carry their OWN reason for the service-role client rather than borrowing the
  // email route's above: what that one reaches past a gedu's view is families'
  // addresses, and what these two reach is a bucket with no policies at all.
  //
  // Both also carry the email route's certification gate, and for the same
  // reason: a photo of a child put in front of a family — or taken back out of
  // a report — is the same trust boundary as mailing the report itself, and the
  // three travel in one envelope. The gate applies the certification test to a
  // caller whose role is `gedu` alone, so naming admin does not relax it.
  "src/app/api/gedu/sessions/images/route.ts": {
    adminClient:
      "the storage upload alone — the `session-images` bucket carries no policies, deliberately, because the unguessable object name IS the access control. The row is inserted on the caller's own client, where the RPC's assignment guard is the real authorization boundary and this route's role gate is only the coarse filter in front of it; the same user client also runs the compensating delete when the upload fails, so nothing privileged decides who may attach a photo",
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["gedu", "admin"],
          requireCertifiedGedu: true,
        },
        body: {
          kind: "multipart",
          schema:
            "addSessionImageFields for the four form fields (group, session date, claimed width and height), read beside one `file` the route verifies by magic bytes and byte cap — no JSON field, and no schema can describe the bytes",
        },
        test: TESTS.geduSessionImageAdd,
      },
    },
  },

  "src/app/api/gedu/sessions/images/[id]/route.ts": {
    adminClient:
      "the storage object delete alone — the bucket carries no policies, and an object must be removed through the Storage API because a SQL delete of storage.objects orphans the backing file. The OBJECT goes first here so that a failed removal leaves the photo on the card to retry, which is why the authorization does not ride on the row delete: a check-only RPC (assert_can_delete_session_image) runs on the caller's own client BEFORE the privileged storage call, resolving the photo's group from its session row exactly as the delete RPC does, and the delete RPC re-runs that guard on the row afterwards. This route's role gate is the coarse filter in front of both",
    handlers: {
      DELETE: {
        posture: {
          kind: "role-gated",
          roles: ["gedu", "admin"],
          requireCertifiedGedu: true,
        },
        // The photo id is the whole request, and it arrives in the path.
        body: { kind: "none" },
        test: TESTS.geduSessionImageRemove,
      },
    },
  },

  // --- Guides --------------------------------------------------------------

  // A landing page's guide, downloaded by a signed-in reader. Every role passes
  // the gate, which is there for the session and its extra refusals (a locked
  // parent, a session with no account behind it); which guides the caller may
  // have is the database's answer on the caller's own session.
  "src/app/api/guides/[id]/download/route.ts": {
    adminClient:
      "the private guides bucket alone, to read the one object the database named after it answered on the caller's own session that they may have the guide — the bucket admits no reader but an admin's session, and no URL to an object is ever handed out",
    handlers: {
      GET: {
        posture: { kind: "role-gated", roles: ["admin", "customer", "gamer", "gedu"] },
        body: { kind: "none" },
        test: TESTS.guideDownload,
      },
    },
  },

  // --- Klaviyo sync --------------------------------------------------------

  "src/app/api/klaviyo-sync/sync/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "api-key",
          primitive: "verifyKlaviyoSyncRequest",
          reason:
            "pg_net calls it from the database; there is no session. The environment's KLAVIYO_SYNC_SECRET as a bearer token, compared in constant time, is the authorization, and an unset secret refuses everything. It only drains the Klaviyo outboxes and takes no input, so a caller can choose nothing about what is sent",
        },
        body: { kind: "none" },
        test: TESTS.klaviyoSyncSync,
      },
    },
  },

  // --- Landing pages -------------------------------------------------------

  "src/app/api/landing-pages/subscribe/route.ts": {
    adminClient:
      "a guide claim alone: the guide's file rows and its object in the private guides bucket, read for the one guide the live page's published copy names in the section the reader posted from — found on the anonymous client first, which is the whole of the authorization. Neither the rows nor the bucket admit a caller with no session, and no URL to an object is ever handed out",
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "a landing page's reader signs up for email, or claims a guide by email, with no account and no session. It stores nothing about them and writes the address to Klaviyo's single opt-in newsletter list, answering a new address and one already on the list identically so it reveals nothing about who is subscribed. A guide claim hands out only the guide the live page's own section names, which any stranger reading that page is offered",
        },
        body: { kind: "json", schema: "landingSubscribeBody" },
        test: TESTS.landingSubscribe,
      },
    },
  },

  // --- Locations -----------------------------------------------------------

  "src/app/api/locations/search/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "public",
          reason:
            "the educator registration page asks an applicant where they can work before any account exists, so search cannot require a session. It reads two tables of public reference data — `locations` and `postal_codes` — and every row of both is already SELECTable by anon directly, under identical policies, so the route narrows that surface rather than widening it, and bounds the needle length and page size on the way in. It reads no session at all, which is what lets its answer be cached and shared",
        },
        body: { kind: "none" },
        test: TESTS.locationsSearch,
      },
    },
  },

  // --- Minecraft -----------------------------------------------------------

  "src/app/api/minecraft/account/route.ts": {
    handlers: {
      PATCH: {
        posture: { kind: "role-gated", roles: ["gamer", "gedu"] },
        body: { kind: "json", schema: "updateMinecraftAccountBody" },
        test: TESTS.minecraftAccount,
      },
    },
  },

  "src/app/api/minecraft/join-check/route.ts": {
    adminClient:
      "the game server holds no Sogverse session for a row policy to evaluate, so the join check reads as the service role once the API key has authenticated it: the Minecraft accounts linked to the asked-about uuid with their owners' first names and roles, then the linked gamers' active seats with their products' type, billing mode, dates, zone and names. It only reads, and answers with nothing beyond the gamers' first names, Minecraft usernames and those seats — a gedu who linked the uuid is counted, never named",
    handlers: {
      GET: {
        posture: {
          kind: "api-key",
          // The wart: this route compares its own key inline instead of going
          // through a shared helper, so what it names is the constant-time
          // compare itself. Moving it onto the shared partner-style gate would
          // also change its error bodies, which the game server reads.
          primitive: "timingSafeEqual",
          reason:
            "the game server calls this on player join; it has no user session to present. A bearer token compared in constant time is the authorization, and every refusal of the key or the uuid is answered before the database is touched",
        },
        body: { kind: "none" },
        test: TESTS.minecraftJoinCheck,
      },
    },
  },

  "src/app/api/minecraft/verify/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "public",
          reason:
            "a read-only passthrough to Mojang's public username lookup — no database access and no secrets. The public educator registration page checks a username before any account exists, so it cannot require a session",
        },
        body: { kind: "none" },
        test: TESTS.minecraftVerify,
      },
    },
  },

  // --- MCP (AI apps acting as an admin) --------------------------------------

  // One gate for both methods: GET is the 2025-era stream opener, which the
  // stateless server answers 405 once the caller is through.
  "src/app/api/mcp/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "oauth-bearer",
          roles: ["admin"],
          primitive: "withMcpAdmin",
          reason:
            "an AI app working for an admin holds no Sogverse cookie session; it presents an OAuth access token the project's own Auth server issued to it after the admin approved it on the consent page. The gate verifies the token's signature and expiry, that the project's Auth server issued it, and that it carries a client_id — which refuses a first-party session token lifted out of a browser and presented as a bearer — and then reads the caller's role on a client bound to the token, so the read runs under the admin's own row policies and a role change takes effect on the next request rather than when the grant expires. Every tool acts on a client bound to that token; the one service-role client is the uploader's write to a bucket only the service role writes — a picture's purpose's bucket, or the guides bucket — pinned with its reason in NON_ROUTE_ADMIN_CLIENT_SITES",
        },
        body: { kind: "none" },
        test: TESTS.mcp,
      },
      POST: {
        posture: {
          kind: "oauth-bearer",
          roles: ["admin"],
          primitive: "withMcpAdmin",
          reason:
            "the same gate as GET: the JSON-RPC traffic of an AI app holding an admin's OAuth grant, verified and role-checked on every request",
        },
        body: {
          kind: "json",
          schema:
            "the MCP SDK: the JSON-RPC envelope, then each tool's own input schema under src/lib/mcp/",
        },
        test: TESTS.mcp,
      },
    },
  },

  // The consent page's two buttons. Admin-only to mirror the page's refusal,
  // for the experience only: any signed-in user can approve their own
  // authorization directly against Supabase Auth, so what keeps a non-admin out
  // is the MCP endpoint's role check on every request.
  "src/app/api/oauth/consent/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "oauthConsentBody" },
        test: TESTS.oauthConsent,
      },
    },
  },

  // --- Partner API (Lynx Educate) ------------------------------------------
  //
  // Eight read-only resources published at `/docs/lynx-api`, all on one issued
  // key and all the same posture, plus the catch-all that answers every other
  // path under the prefix with the documented 404. Each authenticates, validates
  // its query against the contract schema, and answers the documented shape.
  //
  // None of these files names the service-role factory, and none carries an
  // `adminClient` clause: the partner reads construct it in exactly one module,
  // pinned in NON_ROUTE_ADMIN_CLIENT_SITES with the one justification they all
  // share, and check 3 confines that module's accessor to the partner surface —
  // so the justification cannot be borrowed by anything else.

  "src/app/api/partner/[...path]/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerApi },
      POST: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerApi },
      PUT: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerApi },
      PATCH: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerApi },
      DELETE: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerApi },
    },
  },

  "src/app/api/partner/v1/products/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerProducts },
    },
  },

  "src/app/api/partner/v1/campaigns/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerCampaigns },
    },
  },

  "src/app/api/partner/v1/families/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerFamilies },
    },
  },

  "src/app/api/partner/v1/enrolments/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerEnrolments },
    },
  },

  "src/app/api/partner/v1/sessions/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerSessions },
    },
  },

  "src/app/api/partner/v1/feedback/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerFeedback },
    },
  },

  "src/app/api/partner/v1/roblox-research/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerRobloxResearch },
    },
  },

  "src/app/api/partner/v1/traffic/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerTraffic },
    },
  },

  "src/app/api/partner/v1/consent/route.ts": {
    handlers: {
      GET: { posture: PARTNER_KEY, body: { kind: "none" }, test: TESTS.partnerConsent },
    },
  },

  // --- Page events (the browser's moments, reported from the server) --------

  "src/app/api/page-events/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "optional-auth",
          reason:
            "the server twin of a browser event on any page, which an anonymous visitor reaches as often as a parent, so no session can be required. The session decides who may be reported and fails closed: anonymous is reported naming nobody, a signed-in customer is reported with their own account read on their own session, and a gamer, an admin, a gedu, or a session whose claims or profile cannot be read reports nothing. Nothing in the body is trusted: the stated page must be an internal path in canonical form and no token page — not a single-use-token or capability-link page, not an unknown path, not a query returning to one — the product is re-read through the anon client and refused unless advertised and on its own page, the source URL is the trusted origin plus that page and its query, and each reporter gates on the request's own consent cookie. It answers 204 to everything, at once, so it reveals nothing; what a forged request can do is send the platforms an event the same visitor's browser pixel could send itself",
        },
        body: { kind: "json", schema: "pageEventBody" },
        test: TESTS.pageEvents,
      },
    },
  },

  "src/app/api/consent-answers/route.ts": {
    adminClient:
      "count_consent_answer is granted to service_role alone, so this route is the one way a count is written: the anonymous visitor answering the banner has no session to write as, and the table it counts into grants no client role anything",
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "the cookie banner's anonymous tally, sent by a visitor who has just answered it — refusals included, before any session or consent exists to gate on. It reads no cookie and no session and stores no identifier: only one of four answers, the UTC day and, when the stated path is one of the public marketing pages, its internal path — a value carrying a query or fragment, like any other path, counts under no page. It answers 204 to everything, at once, so it reveals nothing. Anyone can inflate the counts with forged requests, which the owner accepted rather than defend against: the figure is a rate for admins and the partner, not money or access",
        },
        body: { kind: "json", schema: "consentAnswerBody" },
        test: TESTS.consentAnswers,
      },
    },
  },

  "src/app/api/purchase-events/route.ts": {
    adminClient:
      "the once-only claim on a booking's advertising report, an UPDATE on bookings, which authenticated holds no write grant on; a client-side write there would let a parent clear or set the claim and so report a purchase twice or never. The booking is first read on the caller's own session, so only their own can be claimed, and the product read beside it names only the seat's own product",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "purchaseEventBody" },
        test: TESTS.purchaseEvents,
      },
    },
  },

  // --- Enrollments and the waitlist -----------------------------------------

  "src/app/api/enrollments/cancel/route.ts": {
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "cancelEnrollmentBody" },
        test: TESTS.cancelEnrollment,
      },
    },
  },

  "src/app/api/waitlist/route.ts": {
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "joinWaitlistBody" },
        test: TESTS.waitlist,
      },
      DELETE: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "leaveWaitlistBody" },
        test: TESTS.waitlist,
      },
    },
  },

  // Answering a seat offer from inside My SOG. The session is the credential
  // here and there is no token — the public sibling below is the other way
  // round, and they are two routes on purpose: one handler taking either would
  // be one handler where a missing token can be read as "must be the session
  // path".
  "src/app/api/waitlist/seat-offer/route.ts": {
    adminClient:
      "respond_seat_offer is service_role-only because its public sibling has no session to guard on; the caller's ownership of the waitlist entry is established first, on the caller's own client under their own RLS, and the staff mail reads a product and profiles they hold no policy on",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["customer"] },
        body: { kind: "json", schema: "inAppSeatOfferRespondBody" },
        test: TESTS.seatOfferInApp,
      },
    },
  },

  // --- Seat offers (public) ------------------------------------------------

  "src/app/api/seat-offer/respond/route.ts": {
    adminClient:
      "there is no session on this path at all — the signed token is the authorization — so every read and the write behind it run on the service-role client, and the token's compare-and-swap inside respond_seat_offer is what narrows that to one waitlist entry and one offer",
    handlers: {
      POST: {
        posture: {
          kind: "public",
          reason:
            "a family answers a seat offer from the link in their inbox, and the person clicking has no usable session: on a shared family tablet a parent is as likely to be signed in as their own child as as themselves, and bouncing them would simply lose the link. The signed token names one waitlist entry and one exact offer instant, both HMAC'd under PIN_COOKIE_SECRET with a `seat-offer:` domain prefix, and the RPC behind it compares that instant against the entry before writing — so possession of the link authorizes exactly one answer to exactly one offer. THE DISCLOSURE BOUNDARY IS THE SIGNATURE, and this route is deliberately less uniform than it looks: a token whose HMAC does not verify is answered `invalid` and told nothing else, which is what keeps an unauthenticated prober from confirming that any waitlist entry id exists. A token whose HMAC does verify is one we minted for one exact offer, so its holder may be told that offer is spent — every consumed shape (accepted, admin-promoted, declined, withdrawn, superseded by a re-offer) comes back as the single `used`, which never says WHICH, and the page points at My SOG rather than narrating a family's history from a page with no session on it. Nothing acts on a GET: the emailed buttons land on a page that only renders, and this POST is what that page's own buttons call, so a mail scanner following the link cannot take a seat. Note the token's expiry now gates ACCEPT alone — a decline is honoured for as long as the entry exists, and a late one deliberately mails nobody",
        },
        body: { kind: "json", schema: "seatOfferRespondBody" },
        test: TESTS.seatOfferRespond,
      },
    },
  },

  // --- Roblox --------------------------------------------------------------

  "src/app/api/roblox/account/route.ts": {
    handlers: {
      PATCH: {
        posture: { kind: "role-gated", roles: ["gamer", "gedu"] },
        body: { kind: "json", schema: "updateRobloxAccountBody" },
        test: TESTS.robloxAccount,
      },
    },
  },

  "src/app/api/roblox/avatars/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "any-authenticated",
          reason:
            "it takes Roblox account ids and answers with Roblox CDN URLs — both the platform's own public data — and its handler reads no Sogverse row at all, so no role is more entitled to an answer than another and there is nothing here to own. What a session protects is not the data but the budget: the thumbnails API is rate limited to 60 requests a minute per IP across the whole serverless fleet, and an open route would be a free thumbnail proxy draining it",
        },
        body: { kind: "none" },
        test: TESTS.robloxAvatars,
      },
    },
  },

  "src/app/api/roblox/verify/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "public",
          reason:
            "a read-only passthrough to Roblox's public username lookup — no database access and no secrets. It mirrors the Minecraft verify route: a username is checked before any account exists, so it cannot require a session",
        },
        body: { kind: "none" },
        test: TESTS.robloxVerify,
      },
    },
  },

  // --- Slack ---------------------------------------------------------------

  "src/app/api/slack/interactions/route.ts": {
    adminClient:
      "webhook; no session by construction. The link command inserts the hash of a one-time account-linking token into slack_link_tokens, which only the service role can write, for the Slack user Slack's signed request names; the token links nothing until a signed-in admin spends it through consume_slack_link_token on their own session. Accept approves an offer through approve_session_substitution_offer_for_slack_user, granted to service_role alone, which resolves the admin from the Slack user id the signed payload names and refuses an id with no admin linked; it then runs the notification sync for that one request",
    handlers: {
      POST: {
        posture: {
          kind: "webhook",
          verifier: "slack-signature",
          reason:
            "the Slack app's slash commands and interactivity endpoint. There is no session — Slack's HMAC-SHA256 over the timestamp and raw body with the app's signing secret, compared in constant time and refused when the timestamp is more than five minutes off, is the authorization. Every request is answered inside Slack's three seconds — an empty 200, or a feedback form's field error — and the work runs after it. The feedback command and its form act only for a Slack user linked to an admin account, checked on opening and again on submission",
        },
        body: {
          kind: "raw",
          reason: "the signature is computed over the exact bytes sent",
        },
        test: TESTS.slackInteractions,
      },
    },
  },

  "src/app/api/slack/link/route.ts": {
    handlers: {
      POST: {
        posture: ADMIN_ONLY,
        body: { kind: "json", schema: "slackLinkBody" },
        test: TESTS.slackLink,
      },
    },
  },

  // --- Substitution notifications ------------------------------------------

  "src/app/api/substitution-notifications/observe/route.ts": {
    adminClient:
      "the close-out and the due kick read and file rows of the notification outbox and message tables, which grant the service role alone, and both functions are granted to nobody else. The caller chooses nothing: it takes no input, files only requests whose date has passed, and every kick goes through the Vault-gated pg_net call a write makes",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["admin", "gedu"] },
        body: { kind: "none" },
        test: TESTS.substitutionNotificationsObserve,
      },
    },
  },

  "src/app/api/substitution-notifications/sync/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "api-key",
          primitive: "verifySubstitutionSyncRequest",
          reason:
            "pg_net calls it from the database, and the local drain script by hand; there is no session. The environment's SUBSTITUTION_SYNC_SECRET as a bearer token, compared in constant time, is the authorization, and an unset secret refuses everything. It only drains the substitution notification outbox and takes no input, so a caller can choose nothing about what is sent",
        },
        body: { kind: "none" },
        test: TESTS.substitutionNotificationsSync,
      },
    },
  },

  // --- Team profiles -------------------------------------------------------

  "src/app/api/team/photos/[userId]/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "public",
          reason:
            "the public team page shows each public profile's photo to anyone, signed in or not, so the photo cannot require a session. The route reads with the anon key and no cookies, so the team-photos storage policy decides every read: anon may read an object only while it is the current photo of an approved admin's or Gedu's profile, re-asked on every request. Anything else answers 404, so it discloses nothing the public team page does not, and the answer not depending on who asks is what lets it be cached publicly",
        },
        body: { kind: "none" },
        test: TESTS.teamPhotos,
      },
    },
  },

  "src/app/api/team/profiles/[userId]/photo/route.ts": {
    adminClient:
      "the storage upload alone — the team-photos bucket admits no insert from a signed-in client, so this route is its only writer and every object in it has been through the re-encode and the size check. Who may store is decided before it on the caller's own client, by can_edit_team_profile, the same predicate the save and the bucket's delete policy ask; the admin client only performs the write that check has already allowed, into the folder of the person it was asked about",
    handlers: {
      POST: {
        posture: { kind: "role-gated", roles: ["admin", "gedu"] },
        body: {
          kind: "multipart",
          schema:
            "one `file` and no other field: the route verifies it by byte cap and magic bytes and re-encodes it to the team photo's exact stored size — the target person is the path's uuid param, and no schema can describe the bytes",
        },
        test: TESTS.teamPhotoUpload,
      },
    },
  },

  // --- User settings -------------------------------------------------------

  "src/app/api/user/locale/route.ts": {
    handlers: {
      PATCH: {
        posture: {
          kind: "any-authenticated",
          reason:
            "every role sets their own interface language, and the write is scoped to the caller's own row by a column grant plus a self-update policy, so the role is genuinely irrelevant here",
        },
        body: { kind: "json", schema: "setLocaleBody" },
        test: TESTS.userLocale,
      },
    },
  },

  // --- Platform tools ------------------------------------------------------

  // Resetting a Minecraft Education account password is a moderator power, so
  // it carries the same gate as the instant voice room: admins, plus gedus an
  // admin has certified. The in-app half of the Discord `/reset-password`
  // command, running through the same Graph module.
  "src/app/api/tools/minecraft-password-reset/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["admin", "gedu"],
          requireCertifiedGedu: true,
        },
        body: { kind: "json", schema: "minecraftPasswordResetBody" },
        test: TESTS.minecraftPasswordReset,
      },
    },
  },

  // --- Voice ---------------------------------------------------------------

  "src/app/api/voice/instant/create/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["admin", "gedu"],
          requireCertifiedGedu: true,
        },
        body: { kind: "none" },
        test: TESTS.voiceInstantCreate,
      },
    },
  },

  "src/app/api/voice/instant/end/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["admin", "gedu"],
          requireCertifiedGedu: true,
        },
        body: { kind: "json", schema: "inline: { code } (declared on the primitive)" },
        test: TESTS.voiceInstantEnd,
      },
    },
  },

  "src/app/api/voice/instant/exists/route.ts": {
    handlers: {
      GET: {
        posture: {
          kind: "public",
          reason:
            "the lobby checks whether a room code resolves before asking for camera and microphone permission, and a guest joining by link has no session. Reveals only that a code exists, which anyone holding the code could learn by joining",
        },
        body: { kind: "none" },
        test: TESTS.voiceInstantExists,
      },
    },
  },

  "src/app/api/voice/instant/token/route.ts": {
    handlers: {
      POST: {
        posture: {
          kind: "optional-auth",
          reason:
            "anyone holding the room code may join as a guest, and a recognized admin or verified educator is silently elevated to room owner. A public-or-gated binary cannot express it. Ownership is derived only from the server-side session lookup — never from the request body — and every ambiguous outcome falls through to guest",
        },
        body: { kind: "json", schema: "inline: instantRoomTokenBody" },
        test: TESTS.voiceInstantToken,
      },
    },
  },

  "src/app/api/voice/token/route.ts": {
    adminClient:
      "the self-healing occupancy prune is a cross-user system write no participant is authorized to make",
    handlers: {
      POST: {
        posture: {
          kind: "role-gated",
          roles: ["gedu", "gamer", "admin", "customer"],
        },
        body: { kind: "json", schema: "inline: { groupId } (declared on the primitive)" },
        test: TESTS.voiceToken,
      },
    },
  },

  // --- Webhooks ------------------------------------------------------------

  "src/app/api/webhooks/stripe/products/route.ts": {
    adminClient: "webhook; no session by construction",
    handlers: {
      POST: {
        posture: {
          kind: "webhook",
          verifier: "stripe-signature",
          reason:
            "Stripe posts payment events with no session. The signature over the raw body is the authorization. Its error contract is the inverse of Meta's: a failed write answers 5xx ON PURPOSE so Stripe retries the delivery",
        },
        body: {
          kind: "raw",
          reason: "the signature is computed over the exact bytes sent",
        },
        test: TESTS.stripeWebhook,
      },
    },
  },

  "src/app/api/webhooks/whatsapp/route.ts": {
    adminClient: "webhook; no session by construction",
    handlers: {
      GET: {
        posture: {
          kind: "webhook",
          verifier: "meta-challenge-timing-safe",
          reason:
            "Meta's subscription handshake: it echoes a challenge back when the shared verify token matches. The verify token is compared in constant time, like every other secret comparison on this surface — it was a plain equality check until the sweep fixed it",
        },
        body: { kind: "none" },
        test: TESTS.whatsappWebhook,
      },
      POST: {
        posture: {
          kind: "webhook",
          verifier: "meta-hmac-sha256",
          reason:
            "Meta posts inbound messages and delivery receipts with no session; an HMAC over the raw body, compared in constant time, is the authorization. Its error contract is the inverse of Stripe's: it must answer 200 even for an envelope it cannot parse, because Meta disables an endpoint that errors persistently",
        },
        body: {
          kind: "raw",
          reason: "the HMAC is computed over the exact bytes sent",
        },
        test: TESTS.whatsappWebhook,
      },
    },
  },
};

/**
 * Modules OUTSIDE the route surface that construct the service-role client.
 * Pinned here for the same reason the route entries are: the dangerous thing is
 * not any one use, it is a new use appearing without anyone weighing it.
 */
const NON_ROUTE_ADMIN_CLIENT_SITES: Record<string, string> = {
  "src/lib/supabase/admin.ts": "the client factory itself",
  "src/lib/pin-session-server.ts":
    "resolves a PIN-reset token to a user id with no session in hand; shared by the reset page and the reset route",
  "src/lib/pending-sign-up.server.ts":
    "reads the auth row a pending sign-up cookie names, for the sign-up page and its submit route alike: auth_user_sign_up_state and the auth user itself, neither readable by any API role, and no session exists to read with since the callback signed it out. It deletes that row when it is not clean, through delete_leftover_auth_user_by_id, which keeps one that has gained a profile",
  "src/lib/auth-email.server.ts":
    "names the service-role client's type only: the helpers that create or move an auth user, deleting a profile-less leftover holding the address and asking auth_user_for_email who holds it when GoTrue's error does not say, take the caller's service-role client as an argument and construct none of their own",
  "src/lib/password-reset.server.ts":
    "mints the recovery link and mails it, for a caller who by definition cannot sign in — and for the verify page, acting on a token it just validated rather than on a session",
  "src/lib/gamer-welcome.server.ts":
    "reads a CHILD's stored address and locale to mail them the link that verifies it; the child holds no session yet (that is what the mail is for) and the parent's own client is not granted that row's address",
  "src/lib/email-verification.server.ts":
    "redeems an emailed verification token, which authorizes itself — the reader may hold no session or somebody else's, and `email_verified_at` has no write grant outside the service role",
  "src/lib/seat-offer.server.ts":
    "reads an emailed seat offer for its landing page, which authorizes itself — the reader may hold no session or their own child's, and the page renders identically either way. It only reads: accepting is a POST behind a button, so a mail scanner following the link reaches this and stops",
  "src/lib/discord-link-token.server.ts":
    "reads the Discord username and expiry of a /link token for the confirm page, which names the account before a Gedu or an admin links it; the token table is granted to the service role alone. The page calls it only past its Gedu-or-admin gate, and it only reads: the token is spent by consume_discord_link_token on the user's own session, behind the button's POST",
  "src/lib/slack-link-token.server.ts":
    "reads the Slack username and expiry of a Slack link token for the confirm page, which names the account before an admin links it; the token table is granted to the service role alone. The page calls it only past its admin gate, and it only reads: the token is spent by consume_slack_link_token on the admin's own session, behind the button's POST. It also mints a token for the Slack app's signature-verified requests, inserting only the token's hash for the Slack user the signed request names; the token links nothing until a signed-in admin spends it",
  "src/lib/slack-linked-admin.server.ts":
    "resolves the Slack user id on a signature-verified Slack request to the admin account linked to it, with no Sogverse session to read through: get_admin_for_slack_user, granted to the service role alone, which asks require_slack_linked_admin — the very choice an Accept press acts on — and answers only that admin's id and name. It is the feedback command's gate, and the name its issue is credited to",
  "src/lib/discord-substitution.server.ts":
    "the Discord bot's /sub command acts for a gedu it knows only by the Discord user id on a signature-verified interaction, with no Sogverse session to act through. Every call is to a function granted to the service role alone that first resolves that id to the gedu account linked to it and refuses when there is none; past that, the reads and the filing are the very bodies the web reaches through auth.uid(), so the service role widens nothing but who the gedu is taken to be. The same holds for a substitution DM's Offer and Decline buttons. The one read that is not the web's is the notification snapshot a pressed DM is redrawn from, which carries the absence reason: the redraw reads only the pool's session facts and the presser's own answer from it",
  "src/lib/klaviyo-sync/sync.server.ts":
    "the Klaviyo sync runs with no caller at all — the outbox drain behind the sync route — and claims and finishes outbox rows and reads parent snapshots and events, all granted to the service role alone. It sends Klaviyo only what the contract maps from a snapshot, adds the profile to the lists the contract names, and deletes the profile of a parent the snapshot read no longer returns. It also serves a parent's own email marketing in Settings: past the settings route's parent gate, it reads the binding of the session's own parent, which is granted to the service role alone, and unbinds it when Klaviyo no longer holds that profile, exactly as the drain does",
  "src/lib/substitution-notifications/sync.server.ts":
    "the notification sync runs with no caller at all — the outbox drain behind the sync route, or a button press after its own write — and reads a snapshot that carries the absence reason and writes the message tables, all granted to the service role alone. It sends only what the snapshot's own disclosure rules allow: the DMs carry the pool's session facts and nothing about the absent gedu, and the reason goes only to the staff Slack channel",
  "src/services/family/family.server.ts":
    "the shared family resolver — a gamer legitimately reads siblings beyond their own view",
  "src/app/[locale]/select-profile/page.tsx":
    "the profile chooser prefetch, through the same family resolver as the family-list route",
  "src/lib/cancel-enrolment-link.server.ts":
    "the emailed cancel link's page, reached on a child's session, names the parent to switch to through the same family resolver the profile chooser uses: a gamer's own view does not reach their parent's profile. It reads the verified session's own family and nothing else; a parent's state is read on their own client, and the page writes nothing",
  "src/lib/mcp/image-uploader.ts":
    "the MCP picture uploader stores the admin's JPEG in its purpose's bucket, which only the service role writes — the same split as the catalogue's upload route, through the same shared find-or-create: the bytes on the service-role client, the catalogue row on the admin's own token-bound client. It is reachable only behind the MCP endpoint's admin gate, and only after the upload passed the catalogue's own size, type and exact-dimension checks. Its app-only `upload_guide` tool stores a guide's PDF the same way, in the private guides bucket the service role alone writes, through storeGuideFile — the one store the admin upload route shares: the object on the service-role client, the guide's rows through the admin-guarded functions on the token-bound client, after the PDF and size checks",
  "src/services/partner/partner-shared-db.server.ts":
    "the partner API's one construction site: Lynx Educate's tooling authenticates with an issued key and holds no Sogverse session for a row policy to evaluate, so every partner read runs as the service role, scoped to the Programme by the partner read modules and shaped by the published contract. Its accessor is confined to the partner routes and services by check 3",
};

/**
 * The partner API reaches the service role through an accessor rather than by
 * naming the factory, so the pin above is one entry for the whole surface. The
 * price of that is this list: the directories allowed to name the accessor at
 * all. A file outside them reaching for it is reaching for the service role
 * without a justification of its own, which is exactly what check 3 exists to
 * stop.
 */
const PARTNER_DB_ACCESSOR = /\bpartnerDb\b/;
const PARTNER_DB_SURFACE = [
  "src/app/api/partner/",
  "src/services/partner/",
] as const;

// ---------------------------------------------------------------------------
// Surface enumeration
// ---------------------------------------------------------------------------

/** Repo-relative, forward-slashed, so registry keys read the same everywhere. */
function repoPath(absolute: string): string {
  return relative(process.cwd(), absolute).split("\\").join("/");
}

function walk(dir: string, matches: (name: string) => boolean): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- walks fixed in-repo directories (the API route tree and src/), no external input
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full, matches);
    return matches(entry.name) ? [full] : [];
  });
}

function readSource(path: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- reads a file discovered by the fixed in-repo walk above
  return readFileSync(join(process.cwd(), path), "utf8");
}

/**
 * Does this source actually CALL the named check, rather than merely mention
 * it? An import is not a call, and a route that imports its gate and then
 * forgets to run it is precisely the failure the api-key check is about.
 */
function runsKeyCheck(source: string, primitive: string): boolean {
  return source.includes(`${primitive}(`);
}

/** Handler exports really present in a route file's source. */
function exportedMethods(source: string): Method[] {
  const pattern =
    /^export\s+(?:async\s+function|function|const|let|var)\s+([A-Z]+)\b/gm;
  const found = new Set<Method>();
  for (const match of source.matchAll(pattern)) {
    const name = match[1];
    const method = METHODS.find((candidate) => candidate === name);
    if (method) found.add(method);
  }
  return METHODS.filter((method) => found.has(method));
}

const ROUTE_FILES = walk(join(process.cwd(), API_DIR), (name) => name === "route.ts")
  .map(repoPath)
  .sort();

const REGISTRY_PATHS = Object.keys(ROUTE_REGISTRY).sort();

/** Every (file, method, entry) triple, which is the real unit of classification. */
const REGISTERED_HANDLERS = Object.entries(ROUTE_REGISTRY).flatMap(
  ([path, entry]) =>
    Object.entries(entry.handlers).map(([method, handler]) => ({
      path,
      method,
      handler,
      label: `${method} ${path}`,
    })),
);

// ---------------------------------------------------------------------------
// Check 1 — completeness
// ---------------------------------------------------------------------------

describe("check 1 — completeness: the surface and the registry agree", () => {
  // Anti-vacuity. Every check below iterates a discovered or declared list; if
  // either list were empty the whole suite would pass while verifying nothing,
  // which is the failure mode a spine must not have.
  it("found route files on disk", () => {
    expect(ROUTE_FILES.length).toBeGreaterThan(0);
  });

  it("found classified handlers in the registry", () => {
    expect(REGISTERED_HANDLERS.length).toBeGreaterThan(0);
  });

  it("classifies every route file on disk", () => {
    const unclassified = ROUTE_FILES.filter(
      (path) => !REGISTRY_PATHS.includes(path),
    );
    expect(unclassified).toEqual([]);
  });

  it("has no registry entry for a file that no longer exists", () => {
    const stale = REGISTRY_PATHS.filter((path) => !ROUTE_FILES.includes(path));
    expect(stale).toEqual([]);
  });

  it.each(REGISTRY_PATHS)(
    "%s declares exactly the handlers it exports",
    (path) => {
      const declared = Object.keys(ROUTE_REGISTRY[path].handlers).sort();
      const actual = exportedMethods(readSource(path)).sort();
      expect(declared).toEqual(actual);
    },
  );

  it.each(REGISTERED_HANDLERS.map((h) => [h.label, h.handler] as const))(
    "%s carries a reason for any posture that is not role-gated",
    (_label, handler) => {
      if (handler.posture.kind === "role-gated") {
        expect(handler.posture.roles.length).toBeGreaterThan(0);
        return;
      }
      if (handler.posture.kind === "oauth-bearer") {
        expect(handler.posture.roles.length).toBeGreaterThan(0);
      }
      expect(handler.posture.reason.trim().length).toBeGreaterThan(0);
    },
  );

  // The second counter the sweep drove to zero, kept as a ratchet for the same
  // reason as the untested one in check 4: a JSON body parsed by hand is how a
  // shape rule ends up stated twice and drifting, and the only way one comes
  // back is if someone writes the `null` in.
  it("has no JSON handler left without a body schema", () => {
    const unschemad = REGISTERED_HANDLERS.filter(
      (h) => h.handler.body.kind === "json" && h.handler.body.schema === null,
    );
    expect(unschemad.map((h) => h.label).sort()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Check 2 — static conformance
// ---------------------------------------------------------------------------

/**
 * A handler that authenticates its caller has to do it through shared code, so
 * that fixing the gate once fixes it everywhere. `defineRoute` is the primitive;
 * the bare role gate is the pre-primitive shape and still counts while the sweep
 * runs. A file that contains neither, yet claims to authenticate, must say why —
 * and that exception expires automatically, because a file that later gains the
 * primitive while keeping its exception fails the same test.
 */
describe("check 2 — static conformance: gated routes contain the primitive", () => {
  const GATED_KINDS = new Set(["role-gated", "any-authenticated"]);

  const gatedPaths = REGISTRY_PATHS.filter((path) =>
    Object.values(ROUTE_REGISTRY[path].handlers).some((handler) =>
      GATED_KINDS.has(handler.posture.kind),
    ),
  );

  it("found gated routes to check", () => {
    expect(gatedPaths.length).toBeGreaterThan(0);
  });

  it.each(gatedPaths)("%s calls defineRoute or the shared role gate", (path) => {
    const source = readSource(path);
    const usesPrimitive = /\bdefineRoute\b/.test(source);
    const usesRoleGate = /\brequireRole\b/.test(source);
    const exception = ROUTE_REGISTRY[path].offPrimitive;

    if (exception === undefined) {
      expect(
        usesPrimitive || usesRoleGate,
        `${path} authenticates its caller but contains neither defineRoute nor requireRole. Either use the primitive, or record an offPrimitive reason in the registry.`,
      ).toBe(true);
      return;
    }

    // The exception is recorded — assert it is still true, so a converted route
    // cannot keep a stale excuse.
    expect(
      usesPrimitive || usesRoleGate,
      `${path} carries an offPrimitive exception but now uses the shared gate. Delete the exception.`,
    ).toBe(false);
  });

  it.each(
    REGISTRY_PATHS.filter((path) => ROUTE_REGISTRY[path].offPrimitive !== undefined),
  )("%s gives a reason for standing off the primitive", (path) => {
    expect(ROUTE_REGISTRY[path].offPrimitive?.trim().length).toBeGreaterThan(0);
  });

  // An api-key handler is gated too — by a shared secret rather than by a
  // session — and the same silence applies to it: a route that forgot its key
  // check and a route that never needed one look identical from outside. So
  // every api-key entry names the primitive that performs its check, and the
  // file has to contain it. Without this, deleting the one line that
  // authenticates a partner route would publish the Programme's data to the
  // internet and pass CI.
  //
  // Per entry rather than one repo-wide name, because the surface has two
  // answers: the partner routes share a helper, and the Minecraft join-check
  // still compares its own key inline. Naming each one keeps the hand-roll
  // visible and still verified, instead of exempting it.
  //
  // An oauth-bearer handler is held to the same check for the same reason: its
  // gate is a bearer token rather than a cookie, so the shared session gate is
  // nowhere in the file, and deleting the one call that verifies the token
  // would put the MCP endpoint's admin tools on the open internet.
  const keyedHandlers = REGISTERED_HANDLERS.flatMap((h) =>
    h.handler.posture.kind === "api-key" ||
    h.handler.posture.kind === "oauth-bearer"
      ? [[h.label, h.path, h.handler.posture.primitive] as const]
      : [],
  );

  it("found api-key and oauth-bearer routes to check", () => {
    expect(keyedHandlers.length).toBeGreaterThan(0);
  });

  it.each(keyedHandlers)(
    "%s runs the key or token check it declares",
    (_label, path, primitive) => {
      expect(
        runsKeyCheck(readSource(path), primitive),
        `${path} is registered as api-key but contains no call to ${primitive}. An api-key route that does not run its key check is open to the internet.`,
      ).toBe(true);
    },
  );

  // The detector's own negative case. Every assertion above is a positive one,
  // and a detector that answered `true` to anything would pass all of them
  // while verifying nothing — the same vacuity guard check 1 keeps on its
  // lists, one level down.
  it("would fail a handler that dropped its key check", () => {
    expect(
      runsKeyCheck("export function GET() {\n  return Response.json({});\n}", "requirePartnerKey"),
    ).toBe(false);
  });

  // The PIN-gate opt-out is what a route's audience really is, so the registry
  // has to say the same as the file. Per file rather than per handler, because
  // the source is read per file: a file declares it when any of its handlers
  // does.
  function declaresAllowUnverified(path: string): boolean {
    return Object.values(ROUTE_REGISTRY[path].handlers).some(
      (handler) =>
        handler.posture.kind === "role-gated" &&
        handler.posture.allowUnverified !== undefined,
    );
  }

  it.each(gatedPaths)(
    "%s declares allowUnverified exactly when its source sets it",
    (path) => {
      const sets = readSource(path).includes("allowUnverified: true");
      expect(
        sets,
        `${path}: the registry and the source disagree on allowUnverified`,
      ).toBe(declaresAllowUnverified(path));
    },
  );

  // The wrapper reads the request body only when a body schema is declared, so
  // a raw-body posture must never be wrapped: a consumed stream cannot be
  // re-read, and the signature is over the bytes.
  it.each(
    REGISTERED_HANDLERS.filter((h) => h.handler.body.kind === "raw").map(
      (h) => [h.label, h.path] as const,
    ),
  )("%s verifies a raw body and stays off the wrapper", (_label, path) => {
    expect(/\bdefineRoute\b/.test(readSource(path))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Check 3 — admin-client pinning
// ---------------------------------------------------------------------------

/**
 * The service-role client bypasses every row-level policy, so its import sites
 * are the shortest list of places where a handler bug becomes a database-wide
 * capability. Pinning the set to a justified registry is the same move that
 * pinned anonymous write grants at zero: growth is possible, but only
 * deliberately.
 */
describe("check 3 — admin-client pinning", () => {
  const ADMIN_CLIENT = /\bcreateAdminClient\b/;

  const importers = walk(join(process.cwd(), "src"), (name) =>
    /\.tsx?$/.test(name),
  )
    .map(repoPath)
    .filter((path) => ADMIN_CLIENT.test(readSource(path)))
    .sort();

  const routeImporters = importers.filter((path) =>
    path.startsWith("src/app/api/"),
  );
  const nonRouteImporters = importers.filter(
    (path) => !path.startsWith("src/app/api/"),
  );

  const justifiedRoutes = REGISTRY_PATHS.filter(
    (path) => ROUTE_REGISTRY[path].adminClient !== undefined,
  );

  it("found service-role client import sites", () => {
    expect(importers.length).toBeGreaterThan(0);
  });

  it("has a justification for every route that uses the service-role client", () => {
    const unjustified = routeImporters.filter(
      (path) => !justifiedRoutes.includes(path),
    );
    expect(unjustified).toEqual([]);
  });

  it("has no justification left behind by a route that dropped the client", () => {
    const obsolete = justifiedRoutes.filter(
      (path) => !routeImporters.includes(path),
    );
    expect(obsolete).toEqual([]);
  });

  it.each(justifiedRoutes)("%s justifies its use in a full clause", (path) => {
    expect(ROUTE_REGISTRY[path].adminClient?.trim().length).toBeGreaterThan(0);
  });

  it("pins the non-route import sites too", () => {
    expect(nonRouteImporters).toEqual(
      Object.keys(NON_ROUTE_ADMIN_CLIENT_SITES).sort(),
    );
  });

  const sourceFiles = walk(join(process.cwd(), "src"), (name) =>
    /\.tsx?$/.test(name),
  ).map(repoPath);

  const partnerDbUsers = sourceFiles
    .filter((path) => PARTNER_DB_ACCESSOR.test(readSource(path)))
    .sort();

  it("found the partner API's service-role accessor in use", () => {
    expect(partnerDbUsers.length).toBeGreaterThan(0);
  });

  it("confines the partner API's service-role accessor to the partner surface", () => {
    const outside = partnerDbUsers.filter(
      (path) => !PARTNER_DB_SURFACE.some((prefix) => path.startsWith(prefix)),
    );
    expect(
      outside,
      "the partner API's service-role accessor is named outside the partner routes and services; justify a service-role client of that file's own instead",
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Check 4 — test linkage
// ---------------------------------------------------------------------------

/**
 * The spine guarantees a test EXISTS to review, not that it is a good one —
 * test quality stays a review concern. What it removes is the silent case: a
 * route shipping with nothing exercising it and nobody noticing.
 */
describe("check 4 — test linkage", () => {
  const linked = REGISTERED_HANDLERS.flatMap((h) =>
    h.handler.test === null ? [] : [{ ...h, test: h.handler.test }],
  );
  const untested = REGISTERED_HANDLERS.filter((h) => h.handler.test === null);

  it("found linked handlers", () => {
    expect(linked.length).toBeGreaterThan(0);
  });

  it.each(
    linked.map((h) => [h.label, h.test, h.path] as const),
  )("%s names a test file that exists and exercises it", (_label, test, path) => {
    const testPath = join(process.cwd(), test);
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- the path comes from the registry literal in this file, not from input
    expect(existsSync(testPath), `${test} does not exist`).toBe(true);

    // Matches both the static import and the dynamic `await import(...)` form.
    const specifier = `@/${path.replace(/^src\//, "").replace(/\.ts$/, "")}`;
    expect(
      readSource(test).includes(specifier),
      `${test} does not reference ${specifier}`,
    ).toBe(true);
  });

  // Untested handlers were recorded rather than excused, and the list is now
  // empty. Keeping the assertion as an equality against `[]` rather than
  // deleting it is deliberate: it is a ratchet. A new handler that ships with
  // `test: null` fails here immediately, so the zero cannot quietly become a
  // one the way the original nine accumulated.
  it("has no handler left without a test", () => {
    expect(untested.map((h) => h.label).sort()).toEqual([]);
  });
});
