import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod-v4";
import { getPathname } from "@/i18n/navigation";
import { inLocaleOrder } from "@/lib/i18n/locale-order";
import { LANDING_PRODUCT_TYPES } from "@/lib/landing-pages/sections";
import { readMcpCaller } from "@/lib/mcp/auth";
import { READ_ONLY, answer, refusal } from "@/lib/mcp/library-call";
import { formatProductLocation } from "@/lib/products/format-product-location";
import { formatProductSchedule } from "@/lib/products/format-product-schedule";
import {
  holidayBreaksSpan,
  productToday,
  shownHolidayBreaks,
} from "@/lib/products/holiday-breaks-shown";
import { productPageHref } from "@/lib/products/product-page-href";
import { sellsSeatsBySession } from "@/lib/products/seat-shape";
import { createBearerClient } from "@/lib/supabase/bearer";
import { nextKeysetCursor, type KeysetCursor } from "@/lib/supabase/keyset";
import { getOrigin } from "@/lib/url";
import { deriveRegistrationState } from "@/components/public/products/derive-registration-state";
import { GamerPhotoConsentsService } from "@/services/gamer-photo-consents/gamer-photo-consents.service";
import { ProductGamerPhotoConsentsService } from "@/services/gamer-photo-consents/product-gamer-photo-consents.service";
import { resolveGamerPhotoConsents } from "@/services/gamer-photo-consents/resolve-gamer-photo-consents";
import { GroupsService } from "@/services/groups/groups.service";
import { HolidayBreaksService } from "@/services/holiday-breaks/holiday-breaks.service";
import { listingAbsenceReasons } from "@/services/landing-pages/landing-pages.product-picks";
import {
  EnrollmentsService,
  type SeatCounts,
} from "@/services/enrollments/enrollments.service";
import {
  ADMIN_PRODUCT_LIST_PAGE_SIZE,
  ProductsService,
  type AdminProductListRow,
} from "@/services/products/products.service";
import { Constants } from "@/types";

/*
 * The product tools: what an AI app needs to know about products — to write
 * about them in posts and ads, and to pick them for a landing page's products
 * section. Read-only, and on the admin's own token-bound client like every
 * tool, through the admin product list's own read: every product of every
 * type, filtered and keyset-paged exactly as `/admin/products` pages it.
 *
 * It hands over raw facts as stored, and every derived one is the answer of a
 * function the app's own pages call, called unchanged — never arithmetic of
 * the tool's own: the schedule is the shop's formatter read in the product's
 * own zone, the sign-up state is the shop's registration state over the shop's
 * seat counts, the location is the product page's own answer, in English, as
 * the product page names it, the holiday breaks are the list the product page
 * shows, read over the span it reads, and whether
 * a products section shows a product is the listing's answer for that page of
 * products — the read the section draws by, over the same types.
 *
 * Who holds a product's seats is the admin Groups panel's own snapshot, passed
 * on whole, with the photo consents read as the group page reads them: the
 * product's ask set, and the answers on file for the seat-holders only where it
 * asks something.
 */

/** Whether a product shows in a landing page's products section now. */
type SectionListing = "listed" | "ended" | "hidden";

const LISTING =
  'listing says whether a landing page\'s products section shows the product now: "listed" is drawn; "ended" is not, its term being over, and never will be again; "hidden" is not, because the admin has unlisted it — it shows again if they list it.';

const PICKING =
  "A products section draws listed products of every type, municipality clubs included; a pick goes stale as terms end — the page then simply leaves its card out — and get_landing_page reports the working copy's picks in each products section under productPicks, each with whether it would be drawn once the page is published and why not, for swapping in next term's products.";

/**
 * The page a cursor resumes after, as the AI app carries it: opaque, so it is
 * passed back as it was handed out and never built by hand.
 */
