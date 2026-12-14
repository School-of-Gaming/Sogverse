import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import enAdmin from "@/../messages/en/admin.json";
import enCommon from "@/../messages/en/common.json";
import enGedu from "@/../messages/en/gedu.json";
import enProductType from "@/../messages/en/productType.json";
import enMemberFlair from "@/../messages/en/memberFlair.json";
import enVoiceButton from "@/../messages/en/voiceButton.json";
import enSessionBadge from "@/../messages/en/sessionBadge.json";
import { NowProvider } from "@/providers/now-provider";
import { TimezoneProvider } from "@/providers/timezone-provider";
import { AdminGroupDetailsPage } from "@/components/admin/products/group-details/admin-group-details-page";
import type {
  AdminProductSessions,
} from "@/services/admin-sessions/admin-sessions.contracts";
import type { SessionFeedEntry } from "@/components/gedu/session-feed";
import { NO_SESSION_STAFFING } from "@/lib/session-staffing";
import type {
  GeduGroupFeed,
} from "@/services/gedu-sessions/gedu-sessions.contracts";
import type {
  ProductAdminDetailRow,
} from "@/services/products/products.service";
import type { ProductGroupsSnapshot, ProductType } from "@/types";
import type { GroupMemberDetail } from "@/services/groups/groups.contracts";
import { groupMember } from "../../mocks/groups-panel";

const messages = {
  admin: enAdmin,
  common: enCommon,
  gedu: enGedu,
  productType: enProductType,
  memberFlair: enMemberFlair,
  voiceButton: enVoiceButton,
  sessionBadge: enSessionBadge,
};

// The note fields are opaque here: nothing below opens one, types into one,
// or asserts on the markdown one produces. Stubbing the editor keeps
// ProseMirror and its markdown parser out of this file's module graph.
vi.mock("@/components/ui/rich-text-editor", () =>
  import("../../mocks/rich-text-editor"),
);

/**
 * ============================================================================
 * The admin group page is the gedu's page, fed from admin reads.
 * ============================================================================
 *
 * The body is shared and is tested where it lives; the marks themselves are
 * pure and substituted in `member-flair-newcomer.test.ts`. What only this shell can
 * get wrong is the seam it owns — **four documents folded into the one shape
 * that body takes**:
 *
 *  1. **The roster and its flair come from the group *feed*, not from the admin
 *     session record.** The record's placements are deliberately thin (an id and a
 *     first name and a period, enough to place a register by) and carry no marks at
 *     all, so a shell that built the rail from it would ship a page with no
 *     badge, no note and no error. Every fixture here therefore puts the marks
 *     on the feed and nothing on the record, which is the only arrangement that
 *     can tell the two apart.
 *  2. **Absence is how "none" is spelled** — a NULL from the RPC is left out of
 *     the map rather than written in as a null.
 *  3. **The clubs-only gate lives in the shell**, and gates the badge alone: a
 *     camp hands over an empty newcomers map while its notes go through
 *     untouched.
 *  4. **The note write is the shared mutation**, once, with the trimmed text —
 *     the same one the gedu page and the voice room call, which is what makes
 *     an edit here show up there.
 *  5. **The site section is handed a link, not a second capability.** The notes
 *     are writable here, exactly as they are on the gedu's own page; the site's
 *     name and address are the building's record and are edited on the site's
 *     own page, which this shell links to and a gedu shell has no way to. That
 *     is the whole of what this surface adds to the section, and it is what
 *     keeps "an admin sees what the gedu sees" literally true of it — so what
 *     this file checks is that the link is there and the record editor is not.
 *
 * Every read and every mutation is stubbed at its hook: what is under test is
 * what the shell did with an answer, never how it asked.
 */

/** Real generated UUIDs: an id reaching an identicon must never be a stub. */
const IDS = {
  product: "3d0f2f1a-7a2c-4f6f-9a0a-1c9b0f0f5b21",
  group: "6a1c2b3d-4e5f-4a7b-8c9d-0e1f2a3b4c5d",
  peerGroup: "9f8e7d6c-5b4a-4938-a271-6f5e4d3c2b1a",
  location: "1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9",
  /** Has a note and a fresh join stamp — the row wearing both marks. */
  siiri: "c4a9f0e2-8d31-4b7a-9f21-3e6d5c4b8a70",
  /** Neither mark: the ordinary row, and most of a real roster. */
  oskar: "2e7b6a54-3c1d-4f89-b0a2-7d8e9f0a1b2c",
  /** A join stamp and no note. */
  emil: "8c5d4e3f-2a1b-4c9d-8e7f-6a5b4c3d2e1f",
  /** A gedu on a trainee seat on the group. */
  trainee: "f2385255-5df1-4fca-8795-c1953616dc4d",
} as const;

