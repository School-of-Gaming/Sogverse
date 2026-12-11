"use client";

import {
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import { Sheet } from "@/components/ui/sheet";
import { resolveLocale } from "@/lib/constants/locales";
import { resolveRequiredTranslation } from "@/lib/i18n/resolve-translation";
import { effectiveStatus } from "@/lib/products/effective-status";
import {
  formatProductLocation,
  renderProductLocationLine,
} from "@/lib/products/format-product-location";
import {
  formatProductSchedule,
  joinScheduleGroups,
} from "@/lib/products/format-product-schedule";
import { formatDateOnly } from "@/lib/date-format";
import { useNow, useTimezone } from "@/providers";
import { useProductGroups } from "@/services/groups/groups.queries";
import { useProductsByType } from "@/services/products/products.queries";
import type { ProductWithDetails } from "@/services/products/products.service";
import {
  SwitchClubCommitError,
  useSwitchClub,
  useSwitchClubCheck,
  type SwitchClubMode,
} from "@/services/enrollments/switch-club.queries";
import { usePlacesForGamers } from "@/services/enrollments/enrollments.queries";
import { filterProductsBySearch } from "../product-name-search";
import { PRODUCT_TYPE_PRESENTATION } from "@/components/admin/dashboard/product-type-presentation";
import {
  heldProductIds,
  isSwitchTarget,
  moveAudienceBlock,
  noSubscriptionMoveTarget,
  orderSwitchTargets,
  switchTargetFacts,
} from "./panel-rules";
import {
  joinFacts,
  SwitchClubConfirmStage,
  SwitchClubPickerStage,
  type SwitchClubGroupChoice,
  type SwitchClubPickerRow,
  type SwitchClubProductSummary,
  type SwitchClubRowBlock,
} from "./switch-club-sheet-view";

/**
 * The seat a switch sheet is about, as the panel captured it off its snapshot
 * when the admin asked — a value, not an id to look up again, because the sheet
 * goes on asking about this seat after the snapshot has stopped holding it.
 */
export interface SwitchClubSeat {
  /** The seat being moved — the other half of the route's path. */
  seatId: string;
  /**
   * Who holds the seat — the participant, not the seat. Read for one
   * thing: the clubs this gamer already holds a place on, which the picker draws
   * disabled rather than letting an admin walk into the refusal.
   */
  participantId: string;
  /** The seat holder's first name, woven into the sheet's description. */
  name: string;
  /**
   * The seat holder's age today, or null on an adult seat, which carries no
   * birth month. Stated beside the target's own age range on stage two.
   */
  age: number | null;
  /**
   * The seat is an adult's own (a parent holding it themselves) rather than a
   * child's. The no-subscription move draws a product closed to the holder's
   * audience disabled, because its RPC refuses one.
   */
  isAdult: boolean;
  /**
   * Which of the sheet's two actions this is: `subscription`, the paid club
   * switch, or `no_subscription`, the move of a seat no live subscription
   * stands behind onto any product that is not billed monthly. The second
   * moves no money, and its catalogue spans every product type.
   */
  mode: SwitchClubMode;
}

/**
 * One request for the sheet — one open — as the panel made it when the admin
 * asked: the seat it is about, and the id that names this open.
 */
export interface SwitchClubRequest {
  seat: SwitchClubSeat;
  /**
   * Minted by the panel on every request, never reused. It is the body's key,
   * so a sheet reopened while its last exit is still running — the one reopen
   * that finds a request still held — starts as fresh as any other. And it is
   * the request id every commit press in this open carries, which is what
   * makes a retry after a timeout or a failed database step replay one payment
   * request rather than charge twice; going back to the list and forward again
   * is still the same open and keeps it, and the route's no-op item update is
   * the second line of defence across opens.
   */
  requestId: string;
}

interface SwitchClubSheetProps {
  /** Open state, driven by the panel — the sheet stays mounted either way. */
  open: boolean;
  /**
   * Asked for a close: the header's X, Cancel, Escape or the scrim when no
   * commit is in flight, and a commit that landed.
   */
  onClose: () => void;
  /**
   * Called once a close's slide has finished, which is where the panel lets
   * go of the seat. Must be stable — the sheet restarts its wait for a new one.
   */
  onExitComplete: () => void;
  /** The product the seat is on today — half of the route's path. */
  productId: string;
  /**
   * The request the sheet is open for: the seat the admin asked about and the
   * id of this open, held from the request until the close has slid out, so
   * the exit still names the seat. Null while the sheet is closed and still.
   */
  request: SwitchClubRequest | null;
  /**
   * Told whenever the commit starts or settles, so the panel can mark the chip
   * busy for as long as money is moving. Not derived from the mutation's own
   * pending flag: that clears before the sheet closes, and a chip that un-greys
   * a frame early is a chip an admin can start dragging mid-switch.
   */
  onCommittingChange: (committing: boolean) => void;
}

/**
 * What the body hands the shell: its close, which refuses while a commit is in
 * flight. The shell's own dismissals — Escape and the scrim — go through it,
 * so the body's latch is the one thing that decides whether the sheet may
 * close.
 */
interface SwitchClubSheetBodyHandle {
  dismiss: () => void;
}

/**
 * Move a subscribed seat to another consumer club, swapping the family's
 * monthly price onto that club in the same action — and placing the seat in one
 * of the target's groups on the way.
 *
 * **Two stages in one sheet**: find the club, then confirm it — the two stage
 * components in `switch-club-sheet-view.tsx`, fed from here.
 *
 * **The same sheet is the no-subscription move** (`mode="no_subscription"`):
 * an active seat no live subscription stands behind — free, municipality, or a
 * paid camp or event paid for once — moved onto any product that is not billed
 * monthly. Its picker lists every type, naming the type where they mix, and
 * shows the monthly clubs disabled with the reason; its second stage states
 * what the family experiences where the paid switch shows the money.
 *
 * **The shell is always mounted, opened by its `open` prop**, like the gedu and
 * participant pickers beside it, so it slides in and out rather than appearing
 * and vanishing. **The body inside it exists only while there is a request**:
 * from the admin's ask until the close has slid out, when the panel lets go of
 * it.
 * Every open therefore starts from a body mounted for it, with nothing carried
 * over from the last one.
 */
export function SwitchClubSheet({
  open,
  onClose,
  onExitComplete,
  productId,
  request,
  onCommittingChange,
}: SwitchClubSheetProps) {
  const body = useRef<SwitchClubSheetBodyHandle>(null);

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) body.current?.dismiss();
      }}
      onExitComplete={onExitComplete}
    >
      {request !== null && (
        <SwitchClubSheetBody
          key={request.requestId}
          ref={body}
          productId={productId}
          seat={request.seat}
          requestId={request.requestId}
          onClose={onClose}
          onCommittingChange={onCommittingChange}
        />
      )}
    </Sheet>
  );
}

