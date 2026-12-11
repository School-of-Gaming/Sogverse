"use client";

import type { Ref } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Loader2, Search } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { resolveLocale, type SupportedLocale } from "@/lib/constants/locales";
import { isSupportedCurrency } from "@/lib/constants/currency";
import { countryDisplayName } from "@/components/public/products/region-lock/region-gate";
import type { EffectiveProductStatus } from "@/lib/products/effective-status";
import { cn } from "@/lib/cn";
import { groupLabel, type GroupNaming } from "@/lib/group-label";
import { formatCurrencyFromCents } from "@/lib/money";
import { formatDate, formatDateOnly } from "@/lib/date-format";
import type {
  SwitchClubCommitError,
  SwitchClubMode,
} from "@/services/enrollments/switch-club.queries";
import type {
  SwitchClubCheckResponse,
  SwitchClubRefusal,
} from "@/services/enrollments/switch-club.contracts";
import { ProductStatusChip } from "../product-status-chip";
import type { MoveAudienceBlock, SwitchTargetFact } from "./panel-rules";

// Refusal → message key. A total map rather than a chain, exactly as the
// blocked-move dialog's: a ninth refusal added to the contract then fails to
// compile until its copy exists, instead of falling through to whichever branch
// happened to be last. `as const satisfies` keeps the literal types, which is
// what lets next-intl check each key against the message tree.
const REFUSAL_KEY = {
  latest_invoice_not_paid: "latestInvoiceNotPaid",
  subscription_not_single_item: "subscriptionNotSingleItem",
  no_target_price_in_currency: "noTargetPriceInCurrency",
  seat_not_active: "seatNotActive",
  no_live_subscription: "noLiveSubscription",
  target_not_paid_subscription_club: "targetNotPaidSubscriptionClub",
  same_product: "sameProduct",
  already_on_target: "alreadyOnTarget",
  target_is_subscription_club: "targetIsSubscriptionClub",
  target_not_open_to_parents: "targetNotOpenToParents",
  target_not_open_to_gamers: "targetNotOpenToGamers",
} as const satisfies Record<SwitchClubRefusal, string>;

/**
 * Why a picker row cannot be chosen: the gamer already holds a place on it, or
 * — in the no-subscription move — the club needs a subscription, or its
 * audience excludes the seat holder. Each value is its own `picker` message
 * key.
 */
export type SwitchClubRowBlock =
  | "alreadyHolds"
  | "needsSubscription"
  | MoveAudienceBlock;

/**
 * A product as the sheet states it: its name, where it stands, and the two
 * lines that tell two products of the same name apart. The same statement
 * serves a picker row and stage two's summary, because the club an admin
 * picked has to be recognisable as the club they were reading a moment
 * earlier.
 */
export interface SwitchClubProductSummary {
  id: string;
  name: string;
  status: EffectiveProductStatus;
  /** Where it happens — every product has one, "Online" included. */
  location: string;
  /** What it is where types mix, when it runs and when it starts. */
  facts: string;
}

/** One row of stage one's list. */
export interface SwitchClubPickerRow extends SwitchClubProductSummary {
  /** Why the row cannot be pressed, or null where it can. */
  unavailable: SwitchClubRowBlock | null;
}

/** One of the target's groups the seat can be placed in. */
export interface SwitchClubGroupChoice {
  id: string;
  /** The group's name and fallback ordinal, labelled here by `groupLabel()`. */
  naming: GroupNaming;
  /** The group's gedus' first names, joined — empty where it has none. */
  gedus: string;
  memberCount: number;
}

/**
 * One line of facts, with whatever the row could not answer left out rather
 * than drawn as an empty gap between two separators.
 */
export function joinFacts(parts: readonly string[]): string {
  return parts.filter((part) => part !== "").join(" · ");
}

