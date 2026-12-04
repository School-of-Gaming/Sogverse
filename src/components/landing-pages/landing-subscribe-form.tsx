"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Download, Send } from "lucide-react";
import { NameFields } from "@/components/auth/name-fields";
import { useAdEventPush } from "@/components/consent/google-tag-manager";
import { Alert, AlertDescription, AlertTitle, StatusLine } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox-row";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import { ROUTES } from "@/lib/constants/routes";
import type { SupportedLocale } from "@/lib/constants/locales";
import { GTM_EVENTS } from "@/lib/gtm-events";
import { normalizeExternalPath } from "@/lib/navigation/locale-path";
import { guideFileNameFromDisposition } from "@/services/guides/guides.contracts";
import {
  LANDING_SUBSCRIBE_FIRST_NAME_MAX,
  LANDING_SUBSCRIBE_LAST_NAME_MAX,
  type LandingSubscribeBody,
} from "@/services/landing-pages/landing-subscribe.contracts";
import { cn } from "@/lib/cn";
import { LANDING_STICKY_ACTION } from "./landing-section-header";

/** Which refusal sentence a failed post reads. */
type Refusal = "invalid" | "error";

/**
 * What the form gives the reader. The newsletter is the email sign-up
 * section's, whose button label the page wrote; a guide is a guide section's,
 * whose every word is ours.
 */
export type LandingSubscribeOffer =
  | {
      kind: "newsletter";
      buttonLabel: string;
      /**
       * The language the button label is written in, where it is not the
       * page's: the label is the page version's words, and every other word
       * here is ours.
       */
      buttonLabelLang?: SupportedLocale;
    }
  | {
      kind: "guide";
      /** The guide the section offers, named by the form's lead push alone: the route reads the section's own. */
      guideId: string;
    };

/** A claimed guide, saved once and kept to save again. */
interface ClaimedGuide {
  url: string;
  fileName: string;
}

/** Hand the browser a file to save, as a link with `download` would. */
function saveFile({ url, fileName }: ClaimedGuide) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

/**
 * **A landing page's email form**: an optional first and last name, side by
 * side as the registration forms set them (stacked in the sticky card from
 * `2xl`, whose column is too narrow for a pair, where the button also fills
 * the column), an email address and the consent box, posted to the sign-up
 * route, which puts the address on the newsletter list at once (single
 * opt-in). The button stays disabled until an address is typed and the box is
 * ticked — the names never hold it back; whether the address is well-formed is
 * left to the browser's email field and the route's 400.
 *
 * Two offers, told apart by the section the route finds, never by the body.
 * **The newsletter** has two states: the form, and "you are signed up" in its
 * place once the route has accepted it, which says the same for a new address
 * and a known one. **A guide** names the guide in its consent sentence, and
 * the route answers with the PDF: the browser saves it at once, and the form
 * gives way to a line saying it is downloading and a button saving the same
 * file again, from the bytes already here, without posting again. Either swap
 * follows the reader's own submit, so nothing outlives it to move.
 *
 * **Every accepted post is a lead**, the newsletter's and a guide's alike: the
 * form mints an id, sends it with the post, and once the route has answered
 * pushes `generate_lead` under it — the id the route's own report of the lead
 * goes out under, so each platform counts the pair once.
 *
 * The button holds its pending state from the click until the answer: a
 * success swaps the form away, so the flag is cleared only on a refusal the
 * reader has to retry.
 */
