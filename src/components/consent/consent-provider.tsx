"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { deleteCookie, getCookie, setCookie } from "@/lib/cookies";
import {
  advertisingCookieNames,
  CONSENT_COOKIE_NAME,
  CONSENT_MAX_AGE_SECONDS,
  clearAdvertisingStorage,
  consentForPurposes,
  isWithdrawal,
  parseConsentCookie,
  serialiseConsent,
  type ConsentPurposes,
  type ConsentState,
} from "@/lib/consent";
import { sendConsentAnswer } from "@/lib/consent-answers";
import type { DocumentAdScripts } from "@/lib/gtm";
import {
  attributionCookieAfterLanding,
  UTM_COOKIE_MAX_AGE_SECONDS,
  UTM_COOKIE_NAME,
} from "@/lib/utm";
import { useAuth } from "@/providers/auth-provider";
import { useUtm } from "@/providers/utm-provider";

/**
 * Who is allowed to run, and the one place that answer changes.
 *
 * Seeded from the server's read of the consent cookie, so the first client
 * render agrees with the SSR HTML about which scripts exist. `null` is *not
 * answered yet* — the banner shows, and nothing beyond the strictly necessary
 * cookies runs.
 */
interface ConsentContextValue {
  /** The stored answer, or `null` when the question is still open. */
  consent: ConsentState | null;
  /** Whether the banner is being shown again on request. */
  isOpen: boolean;
  /** Re-ask. What the footer's Privacy choices link calls. */
  open: () => void;
  /** Record an answer. Writes the cookie; see the withdrawal note below. */
  choose: (purposes: ConsentPurposes) => void;
  /**
   * Set when the proxy issued this document for the advertising scripts — its
   * viewer and its address allowed them, so its CSP admits them — with the
   * nonce the container's script carries; `null` otherwise. Fixed for the
   * document's life: a client navigation onto another page does not change
   * what the document was issued with.
   */
  adScripts: DocumentAdScripts | null;
}

const ConsentContext = createContext<ConsentContextValue | undefined>(
  undefined,
);

/**
 * Take away everything an advertising script left on this browser: its cookies,
 * and what either vendor keeps in web storage. Our own attribution cookie goes
 * with them. It is no advertising script's, so it is named here rather than
 * listed among their prefixes, but it stands on the same marketing grant.
 *
 * Both stores are swept although only one of them has ever been seen to hold
 * anything. They are blocked together, cleared together and cost one call
 * each, so sweeping the pair is what stops the empty one from being a standing
 * promise to go and look at a real browser again.
 *
 * Both callers below hand it the same job, so it is one function rather than
 * two copies — and the failure is owned here because it is the same failure
 * either way. Reading either store **throws outright** where site data is
 * blocked, which is a browser that has nothing stored to clear anyway, so the
 * cookies above it are already done by the time it can fail and nothing either
 * caller does depends on it.
 */
function clearAdvertisingTraces(): void {
  // Read back off the document rather than expired from a fixed list: the
  // container's analytics cookies carry a property id in their names.
  for (const name of advertisingCookieNames(document.cookie)) {
    deleteCookie(name);
  }
  deleteCookie(UTM_COOKIE_NAME);
  try {
    clearAdvertisingStorage(window.localStorage);
    clearAdvertisingStorage(window.sessionStorage);
  } catch (error) {
    console.error(
      "[consent] could not clear the advertising scripts' storage",
      error,
    );
  }
}

interface ConsentProviderProps {
  /**
   * The server's parse of the `sog_consent` cookie. Seeded once and never
   * re-synced: this provider is the only writer, so a later server render
   * cannot know anything it does not.
   */
  initial: ConsentState | null;
  /**
   * The document's grant for the advertising scripts, read by the root layout
   * from the request headers the proxy sets, or `null` when it has none. Only
   * the first value is used: a document's policy is fixed when it is issued,
   * and a later render of the layout (a refresh, a locale switch) belongs to a
   * later request, whose grant and nonce this document's policy never saw.
   */
  adScripts: DocumentAdScripts | null;
  children: ReactNode;
}