/** The title and description both stages carry, with the sheet's close. */
function StageHeader({
  mode,
  gamerName,
  onClose,
}: {
  mode: SwitchClubMode;
  gamerName: string;
  onClose: () => void;
}) {
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  const tn = useTranslations(
    "admin.products.groupsPanel.switchClub.noSubscription",
  );
  const noSubscription = mode === "no_subscription";
  return (
    <SheetHeader onClose={onClose}>
      <SheetTitle>{noSubscription ? tn("title") : t("title")}</SheetTitle>
      <SheetDescription>
        {noSubscription
          ? tn("description", { name: gamerName })
          : t("description", { name: gamerName })}
      </SheetDescription>
    </SheetHeader>
  );
}

/**
 * Cancel and the confirm, the same two buttons in both stages.
 *
 * The confirm is present from the moment the sheet opens, in both stages, so
 * nothing lands in the footer after the fact — a confirm appearing on stage
 * two would land on TOP of the mobile stack and push Cancel down. It is simply
 * dead in stage one, where no club is chosen yet.
 */
function StageFooter({
  mode,
  committing,
  confirmDisabled,
  onCancel,
  onConfirm,
}: {
  mode: SwitchClubMode;
  committing: boolean;
  confirmDisabled: boolean;
  onCancel: () => void;
  /** Absent in stage one, whose confirm is always dead. */
  onConfirm?: () => void;
}) {
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  const tn = useTranslations(
    "admin.products.groupsPanel.switchClub.noSubscription",
  );
  const c = useTranslations("common");
  return (
    <div className="flex flex-col-reverse gap-2 border-t border-border px-6 py-4 sm:flex-row sm:justify-end">
      <Button variant="outline" onClick={onCancel} disabled={committing}>
        {c("cancel")}
      </Button>
      <Button onClick={onConfirm} disabled={confirmDisabled}>
        {committing && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
        {mode === "no_subscription" ? tn("confirm") : t("confirm")}
      </Button>
    </div>
  );
}

interface SwitchClubPickerStageProps {
  mode: SwitchClubMode;
  /** The seat holder's first name, woven into the description. */
  gamerName: string;
  search: string;
  onSearchChange: (search: string) => void;
  /** The search box, which takes focus when Back returns to this stage. */
  searchRef?: Ref<HTMLInputElement>;
  /** The list, already filtered by the search and ordered. */
  rows: readonly SwitchClubPickerRow[];
  /** The catalogue is still being read: the list draws its skeleton. */
  loading: boolean;
  /**
   * Whether anything at all can be listed, before the search narrows it —
   * which of the two empty lines an empty list says.
   */
  hasCandidates: boolean;
  onSelect: (productId: string) => void;
  onClose: () => void;
}

/**
 * Stage one: find the club. Finding it is a search problem — names repeat
 * across languages and terms, fifty clubs run at once, and a scrolling list of
 * names cannot be read — so the stage is a search box over rows carrying when
 * the club runs and when it starts, which is what tells two same-named clubs
 * apart.
 */
export function SwitchClubPickerStage({
  mode,
  gamerName,
  search,
  onSearchChange,
  searchRef,
  rows,
  loading,
  hasCandidates,
  onSelect,
  onClose,
}: SwitchClubPickerStageProps) {
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  const tn = useTranslations(
    "admin.products.groupsPanel.switchClub.noSubscription",
  );
  const noSubscription = mode === "no_subscription";
  const searchPlaceholder = noSubscription
    ? tn("searchPlaceholder")
    : t("searchPlaceholder");

  return (
    <SheetContent>
      <StageHeader mode={mode} gamerName={gamerName} onClose={onClose} />

      <div className="border-b border-border px-6 py-4">
        <div className="relative">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            type="search"
            value={search}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="pl-9"
          />
        </div>
      </div>

      <SheetBody>
        <ClubList
          rows={rows}
          loading={loading}
          empty={
            noSubscription
              ? hasCandidates
                ? tn("picker.noMatch")
                : tn("picker.empty")
              : hasCandidates
                ? t("picker.noMatch")
                : t("picker.empty")
          }
          onSelect={onSelect}
        />
      </SheetBody>

      {/* Nothing in flight here: a press only ever happens on stage two, and
          Back is dead while one runs. */}
      <StageFooter
        mode={mode}
        committing={false}
        confirmDisabled
        onCancel={onClose}
      />
    </SheetContent>
  );
}

interface SwitchClubConfirmStageProps {
  mode: SwitchClubMode;
  gamerName: string;
  /**
   * The chosen club as the picker stated it. Null only where the catalogue
   * stopped listing it after it was picked; the rest of the stage still
   * stands.
   */
  target: SwitchClubProductSummary | null;
  /** The target's groups, empty until its seating has been read. */
  groups: readonly SwitchClubGroupChoice[];
  /** The chosen group, or null to leave the seat unassigned on the target. */
  groupId: string | null;
  onGroupChange: (groupId: string | null) => void;
  /** The check's answer, undefined until it lands. */
  check: SwitchClubCheckResponse | undefined;
  /** The check itself failed — the route, not a refusal. */
  checkFailed: boolean;
  /** The chosen club's own facts, already derived for this seat. */
  facts: SwitchTargetFact[];
  /** The viewer's zone, for the instants the stage names. */
  timeZone: string;
  /** The last press's failure, cleared by the next press. */
  failure: SwitchClubCommitError | null;
  /** The failure invites another press: the money moved and the route had an outage. */
  retryable: boolean;
  /** The no-subscription move's permanent no with no refusal to name. */
  conflicted: boolean;
  /** A press is in flight, or landed and the sheet is closing. */
  committing: boolean;
  confirmDisabled: boolean;
  /** Back, which takes focus when this stage arrives. */
  backRef?: Ref<HTMLButtonElement>;
  onBack: () => void;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * Stage two: about one club. Its summary, where in it the gamer sits, what
 * changes for the family's money — or, in the no-subscription move, what the
 * family experiences — and the club's own facts stated as information under
 * it.
 */
export function SwitchClubConfirmStage({
  mode,
  gamerName,
  target,
  groups,
  groupId,
  onGroupChange,
  check,
  checkFailed,
  facts,
  timeZone,
  failure,
  retryable,
  conflicted,
  committing,
  confirmDisabled,
  backRef,
  onBack,
  onClose,
  onConfirm,
}: SwitchClubConfirmStageProps) {
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  const tn = useTranslations(
    "admin.products.groupsPanel.switchClub.noSubscription",
  );
  const c = useTranslations("common");
  const uiLocale = resolveLocale(useLocale());
  const noSubscription = mode === "no_subscription";
  const refusals = check?.refusals ?? [];
  // The paid switch's answer, which is the only one with money in it.
  const subscriptionCheck = check?.kind === "subscription" ? check : undefined;
  const commitRefusals = failure?.refusals ?? [];

  return (
    <SheetContent>
      <StageHeader mode={mode} gamerName={gamerName} onClose={onClose} />

      <div className="border-b border-border px-6 py-4">
        <button
          ref={backRef}
          type="button"
          onClick={onBack}
          disabled={committing}
          className="flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {t("back")}
        </button>
      </div>

      <SheetBody>
        <div className="space-y-4">
          {target && (
            <div className="rounded-lg border border-border p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium">{target.name}</p>
                <ProductStatusChip status={target.status} />
              </div>
              <p
                className="mt-1 truncate text-xs text-muted-foreground"
                title={target.location}
              >
                {target.location}
              </p>
              <p className="text-xs text-muted-foreground">{target.facts}</p>
            </div>
          )}

          <div>
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {t("group.label")}
            </p>
            {/* A fixed box the group list scrolls inside: how many groups
                the target happens to run is not something the money block
                below should move for. */}
            <div className="h-40 overflow-y-auto rounded-lg border border-border p-1">
              <ul className="space-y-1">
                <li>
                  <GroupOption
                    label={t("group.unassigned")}
                    detail={null}
                    selected={groupId === null}
                    disabled={committing}
                    onSelect={() => onGroupChange(null)}
                  />
                </li>
                {groups.map((group) => (
                  <li key={group.id}>
                    <GroupOption
                      label={groupLabel(group.naming, (letter) =>
                        c("groupFallbackName", { letter }),
                      )}
                      detail={joinFacts([
                        group.gedus,
                        t("group.members", { count: group.memberCount }),
                      ])}
                      selected={groupId === group.id}
                      disabled={committing}
                      onSelect={() => onGroupChange(group.id)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* The check's answer: the money, or in the no-subscription move
              what the family experiences. A round trip to the route fills
              either, so the skeleton is immediate and the box already
              stands at its final height — waiting for the answer and
              reading it happen without a pixel below moving. */}
          {noSubscription ? (
            // Taller than the money's box: it holds the four family lines
            // whole in every locale at the sheet's desktop width (French,
            // the longest, wraps two of them), so the answer is read
            // without scrolling inside it.
            <div className="h-48 overflow-y-auto rounded-lg border border-border p-3">
              <NoSubscriptionLines
                answered={check?.kind === "no_subscription"}
                refusals={refusals}
                isError={checkFailed}
                gamerName={gamerName}
              />
            </div>
          ) : (
            <div className="h-36 overflow-y-auto rounded-lg border border-border p-3">
              {checkFailed ? (
                <p className="text-sm text-muted-foreground">
                  {t("prices.error")}
                </p>
              ) : refusals.length > 0 ? (
                // Ahead of the skeleton: an answer of the other kind (the
                // seat lost its subscription under the sheet) carries its
                // refusal and no money, and must not read as still loading.
                <RefusalList refusals={refusals} gamerName={gamerName} />
              ) : subscriptionCheck === undefined ? (
                <div className="space-y-2">
                  <div className="h-4 w-24 animate-pulse rounded bg-lifted" />
                  <div className="h-7 w-56 animate-pulse rounded bg-lifted" />
                  <div className="h-4 w-full animate-pulse rounded bg-lifted" />
                  <div className="h-4 w-3/4 animate-pulse rounded bg-lifted" />
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-end gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground">
                        {t("prices.current")}
                      </p>
                      <p className="text-lg font-semibold tabular-nums">
                        {formatAmount(
                          subscriptionCheck.currentAmountCents,
                          subscriptionCheck.currency,
                          uiLocale,
                        ) ?? t("prices.unavailable")}
                      </p>
                    </div>
                    <ArrowRight
                      className="mb-1.5 h-4 w-4 shrink-0 text-muted-foreground"
                      aria-hidden
                    />
                    <div>
                      <p className="text-xs text-muted-foreground">
                        {t("prices.target")}
                      </p>
                      <p className="text-lg font-semibold tabular-nums">
                        {formatAmount(
                          subscriptionCheck.targetAmountCents,
                          subscriptionCheck.currency,
                          uiLocale,
                        ) ?? t("prices.unavailable")}
                      </p>
                    </div>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {subscriptionCheck.settlement === "nothing_paid" &&
                    subscriptionCheck.nextChargeAt !== null
                      ? t("prices.nothingPaid", {
                          date: formatDate(
                            subscriptionCheck.nextChargeAt,
                            uiLocale,
                            { dateStyle: "medium", timeZone },
                          ),
                        })
                      : t("prices.proration")}
                  </p>
                </div>
              )}
            </div>
          )}

          <TargetFactLines
            facts={facts}
            locale={uiLocale}
            timeZone={timeZone}
            name={gamerName}
            noSubscription={noSubscription}
            subscriptionEndsAt={subscriptionCheck?.subscriptionEndsAt ?? null}
          />

          {failure && (
            <Alert variant={retryable ? "warning" : "destructive"}>
              <AlertDescription>
                {/* Refusals win the wording: a named reason is what the
                    admin can act on, and the "press again" line would be a
                    lie beside one. Where the money moved anyway, the stuck
                    line is added UNDER the reason rather than replacing it
                    — the reason is what happened, and the money is what has
                    to be sorted out in Stripe on top of it. */}
                {commitRefusals.length > 0 ? (
                  <>
                    {commitRefusals
                      .map((refusal) =>
                        t(`refusals.${REFUSAL_KEY[refusal]}`, {
                          name: gamerName,
                        }),
                      )
                      .join(" ")}
                    {failure.stripeUpdated && (
                      <span className="mt-2 block">
                        {t("commit.stripeUpdatedStuck")}
                      </span>
                    )}
                  </>
                ) : failure.stripeUpdated ? (
                  // Money moved and no refusal to name: the outage invites
                  // the press, and the permanent 4xx says so instead of
                  // asking for one that cannot land.
                  retryable ? (
                    t("commit.stripeUpdated")
                  ) : (
                    t("commit.stripeUpdatedStuck")
                  )
                ) : conflicted ? (
                  tn("commitConflict")
                ) : noSubscription ? (
                  tn("commitFailed")
                ) : (
                  t("commit.failed")
                )}
              </AlertDescription>
            </Alert>
          )}
        </div>
      </SheetBody>

      {/* The check is what enables the confirm, and the one exception is the
          retry: a commit that updated Stripe and then failed to move the row
          for no stated reason leaves it live so the admin can press again
          with the same request id. A failure that DOES name a refusal — or
          that names a permanent reason of its own — is final, so it kills the
          confirm however far the money got. */}
      <StageFooter
        mode={mode}
        committing={committing}
        confirmDisabled={confirmDisabled}
        onCancel={onClose}
        onConfirm={onConfirm}
      />
    </SheetContent>
  );
}

/**
 * Stage one's list: the club's name, where it stands, and the two lines that
 * tell two clubs of the same name apart — where it happens, then when it runs
 * and when it starts. Nothing is flagged here; what is worth knowing about a
 * club is stated on the second stage, about the one club that was chosen.
 *
 * The exceptions are dead ends, not flags: a club the gamer already holds a
 * place on (the unique index covers it, the commit refuses it), and — in the
 * no-subscription move — a club billed monthly, where a seat exists only behind
 * a subscription that checkout alone creates, and a product not open to the
 * seat holder's audience (a parent's own seat, a children's product, or the
 * reverse). A row that leads only to a refusal is drawn disabled and says why.
 * It keeps its ordered position — the club is still where the admin expects to
 * find it, it simply cannot be pressed.
 */
function ClubList({
  rows,
  loading,
  empty,
  onSelect,
}: {
  rows: readonly SwitchClubPickerRow[];
  loading: boolean;
  empty: string;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations("admin.products.groupsPanel.switchClub.picker");
  if (loading) {
    return (
      // A real row's height: its padding and border, the name line, and the
      // location and facts lines under it.
      <div className="space-y-2">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-21.5 animate-pulse rounded-lg border border-border bg-lifted"
          />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
    );
  }

  return (
    <ul className="space-y-2">
      {rows.map((row) => {
        const disabledReason =
          row.unavailable === null ? null : t(row.unavailable);
        const disabled = disabledReason !== null;
        return (
          <li key={row.id}>
            <button
              type="button"
              disabled={disabled}
              aria-disabled={disabled}
              onClick={() => onSelect(row.id)}
              className={cn(
                "w-full rounded-lg border border-border p-3 text-left transition-colors",
                disabled ? "cursor-default opacity-60" : "hover:bg-hover",
              )}
            >
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 truncate font-medium">{row.name}</span>
                {/* One pill in this slot, never two: a disabled row's reason
                    REPLACES the status chip rather than joining it, because
                    where a club is a dead end for this gamer its lifecycle
                    state is not what the row is about, and a row that grew a
                    second pill would be the one row wider than all the others.
                    The two wear the same pill geometry — same border, same text
                    size, same vertical padding — so the swap when the
                    places read lands changes the word, not the row's
                    height. */}
                <span className="shrink-0">
                  {disabledReason !== null ? (
                    <Badge variant="outline">{disabledReason}</Badge>
                  ) : (
                    <ProductStatusChip status={row.status} />
                  )}
                </span>
              </span>
              {/* One line whatever the site is called, so a long name never
                  grows one row past the rest; the whole of it is the title. */}
              <span
                className="mt-1 block truncate text-xs text-muted-foreground"
                title={row.location}
              >
                {row.location}
              </span>
              <span className="block text-xs text-muted-foreground">
                {row.facts}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The no-subscription move's second stage, in place of the money: what the
 * family experiences, said plainly, because the move charges and refunds
 * nothing whatever either product costs. Each line is one an admin could
 * repeat to the parent unchanged, except the price-difference line — the
 * sanctioned exception, an instruction that sends the admin to Stripe.
 *
 * The lines wait for the check: a refusal from it replaces them — a different
 * panel, not a line joining them — because a move that cannot happen has
 * nothing for the family to experience, so drawing them before the answer
 * would show a promise the answer may withdraw.
 */
function NoSubscriptionLines({
  answered,
  refusals,
  isError,
  gamerName,
}: {
  answered: boolean;
  refusals: readonly SwitchClubRefusal[];
  isError: boolean;
  gamerName: string;
}) {
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  const tn = useTranslations(
    "admin.products.groupsPanel.switchClub.noSubscription.family",
  );

  if (isError) {
    return <p className="text-sm text-muted-foreground">{t("prices.error")}</p>;
  }
  // Ahead of the skeleton, as in the money's box: an answer of the other kind
  // carries its refusal and must not read as still loading.
  if (refusals.length > 0) {
    return <RefusalList refusals={refusals} gamerName={gamerName} />;
  }
  if (!answered) {
    return (
      <div className="space-y-2">
        <div className="h-3 w-28 animate-pulse rounded bg-lifted" />
        <div className="h-4 w-full animate-pulse rounded bg-lifted" />
        <div className="h-4 w-full animate-pulse rounded bg-lifted" />
        <div className="h-4 w-5/6 animate-pulse rounded bg-lifted" />
        <div className="h-4 w-3/4 animate-pulse rounded bg-lifted" />
      </div>
    );
  }

  return (
    <div>
      <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {tn("label")}
      </p>
      <ul className="space-y-1.5 text-sm text-foreground">
        <li>{tn("money")}</li>
        <li>{tn("priceDifference")}</li>
        <li>{tn("email")}</li>
        <li>{tn("consents")}</li>
      </ul>
    </div>
  );
}

/** The check's hard refusals, one line each with the mark in the danger tone. */
function RefusalList({
  refusals,
  gamerName,
}: {
  refusals: readonly SwitchClubRefusal[];
  /** The seat holder's first name, which one refusal names. */
  gamerName: string;
}) {
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  return (
    <ul className="space-y-2">
      {refusals.map((refusal) => (
        <li
          key={refusal}
          className="flex items-start gap-2 text-sm text-foreground"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
            aria-hidden
          />
          {t(`refusals.${REFUSAL_KEY[refusal]}`, { name: gamerName })}
        </li>
      ))}
    </ul>
  );
}

/**
 * The chosen club's own facts, under the money — plain muted lines, not an
 * alert and not warning-toned. None of them stops anything: the admin knows the
 * family, and the switch enforces none of these.
 *
 * **The block is at its final height from the first render of the stage.** The
 * seat line is the one fact waiting on a round trip, and it is present with
 * nothing in it until the snapshot lands, so the count arriving moves no pixel.
 * Its space is not reserved speculatively: an uncapped club has no seat line at
 * all and no hole where one would go.
 */
function TargetFactLines({
  facts,
  locale,
  timeZone,
  name,
  noSubscription,
  subscriptionEndsAt,
}: {
  facts: SwitchTargetFact[];
  locale: SupportedLocale;
  timeZone: string;
  name: string;
  /** The no-subscription move, whose not-started line says nothing about paying. */
  noSubscription: boolean;
  /**
   * When the family has already cancelled, the instant the subscription runs
   * out. Never a refusal — an admin may well be switching the club of a family
   * who cancelled and changed their mind — so the confirm stays live and this
   * is one more line of the block.
   */
  subscriptionEndsAt: string | null;
}) {
  const t = useTranslations("admin.products.groupsPanel.switchClub.facts");
  const tn = useTranslations(
    "admin.products.groupsPanel.switchClub.noSubscription",
  );

  if (facts.length === 0 && subscriptionEndsAt === null) return null;

  return (
    <div className="space-y-1">
      {facts.map((fact) => (
        <p key={fact.kind} className="min-h-5 text-sm text-muted-foreground">
          {fact.kind === "notStarted" && noSubscription
            ? tn("notStarted", { date: formatDateOnly(fact.startDate, locale) })
            : factLine(fact, t, locale, name)}
        </p>
      ))}
      {/* The one line waiting on the check's round trip, and therefore the LAST
          one: it joins the end of the run, where the container's slack already
          sits, so nothing already painted moves when it arrives. Order is
          load-bearing here — a tidy-up that sorted these lines by topic would
          reintroduce the shift silently. */}
      {subscriptionEndsAt !== null && (
        <p className="text-sm text-muted-foreground">
          {t("subscriptionEnding", {
            date: formatDate(subscriptionEndsAt, locale, {
              dateStyle: "medium",
              timeZone,
            }),
          })}
        </p>
      )}
    </div>
  );
}

/**
 * One fact as its sentence. The age range is one message with a `select` on
 * which ends are authored, so each locale words an open-ended range as its own
 * grammar wants rather than gluing two translated fragments together.
 */
function factLine(
  fact: SwitchTargetFact,
  t: ReturnType<typeof useTranslations<"admin.products.groupsPanel.switchClub.facts">>,
  locale: SupportedLocale,
  name: string,
): string {
  switch (fact.kind) {
    case "ageRange": {
      const values = {
        ends:
          fact.minAge !== null && fact.maxAge !== null
            ? "both"
            : fact.minAge !== null
              ? "from"
              : "to",
        min: fact.minAge ?? 0,
        max: fact.maxAge ?? 0,
      };
      return fact.gamerAge === null
        ? t("ageRange", values)
        : t("ageRangeWithGamer", { ...values, name, age: fact.gamerAge });
    }
    case "seats":
      return fact.taken === null
        ? ""
        : t("seats", { taken: fact.taken, capacity: fact.capacity });
    case "regionLocked":
      return t("regionLocked", {
        country: countryDisplayName(fact.country, locale),
      });
    case "notStarted":
      return t("notStarted", { date: formatDateOnly(fact.startDate, locale) });
  }
}

/** One row of the group radio list, including the unassigned default. */
function GroupOption({
  label,
  detail,
  selected,
  disabled,
  onSelect,
}: {
  /**
   * The option's name, or null for the target's only group when it is
   * unnamed: that row has no name to show, so its facts take the name's line.
   */
  label: string | null;
  detail: string | null;
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
}) {
  const primary = label ?? detail;
  const secondary = label === null ? null : detail;
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-md border border-border p-2 transition-colors",
        selected && "border-act",
        disabled && "opacity-50",
      )}
    >
      <input
        type="radio"
        name="switchClubGroup"
        className="mt-1 accent-act"
        checked={selected}
        disabled={disabled}
        onChange={onSelect}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{primary}</span>
        {secondary && (
          <span className="block truncate text-xs text-muted-foreground">
            {secondary}
          </span>
        )}
      </span>
    </label>
  );
}

/**
 * One amount, in the subscription's own currency — null where there is nothing
 * to draw: a tiered price carries no flat amount, and a target with no authored
 * price in that currency has none either (which is also a hard refusal, so the
 * admin reads the reason rather than a blank).
 *
 * The currency is guarded rather than cast: it arrives as a bare string from
 * the wire, and the shared formatter's argument is the supported set on
 * purpose.
 */
function formatAmount(
  cents: number | null,
  currency: string,
  locale: string,
): string | null {
  if (cents === null || !isSupportedCurrency(currency)) return null;
  return formatCurrencyFromCents(cents, currency, locale);
}