export function LandingSubscribeForm({
  pageId,
  sectionId,
  locale,
  offer,
  preview,
  sticky = false,
}: {
  pageId: string;
  sectionId: string;
  /** The page's locale: the language the reader signs up in. */
  locale: SupportedLocale;
  offer: LandingSubscribeOffer;
  /** The admin's preview: the form is drawn, but its button is disabled and nothing is posted. */
  preview: boolean;
  /**
   * In a sticky section, which from `2xl` is the sticky card, a 20rem column:
   * there the name fields stand one above the other and the button takes the
   * column's full width. Below `2xl`, and on a section that is not sticky, the
   * names pair up from `sm` and the button is centred under the centred
   * heading.
   */
  sticky?: boolean;
}) {
  const t = useTranslations("landingSubscribe");
  const adEvents = useAdEventPush();
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [consent, setConsent] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [signedUp, setSignedUp] = useState(false);
  const [claimed, setClaimed] = useState<ClaimedGuide | null>(null);
  // The lead's id, one per form rather than per post: a retry after an answer
  // the browser lost — a PDF cut off on a weak connection — reports the same
  // lead and the same claim, which the platforms and Klaviyo then drop as
  // repeats. A post the route refused was never reported, so reusing it is free.
  const [eventId] = useState(() => crypto.randomUUID());

  // The saved file's bytes are held for "Download again" while the section is
  // on the page, and let go with it.
  const claimedUrl = claimed?.url;
  useEffect(
    () => () => {
      if (claimedUrl !== undefined) URL.revokeObjectURL(claimedUrl);
    },
    [claimedUrl],
  );

  const actionClass = cn("w-full sm:w-auto", sticky && LANDING_STICKY_ACTION);

  if (claimed !== null) {
    return (
      <div className="space-y-4">
        <Alert variant="success" role="status">
          <div>
            <AlertTitle>{t("guideSuccessTitle")}</AlertTitle>
          </div>
        </Alert>
        <div className="flex justify-center">
          <a
            href={claimed.url}
            download={claimed.fileName}
            className={buttonVariants({ variant: "outline", size: "lg", className: actionClass })}
          >
            <Download aria-hidden="true" />
            {t("downloadAgain")}
          </a>
        </div>
      </div>
    );
  }

  if (signedUp) {
    return (
      <Alert variant="success" role="status">
        <div>
          <AlertTitle>{t("successTitle")}</AlertTitle>
          <AlertDescription>{t("successBody")}</AlertDescription>
        </div>
      </Alert>
    );
  }

  const complete = email.trim() !== "" && consent;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // The button is disabled in both cases; this only stops a submit that
    // reaches the form some other way.
    if (preview || !complete) return;
    setRefusal(null);
    setCommitting(true);

    const body: LandingSubscribeBody = {
      pageId,
      sectionId,
      locale,
      email,
      firstName,
      lastName,
      consent: true,
      eventId,
    };
    try {
      const response = await fetch("/api/landing-pages/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        setRefusal(response.status === 400 ? "invalid" : "error");
        setCommitting(false);
        return;
      }
      // The lead is certain once the route has answered yes, whatever happens
      // to the file afterwards — so the push matches the route's report. No
      // consent check here: the push is behind the advertising gate.
      adEvents.push({
        event: GTM_EVENTS.lead,
        event_id: eventId,
        page_path: normalizeExternalPath(window.location.pathname).pathname,
        lead_source: offer.kind,
        guide_id: offer.kind === "guide" ? offer.guideId : null,
      });
      if (offer.kind === "newsletter") {
        setSignedUp(true);
        return;
      }
      const fileName = guideFileNameFromDisposition(response.headers.get("Content-Disposition"));
      if (fileName === null) throw new Error("the guide answer named no file");
      const guide = { url: URL.createObjectURL(await response.blob()), fileName };
      saveFile(guide);
      setClaimed(guide);
    } catch {
      setRefusal("error");
      setCommitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* In the sticky card the pair is stacked from `2xl`; below it the
          section is in the flow, where the fields' own pair is right. */}
      <NameFields
        firstLabel={t("firstName")}
        lastLabel={t("lastName")}
        firstName={firstName}
        lastName={lastName}
        setFirstName={setFirstName}
        setLastName={setLastName}
        disabled={committing}
        optional
        stackFrom={sticky ? "2xl" : undefined}
        idPrefix={`${sectionId}-`}
        firstMaxLength={LANDING_SUBSCRIBE_FIRST_NAME_MAX}
        lastMaxLength={LANDING_SUBSCRIBE_LAST_NAME_MAX}
      />
      <Field label={t("email")} htmlFor={`${sectionId}-email`}>
        <Input
          id={`${sectionId}-email`}
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={committing}
          required
          autoComplete="email"
        />
      </Field>
      <CheckboxRow
        checked={consent}
        onCheckedChange={setConsent}
        disabled={committing}
        label={t.rich(offer.kind === "guide" ? "guideConsent" : "consent", {
          // A new tab: the reader is part-way through the form, and in this
          // tab the way back would be an empty one.
          privacy: (chunks) => (
            <Link
              href={ROUTES.privacy}
              target="_blank"
              rel="noopener noreferrer"
              className="text-act hover:underline"
            >
              {chunks}
            </Link>
          ),
        })}
      />
      {refusal !== null && (
        <StatusLine status="destructive" role="alert">
          {offer.kind === "guide" && refusal === "error" ? t("guideError") : t(refusal)}
        </StatusLine>
      )}
      <div className="flex justify-center">
        <Button
          type="submit"
          size="lg"
          className={actionClass}
          disabled={committing || preview || !complete}
        >
          {offer.kind === "guide" ? (
            <>
              <Download aria-hidden="true" />
              {t("guideButton")}
            </>
          ) : (
            <>
              <span lang={offer.buttonLabelLang}>{offer.buttonLabel}</span>
              <Send aria-hidden="true" />
            </>
          )}
        </Button>
      </div>
    </form>
  );
}
