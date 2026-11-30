import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
// The RAW pathname, deliberately. The wrapped `usePathname` answers with the
// internal *template*, which would make every product page the same string —
// so a visitor walking from one product to the next would report one page
// view between them.
import { usePathname } from "next/navigation";
import { roleMayBeTracked } from "@/lib/ad-tracking-scope";
import { isValidGtmContainerId } from "@/lib/gtm-events";
import type { AdSession } from "@/lib/gtm";
import { useAuth } from "@/providers/auth-provider";
import { useConsentOptional } from "./consent-provider";

/**
 * The gate in front of everything the browser reports to an advertising
 * platform — the Tag Manager container, every `dataLayer` push and every
 * server twin — and the counting that keeps a report to once per page. Kept
 * apart from the components because it is the policy and they are its callers.
 */

const subscribeToNothing = () => () => {};

/**
 * Whether this render is in a browser. A server render, and the hydration
 * render that has to agree with it, read false; every client render after that
 * reads true. An external store rather than a flag set in an effect, so the
 * switch is React's own post-hydration re-render.
 */
function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
}

/**
 * The advertising session for this render, or `null` when the gate is shut.
 * Open only when all of these hold:
 *
 *   1. the visitor has said yes to marketing;
 *   2. this is a client render, not the server one or the hydration one;
 *   3. the proxy issued this document for the ad scripts (the consent context's
 *      `adScripts`) — its CSP is fixed at load, so a document issued without
 *      them never loads the container, even after a client navigation onto a
 *      page that would have qualified;
 *   4. the viewer may be tracked (`roleMayBeTracked`): anonymous, or a
 *      signed-in parent. Still loading, a signed-in session whose profile
 *      could not be read, a child, and staff all shut it.
 *
 * The fifth check — that the page shown carries no token — is made by the
 * push itself, at the moment of each event (`@/lib/gtm`).
 *
 * Memoised, because the report hooks re-run their effects on a new session.
 */
export function useAdSession(): AdSession | null {
  // Optional, as the footer's Privacy choices link reads it: a component
  // rendered with no consent provider above it — a form or panel mounted on
  // its own — has no answer to act on, so its gate is shut.
  const consentContext = useConsentOptional();
  const consent = consentContext?.consent ?? null;
  const adScripts = consentContext?.adScripts ?? null;
  const { user, profile, isLoading } = useAuth();
  const isClient = useIsClient();

  const rawContainerId = process.env.NEXT_PUBLIC_GTM_CONTAINER_ID;
  const containerId = isValidGtmContainerId(rawContainerId)
    ? rawContainerId
    : null;

  const open =
    isClient &&
    !isLoading &&
    roleMayBeTracked({ signedIn: user !== null, role: profile?.role ?? null });
  // Past the gate, a signed-in viewer is a parent.
  const parent = user !== null ? profile : null;

  return useMemo(
    () =>
      open && consent?.marketing === true && adScripts !== null
        ? { containerId, nonce: adScripts.nonce, consent, parent }
        : null,
    [open, consent, adScripts, containerId, parent],
  );
}

/**
 * Report `report` once per page reached, through `send`, while the gate is
 * open. `null` as the report is "nothing to report on this page yet": it
 * neither reports nor counts the page as reached, so the report goes out once
 * it stops being `null`.
 *
 * One report per page *reached*, which is not the same as per render and not
 * the same as per distinct page: a re-render reports nothing, and coming back
 * to a page after another one is a second view of it.
 *
 * `send` must be a stable function — a module-level one — since a new one
 * would be a new effect.
 */
export function usePixelReportPerPage<Report>(
  session: AdSession | null,
  report: Report | null,
  send: (session: AdSession, report: Report) => unknown,
): void {
  const pathname = usePathname();
  /** The last pathname this effect has reported from. */
  const lastPathname = useRef<string | null>(null);

  useEffect(() => {
    if (session === null || report === null) return;
    if (lastPathname.current === pathname) return;
    lastPathname.current = pathname;
    send(session, report);
  }, [pathname, session, report, send]);
}

/**
 * The function a click calls to report `report` through `sendNow` — once per
 * page reached, and only when it actually went out, so a click refused on a
 * page that carries a token leaves the page's report unspent.
 */
export function usePixelClickReport<Report>(
  session: AdSession | null,
  report: Report | null,
  sendNow: (session: AdSession, report: Report) => boolean,
): () => void {
  const pathname = usePathname();
  /** The page this hook has already reported from. */
  const reportedOn = useRef<string | null>(null);

  // A different page is a new page reached, even when this hook outlives the
  // move — so the guard is cleared on every pathname, including a return to
  // the page it was last set for.
  useEffect(() => {
    reportedOn.current = null;
  }, [pathname]);

  return useCallback(() => {
    if (session === null || report === null) return;
    if (reportedOn.current === pathname) return;
    if (sendNow(session, report)) reportedOn.current = pathname;
  }, [session, report, pathname, sendNow]);
}