const NOW = new Date("2026-03-16T12:00:00.000Z");
/** Ten days before `NOW` — comfortably inside the 30-day newcomer window. */
const JOINED_RECENTLY = "2026-03-06T12:00:00.000Z";

const STORED_NOTE =
  "Quiet in big groups — pair her rather than letting her pick a partner.";

const STORED_CREATION = {
  title: "Underwater dome",
  url: "https://www.planetminecraft.com/project/oskar-dome/",
} as const;

// --------------------------------------------------------------------------
// The services, stubbed at their hooks. `vi.hoisted` because `vi.mock`
// factories are lifted above the imports and these have to exist by then.
// --------------------------------------------------------------------------
const reads = vi.hoisted(() => ({
  product: null as unknown,
  sessions: null as unknown,
  feed: null as unknown,
  snapshot: null as unknown,
}));

const setNote = vi.hoisted(() => vi.fn());
const setCreations = vi.hoisted(() => vi.fn());
const cancelSession = vi.hoisted(() => vi.fn());
const restoreSession = vi.hoisted(() => vi.fn());
/** What the calendar merge hands the page — empty unless a case says otherwise. */
const feedEntries = vi.hoisted(() => ({ value: [] as unknown[] }));
/** The dates the admin record holds a stored row on. */
const recordedDates = vi.hoisted(() => ({ value: [] as string[] }));
/** Of those, the dates whose report has been mailed to the families. */
const emailedDates = vi.hoisted(() => ({ value: [] as string[] }));

const noopMutation = vi.hoisted(() => () => ({
  mutate: vi.fn(),
  mutateAsync: vi.fn(),
  isPending: false,
}));

vi.mock("@/services/products/products.queries", () => ({
  useProductAdmin: () => ({ data: reads.product, isPending: false }),
}));

// The key factory lives in the keys module, which nothing mocks, so it stays real
// here; this mock only stubs the hooks the shell binds.
vi.mock("@/services/admin-sessions/admin-sessions.queries", () => ({
  useAdminProductSessions: () => ({ data: reads.sessions, isPending: false }),
  useAdminSetSessionNotes: noopMutation,
  useAdminRecordAttendance: noopMutation,
  useAdminEmailSessionReport: noopMutation,
  useAdminAddSessionImage: noopMutation,
  useAdminDeleteSessionImage: noopMutation,
  useAdminSetGroupNotes: noopMutation,
  useAdminSetSiteNotes: noopMutation,
  useAdminCancelSession: () => ({
    mutateAsync: cancelSession,
    isPending: false,
  }),
  useAdminRestoreSession: () => ({
    mutateAsync: restoreSession,
    isPending: false,
  }),
}));

// Only the feed read is stubbed; the constants and SQLSTATEs the shared save module
// and the photo block read live in the contracts module, which nothing mocks.
vi.mock("@/services/gedu-sessions/gedu-sessions.queries", () => ({
  useGeduGroupFeed: () => ({ data: reads.feed, isPending: false }),
}));

// The photo-consent pair, stubbed at the two reads and left with the real
// resolver: this page asks a product what it wants asked and the roster what
// their parents answered, and an ordinary product asks nothing — which is the
// shape every fixture here has.
vi.mock("@/services/gamer-photo-consents/product-gamer-photo-consents.queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/gamer-photo-consents/product-gamer-photo-consents.queries")>()),
  useProductGamerPhotoConsentTypes: () => ({ data: [] }),
}));
vi.mock("@/services/gamer-photo-consents/gamer-photo-consents.queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/gamer-photo-consents/gamer-photo-consents.queries")>()),
  useGamerPhotoConsentsForGamers: () => ({ data: [] }),
}));

vi.mock("@/services/groups/groups.queries", () => ({
  useProductGroups: () => ({ data: reads.snapshot, isPending: false }),
}));

vi.mock("@/services/minecraft/minecraft.queries", () => ({
  useUpdateGroupMemberMinecraft: noopMutation,
}));

vi.mock("@/services/roblox/roblox.queries", () => ({
  useUpdateGroupMemberRoblox: noopMutation,
  useRobloxRenders: () => ({ data: undefined }),
}));

// The three admin substitution writes the staffing editor is bound to. Nothing here
// opens that editor — the feed is empty below, so there is no card to draw one
// on — but the shell binds all three on every render.
vi.mock("@/services/session-substitution/session-substitution.queries", () => ({
  useSetSessionSubstitution: noopMutation,
  useClearSessionSubstitution: noopMutation,
  useWithdrawSessionSubstitutionRequestAsAdmin: noopMutation,
}));

