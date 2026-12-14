"use client";

import {
  useEffect,
  useId,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { StatusLine } from "@/components/ui/alert";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { SUPPORT_EMAIL } from "@/lib/constants/brand";
import { findOption } from "@/lib/type-guards";
import { Constants, type LeavingReason } from "@/types";
import {
  LEAVING_COMMENT_MAX_LENGTH,
  type CancelEnrollmentResponse,
} from "@/services/enrollments/enrollments.contracts";
import type { EnrollmentCancelCase } from "./enrollment-rollup";

/** What the parent said on their way out — either half may be left out. */
export interface CancelEnrolmentFeedback {
  reason?: LeavingReason;
  comment?: string;
}

/**
 * The cancel cases with something left to cancel. A seat whose subscription is
 * already set to stop gets a locked menu row instead, and never this form.
 */
export type CancellableCase = Exclude<EnrollmentCancelCase, { kind: "alreadyCancelled" }>;

/** The place being cancelled, as the form needs to speak about it. */
export interface CancelEnrolmentPlace {
  cancelCase: CancellableCase;
  productName: string;
  /** Whose place it is, or `null` when it is the reader's own. */
  gamerFirstName: string | null;
  /** The place can be joined online (online or hybrid). */
  hasOnlinePart: boolean;
}

/**
 * What the form hands its host to lay out. The form owns every word and every
 * control; the host owns only the frame — a dialog's header and footer, or a
 * page's heading and button row.
 */
export interface CancelEnrolmentParts {
  /**
   * The parts are the confirmation, not the form: the place is cancelled, and
   * what is left is a title, a sentence and the one button. A host whose other
   * end states have a look of their own draws this one the same way; a dialog
   * keeps its header and footer.
   */
  confirmation: boolean;
  /** The heading's words. */
  title: string;
  /** The sentence under the heading. */
  description: string;
  /**
   * Everything between the heading and the buttons — the reason picker, the
   * comment box and the notice line, each only where the form has it.
   * The notice sits last in it, so the buttons below are settled the moment
   * the form appears and a notice can never reorder them. `null` on the
   * confirmation.
   */
  body: ReactNode;
  /**
   * The buttons, as bare siblings in the house order: the negative first and
   * the affirmative last, or the confirmation's one button. The host wraps
   * them in its row — `flex flex-col-reverse gap-2 sm:flex-row sm:justify-end`,
   * which `DialogFooter` already is.
   */
  actions: ReactNode;
}

/**
 * The reasons, in the order they are offered — read off the generated enum, so
 * a reason the team adds is offered the day the database has it.
 */
const LEAVING_REASONS = Constants.public.Enums.leaving_reason;

/** What decides whether a reason can apply to the place being cancelled. */
interface PlaceTraits {
  /** The place cost something: anything but the `free` form. */
  paid: boolean;
  /** It can be joined online: an online place, or a hybrid one's voice room. */
  hasOnlinePart: boolean;
}

/**
 * The reasons that can only apply to some places, each with the test a place
 * must pass for it to be offered; every reason not named here is offered on
 * every place. The form decides this; the database takes any reason from any
 * seat.
 */
const REASON_APPLIES: Partial<Record<LeavingReason, (place: PlaceTraits) => boolean>> = {
  too_expensive: (place) => place.paid,
  technical_problems: (place) => place.hasOnlinePart,
};

/** The reasons offered for this place, in the enum's order. */
function reasonsFor(place: PlaceTraits): LeavingReason[] {
  return LEAVING_REASONS.filter((reason) => REASON_APPLIES[reason]?.(place) ?? true);
}

/**
 * **The one place a reason becomes words.** The list is provisional and the
 * team will change it, so the mapping lives here and nowhere else: a renamed or
 * added enum value fails the type here rather than rendering a key. Each reason
 * names its label for a child's place and for the reader's own; where a
 * language says both the same way the two keys carry the same words.
 */
const REASON_LABEL = {
  too_expensive: { child: "reason.tooExpensive", self: "reason.tooExpensive" },
  schedule_doesnt_fit: { child: "reason.dayOrTime", self: "reason.dayOrTime" },
  friends_left: { child: "reason.friendsLeft", self: "reason.friendsLeftSelf" },
  gedu_mismatch: { child: "reason.geduMismatch", self: "reason.geduMismatchSelf" },
  not_what_we_expected: {
    child: "reason.notExpected",
    self: "reason.notExpectedSelf",
  },
  moving_to_another_club: { child: "reason.otherClub", self: "reason.otherClub" },
  technical_problems: {
    child: "reason.technicalProblems",
    self: "reason.technicalProblemsSelf",
  },
  outgrown: { child: "reason.outgrown", self: "reason.outgrownSelf" },
  other: { child: "reason.other", self: "reason.other" },
} as const satisfies Record<
  LeavingReason,
  { child: `reason.${string}`; self: `reason.${string}` }
>;

/** Which confirmation the form is showing: a place ended, or a booking given up. */
const DONE_KEY = { ended: "done.place", booking_cancelled: "done.booking" } as const;

/**
 * **The one cancel form** — the My SOG card's dialog and the page an emailed
 * link opens both render it, so the reasons, the wording, the filtering and
 * the outcomes have one point of control. It draws no frame of its own: it
 * hands its parts to `children`, and the host lays them out (see
 * `CancelEnrolmentParts`).
 *
 * Four forms of it, decided by how money touches the seat, or on a trial by
 * its session (`EnrollmentCancelCase`):
 *
 * - **`free` and `oneOff` end the seat on the press.** The paid-once form adds
 *   that a refund is asked for by email, because cancelling refunds nothing on
 *   its own and a parent would otherwise assume it does.
 * - **`monthly` asks here and finishes on Stripe.** The press opens the billing
 *   portal on that subscription's cancel flow — a full-page navigation. A
 *   place whose subscription was cancelled elsewhere in the meantime gets the
 *   portal's front page back instead, and goes there the same way.
 * - **`trialBooking` gives up a free session still to come**, on the press.
 *
 * Every form but the trial's carries the reason picker and the comment box:
 * single choice, both optional, and nothing is sent for a half left untouched.
 * The `free` form leaves out the reason about cost, and a place met only in
 * person the one about technical problems. A trial booking is a plain
 * confirm: a session not yet had leaves no reason for leaving to give, and
 * none is kept.
 *
 * **A place ended or a booking given up turns the form into its
 * confirmation** — a line saying it is done, naming the child or "you" and
 * the product, with one button, `onDone`. That is the only sign on the page
 * itself that the press worked, so the host must keep the form mounted
 * through whatever the cancel's refetch does to the surface it came from.
 *
 * **The committing flag is kept here, inline**, because the fields are
 * disabled by the same flag as the buttons. It is set before the request and
 * cleared where the form stays to say why: a subscription still being set up,
 * a trial session that has already started, and a failure. It is cleared too
 * where the form swaps to its confirmation, in the same render that takes the
 * fields and buttons away, so nothing is re-enabled in between. It stays set
 * on `portal`, where the page unloads under it, and on `not_active` and
 * `not_found`, which mean the seat is no longer one to cancel and hand over
 * to `onNothingToCancel` — the host leaves on those, and the refetch that
 * already ran says what the seat is now.
 *
 * Two audiences, as the leave-waitlist dialog splits them: a child's place
 * names the child, and the reader's own place speaks to "you".
 */
export function CancelEnrolmentForm({
  place: { cancelCase, productName, gamerFirstName, hasOnlinePart },
  onCancel,
  onDismiss,
  onDone,
  onNothingToCancel,
  committingRef,
  children,
}: {
  place: CancelEnrolmentPlace;
  /**
   * The cancel, resolving with the server's answer once the reads that follow
   * it have settled.
   */
  onCancel: (feedback: CancelEnrolmentFeedback) => Promise<CancelEnrollmentResponse>;
  /** The negative button: the reader keeps the place. */
  onDismiss: () => void;
  /** The confirmation's one button, once the place is cancelled. */
  onDone: () => void;
  /** The seat turned out to be no longer one to cancel (`not_active`, `not_found`). */
  onNothingToCancel: () => void;
  /**
   * The committing latch, held by the host so a host with close paths of its
   * own — a dialog's backdrop and Escape — can refuse them while the request
   * is in the air; a page passes a ref of its own (`useRef(false)`) and reads
   * nothing from it. The ref outlives the form, so the form hands the flag
   * back when it unmounts.
   */
  committingRef: RefObject<boolean>;
  children: (parts: CancelEnrolmentParts) => ReactNode;
}) {
  const t = useTranslations("parent.cancelEnrolment");
  const reasonName = useId();
  const [reason, setReason] = useState<LeavingReason | null>(null);
  const [comment, setComment] = useState("");
  const [committing, setCommitting] = useState(false);
  const [notice, setNotice] = useState<
    "tryAgainShortly" | "sessionStarted" | "error" | null
  >(null);
  const [done, setDone] = useState<keyof typeof DONE_KEY | null>(null);

  // The flag is deliberately still set when this unmounts on the paths that
  // end the form, and a host's ref outlives the unmount — so it is handed back
  // here rather than where it was raised.
  useEffect(
    () => () => {
      committingRef.current = false;
    },
    [committingRef],
  );

  const self = gamerFirstName === null;
  const kind = cancelCase.kind;
  const values = {
    child: gamerFirstName ?? "",
    product: productName,
    supportEmail: SUPPORT_EMAIL,
  };

  if (done !== null) {
    const key = DONE_KEY[done];
    return children({
      confirmation: true,
      title: t(`${key}.${self ? "titleSelf" : "title"}`, values),
      description: t(`${key}.${self ? "bodySelf" : "body"}`, values),
      body: null,
      actions: (
        // Focus lands here as the form's own buttons go: the button that held
        // it is gone with the swap, and this is the one thing left to do. Keyed
        // so it mounts fresh, where React applies `autoFocus`, rather than
        // being reconciled out of the dismiss button in the same slot.
        <Button key="done" type="button" autoFocus onClick={onDone}>
          {t("done.close")}
        </Button>
      ),
    });
  }

  async function confirm() {
    // The ref rather than the state: a second click in the same tick gets here
    // before React has rendered the disabled button.
    if (committingRef.current) return;
    committingRef.current = true;
    setCommitting(true);
    setNotice(null);

    const trimmed = comment.trim();
    let outcome: CancelEnrollmentResponse;
    try {
      outcome = await onCancel({
        ...(reason !== null && { reason }),
        ...(trimmed !== "" && { comment: trimmed }),
      });
    } catch {
      committingRef.current = false;
      setCommitting(false);
      setNotice("error");
      return;
    }

    switch (outcome.kind) {
      case "portal":
        // Stripe, as a full-page navigation; the flag stays set while the page
        // unloads under it.
        window.location.href = outcome.url;
        return;
      case "subscription_pending":
        committingRef.current = false;
        setCommitting(false);
        setNotice("tryAgainShortly");
        return;
      case "session_started":
        // A trial whose session began while the form was open: nothing
        // changed, and the notice says why the place stays.
        committingRef.current = false;
        setCommitting(false);
        setNotice("sessionStarted");
        return;
      case "ended":
      case "booking_cancelled":
        // The confirmation replaces the fields and buttons in this same
        // render, so clearing the flag re-enables nothing on screen; it lets
        // a dialog host close from its backdrop and Escape again.
        committingRef.current = false;
        setCommitting(false);
        setDone(outcome.kind);
        return;
      case "not_active":
      case "not_found":
        onNothingToCancel();
        return;
    }
  }

  const asksWhy = kind !== "trialBooking";
  const reasons = reasonsFor({ paid: kind !== "free", hasOnlinePart });

  return children({
    confirmation: false,
    title: t(`${kind}.${self ? "titleSelf" : "title"}`, values),
    description: t(`${kind}.${self ? "bodySelf" : "body"}`, values),
    body: (
      <>
        {asksWhy && (
          <div className="mt-6 space-y-6">
            {/* The hint is a description of the question, so it sits under the
                label rather than in the field's own hint slot below the
                options, where a reader meets it only after choosing. */}
            <Field
              label={t(self ? "reason.labelSelf" : "reason.label")}
              htmlFor={`${reasonName}-reason`}
            >
              <p
                id={`${reasonName}-hint`}
                className="-mt-1.5 text-xs text-muted-foreground"
              >
                {t("reason.hint")}
              </p>
              {/* A native select, so a phone opens its own picker rather than
                  the form growing by a row per reason. The empty first
                  option is the invitation, and leaving it there sends no
                  reason. */}
              <select
                id={`${reasonName}-reason`}
                aria-describedby={`${reasonName}-hint`}
                value={reason ?? ""}
                disabled={committing}
                // The empty first option is no reason.
                onChange={(event) =>
                  setReason(findOption(LEAVING_REASONS, event.target.value) ?? null)
                }
                className={cn(
                  // text-base for the same reason `Input` has it: under 16px,
                  // iOS Safari zooms the page when the control takes focus.
                  // pr-9 keeps a picked reason's text clear of the native
                  // arrow, and truncate ends a long one with an ellipsis
                  // rather than a cut.
                  "flex h-10 w-full truncate rounded-md border border-border bg-background py-2 pl-3 pr-9 text-base ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-act focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 [&>option]:text-foreground",
                  reason === null && "text-muted-foreground",
                )}
              >
                <option value="">{t("reason.placeholder")}</option>
                {reasons.map((value) => (
                  <option key={value} value={value}>
                    {t(REASON_LABEL[value][self ? "self" : "child"], values)}
                  </option>
                ))}
              </select>
            </Field>

            <Field label={t("reason.detailLabel")} htmlFor={`${reasonName}-comment`}>
              <Textarea
                id={`${reasonName}-comment`}
                rows={2}
                maxLength={LEAVING_COMMENT_MAX_LENGTH}
                placeholder={t("reason.detailPlaceholder")}
                value={comment}
                disabled={committing}
                onChange={(event) => setComment(event.target.value)}
              />
            </Field>
          </div>
        )}

        {/* Above the buttons, so they are settled the moment the form
            appears and a notice can never reorder them. It reserves
            nothing: the line arrives as the direct result of the press just
            made. */}
        {notice !== null && (
          <StatusLine
            status={notice === "error" ? "destructive" : "warning"}
            size="xs"
            role="alert"
            className="mt-4"
          >
            {t(notice, values)}
          </StatusLine>
        )}
      </>
    ),
    actions: (
      <>
        <Button
          type="button"
          variant="outline"
          disabled={committing}
          onClick={onDismiss}
        >
          {t(`${kind}.dismiss`)}
        </Button>
        <Button
          type="button"
          // Red where the press ends the place; plain where it only goes to
          // billing, which ends nothing by itself.
          variant={kind === "monthly" ? "default" : "destructive"}
          disabled={committing}
          onClick={() => void confirm()}
          className="gap-1.5"
        >
          {committing && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {t(`${kind}.confirm`)}
        </Button>
      </>
    ),
  });
}
