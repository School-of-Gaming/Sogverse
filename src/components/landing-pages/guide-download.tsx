"use client";

import { useTranslations } from "next-intl";
import { Download } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import type { SupportedLocale } from "@/lib/constants/locales";
import { cn } from "@/lib/cn";
import { useAuth } from "@/providers/auth-provider";
import { LANDING_STICKY_ACTION, LANDING_WRAPPING_ACTION } from "./landing-section-header";
import { LandingSubscribeForm } from "./landing-subscribe-form";

/** Where a guide section draws its download. */
export type GuideDownloadPlacement = "centred" | "beside-picture";

/** The download's alignment and its gap from the words above, by placement. */
const PLACEMENT: Record<GuideDownloadPlacement, string> = {
  centred: "mt-8 flex flex-col items-center",
  "beside-picture": "mt-8 flex flex-col items-center lg:items-start",
};

/** In a sticky section, from `2xl`, the sticky card's: start-aligned, the button the card's width. */
const STICKY_PLACEMENT = "2xl:mt-6 2xl:items-stretch";

/**
 * **A guide section's download, decided by whether the reader is signed in** —
 * the one part of a landing page that depends on who is looking, so the one
 * part drawn in the browser, from the session the app's auth provider already
 * holds. The page around it stays the same page for everyone.
 *
 * Signed in, whatever the role, the button downloads the file in the page's
 * language by the reader fallback. Signed out, the reader claims it by email:
 * the email sign-up's form, in its guide offer, whose answer is the file. The
 * form keeps its fields start-aligned in a reading column whatever the words
 * above it do. An admin previewing a page is signed in and sees the download;
 * the form appears in a preview only if that tab's session goes away, and is
 * then drawn with its button disabled.
 *
 * Centred like the section around it; beside a cover picture, centred on a
 * phone and start-aligned from `lg`, where the picture takes the other column;
 * and in a sticky section, from `2xl` where the section is the sticky card,
 * start-aligned with the button the card's full width.
 *
 * **Nothing moves when the session is known.** The locale layout reads the
 * session on the server and seeds the provider, so a signed-in reader's first
 * paint is already the signed-in one, and a signed-out reader's first paint —
 * the provider still looking, finding nothing — is already the signed-out
 * one. The one window left is the header's: a session the server missed and
 * the browser finds, where the form gives way to the download button, so the
 * content below the section rises by the difference.
 */
export function GuideDownload({
  pageId,
  sectionId,
  guideId,
  locale,
  placement,
  sticky,
  preview,
}: {
  pageId: string;
  /** The guide section: what a signed-out reader's claim names, never the guide. */
  sectionId: string;
  guideId: string;
  /** The page's locale: the language the download asks for. */
  locale: SupportedLocale;
  /**
   * Where the section draws it: `centred` alone, or `beside-picture` where a
   * cover picture takes the other column from `lg`.
   */
  placement: GuideDownloadPlacement;
  /** The section is sticky: from `2xl` the download is the sticky card's. */
  sticky: boolean;
  /** The admin's preview: should the form be drawn there, it posts nothing. */
  preview: boolean;
}) {
  const t = useTranslations("landingPage.guide");
  const { user } = useAuth();

  return (
    <div className={cn(PLACEMENT[placement], sticky && STICKY_PLACEMENT)}>
      {user !== null ? (
        <a
          href={`/api/guides/${guideId}/download?locale=${locale}`}
          download
          className={buttonVariants({
            size: "lg",
            className: cn(LANDING_WRAPPING_ACTION, "max-w-full", sticky && LANDING_STICKY_ACTION),
          })}
        >
          <Download aria-hidden="true" className="h-4 w-4" />
          {t("download")}
        </a>
      ) : (
        <div className="w-full max-w-xl text-left">
          <LandingSubscribeForm
            pageId={pageId}
            sectionId={sectionId}
            locale={locale}
            offer={{ kind: "guide", guideId }}
            preview={preview}
            sticky={sticky}
          />
        </div>
      )}
    </div>
  );
}