vi.mock("@/services/member-flair/member-flair.queries", () => ({
  useSetGamerGroupNote: () => ({ mutateAsync: setNote, isPending: false }),
  useSetGamerGroupCreations: () => ({
    mutateAsync: setCreations,
    isPending: false,
  }),
}));

// The calendar merge is a pure module with its own suite. Most cases here are
// not about the sessions — an empty feed renders its empty line and leaves the
// rail, which is where the flair lives, untouched — and the cancellation cases
// hand over the entries they are about.
vi.mock("@/lib/gedu-session-feed", () => ({
  buildGeduSessionFeed: () => feedEntries.value,
}));

// --------------------------------------------------------------------------
// Fixtures
// --------------------------------------------------------------------------

/**
 * The admin product row.
 *
 * This page reads exactly three fields off it — the id, the type the newcomer
 * gate keys on, and the topic that decides which game identity the roster draws
 * — but the row is spelled out in full rather than cast down to those three: a
 * narrowing assertion would compile against a shape the app never receives, and
 * would go on compiling if the shell started reading a fourth field that is not
 * here.
 */
function productRow(productType: ProductType): ProductAdminDetailRow {
  return {
    id: IDS.product,
    created_at: "2025-08-01T00:00:00.000Z",
    created_by: "admin-1",
    creator: { id: "admin-1", first_name: "Aino", last_name: "Admin" },
    updated_at: "2025-08-01T00:00:00.000Z",
    product_type: productType,
    billing_mode: "paid",
    is_visible: true,
    delivery_mode: "in_person",
    location_id: IDS.location,
    // A topic that names no game platform, so the roster draws identities for
    // nobody and this file stays about the marks.
    topic: "programming",
    for_gamers: true,
    for_parents: false,
    min_age: 8,
    max_age: 12,
    soft_min_age: null,
    soft_max_age: null,
    tag: null,
    region_lock_country: null,
    requires_gamer_creations: false,
    voice_room_mode: "sogverse",
    external_voice_url: null,
    spoken_language_code: "en",
    product_staff_details: null,
    image_id: null,
    image_path: null,
    catalogue_images: null,
    start_date: "2025-09-01",
    end_date: null,
    seat_count: 10,
    waitlist_enabled: false,
    primary_gedu_fee_cents: null,
    assistant_gedu_fee_cents: null,
    municipality_fee_cents: null,
    invoice_customer_id: null,
    invoice_customer: null,
    registration_opens_at: "2025-08-01T00:00:00.000Z",
    timezone: "Europe/Helsinki",
    product_translations: [
      {
        product_id: IDS.product,
        locale: "en",
        name: "Monday Club",
        short_description: "A great club",
        long_description: null,
        voice_join_instructions: null,
        created_at: "2025-08-01T00:00:00.000Z",
        updated_at: "2025-08-01T00:00:00.000Z",
      },
    ],
    product_prices: [{ currency: "eur", price_cents: 3000 }],
    schedule_slots: [{ weekday: 0, start_time: "16:00:00", duration_minutes: 90 }],
    locations: null,
    product_required_consents: [],
    product_marketing_consents: [],
    product_gamer_photo_consents: [],
    product_holiday_calendars: [],
  };
}

/** One feed roster row — the copy that carries the marks. */
function feedMember(
  participantId: string,
  firstName: string,
  flair: {
    placed_at?: string;
    note?: string | null;
    note_updated_by_first_name?: string | null;
    creations?: GeduGroupFeed["roster"][number]["creations"];
  } = {},
): GeduGroupFeed["roster"][number] {
  return {
    participant_id: participantId,
    first_name: firstName,
    seat_started_at: "2025-09-01T00:00:00.000Z",
    birth_year: 2015,
    birth_month: 5,
    gender: "girl",
    minecraft_username: null,
    minecraft_uuid: null,
    roblox_username: null,
    roblox_user_id: null,
    parent_email: `${firstName.toLowerCase()}.parent@example.com`,
    participant_email: null,
    placed_at: flair.placed_at ?? "2025-09-01T00:00:00.000Z",
    note: flair.note ?? null,
    note_updated_by_first_name: flair.note_updated_by_first_name ?? null,
    // `[]` is what the RPC emits for a member with none — a list has a real
    // empty value where a note has a null. One row overrides it below, so the
    // "lit by a note OR a creation" claim can be made on this shell too.
    creations: flair.creations ?? [],
  };
}

/**
 * The group's placement periods — the three members, each placed since the
 * product began and still placed. Both documents carry them; neither carries a
 * mark.
 */
