import { after } from "next/server";
import { readAdProfile } from "@/lib/ad-account.server";
import {
  reportAdConversion,
  type AdConversion,
} from "@/lib/ad-conversions.server";
import { NO_AD_ACCOUNT, type AdAccount } from "@/lib/ad-identity";
import { carriesToken, roleMayBeTracked } from "@/lib/ad-tracking-scope";
import { advertisedProductFor } from "@/lib/advertised-product.server";
import { GTM_EVENTS } from "@/lib/gtm-events";
import { resolveInternalPath } from "@/lib/navigation/internal-path";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";
import {
  pageEventBody,
  type PageEventBody,
} from "@/lib/page-events.contracts";
import { createClient } from "@/lib/supabase/server";

/**
 * POST /api/page-events
 *
 * **The server half of the browser's three moments** — a page reached, a
 * product page's product shown, the click into the sign-up flow. The browser
 * decides each one, pushes it for the container's Meta and Reddit tags where
 * the container loaded, and posts the same moment here under the push's own
 * id; this reports it through each platform's Conversions API
 * (`@/lib/ad-conversions.server`): Meta's `PageView`, `ViewContent` and
 * `InitiateCheckout`, Reddit's `PAGE_VISIT`, `VIEW_CONTENT` and `ADD_TO_CART`.
 * Each platform counts the pair once, and a tag whose vendor library the
 * browser blocked still has its event arrive.
 *
 * **Nothing in the body is trusted; every gate the browser passed is passed
 * again here**, from what the server can see for itself:
 *
 *   - **marketing consent**, from this request's own consent cookie — decided
 *     by each platform's reporter, which already refuses without it;
 *   - **an anonymous visitor or a signed-in parent** (`roleMayBeTracked`),
 *     read from the session cookie: a gamer, an admin, a gedu, claims that fail
 *     to verify and a profile that cannot be read are all refused;
 *   - **any page but a token page** (`carriesToken`), judged on the stated
 *     page's raw pathname and query, which have to be an internal path already
 *     in canonical form. The report's `event_source_url` is the trusted origin
 *     and that page, query included, exactly as the address bar showed it —
 *     the URL the browser's pixel names for the same moment — never this
 *     request's URL or its Referer;
 *   - **for the two product events, an advertised product on its own page.**
 *     The page has to be the shop page of the product the body names, and the
 *     product is re-read as a stranger would read it; its fields come from
 *     that row, never from the body.
 *
 * **A signed-in parent is named.** Their twin carries their account, hashed in
 * each platform's form, like every other report about them; an anonymous
 * visitor's carries none.
 *
 * **One answer, whatever happened: 204, at once.** The gates and the report run
 * after the response, so neither its status nor its timing says whether
 * anything was reported, and a malformed body gets the same answer as a
 * refused one. The browser fires this and forgets it.
 */
export async function POST(request: Request): Promise<Response> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return noContent();
  }
  const parsed = pageEventBody.safeParse(raw);
  if (parsed.success) {
    const body = parsed.data;
    after(async () => {
      try {
        await reportPageEvent(request, body);
      } catch (error) {
        console.error("[page-events] could not report the event", error);
      }
    });
  }
  return noContent();
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

/** Re-apply every gate, then report — or return having reported nothing. */
async function reportPageEvent(
  request: Request,
  body: PageEventBody,
): Promise<void> {
  const page = reportablePage(body.pagePath);
  if (page === null) return;

  const account = await trackedAccount();
  if (account === null) return;

  const conversion = await conversionFor(body, page.internalPath);
  if (conversion === null) return;

  await reportAdConversion(request, conversion, account);
}

/** Any absolute base: the value has already been resolved to an internal path. */
const PARSE_BASE = "https://internal.invalid";

/**
 * The stated page, as its locale-stripped internal path, when a report may
 * name it — or `null`.
 *
 * The platforms are told the raw value, so the value judged has to be that
 * value and not a rewriting of it: it must come back from
 * `resolveInternalPath()` unchanged (no dot segment, `%2e%2e` or backslash for
 * the parser to collapse), its path must have no empty segment (`//`, a
 * trailing `/`) for the matcher to skip and no `%` at all, which the matcher
 * would decode — a `%2F` hidden in one segment reads as one id — and it must
 * carry no fragment, which `location.pathname + location.search` never does.
 * No page the app links to needs any of these. Then it must not be a token
 * page, an unknown path, or a page whose query returns to one.
 */
function reportablePage(value: string): { internalPath: string } | null {
  // The empty fallback would equal an empty value, so that refuses first.
  if (value === "" || resolveInternalPath(value, "") !== value) return null;
  const { pathname, search, hash: fragment } = new URL(value, PARSE_BASE);
  if (pathname.includes("%")) return null;
  if (pathname !== "/" && pathname.slice(1).split("/").includes("")) {
    return null;
  }
  if (fragment !== "") return null;
  if (carriesToken(pathname, search)) return null;
  return { internalPath: normalizeExternalPath(pathname).pathname };
}

/**
 * The account a report from this session may carry: `NO_AD_ACCOUNT` for an
 * anonymous visitor, the parent's own for a signed-in parent — or `null`, and
 * nothing is reported.
 *
 * Read from the session cookie, never the body. Claims that fail to verify are
 * not an anonymous visitor, and a profile that cannot be read throws: the one
 * thing known about either is that it is somebody's account, which may be a
 * child's.
 */
async function trackedAccount(): Promise<AdAccount | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  if (error) return null;
  const userId = data?.claims.sub;
  if (!userId) return NO_AD_ACCOUNT;

  const { role, account } = await readAdProfile(supabase, userId);
  return roleMayBeTracked({ signedIn: true, role }) ? account : null;
}

/**
 * The page event in the reporters' words, with a product event's product read
 * from its row — or `null` when the product is not an advertised product on
 * its own page.
 */
async function conversionFor(
  body: PageEventBody,
  internalPath: string,
): Promise<AdConversion | null> {
  // The vetted page, as the address bar held it, query and all.
  const sourcePath = body.pagePath;
  if (body.event === GTM_EVENTS.pageView) {
    return { event: "page_view", sourcePath, eventId: body.eventId };
  }

  // The product is the one its page names, or nothing is reported. The browser
  // pushes a product event only from that product's own shop page, so any
  // other pairing is a body nobody's page produced.
  if (internalPath !== `/shop/${body.productId}`) return null;
  const product = await advertisedProductFor(body.productId);
  if (product === undefined) return null;

  return {
    event:
      body.event === GTM_EVENTS.productView ? "product_view" : "checkout_start",
    product,
    sourcePath,
    eventId: body.eventId,
  };
}