/**
 * The sheet's contents for one open of one seat: every read and write, the
 * stage the admin is on, and the commit. Rendered only with a seat, so no read
 * or write in it is ever about anything but a real one.
 */
function SwitchClubSheetBody({
  ref,
  productId,
  seat,
  requestId,
  onClose,
  onCommittingChange,
}: {
  ref: Ref<SwitchClubSheetBodyHandle>;
  productId: string;
  seat: SwitchClubSeat;
  /** This open's id, which every press in it carries — see `SwitchClubRequest`. */
  requestId: string;
  onClose: () => void;
  onCommittingChange: (committing: boolean) => void;
}) {
  const {
    seatId,
    participantId,
    name: gamerName,
    isAdult: holderIsAdult,
    mode,
  } = seat;
  const t = useTranslations("admin.products.groupsPanel.switchClub");
  const tt = useTranslations("admin.products.types");
  // The words a family reads for a product with no place behind it, which the
  // admin's details page states verbatim too.
  const tFamily = useTranslations("productDetail.info");
  const noSubscription = mode === "no_subscription";
  const uiLocale = resolveLocale(useLocale());
  const timeZone = useTimezone();
  const now = useNow();

  const [search, setSearch] = useState("");
  const [targetId, setTargetId] = useState<string | null>(null);
  const [groupId, setGroupId] = useState<string | null>(null);
  const [committing, setCommitting] = useState(false);
  const [failure, setFailure] = useState<SwitchClubCommitError | null>(null);

  // Fired once a body exists — on an open, never for a page nobody opened a
  // switch on, since reading every consumer club on the platform for it is a
  // cost with no reader — so `isLoading` is true on the frame the catalogue is
  // first asked for, which is exactly when stage one wants its skeleton. A
  // later open finds the catalogue in the cache and draws its rows at once,
  // and Back and forward between the stages keep it in hand throughout.
  //
  // The paid switch moves between consumer clubs only, so it reads that one
  // type. The no-subscription move may land on a product of any type and any
  // price, so it reads the other three as well, unfiltered by billing — each
  // its own cached read, the same one every other per-type list of the
  // admin's shares, and each fired only once a move is actually opened.
  const consumerClubs = useProductsByType("consumer_club");
  const municipalityClubs = useProductsByType("municipality_club", {
    enabled: noSubscription,
  });
  const camps = useProductsByType("camp", { enabled: noSubscription });
  const events = useProductsByType("event", { enabled: noSubscription });
  const products = useMemo(() => {
    if (!noSubscription) return consumerClubs.data;
    if (
      consumerClubs.data === undefined ||
      municipalityClubs.data === undefined ||
      camps.data === undefined ||
      events.data === undefined
    ) {
      return undefined;
    }
    return [
      ...consumerClubs.data,
      ...municipalityClubs.data,
      ...camps.data,
      ...events.data,
    ];
  }, [
    noSubscription,
    consumerClubs.data,
    municipalityClubs.data,
    camps.data,
    events.data,
  ]);
  const productsLoading =
    consumerClubs.isLoading ||
    (noSubscription &&
      (municipalityClubs.isLoading || camps.isLoading || events.isLoading));
  // Every place this gamer already holds, in every status. A small, indexed
  // read of one child's rows, so the list waits for nothing: while it is in
  // flight every row stays pressable and the route's own refusal is what
  // stands behind them.
  const heldPlaces = usePlacesForGamers(
    useMemo(() => [participantId], [participantId]),
  );
  const held = useMemo(
    () => heldProductIds(heldPlaces.data ?? []),
    [heldPlaces.data],
  );

  const commit = useSwitchClub(productId, seatId);

  const source = products?.find((p) => p.id === productId) ?? null;
  const target = products?.find((p) => p.id === targetId) ?? null;

  // The rows the picker lists, and among them the ones the no-subscription
  // move shows disabled rather than hides: a monthly club, where the seat would
  // need a subscription only checkout creates, and a product whose audience
  // the seat holder is not in. The subscription reason wins where both hold —
  // no audience makes a monthly club reachable by this move.
  const { candidates, blocked } = useMemo(() => {
    const listed: ProductWithDetails[] = [];
    const reasons = new Map<string, SwitchClubRowBlock>();
    for (const p of products ?? []) {
      if (!noSubscription) {
        if (isSwitchTarget(p, productId, now)) listed.push(p);
        continue;
      }
      const standing = noSubscriptionMoveTarget(p, productId, now);
      if (standing === "hidden") continue;
      listed.push(p);
      const reason =
        standing === "needsSubscription"
          ? standing
          : moveAudienceBlock(p, holderIsAdult);
      if (reason !== null) reasons.set(p.id, reason);
    }
    return { candidates: listed, blocked: reasons };
  }, [products, productId, now, noSubscription, holderIsAdult]);

  // Where the list mixes types — a free club beside a paid camp — each row
  // says which it is, because a camp and a club of the same name are told
  // apart by that first. A list of one type says nothing about it.
  const mixedTypes = useMemo(
    () => new Set(candidates.map((p) => p.product_type)).size > 1,
    [candidates],
  );

  // A product as both stages state it — in the row, and again on stage two's
  // summary, because the club an admin picked has to be recognisable as the
  // club they were reading a moment earlier.
  //
  // The location gets a line of its own under the name: it is what tells apart
  // the clubs one organiser runs at the same hour from the same date, so it is
  // never dropped to fit the facts line; every row carries it, "Online"
  // included, so the rows keep one height. The facts are the schedule and the
  // start date: a gedu's name is not what tells two clubs apart to the admin
  // doing this, and the schedule formatter already carries whatever the times
  // need to be read.
  //
  // One derivation of the lifecycle, too, feeding both the chip beside the
  // chosen club's name and its "has not started" fact below it — two
  // statements about the same thing that must not be allowed to disagree.
  const summaryOf = useMemo(() => {
    return (product: ProductWithDetails): SwitchClubProductSummary => {
      const schedule = formatProductSchedule({
        product,
        locale: uiLocale,
        timeZone,
        now,
      });
      return {
        id: product.id,
        name: resolveRequiredTranslation(product.product_translations, uiLocale)
          .name,
        status: effectiveStatus(product, now),
        location: renderProductLocationLine({
          location: formatProductLocation(product, uiLocale),
          online: tFamily("online"),
        }),
        facts: joinFacts([
          mixedTypes
            ? tt(`${PRODUCT_TYPE_PRESENTATION[product.product_type].i18nKey}.label`)
            : "",
          schedule.kind === "recurring" ? joinScheduleGroups(schedule.groups) : "",
          formatDateOnly(product.start_date, uiLocale),
        ]),
      };
    };
  }, [uiLocale, timeZone, now, mixedTypes, tt, tFamily]);

  const rows = useMemo(
    (): SwitchClubPickerRow[] =>
      orderSwitchTargets(filterProductsBySearch(candidates, search), source).map(
        (product) => ({
          ...summaryOf(product),
          // Held first: where both are true, the place the gamer already
          // holds is the nearer reason.
          unavailable: held.has(product.id)
            ? "alreadyHolds"
            : (blocked.get(product.id) ?? null),
        }),
      ),
    [candidates, search, source, summaryOf, held, blocked],
  );

  // Each stage replaces the control the admin was standing on: picking a club
  // unmounts the row they pressed, and Back unmounts itself. Focus would fall
  // to the body, so the arriving stage takes it — on a stage CHANGE only, since
  // the sheet primitive owns focus when the sheet first opens.
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const stage = targetId === null ? "picker" : "detail";
  const previousStage = useRef(stage);
  useEffect(() => {
    if (previousStage.current === stage) return;
    previousStage.current = stage;
    (stage === "detail" ? backRef.current : searchRef.current)?.focus();
  }, [stage]);

  // The one decision on closing, whoever asks — the header's X, Cancel, or the
  // shell's Escape and scrim: refused while money moves.
  const close = () => {
    if (!committing) onClose();
  };
  useImperativeHandle(ref, () => ({ dismiss: close }));

  const handleConfirm = (chosenTargetId: string) => {
    // Live before any render after the click, and cleared only where the admin
    // has to press again. The success path closes the sheet with it still
    // set, so the confirm stays dead through the slide out, and the body that
    // holds it is gone once the slide ends.
    setCommitting(true);
    onCommittingChange(true);
    setFailure(null);
    commit.mutate(
      { targetProductId: chosenTargetId, groupId, requestId },
      {
        onSuccess: () => {
          onCommittingChange(false);
          onClose();
        },
        onError: (error) => {
          setCommitting(false);
          onCommittingChange(false);
          setFailure(
            error instanceof SwitchClubCommitError
              ? error
              : new SwitchClubCommitError(t("commit.failed"), {}),
          );
        },
      },
    );
  };

  const handleSelect = (id: string) => {
    setTargetId(id);
    // A group belongs to the club it is on, and the previous answer — and any
    // refusal a press came back with — belonged to a different club.
    setGroupId(null);
    setFailure(null);
  };

  const handleBack = () => {
    setTargetId(null);
    setGroupId(null);
    setFailure(null);
  };

  if (targetId === null) {
    return (
      <SwitchClubPickerStage
        mode={mode}
        gamerName={gamerName}
        search={search}
        onSearchChange={setSearch}
        searchRef={searchRef}
        rows={rows}
        loading={productsLoading}
        hasCandidates={candidates.length > 0}
        onSelect={handleSelect}
        onClose={close}
      />
    );
  }

  return (
    <SwitchClubConfirm
      productId={productId}
      seat={seat}
      targetId={targetId}
      chosen={
        target === null ? null : { product: target, summary: summaryOf(target) }
      }
      groupId={groupId}
      onGroupChange={setGroupId}
      committing={committing}
      failure={failure}
      backRef={backRef}
      onBack={handleBack}
      onClose={close}
      onConfirm={() => handleConfirm(targetId)}
    />
  );
}