const PLACEMENTS = [
  { participant_id: IDS.siiri, first_name: "Siiri" },
  { participant_id: IDS.oskar, first_name: "Oskar" },
  { participant_id: IDS.emil, first_name: "Emil" },
].map((member) => ({
  ...member,
  started_at: "2025-09-01T00:00:00.000Z",
  ended_at: null,
  pauses: [],
}));

/**
 * The admin session record.
 *
 * Its placements carry **no** marks and could not: the shape is an id, a first
 * name and a period. That is what makes every assertion below a claim about the
 * feed.
 */
function adminSessions(): AdminProductSessions {
  return {
    product: {
      id: IDS.product,
      timezone: "Europe/Helsinki",
      start_date: "2025-09-01",
      end_date: null,
      // In person, so the site's section — and the details fields on it —
      // render.
      delivery_mode: "in_person",
      schedule_slots: [{ weekday: 0, start_time: "16:00:00", duration_minutes: 90 }],
    },
    site: {
      location_id: IDS.location,
      name: "Kallion kirjasto",
      address: "Viides linja 11, 00530 Helsinki",
      public_note: null,
      gedu_note: null,
    },
    groups: [
      {
        id: IDS.group,
        name: "Monday A",
        fallback_ordinal: null,
        created_at: "2025-09-01T00:00:00.000Z",
        public_note: null,
        gedu_note: null,
        placements: PLACEMENTS,
        sessions: recordedDates.value.map((date) => storedRow(date)),
        // The staffing derivation's two inputs. Empty: this suite is about the
        // admin shell's wiring, not about who is running the sessions.
        gedus: [],
        substitutions: [],
        cancellations: [],
        final_session_date: null,
      },
      {
        id: IDS.peerGroup,
        name: "Monday B",
        fallback_ordinal: null,
        created_at: "2025-09-02T00:00:00.000Z",
        public_note: null,
        gedu_note: null,
        placements: [],
        sessions: [],
        // The staffing derivation's two inputs. Empty: this suite is about the
        // admin shell's wiring, not about who is running the sessions.
        gedus: [],
        substitutions: [],
        cancellations: [],
        final_session_date: null,
      },
    ],
    planned_sessions: [],
    holiday_breaks: [],
  };
}

function groupFeed(productType: ProductType): GeduGroupFeed {
  return {
    product: {
      id: IDS.product,
      product_type: productType,
      billing_mode: "paid",
      timezone: "Europe/Helsinki",
      start_date: "2025-09-01",
      end_date: null,
      delivery_mode: "in_person",
      voice_room_mode: "sogverse",
      external_voice_url: null,
      material_url: null,
      requires_gamer_creations: false,
      translations: [{ locale: "en", name: "Monday Club", description: "", voice_join_instructions: null }],
      schedule_slots: [{ weekday: 0, start_time: "16:00:00", duration_minutes: 90 }],
    },
    group: {
      id: IDS.group,
      name: "Monday A",
      fallback_ordinal: null,
      public_note: null,
      gedu_note: null,
    },
    site: null,
    roster: [
      feedMember(IDS.siiri, "Siiri", {
        placed_at: JOINED_RECENTLY,
        note: STORED_NOTE,
        note_updated_by_first_name: "Sanna",
      }),
      // A creation and no note — the other half of the "lit by either" claim.
      feedMember(IDS.oskar, "Oskar", { creations: [STORED_CREATION] }),
      feedMember(IDS.emil, "Emil", { placed_at: JOINED_RECENTLY }),
    ],
    placements: PLACEMENTS,
    sessions: [],
    gedus: [],
    substitutions: [],
    cancellations: [],
    // One trainee, so the suite can see the admin shell hand the feed's
    // trainees to the body rather than leave them behind.
    trainees: [{ id: IDS.trainee, first_name: "Oliver" }],
    planned_sessions: [],
    holiday_breaks: [],
    final_session_date: null,
    viewer_temporary_seat: null,
  };
}

/** A stored session row on one date — a record, which a cancel is refused for. */
function storedRow(
  sessionDate: string,
): AdminProductSessions["groups"][number]["sessions"][number] {
  return {
    id: `row-${sessionDate}`,
    session_date: sessionDate,
    starts_at: `${sessionDate}T14:30:00.000Z`,
    ends_at: `${sessionDate}T16:00:00.000Z`,
    report: "Built a castle.",
    gedu_note: null,
    created_at: `${sessionDate}T16:05:00.000Z`,
    updated_at: `${sessionDate}T16:05:00.000Z`,
    created_by: null,
    updated_by: null,
    updated_by_first_name: null,
    report_emailed_at: emailedDates.value.includes(sessionDate)
      ? `${sessionDate}T16:10:00.000Z`
      : null,
    images: [],
    attendance: {},
  };
}