export function ConsentProvider({
  initial,
  adScripts: issuedAdScripts,
  children,
}: ConsentProviderProps) {
  const [consent, setConsent] = useState<ConsentState | null>(initial);
  // Frozen at the first render — see the prop's comment.
  const [adScripts] = useState(issuedAdScripts);
  const [isOpen, setIsOpen] = useState(false);
  const utm = useUtm();
  const { user, profile, isLoading } = useAuth();
  // The proxy's reading of who may keep attribution, mirrored here: a gamer's
  // browsing keeps none, and doubt counts as a gamer.
  const isNotAGamer =
    !isLoading &&
    (user === null || (profile !== null && profile.role !== "gamer"));

  const open = useCallback(() => {
    setIsOpen(true);
  }, []);

  const choose = useCallback(
    (purposes: ConsentPurposes) => {
      const next = consentForPurposes(purposes);

      // **Only a device's first answer is counted**: one given while the device
      // held no answer we can act on — none yet, or one to an older version of
      // the question, which reads as none. Read off the cookie rather than this
      // document's state, so an answer another tab stored since this one loaded
      // is a change, not a second first answer. A change of an existing answer
      // sends nothing.
      if (parseConsentCookie(getCookie(CONSENT_COOKIE_NAME)) === null) {
        sendConsentAnswer(purposes, window.location.pathname);
      }

      setCookie(CONSENT_COOKIE_NAME, serialiseConsent(next), {
        maxAge: CONSENT_MAX_AGE_SECONDS,
      });

      // Marketing granted just now: the proxy could not keep the tag and click
      // ids this visit landed with, because the landing request carried no such
      // answer, so they are kept here. Ahead of the reload below, which an
      // answer that also takes analytics away goes through. Merged into the
      // cookie this document can see, as the proxy merges into the request's:
      // another tab may have written one while this one waited. Nothing landed,
      // or a tag over the cookie's budget, writes nothing, so what is already
      // kept stands.
      if (consent?.marketing !== true && next.marketing && isNotAGamer) {
        const serialised = attributionCookieAfterLanding(
          document.cookie,
          utm,
          Date.now(),
        );
        if (serialised !== null) {
          setCookie(UTM_COOKIE_NAME, serialised, {
            maxAge: UTM_COOKIE_MAX_AGE_SECONDS,
          });
        }
      }

      // **A downgrade is a full reload, an upgrade is just state.** Mounting a
      // gated component is enough to start a script; unmounting it is not
      // enough to stop one, because the script has already installed its own
      // listeners, timers and globals on this document and will go on using
      // them. That holds for every purpose: Vercel's components inject their
      // scripts with no clean-up on unmount, and the global they leave behind
      // is what the app's own analytics events are sent through. The only
      // thing that reliably unloads a script is a new document — so a purpose
      // that was granted and is now refused reloads. Granting a purpose needs
      // none of that: the gated components mount and the scripts arrive.
      if (isWithdrawal(consent, next)) {
        // The advertising scripts' cookies and stored state go only with
        // marketing, the one purpose that loads those scripts. A visitor who
        // withdraws analytics alone keeps them, because what they granted the
        // scripts is unchanged.
        //
        // Best-effort and immediate, which is the half of the pair this one
        // can be: it races the very scripts it is clearing up after. A tag
        // container writes its session cookie on activity, including as the
        // page is torn down, so a name expired here can be written straight
        // back before the reload lands. Worth doing all the same — it narrows
        // the window to a few hundred milliseconds, and for the pixel, which
        // does not rewrite on unload, it is the whole of the clean-up. The
        // guarantee is the mount effect below, in the document after this one.
        if (consent?.marketing === true && !next.marketing) {
          clearAdvertisingTraces();
        }
        // Deliberately no `setConsent`/`setIsOpen` before this: the document is
        // on its way out, and the banner's own committing flag is what keeps
        // its buttons disabled until it goes. A state update here would repaint
        // the page for the frames before the unload.
        window.location.reload();
        return;
      }

      // Nothing was taken away, so this document keeps everything it already
      // has and the state update is the whole of what an addition needs: the
      // gated components mount, and each script is handed the new answer as it
      // loads. Nothing has to be told anything after the fact — every script
      // reads its own purpose and no other (the advertising scripts marketing,
      // Vercel's analytics), and a purpose being added was off until now, so
      // none of the scripts it covers is running yet.
      setConsent(next);
      setIsOpen(false);
    },
    [consent, isNotAGamer, utm],
  );

  // **Advertising cookies may exist only in a document where marketing is
  // granted**, and this is where that is made true rather than hoped for.
  //
  // It is stated as a standing invariant, checked on every mount, instead of as
  // a step bolted onto the withdrawal above, because the withdrawal cannot win
  // its own race: it runs while the scripts are still in the document, and a
  // tag container rewrites its session cookie on the way out, after the
  // deletion and before the reload. Here there is nothing to race — marketing
  // is not granted, so the components that load those scripts loaded none of
  // them, and no code of either vendor's is running to put anything back.
  //
  // Two things fall out of it that the withdrawal path never covered. Cookies
  // already stranded on real browsers by that race are cleared on the visitor's
  // next page, with nothing to migrate; and so are cookies this app never set,
  // which matters because the legacy marketing site did not gate its tags behind
  // consent and wrote on the registrable domain our pages can read and expire.
  //
  // Not granted covers a refusal, analytics-only, *and* a visitor who has not
  // answered yet — the answer is only ever `marketing: true` or nothing doing.
  // The inverse is the part that would be dangerous to get wrong: where
  // marketing *is* granted the scripts are about to run in this very document,
  // and clearing here would be clearing their state out from under them.
  //
  // React runs child effects before parent effects, so the gated components'
  // effects have already run by the time this one does. That is safe rather
  // than lucky, and it is not an ordering to "fix": those components load a
  // script only when marketing is `true`, this clears only when it is not, so
  // no document can ever see both act.
  const marketingGranted = consent?.marketing === true;
  useEffect(() => {
    if (marketingGranted) return;
    clearAdvertisingTraces();
  }, [marketingGranted]);

  const value = useMemo<ConsentContextValue>(
    () => ({ consent, isOpen, open, choose, adScripts }),
    [consent, isOpen, open, choose, adScripts],
  );

  return (
    <ConsentContext.Provider value={value}>{children}</ConsentContext.Provider>
  );
}

/**
 * The consent context, or `null` where no provider sits above.
 *
 * The nullable form exists for the footer's Privacy choices link, which renders
 * inside every route group's footer — including any render that has not been
 * wrapped yet. A link that cannot open the banner renders as nothing rather
 * than crashing the page it sits at the bottom of.
 */
export function useConsentOptional(): ConsentContextValue | null {
  return useContext(ConsentContext) ?? null;
}

/** The consent context. Throws outside a `ConsentProvider`. */
export function useConsent(): ConsentContextValue {
  const ctx = useContext(ConsentContext);
  if (ctx === undefined) {
    throw new Error("useConsent must be used within a ConsentProvider");
  }
  return ctx;
}
