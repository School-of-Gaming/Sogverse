"use client";

import { useRef, useState } from "react";
import { CalendarClock, CircleCheck, CircleSlash, SearchX, UserRound } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Heading } from "@sog/ui";

import { CancelEnrolmentForm, type CancelEnrolmentPlace } from "@/components/family/CancelEnrolmentForm";
import { SwitchGateDialog } from "@/components/family/SwitchGateDialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { OutcomeCard } from "@/components/ui/outcome-card";
import { Link, useRouter } from "@/i18n/navigation";
import type { CancelLinkState } from "@/lib/cancel-enrolment-link.server";
import { ROUTES } from "@/lib/constants/routes";
import { formatDate } from "@/lib/date-format";
import { useTimezone } from "@/providers";
import { useCancelEnrollment } from "@/services/enrollments/enrollments.queries";
import type { FamilyMember } from "@/services/family/family.contracts";
import { commitAccountSwitch } from "@/services/family/switch-account";

const NS = "parent.cancelEnrolment.page";

/**
 * The page an emailed cancel link opens, in whichever state the server
 * resolved before the first frame (`CancelLinkState`).
 *
 * A cancellable place is the shared cancel form, the same one My SOG's card
 * opens in a dialog, laid out as the page's own heading and button row. Every
 * other state, the form's own confirmation included, is an `OutcomeCard` with
 * one way on: to My SOG, or for a child's session to the parent's account.
 */
export function CancelEnrolmentLanding({
  enrollmentId,
  state,
}: {
  enrollmentId: string;
  state: CancelLinkState;
}) {
  const t = useTranslations(NS);
  const locale = useLocale();
  const timeZone = useTimezone();

  switch (state.kind) {
    case "cancel":
      return <CancelPanel enrollmentId={enrollmentId} place={state.place} />;

    case "endsOn": {
      const values = {
        child: state.gamerFirstName ?? "",
        product: state.productName,
        // The instant the paid time runs out, as the card's won't-renew line
        // states it: a date, in the reader's own zone.
        date: formatDate(state.accessUntil, locale, { dateStyle: "long", timeZone }),
      };
      return (
        <OutcomeCard
          icon={CalendarClock}
          title={t(state.gamerFirstName === null ? "endsOn.titleSelf" : "endsOn.title", values)}
          body={t("endsOn.body", values)}
          actions={<ToMySog />}
        />
      );
    }

    case "over": {
      const values = { child: state.gamerFirstName ?? "", product: state.productName };
      return (
        <OutcomeCard
          // Not the check the confirmation wears: nothing was done here, and
          // a quiet check beside the green one reads as a lesser "done".
          icon={CircleSlash}
          title={t("over.title")}
          body={t(state.gamerFirstName === null ? "over.bodySelf" : "over.body", values)}
          actions={<ToMySog />}
        />
      );
    }

    case "switchToParent":
      return (
        <SwitchToParent
          enrollmentId={enrollmentId}
          parent={state.parent}
          viewerFirstName={state.viewerFirstName}
          gate={state.gate}
        />
      );

    case "unavailable":
      return (
        <OutcomeCard
          icon={SearchX}
          title={t("unavailable.title")}
          body={t("unavailable.body")}
          actions={<ToMySog />}
        />
      );
  }
}

/**
 * The cancel form on a page of its own.
 *
 * Keeping the place and the confirmation's button both go to My SOG, where the
 * family's places are. A seat that turned out to be no longer one to cancel
 * asks the server again, which redraws the page in the state it is in now; the
 * form keeps its buttons disabled until that lands and takes it away.
 */
function CancelPanel({
  enrollmentId,
  place,
}: {
  enrollmentId: string;
  place: CancelEnrolmentPlace;
}) {
  const router = useRouter();
  const cancelEnrollment = useCancelEnrollment();
  // The form's latch. A page has no close paths of its own to refuse, so
  // nothing here reads it.
  const committingRef = useRef(false);
  const toMySog = () => router.push(ROUTES.customer.dashboard);

  return (
    <CancelEnrolmentForm
      place={place}
      onCancel={(feedback) => cancelEnrollment.mutateAsync({ enrollmentId, ...feedback })}
      onDismiss={toMySog}
      onDone={toMySog}
      onNothingToCancel={() => router.refresh()}
      committingRef={committingRef}
    >
      {({ confirmation, title, description, body, actions }) =>
        // Once the place is cancelled there is nothing left to ask, so the
        // confirmation ends the page as every other state of it does. The
        // check is the one success this page reports.
        confirmation ? (
          <OutcomeCard
            icon={CircleCheck}
            tone="success"
            title={title}
            body={description}
            actions={actions}
          />
        ) : (
          <div className="w-full max-w-md">
            <div className="space-y-2">
              <Heading level={1} step="section">
                {title}
              </Heading>
              <p className="text-muted-foreground">{description}</p>
            </div>
            {body}
            {/* The house row: the negative first in the DOM, the affirmative
                last, so it sits on the right in a row and on top in a stack. */}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              {actions}
            </div>
          </div>
        )
      }
    </CancelEnrolmentForm>
  );
}

/**
 * A child's session reached the link. The page asks for the parent's account
 * and charges the same gate every switch from a child's session pays: the
 * parent's PIN for a session a parent handed over, a sign-out for one the
 * child opened themselves. Either way the parent ends up back on this page —
 * the switch navigates here, and a sign-in from the sign-out comes back here.
 */
function SwitchToParent({
  enrollmentId,
  parent,
  viewerFirstName,
  gate,
}: {
  enrollmentId: string;
  parent: FamilyMember;
  viewerFirstName: string;
  gate: "pin" | "signOut";
}) {
  const t = useTranslations(NS);
  const [gateOpen, setGateOpen] = useState(false);
  // A bare path, as every full-page landing is: the proxy puts it in the
  // parent's own language.
  const here = ROUTES.cancelEnrollmentPath(enrollmentId);
  const values = { parent: parent.first_name };

  return (
    <>
      <OutcomeCard
        icon={UserRound}
        title={t("switchToParent.title", values)}
        body={t(
          gate === "pin" ? "switchToParent.bodyPin" : "switchToParent.bodySignOut",
          values,
        )}
        actions={
          <Button onClick={() => setGateOpen(true)}>
            {t("switchToParent.action", values)}
          </Button>
        }
      />
      {/* Mounted only while it stands, so digits typed into it are discarded
          on close rather than waiting for the next press. */}
      {gateOpen && (
        <SwitchGateDialog
          open
          onOpenChange={setGateOpen}
          target={parent}
          viewerFirstName={viewerFirstName}
          mode={gate}
          onCommit={(credentials) =>
            commitAccountSwitch(parent, { ...credentials, redirectUrl: here })
          }
          signInRedirect={here}
        />
      )}
    </>
  );
}

function ToMySog() {
  const t = useTranslations(NS);
  return (
    <Link href={ROUTES.customer.dashboard} className={buttonVariants()}>
      {t("toMySog")}
    </Link>
  );
}