/** Next Monday's session, with nothing recorded on it. */
const UPCOMING_DATE = "2026-03-23";
function upcomingEntry(): SessionFeedEntry {
  return {
    kind: "future",
    id: `${IDS.group}:${UPCOMING_DATE}`,
    startsAt: new Date(`${UPCOMING_DATE}T14:30:00.000Z`),
    endsAt: new Date(`${UPCOMING_DATE}T16:00:00.000Z`),
    staffing: NO_SESSION_STAFFING,
    report: null,
    staffNote: null,
    attendance: {},
    images: [],
    lastEditedBy: null,
  };
}

/** The Monday after, already cancelled by an admin. */
const CANCELLED_DATE = "2026-03-30";
function cancelledEntry(): SessionFeedEntry {
  return {
    kind: "cancelled",
    id: `${IDS.group}:${CANCELLED_DATE}`,
    sessionDate: CANCELLED_DATE,
    startsAt: new Date(`${CANCELLED_DATE}T13:30:00.000Z`),
    endsAt: new Date(`${CANCELLED_DATE}T15:00:00.000Z`),
    staffing: NO_SESSION_STAFFING,
    upcoming: true,
    reason: "Venue closed for the holidays",
    cancelledAt: new Date("2026-03-10T09:00:00.000Z"),
    cancelledBy: { id: "5d6e7f80-9a1b-4c2d-8e3f-4a5b6c7d8e9f", firstName: "Aino" },
  };
}

/** The groups snapshot, read for who teaches each group and who is paused. */
function groupsSnapshot(
  members: GroupMemberDetail[] = [],
): ProductGroupsSnapshot {
  return {
    product_id: IDS.product,
    groups: [
      {
        id: IDS.group,
        name: "Monday A",
        fallback_ordinal: null,
        created_at: "2025-09-01T00:00:00.000Z",
        gedus: [],
        trainees: [],
        members,
      },
    ],
    unassigned: [],
    waitlist: [],
  };
}