function encodeCursor(cursor: KeysetCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

// Checked to the shapes the database will parse, so a cursor that decodes but
// carries a bad timestamp or id is refused as not ours rather than failing in
// Postgres as a retryable read error. `guid`, not `uuid`: fixture ids are not
// RFC-versioned. PostgREST writes microseconds and an offset.
const cursorShape = z.object({
  createdAt: z.iso.datetime({ offset: true }),
  id: z.guid(),
});

function decodeCursor(raw: string): KeysetCursor | null {
  try {
    const parsed = cursorShape.safeParse(JSON.parse(Buffer.from(raw, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const input = z.object({
  type: z
    .enum(Constants.public.Enums.product_type)
    .optional()
    .describe("Only products of this type. Every type when left out."),
  search: z
    .string()
    .max(200)
    .optional()
    .describe(
      "Only products with this text in any of their names, in any language, ignoring case. A full product ID instead finds that one product.",
    ),
  spokenLanguage: z
    .enum(Constants.public.Enums.spoken_language)
    .optional()
    .describe("Only products delivered in this spoken language."),
  weekday: z
    .number()
    .int()
    .min(0)
    .max(6)
    .optional()
    .describe("Only products scheduled on this weekday, 0 for Monday to 6 for Sunday."),
  cursor: z
    .string()
    .optional()
    .describe("nextCursor from the previous page, to read the page after it. Left out for the first page."),
});

function sectionListing(
  row: AdminProductListRow,
  listedIds: ReadonlySet<string>,
  now: Date,
): SectionListing {
  if (listedIds.has(row.id)) return "listed";
  return listingAbsenceReasons(row, now).includes("ended") ? "ended" : "hidden";
}

export function registerProductTools(server: McpServer): void {
  server.registerTool(
    "list_products",
    {
      title: "List products",
      description: `School of Gaming's products, every type — clubs, municipality clubs, camps, events and trials, listed or not — newest first, ${ADMIN_PRODUCT_LIST_PAGE_SIZE} to a page, as the admin product list in Sogverse shows them, narrowed by type, a search by name or full product ID, spoken language and weekday. Product names are not unique — two products may share a name and a date, such as back-to-back trial slots — so tell them apart by id and schedule. Raw facts, as stored: productId; names: its name and short description (shortDescription, empty where none is written) in every language it is written in; its type and topic; deliveryMode: online in a voice room, in_person at a site, or hybrid — children at a site and the gedu in the Sogverse voice room; spokenLanguage: the language it is delivered in; its audience (forGamers: children take seats, forParents: adults take seats themselves; at least one is true) and the children's age range (minAge and maxAge, both set exactly when forGamers is true, both null otherwise) — the ages the product is made for and the only ones the shop advertises; softMinAge and softMaxAge: soft limits beyond that range, below minAge and above maxAge, null where that end is hard — on the product page a parent can still sign up a child past the range but within a soft limit, with a note beside the child's name saying they are outside the age range, while a child beyond a soft limit, or past a hard end, is refused there; startDate and endDate: calendar dates (a club may have no end); timezone: the IANA zone its dates and slots are in; slots: its weekly slots — weekday 0 for Monday to 6 for Sunday, as the weekday filter counts, startTime the wall-clock start in that zone as stored (HH:MM:SS), and durationMinutes; a club's slots repeat every week of its term except on the breaks listed in holidayBreaks, a camp's run on each of those weekdays between its dates, an event's one slot is on its date; every product has at least one slot; registrationOpensAt: the instant sign-ups open, ISO 8601 with its own offset; publiclyListed: whether the admin lists the product on the public site — the shop, a town's schools page and landing page products sections; false means unlisted, kept off every public page, yet anyone with pageLink can still open it and sign up, so it is not a sign the product is unavailable; billingMode and prices (the amount in each currency, in cents); seats: capacity (null when there is no seat limit), taken (seats held now), waitlisted (people on the waiting list), waitlistEnabled and sessions. A trial is booked one session at a time: a family books one date, its seat limit is per session and its waiting list is per session too, so on a trial capacity is each session's limit, taken counts every booking ahead and waitlisted every session's line together, and sessions lists each session a family may book, soonest first, to the booking horizon — date (the product-local calendar date), startsAt and endsAt (ISO 8601 instants), booked (seats held on it), waitlisted (people waiting for it) and cancelled; sessions is null on every other type. Derived, by the code the public pages run: schedule: exactly what the product's shop page shows a parent in the product's own timezone — kind "recurring" for a club (groups), "ranged" for a camp (its startDate and endDate as written dates, and groups), "single" for an event (its date, weekday and time with start and end); each group is the weekdays (0 for Monday) sharing one startTime and endTime, with weekdaysLabel naming them in English; times are 24-hour HH:MM, an endTime at or before its startTime runs past midnight, tzAbbrev is the zone's short name, and tzAdjusted, always false here, since the tool passes the product's own zone; registration: exactly the sign-up state the shop's card and page show — kind "open" (seatCount, seatsLeft, both null without a seat limit, and waitlistEnabled), "closed_pre" (sign-ups open at opensAt, with the same seat fields), "full_waitlist" (every seat taken, the waiting list open), "full_closed" (every seat taken, no waiting list), "closed_post" (no more sign-ups: every product takes them until its last session ends, and that has passed, but its end date is not yet over) or "ended" (its term is over); a municipality club signs up on its town's schools page (its pageLink); location: where it is held, in English, as the product page names it — kind "site" is a venue children attend, with site its name and parent the place it is filed under (null when none); kind "muni" is an online municipality club, with name the municipality, region or country it serves; location is null for an online product with no place behind it; holidayBreaks: exactly the holiday breaks the product page lists — only clubs and municipality clubs follow holiday calendars, so a camp, an event and a club whose term is over have an empty list; otherwise every break still to come (its last day today or later in the product's timezone) that withdraws at least one of the club's sessions, by first day, over the rest of the term or, for a club with no end, the year ahead; each break has id, startDate and endDate (calendar dates, both inclusive), names (its name in every locale written, as locale and name) and withdrawnSessions (the sessions it removes from today on, or from the term's start if later, within the span read, so a break already under way lists only the sessions still to come — each with date, the product-local calendar date, startsAt and endsAt, ISO 8601 instants, and cancelled, always false here); pageLink: its public page (a municipality club's is under its town's schools page); and listing. ${LISTING} The first page says how many products match (total); when more follow, nextCursor is set: pass it back as cursor for the next page, with the same filters. Use the ids as a landing page products section's productIds. ${PICKING}`,
      inputSchema: input,
      annotations: READ_ONLY,
    },
    async ({ type, search, spokenLanguage, weekday, cursor: rawCursor }, ctx) => {
      const authInfo = ctx.http?.authInfo;
      const request = ctx.http?.req;
      if (!authInfo || !readMcpCaller(authInfo) || !request) {
        // Unreachable behind the gate; said rather than assumed.
        return refusal("No verified caller on this request.");
      }
      const cursor = rawCursor === undefined ? undefined : decodeCursor(rawCursor);
      if (cursor === null) {
        return refusal(
          "That cursor is not one list_products handed out. Pass nextCursor exactly as it came, or leave cursor out to start from the first page.",
        );
      }
      try {
        const origin = getOrigin(request);
        const client = createBearerClient(authInfo.token);
        const service = new ProductsService(client);
        const page = await service.getAdminListPage(
          {
            type: type ?? null,
            search: search?.trim() ?? "",
            spokenLanguage: spokenLanguage ?? null,
            weekday: weekday ?? null,
            geduId: null,
            municipalityId: null,
          },
          { cursor },
        );
        const ids = page.rows.map((row) => row.id);
        const now = new Date();
        const breaksService = new HolidayBreaksService(client);
        const groupsService = new GroupsService(client);
        const [listed, counts, breaks, sessions] = await Promise.all([
          service.listVisibleListingAmong(LANDING_PRODUCT_TYPES, ids),
          new EnrollmentsService(client).getSeatCounts(page.rows),
          // The list the product page shows, read as it reads it: one read per
          // club over the page's span, and none for a product it shows none of.
          Promise.all(
            page.rows.map(async (product) => {
              const span = holidayBreaksSpan(product, now);
              if (span === null) return [];
              const rows = await breaksService.getHolidayBreaks(product.id, span.from, span.to);
              return shownHolidayBreaks(rows, productToday(product.timezone, now));
            }),
          ),
          // A product sold a session at a time is counted session by session,
          // as its admin page counts it; every other product has no sessions
          // to count.
          Promise.all(
            page.rows.map(async (product) => {
              if (!sellsSeatsBySession(product.product_type)) return null;
              const rows = await groupsService.getSessionSeatCounts(product.id);
              return rows.map(({ session, bookedCount, waitlistCount }) => ({
                date: session.date,
                startsAt: session.startsAt.toISOString(),
                endsAt: session.endsAt.toISOString(),
                booked: bookedCount,
                waitlisted: waitlistCount,
                cancelled: session.cancelled,
              }));
            }),
          ),
        ]);
        const listedIds = new Set(listed.map((row) => row.id));
        const countsById = new Map(counts.map((row) => [row.productId, row]));
        const countsFor = (id: string): SeatCounts => {
          const row = countsById.get(id);
          // The counts read answers every id it is asked about.
          if (!row) throw new Error(`No seat counts for product ${id}`);
          return row;
        };
        const next = nextKeysetCursor(page.rows, ADMIN_PRODUCT_LIST_PAGE_SIZE);

        return answer({
          ...(page.total === null ? {} : { total: page.total }),
          products: page.rows.map((product, index) => {
            const seats = countsFor(product.id);
            return {
              productId: product.id,
              names: inLocaleOrder(product.product_translations).map(
                ({ locale, name, short_description }) => ({
                  locale,
                  name,
                  shortDescription: short_description,
                }),
              ),
              type: product.product_type,
              topic: product.topic,
              deliveryMode: product.delivery_mode,
              // Where it is held, as the product page names it.
              location: formatProductLocation(product, "en"),
              holidayBreaks: breaks[index],
              spokenLanguage: product.spoken_language_code,
              forGamers: product.for_gamers,
              forParents: product.for_parents,
              minAge: product.min_age,
              maxAge: product.max_age,
              softMinAge: product.soft_min_age,
              softMaxAge: product.soft_max_age,
              startDate: product.start_date,
              endDate: product.end_date,
              timezone: product.timezone,
              slots: product.schedule_slots.map((slot) => ({
                weekday: slot.weekday,
                startTime: slot.start_time,
                durationMinutes: slot.duration_minutes,
              })),
              // What a parent in the product's own zone reads on the shop.
              schedule: formatProductSchedule({
                product,
                locale: "en",
                timeZone: product.timezone,
                now,
              }),
              registrationOpensAt: product.registration_opens_at,
              billingMode: product.billing_mode,
              prices: product.product_prices.map((price) => ({
                currency: price.currency,
                amountCents: price.price_cents,
              })),
              seats: {
                capacity: product.seat_count,
                taken: seats.activeCount,
                waitlisted: seats.waitlistCount,
                waitlistEnabled: product.waitlist_enabled,
                sessions: sessions[index],
              },
              // The sign-up state the shop's card and page show.
              registration: deriveRegistrationState({
                product,
                now,
                // Measured against the cap: on a trial, the roomiest session.
                participationsCount: seats.heldAgainstCap,
              }),
              pageLink: `${origin}${getPathname({ href: productPageHref(product, "en"), locale: "en" })}`,
              publiclyListed: product.is_visible,
              listing: sectionListing(product, listedIds, now),
            };
          }),
          nextCursor: next === undefined ? null : encodeCursor(next),
        });
      } catch (error) {
        console.error("[mcp] product tool failed:", error);
        return refusal("Sogverse could not read the products. Try again.");
      }
    },
  );

  server.registerTool(
    "get_product_registrations",
    {
      title: "Get product registrations",
      description: REGISTRATIONS_DESCRIPTION,
      inputSchema: registrationsInput,
      annotations: READ_ONLY,
    },
    async ({ productId }, ctx) => {
      const authInfo = ctx.http?.authInfo;
      if (!authInfo || !readMcpCaller(authInfo)) {
        // Unreachable behind the gate; said rather than assumed.
        return refusal("No verified caller on this request.");
      }
      try {
        const client = createBearerClient(authInfo.token);
        const groupsService = new GroupsService(client);
        const [snapshot, board, photoConsentTypesAsked] = await Promise.all([
          groupsService.getProductGroups(productId),
          // A product sold a session at a time books each seat for one date,
          // which the snapshot's seats do not say; the sessions board does.
          // Empty on every other product.
          groupsService.getProductSessionsBoard(productId),
          new ProductGamerPhotoConsentsService(client).getForProduct(productId),
        ]);
        const seats = [
          ...snapshot.groups.flatMap((group) => group.members),
          ...snapshot.unassigned,
        ];
        const places = [...seats, ...snapshot.waitlist];
        const [photoConsents, pauses] = await Promise.all([
          // Read as the group page reads them: only on a product that asks
          // for one, and for everybody holding a seat or a place in line on it.
          photoConsentTypesAsked.length === 0
            ? []
            : new GamerPhotoConsentsService(client).getForGamers([
                ...new Set(places.map((place) => place.participant_id)),
              ]),
          // The Groups panel says nothing of a pause, so the snapshot does not
          // carry one; the tool reads each seat's apart, as the admin user
          // page does.
          new EnrollmentsService(client).getPauseStatesForSeats(
            seats.map((seat) => seat.seat_id),
          ),
        ]);
        // A seat deleted between the snapshot and the pause read — a trial
        // booking cancelled, an account removed — has no answer and is left
        // out: it is no longer a seat on the product.
        const withPause = <Seat extends { seat_id: string }>(held: readonly Seat[]) =>
          held.flatMap((seat) => {
            const pause = pauses.get(seat.seat_id);
            return pause === undefined
              ? []
              : [
                  {
                    ...seat,
                    paused: pause.paused,
                    pause_starts_at: pause.startsAt,
                    pause_overdue: pause.overdue,
                    first_session_back_at: pause.firstSessionBackAt,
                  },
                ];
          });
        // The verdict is the group page's own resolver, never the tool's rule.
        const photoAllowed =
          photoConsentTypesAsked.length === 0
            ? null
            : Object.fromEntries(
                resolveGamerPhotoConsents(photoConsents, photoConsentTypesAsked),
              );
        return answer({
          ...snapshot,
          groups: snapshot.groups.map((group) => ({
            ...group,
            members: withPause(group.members),
          })),
          unassigned: withPause(snapshot.unassigned),
          sessions: board.sessions.map((session) => ({
            date: session.session_date,
            startsAt: session.starts_at,
            endsAt: session.ends_at,
            cancelled: session.cancelled,
            seatIds: session.register.map((seat) => seat.seat_id),
            waitlistEntryIds: session.waitlist.map(
              (entry) => entry.waitlist_entry_id,
            ),
          })),
          photoConsentTypesAsked,
          photoConsents,
          photoAllowed,
        });
      } catch (error) {
        if (isNoSuchProduct(error)) {
          return refusal(
            "No product has that id. Find the product with list_products and pass its productId.",
          );
        }
        console.error("[mcp] product registrations tool failed:", error);
        return refusal("Sogverse could not read this product's registrations. Try again.");
      }
    },
  );
}

const registrationsInput = z.object({
  productId: z.guid().describe("The product's id, as list_products returns it."),
});

/**
 * The groups snapshot raises `no_data_found` for one thing: an id with no
 * product behind it. Its sentence is written for a developer, so the tool says
 * what the AI app can do instead.
 */
function isNoSuchProduct(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P0002";
}

const REGISTRATIONS_DESCRIPTION = `Who is signed up to one product, for a sign-in list, a roster or a headcount: every seat held on it now — placed in a group or not yet — and the waiting list, and nothing else; a seat that has ended (its subscription ended, or an admin removed it) is not included, and neither is anyone who has left the waiting list. One product per call: each time slot of an event is a product of its own, so find the products with list_products, whose names and schedule give each one's name, date and time, and call this once for each. Raw facts, as the product's Groups panel in Sogverse reads them: product_id; groups: the product's groups, oldest first, each with id, name (the name an admin gave the group, or null when it was never named), fallback_ordinal (set only on an unnamed group of a product with several groups: its place among the product's groups, oldest first, counting named ones too, as a letter — 1 is A, 2 is B, 27 is AA — so call that group "Group" and its letter, for example "Group B", as Sogverse shows it; null on a named group, which is always called by its name, and on a product's only group when it is unnamed, which has no name of its own and is referred to as the product alone), created_at, gedus (the game educators teaching it now, each with id, first_name, email and role, "primary" or "assistant"), trainees (gedus shadowing it, each with id, first_name and email) and members (the seats placed in it now, in the order they were placed); unassigned: the seats in no group yet, oldest first; waitlist: the waiting list in queue order, first in line first; sessions: on a trial, which is booked one session at a time, each session ahead to the booking horizon, soonest first — date (the product-local calendar date), startsAt and endsAt (ISO 8601 instants), cancelled, seatIds (the seat_id of every seat booked on it) and waitlistEntryIds (the waitlist_entry_id of everyone waiting for it, first in line first); empty on every other product. Every seat and every waiting-list entry carries the person it is about: participant_id and participant_first_name: whoever holds the place — a child, or on a product for parents an adult holding a seat themselves; participant_birth_year, participant_birth_month and participant_gender: the child's, null on an adult's place; participant_minecraft_username and participant_minecraft_uuid, participant_roblox_username and participant_roblox_user_id: the game accounts the person has given, null where none, the uuid and the user id set only once the account was confirmed to exist; parent_first_name, parent_last_name and parent_email: the child's parent — the first one linked to the child, where there are several — null on an adult's place; participant_email: an adult's own address, null on every child's place — so a place's contact address is parent_email for a child and participant_email for an adult. A seat (a member, or an unassigned one) adds seat_id, the seat's own id; enrollment_id, the id of the person's sign-up to this product, which stays the same when they leave and come back; seat_started_at: when the seat was taken, ISO 8601; has_live_subscription: a monthly subscription that has not been cancelled is attached to the seat; has_payment_marker: money was once paid for the seat; paused: the subscription is paused now, so the person keeps the seat, its group where it has one and its place against the product's capacity; pause_starts_at: when the seat's pause began, ISO 8601, or for one that has not started yet when it will begin, paused then being false; null when the seat has no pause under way or ahead, a pause already over being no longer reported; first_session_back_at: the start of the first session the person can join again after that pause, ISO 8601, null when there is no pause, or when no session back can be named — the payment to restart failed, the pause has no planned return, the seat is in no group, or the group has no session left to come back to; the person comes to no session that starts at or after pause_starts_at and before first_session_back_at, and to none from pause_starts_at on while first_session_back_at is null, so a headcount or sign-in list for such a session leaves them out, whether the session is today or ahead, while a session already under way when the pause starts is not missed; a pause ends when the subscription restarts, on its planned date unless the payment to restart fails; pause_overdue: still paused after the planned return because the payment to restart did not go through, so the family has a payment to sort out. A member also has placed_at: when it was placed in that group; note and note_updated_by_first_name: the staff note about the person in that group, and who last wrote it, note null where none is written. A waiting-list entry adds waitlist_entry_id, the entry's own id; session_date: on a trial, the session it waits for, each session having its own line, null on every other product; waitlisted_at: when it joined the line; has_payment_marker: money was once paid for this family's place, which a move from a seat to the waiting list does not undo; seat_offer_sent_at: when the family was offered a seat that opened, null where none was sent; seat_offer_deadline: when that offer lapses — five days after it was sent or, on a product with an end date, when its last session ends if that is sooner — so it is live while this is still ahead, null where none was sent; seat_offer_expiry_notified_at: when staff were told that offer lapsed unanswered. Photo consent: photoConsentTypesAsked lists the photo consents the product asks parents for — "lynx_educate" is the one for the Roblox Programme delivered with Lynx Educate, permitting photos and video of the child — and is empty on a product that asks none, where there is no photo consent to report, photoConsents is empty and photoAllowed is null; photoConsents: the answers on file for the people holding these places, each with gamer_id (a place's participant_id), consent_type, granted and updated_at; photoAllowed: whether each person may be photographed, as the group's page in Sogverse decides it, keyed by participant_id — true may be photographed, and a participant_id mapped to false or missing from it may not, since a child nobody has answered for stays out of the photographs. Photo consent is answered by a parent for their child, so an adult holding a seat themselves never has an answer on file and is never in photoAllowed.`;