/** The club picked on stage one: the product, and how both stages state it. */
interface SwitchClubChosen {
  product: ProductWithDetails;
  summary: SwitchClubProductSummary;
}

/**
 * Stage two's reads, which exist only once a club is chosen: the check's
 * answer about moving this seat there, and the target's own seating — the same
 * admin-readable snapshot the panel is drawn from, which answers both of the
 * stage's other questions: which groups the seat can be put in, and how full
 * the club already is.
 */
function SwitchClubConfirm({
  productId,
  seat,
  targetId,
  chosen,
  groupId,
  onGroupChange,
  committing,
  failure,
  backRef,
  onBack,
  onClose,
  onConfirm,
}: {
  productId: string;
  seat: SwitchClubSeat;
  targetId: string;
  /**
   * The chosen club, null only where the catalogue stopped listing it after it
   * was picked — the check and the seating are asked by id regardless.
   */
  chosen: SwitchClubChosen | null;
  groupId: string | null;
  onGroupChange: (groupId: string | null) => void;
  committing: boolean;
  failure: SwitchClubCommitError | null;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack: () => void;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { mode } = seat;
  const noSubscription = mode === "no_subscription";
  const timeZone = useTimezone();
  const check = useSwitchClubCheck(productId, seat.seatId, targetId);
  const targetGroups = useProductGroups(targetId);

  const groups = useMemo(
    (): SwitchClubGroupChoice[] =>
      (targetGroups.data?.groups ?? []).map((group) => ({
        id: group.id,
        naming: { name: group.name, fallbackOrdinal: group.fallback_ordinal },
        gedus: group.gedus.map((g) => g.first_name).join(", "),
        memberCount: group.members.length,
      })),
    [targetGroups.data],
  );

  // The chosen club's own facts, stated as information under the money. The
  // seat count is the only one that arrives after the stage does, and it is
  // present as a fact from the first render (with nothing in it yet), so the
  // block stands at its final height before the snapshot lands.
  const facts =
    chosen === null
      ? []
      : switchTargetFacts(
          {
            minAge: chosen.product.min_age,
            maxAge: chosen.product.max_age,
            regionLockCountry: chosen.product.region_lock_country,
            startDate: chosen.product.start_date,
            status: chosen.summary.status,
            seatCount: chosen.product.seat_count,
          },
          seat.age,
          targetGroups.data,
        );

  const refusals = check.data?.refusals ?? [];
  // A failure carrying refusals is a gate that moved under the admin between the
  // check and the press; it kills the confirm until they pick another club,
  // exactly as a refusal from the check does. Pressing again cannot change the
  // fact behind it, so it must never be offered as a retry — even when the
  // money moved first.
  const commitRefusals = failure?.refusals ?? [];
  // The one failure the admin can act on from here: Stripe is already on the
  // new price, the database step did not run, nothing refuses the move, and the
  // route answered a 500 — the outage — so pressing again replays the same
  // request and finishes it. The status is load-bearing, not decoration: a 4xx
  // with the money moved is a permanent no the refusal vocabulary deliberately
  // does not word (the RPC's group guard, raced into after Stripe moved), and
  // offering a retry for it would offer a press that can only fail again.
  const retryable =
    failure?.stripeUpdated === true &&
    commitRefusals.length === 0 &&
    failure.status >= 500;
  // The no-subscription move's permanent no with no refusal to name: the seat
  // moved elsewhere, a subscription appeared behind it, or the chosen group
  // stopped being the target's. Nothing moved, and another press meets the same
  // answer, so the confirm dies; only its 500 — the outage — invites one.
  const conflicted =
    noSubscription &&
    failure !== null &&
    commitRefusals.length === 0 &&
    failure.status >= 400 &&
    failure.status < 500;
  // The answer has to be about the move this sheet is showing. The route
  // decides the kind from the seat, so a seat whose subscription state changed
  // after the panel drew it is answered as the other kind — whose targets the
  // picker never offered, so that answer already carries a refusal. Requiring
  // the kinds to agree states the same thing directly: the sheet never commits
  // a move it did not describe.
  const answered =
    check.data?.kind === mode &&
    refusals.length === 0 &&
    commitRefusals.length === 0;
  const confirmDisabled = committing || conflicted || !(answered || retryable);

  return (
    <SwitchClubConfirmStage
      mode={mode}
      gamerName={seat.name}
      target={chosen?.summary ?? null}
      groups={groups}
      groupId={groupId}
      onGroupChange={onGroupChange}
      check={check.data}
      checkFailed={check.isError}
      facts={facts}
      timeZone={timeZone}
      failure={failure}
      retryable={retryable}
      conflicted={conflicted}
      committing={committing}
      confirmDisabled={confirmDisabled}
      backRef={backRef}
      onBack={onBack}
      onClose={onClose}
      onConfirm={onConfirm}
    />
  );
}