function renderPage(
  productType: ProductType,
  members: GroupMemberDetail[] = [],
) {
  reads.product = productRow(productType);
  reads.sessions = adminSessions();
  reads.feed = groupFeed(productType);
  reads.snapshot = groupsSnapshot(members);

  // A real client, because the shell reads one: every substitution write finishes by
  // awaiting an invalidation on the admin-sessions key, and an empty cache
  // settles that immediately.
  const queryClient = new QueryClient();

  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" messages={messages}>
        <TimezoneProvider initialTimezone="Europe/Helsinki">
          <NowProvider initialNow={NOW}>
            <AdminGroupDetailsPage
              productType={productType === "camp" ? "camp" : "consumer_club"}
              productId={IDS.product}
              groupId={IDS.group}
            />
          </NowProvider>
        </TimezoneProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** The per-gamer dialog's button on one member's row, by its accessible name. */
function flairButton(firstName: string): HTMLElement {
  return screen.getByRole("button", {
    name: `Note and creation about ${firstName}`,
  });
}

/**
 * Whether that button is **lit** — the whole of the "something is recorded about
 * this member" marker. The button itself is on every row, because opening an
 * empty dialog is the add flow; what carries the mark is the icon's own colour.
 */
function isLit(button: HTMLElement): boolean {
  return button.querySelector("svg")?.classList.contains("text-info") === true;
}

/**
 * The site panel, as its own query scope — the standing-notes card holds the
 * group's panel beside it, with an identically-named Edit button and Save.
 * Scoped from the panel's own heading, since neither panel carries a landmark.
 */
function sitePanel() {
  const heading = screen.getByRole("heading", { name: "Site" });
  const panel = heading.parentElement?.parentElement;
  if (panel === null || panel === undefined) {
    throw new Error("The site panel's root element was not found.");
  }
  return within(panel);
}

/**
 * Matches the dialog's own title, whichever member it was opened for.
 *
 * Anchored on this roster's three names rather than on the word: the standing
 * notes panel a card away is headed "About this group", and a looser pattern
 * would ask that panel the question this file means to ask the dialog.
 */
const FLAIR_DIALOG_TITLE = /^About (Siiri|Oskar|Emil)$/;

/**
 * The open per-gamer dialog, as its own query scope — the page around it carries
 * other editors with their own textboxes and Save buttons. The scope is taken
 * from the dialog's own title rather than from a role: the shared `Dialog`
 * portals a plain div and carries no `role="dialog"`.
 */
function flairDialog() {
  const title = screen.getByRole("heading", { name: FLAIR_DIALOG_TITLE });
  const content = title.parentElement?.parentElement;
  if (content === null || content === undefined) {
    throw new Error("The per-gamer dialog's content element was not found.");
  }
  return within(content);
}

/** The note's textarea, named apart from the creation rows' inputs. */
function noteBox() {
  return flairDialog().getByRole("textbox", { name: "Private note" });
}

beforeEach(() => {
  feedEntries.value = [];
  recordedDates.value = [];
  emailedDates.value = [];
  cancelSession.mockReset();
  cancelSession.mockResolvedValue(undefined);
  restoreSession.mockReset();
  restoreSession.mockResolvedValue(undefined);
  setNote.mockReset();
  setNote.mockResolvedValue({
    group_id: IDS.group,
    participant_id: IDS.siiri,
    note: null,
    note_updated_by_first_name: null,
    updated_at: null,
  });
  setCreations.mockReset();
  setCreations.mockResolvedValue({
    group_id: IDS.group,
    participant_id: IDS.oskar,
    creations: [],
    updated_at: null,
  });
});

afterEach(cleanup);

describe("admin group details — the page an admin gets is the gedu's page", () => {
  it("renders the group's roster from the feed, with the dialog's button on every row", () => {
    renderPage("consumer_club");

    expect(screen.getByText("Siiri")).toBeTruthy();
    expect(screen.getByText("Oskar")).toBeTruthy();
    expect(screen.getByText("Emil")).toBeTruthy();

    // Lit by a note, lit by a creation, lit by nothing — the marker says
    // something is recorded, not that a note is.
    expect(isLit(flairButton("Siiri"))).toBe(true);
    expect(isLit(flairButton("Oskar"))).toBe(true);
    // Present but unlit: the affordance is how the first one gets written, so
    // gating it on having one would leave no way in.
    expect(isLit(flairButton("Emil"))).toBe(false);
  });

  it("chips the group's trainee among its gedus, tagged Trainee", () => {
    renderPage("consumer_club");

    // The admin shell hands the body the feed's trainees, as every shell must:
    // the chip names them and carries the seat as its tag.
    const chip = screen.getByText("Oliver").parentElement;
    expect(chip?.textContent).toBe("OliverTrainee");
  });

  it("heads the roster rail with the category word, not the gedu's possessive", () => {
    renderPage("consumer_club");

    // The body's default is "My Group", which is a claim only the gedu teaching
    // it can make. The card carries the group's own name either way.
    expect(screen.getByRole("heading", { name: "Group" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "My Group" })).toBeNull();
  });

  it("marks the members the groups snapshot calls paused, with the pause icon and nothing else", () => {
    renderPage("consumer_club", [
      groupMember("seat-siiri", {
        participant_id: IDS.siiri,
        paused: true,
        first_session_back_at: null,
      }),
      groupMember("seat-oskar", {
        participant_id: IDS.oskar,
        paused: true,
        pause_overdue: true,
      }),
      groupMember("seat-emil", { participant_id: IDS.emil }),
    ]);

    // The icon's accessible name is its whole detail; no text line is added.
    expect(screen.getByRole("img", { name: "Paused" })).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Paused · restart payment failed" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("img", { name: /^Paused/ })).toHaveLength(2);
    expect(screen.queryByText(/Paused/)).toBeNull();
  });

  it("badges the members inside the newcomer window, and nobody else", () => {
    renderPage("consumer_club");

    // Two stamps in the fixture, one row without — so the count is the claim,
    // not merely that a badge rendered somewhere.
    expect(screen.getAllByText("New")).toHaveLength(2);
  });

  it("draws no badge on a camp, and still draws both markers", () => {
    // The marks are gated differently: the newcomers map goes over empty on a
    // non-club product while the notes and the creations go over untouched.
    // Same roster, same stamps, one product type apart.
    renderPage("camp");

    expect(screen.queryByText("New")).toBeNull();
    expect(isLit(flairButton("Siiri"))).toBe(true);
    expect(isLit(flairButton("Oskar"))).toBe(true);
  });

  it("links to the site's own page instead of editing the record here", () => {
    renderPage("consumer_club");

    // The address reads the same as it does for a gedu, on the same component.
    expect(screen.getByText("Viides linja 11, 00530 Helsinki")).toBeTruthy();

    const panel = sitePanel();

    // The notes stay editable — that is the shared staff content, and the
    // gedu's whole edit surface. The editor stays mounted and `inert` while
    // shut, so what says it is open is the pencil's own state rather than the
    // fields' absence.
    const pencil = panel.getByRole("button", { name: "Edit" });
    expect(pencil.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(pencil);
    expect(pencil.getAttribute("aria-expanded")).toBe("true");
    expect(panel.getByLabelText("Note for families")).toBeTruthy();

    // The record is not editable here, open editor or not: this page is scoped
    // to one group of one product, and a rename typed on it would land on every
    // product in the building while reading as a change to this one.
    expect(panel.queryByLabelText("Name")).toBeNull();
    expect(panel.queryByLabelText("Address")).toBeNull();

    // The way through is one navigation, to the page whose scope says so.
    expect(
      panel.getByRole("link", { name: "Edit site" }).getAttribute("href"),
    ).toBe(`/admin/sites/${IDS.location}`);
  });
});

describe("admin group details — writing a note and creations", () => {
  it("opens the dialog seeded with what is stored, and names the last editor", () => {
    renderPage("consumer_club");
    fireEvent.click(flairButton("Siiri"));

    const dialog = flairDialog();
    expect(dialog.getByRole("heading", { name: "About Siiri" })).toBeTruthy();
    expect(noteBox()).toHaveProperty("value", STORED_NOTE);
    expect(dialog.getByText("Last edited by Sanna")).toBeTruthy();
    // Both audiences are stated in words on this shell too — an admin sees what
    // the gedu sees, down to the labels on the two halves.
    expect(dialog.getByText("Gedus and admins")).toBeTruthy();
    expect(dialog.getByText("Families see this")).toBeTruthy();
  });

  it("saves through the shared mutation once, with the trimmed text", async () => {
    renderPage("consumer_club");
    fireEvent.click(flairButton("Siiri"));

    const dialog = flairDialog();
    fireEvent.change(noteBox(), {
      target: { value: "  Pair her with Emil this week.  " },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setNote).toHaveBeenCalledTimes(1));
    expect(setNote).toHaveBeenCalledWith({
      participantId: IDS.siiri,
      note: "Pair her with Emil this week.",
    });
    // The other half was untouched, so it is not rewritten — which is what
    // keeps the creations row's own "last edited by" honest.
    expect(setCreations).not.toHaveBeenCalled();
  });

  it("binds the creations write too, seeded from the same document", async () => {
    // The whole claim of this page: an admin gets the gedu's page, and that now
    // includes the second half of the dialog. A shell that bound only the note
    // would render a creations editor whose Save went nowhere.
    renderPage("consumer_club");
    fireEvent.click(flairButton("Oskar"));

    const dialog = flairDialog();
    expect(
      dialog.getByRole("textbox", { name: "Creation title" }),
    ).toHaveProperty("value", STORED_CREATION.title);

    fireEvent.change(dialog.getByRole("textbox", { name: "Creation title" }), {
      target: { value: "Underwater dome, finished" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(setCreations).toHaveBeenCalledTimes(1));
    expect(setCreations).toHaveBeenCalledWith({
      participantId: IDS.oskar,
      creations: [
        { title: "Underwater dome, finished", url: STORED_CREATION.url },
      ],
    });
  });

  it("keeps Save disabled from the click until the dialog closes", async () => {
    // The write is held open so the in-flight frame can be inspected at all.
    // A wiring that derived the disabled state from `isPending` would pass an
    // assertion here and still re-enable in the live app, because that flag
    // flips false a beat before the dialog closes — hence the second half,
    // which asserts the button is gone rather than merely still disabled.
    let settle = (): void => {};
    setNote.mockReturnValue(
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
    );

    renderPage("consumer_club");
    fireEvent.click(flairButton("Siiri"));
    // A change first: Save commits only the halves that differ from what is
    // stored, so an untouched dialog has nothing to hold the button through.
    fireEvent.change(noteBox(), { target: { value: "Rewritten." } });
    fireEvent.click(flairDialog().getByRole("button", { name: "Save" }));

    expect(flairDialog().getByRole("button", { name: "Save" })).toHaveProperty(
      "disabled",
      true,
    );
    // A second press cannot get a second write out while it is disabled.
    fireEvent.click(flairDialog().getByRole("button", { name: "Save" }));
    expect(setNote).toHaveBeenCalledTimes(1);

    settle();
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: FLAIR_DIALOG_TITLE }),
      ).toBeNull(),
    );
  });
});

/**
 * Cancelling and restoring a session — the admin's power over the session
 * itself, offered in the card's own `⋯`.
 */
describe("admin group details — cancelling a session", () => {
  /** Open a card's `⋯` by its accessible name and pick one row. */
  function pickFromMenu(menuLabel: string, item: string) {
    fireEvent.click(screen.getByRole("button", { name: menuLabel }));
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
  }

  it("cancels a session with no record, with the trimmed reason", async () => {
    feedEntries.value = [upcomingEntry()];
    renderPage("consumer_club");

    pickFromMenu("More actions for this session", "Cancel session");
    expect(
      screen.getByText(/Families and Gedus will see this session as cancelled/),
    ).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: /Reason/ }), {
      target: { value: "  Venue closed  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel the session" }));

    await waitFor(() => expect(cancelSession).toHaveBeenCalledTimes(1));
    expect(cancelSession).toHaveBeenCalledWith({
      sessionDate: UPCOMING_DATE,
      reason: "Venue closed",
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Cancel this session?" }),
      ).toBeNull(),
    );
  });

  it("keeps the dialog committing from the press until the write lands", async () => {
    let settle = (): void => {};
    cancelSession.mockReturnValue(
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
    );
    feedEntries.value = [upcomingEntry()];
    renderPage("consumer_club");

    pickFromMenu("More actions for this session", "Cancel session");
    const confirm = screen.getByRole("button", { name: "Cancel the session" });
    fireEvent.click(confirm);
    expect(confirm).toHaveProperty("disabled", true);
    expect(screen.getByRole("textbox", { name: /Reason/ })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(confirm);
    expect(cancelSession).toHaveBeenCalledTimes(1);

    settle();
    await waitFor(() =>
      expect(
        screen.queryByRole("heading", { name: "Cancel this session?" }),
      ).toBeNull(),
    );
  });

  it("says so when the cancel does not land, and hands the button back", async () => {
    cancelSession.mockRejectedValue({ code: "XX000", message: "boom" });
    feedEntries.value = [upcomingEntry()];
    renderPage("consumer_club");

    pickFromMenu("More actions for this session", "Cancel session");
    fireEvent.click(screen.getByRole("button", { name: "Cancel the session" }));

    expect(
      await screen.findByText("That could not be saved. Try again."),
    ).toBeTruthy();
    // Still open, with the button handed back for another go.
    expect(
      screen.getByRole("button", { name: "Cancel the session" }),
    ).toHaveProperty("disabled", false);
  });

  it("says nothing about a record on a date that holds none", () => {
    feedEntries.value = [upcomingEntry()];
    renderPage("consumer_club");

    pickFromMenu("More actions for this session", "Cancel session");

    expect(screen.queryByText(/already recorded for this session are kept/)).toBeNull();
  });

  it("offers a cancel on a session with a stored record, and says the record is kept", async () => {
    feedEntries.value = [upcomingEntry()];
    recordedDates.value = [UPCOMING_DATE];
    renderPage("consumer_club");

    pickFromMenu("More actions for this session", "Cancel session");

    expect(
      screen.getByText(/already recorded for this session are kept/),
    ).toBeTruthy();
    expect(screen.queryByText(/cannot be recalled/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel the session" }));
    await waitFor(() => expect(cancelSession).toHaveBeenCalledTimes(1));
  });

  it("says a report already mailed to families is not recalled", () => {
    feedEntries.value = [upcomingEntry()];
    recordedDates.value = [UPCOMING_DATE];
    emailedDates.value = [UPCOMING_DATE];
    renderPage("consumer_club");

    pickFromMenu("More actions for this session", "Cancel session");

    expect(
      screen.getByText(/already been emailed to families, and that email cannot be recalled/),
    ).toBeTruthy();
  });

  it("shows a cancelled session's reason and stamp, and restores it", async () => {
    feedEntries.value = [cancelledEntry()];
    renderPage("consumer_club");

    expect(screen.getByText("Cancelled")).toBeTruthy();
    expect(screen.getByText("Venue closed for the holidays")).toBeTruthy();
    expect(screen.getByText(/^Cancelled by Aino, /)).toBeTruthy();

    pickFromMenu("More actions for this cancelled session", "Restore session");
    fireEvent.click(screen.getByRole("button", { name: "Restore the session" }));

    await waitFor(() => expect(restoreSession).toHaveBeenCalledTimes(1));
    expect(restoreSession).toHaveBeenCalledWith({ sessionDate: CANCELLED_DATE });
  });

  it("re-words a cancelled session's reason through the same write", async () => {
    feedEntries.value = [cancelledEntry()];
    renderPage("consumer_club");

    pickFromMenu("More actions for this cancelled session", "Change the reason");
    const box = screen.getByRole("textbox", { name: /Reason/ });
    expect(box).toHaveProperty("value", "Venue closed for the holidays");
    fireEvent.change(box, { target: { value: "Heating broken" } });
    fireEvent.click(screen.getByRole("button", { name: "Save the reason" }));

    await waitFor(() => expect(cancelSession).toHaveBeenCalledTimes(1));
    expect(cancelSession).toHaveBeenCalledWith({
      sessionDate: CANCELLED_DATE,
      reason: "Heating broken",
    });
  });
});
