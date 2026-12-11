"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Hourglass,
  Loader2,
  Plus,
  Search,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Avatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Identicon } from "@/components/ui/identicon";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  audienceAdmitsRole,
  type ProductAudience,
} from "@/lib/products/product-audience";
import { ROLE_BADGE_STYLES, ROLE_LABEL_KEYS } from "@/lib/constants/roles";
import { cn } from "@/lib/cn";
import { formatDateOnly } from "@/lib/date-format";
import { useKeysetSentinel } from "@/hooks/use-keyset-infinite-query";
import { useUserList } from "@/services/users/users.queries";
import {
  type UserListEntry,
  type UserListGamer,
} from "@/services/users/users.contracts";
import type { UserRole } from "@/types";
import type { SessionSeatCount } from "@/services/groups/groups.contracts";
import { useSessionSeatCounts } from "@/services/groups/groups.queries";
import { useTrialSessionWords } from "./trial-sessions";

/**
 * How far below the last family counts as reached. Shorter than the page's own
 * margin because a sheet is a narrow column: one screenful of rows is a much
 * smaller scroll distance here than on the users page.
 */
const SENTINEL_ROOT_MARGIN = "400px 0px";

/** How many weeks further each press of "Show later dates" runs a trial's sessions. */
const LATER_DATES_STEP_WEEKS = 4;

interface ParticipantPickerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Who the product may seat. Decides which rows carry an Add button at all —
   * see the note on the component below.
   */
  audience: ProductAudience;
  /** Profile ids already enrolled on the product — their Add button is disabled. */
  enrolledParticipantIds: Set<string>;
  /**
   * On a trial, the sessions a gamer can be booked onto within the family's
   * booking horizon and what the product caps each at; `null` on every other
   * product, which books no session. The product's id is what the sheet reads
   * later sessions by, when the admin asks for them.
   *
   * `waitingFor` maps each participant waiting in a session's line to that
   * session's date. A gamer holds a seat or one place in line, never both, so
   * a waiting row is refused as a booked one is, naming the date it waits for.
   *
   * `mode` is what an Add does with the chosen session: `book` books the
   * gamer onto it, `waitlist` puts them in its line.
   */
  trial: {
    productId: string;
    sessions: readonly SessionSeatCount[];
    seatCount: number | null;
    timeZone: string;
    waitingFor: ReadonlyMap<string, string>;
    mode: "book" | "waitlist";
  } | null;
  /**
   * Async add handler — sheet stays open while the mutation runs. On a trial it
   * is handed the date chosen on the sheet's second step, and `null` on every
   * other product.
   */
  onAddParticipant: (
    participantId: string,
    sessionDate: string | null,
  ) => Promise<void>;
}

/**
 * The admin comp-enrollment picker: families newest first, with the parent as a
 * header row and their children nested under it.
 *
 * **One page of families at a time, searched server-side.** A page is a
 * screenful and grows as the admin scrolls into it; the box asks the database,
 * against a blob carrying every string a whole family can be found by. That is
 * what makes a hit on a child's *name* — or on their Minecraft handle, or on a
 * phone number typed the way a person writes it — surface the family the child
 * is inside, without this component nesting or hoisting anything: the children
 * arrive already inside their family's row.
 *
 * **The sheet is mounted from the panel's first render and reads nothing until
 * it has been opened once.** Staying mounted is what lets it animate in and
 * out; the latch below is what stops a product page nobody clicked from
 * fetching a page of accounts.
 *
 * **The parent row is selectable, and a childless parent is still listed.**
 * Both were once true only of the children. A for-parents product needs a seat
 * given to the adult, and the family with no linked gamer is precisely the
 * family most likely to want one — a parent who signed up for a parents' event
 * and has never created a child account. The read asks for the customer role,
 * so such a family is a row like any other rather than something the browser
 * has to remember to keep.
 *
 * **The product's audience withholds the Add button, and nothing else.**
 * Someone the audience cannot seat still has their row — the family block, the
 * parent header, every child under it — they are simply offered no action, so
 * the sheet never hides the person an admin came here to find. Nothing says why
 * in words: the shape states itself in aggregate, since parents and children
 * both addable is a family product, children alone a gamers' one, and parents
 * alone a product for adults.
 *
 * This is an affordance, not the enforcement. The RPC refuses a wrong-audience
 * pick independently and remains the one authority on the rule; the per-row
 * error below still carries every other refusal it can raise — already
 * enrolled, seat rules, a race — and only the audience case stops arriving
 * there. Deciding it in the browser at all is sound for the reason the sibling
 * gedu picker's certification gate is: only admins open either sheet, and an
 * admin is trusted to act through the admin UI.
 *
 * **That sibling settled the copy question the other way, and the divergence is
 * deliberate rather than overlooked.** Its unpickable rows say why — a
 * "Not verified" badge beside the name — where these say nothing, and the two
 * sheets open from the same panel minutes apart. The case for the badge there
 * is that uncertified is a *fixable state of that person*, so naming it tells
 * an admin what to go and do. An audience is a settled property of the product
 * they are already looking at, so the same sentence would explain a thing
 * nobody is currently deciding. If an admin ever reads a buttonless list as a
 * broken render rather than as a rule, this is the decision to revisit, and the
 * badge beside it is the shape to copy.
 */
export function ParticipantPickerSheet({
  open,
  onOpenChange,
  audience,
  enrolledParticipantIds,
  trial,
  onAddParticipant,
}: ParticipantPickerSheetProps) {
  const t = useTranslations("admin.products.participantPicker");
  const [search, setSearch] = useState("");
  // On a trial, the person whose Add moved the sheet to its second step, where
  // the admin says which date: who first, then when, the order an admin looks
  // for them in. Null on the first step, and always on a product that books no
  // session.
  const [choosing, setChoosing] = useState<ChosenPerson | null>(null);
  // How many weeks past the booking horizon the date step lists. Kept across
  // the people of one batch, so a later date reached once stays in reach.
  const [weeksPastHorizon, setWeeksPastHorizon] = useState(0);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  // Participants added in the current session — shows the "Added" affordance
  // even before the parent's enrolledParticipantIds prop refreshes from the
  // server.
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  // Per-person error so the admin sees why a single Add failed without losing
  // the rest of the in-progress batch.
  const [errorById, setErrorById] = useState<Record<string, string>>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  // The open transition does what unmounting used to: a reopened sheet is a
  // fresh one. It fires on the false → true edge rather than on close, because
  // resetting on close would rewrite the list underneath the sheet while its
  // exit animation is still playing. And it adjusts state *during* the render
  // that sees the new prop, React's own shape for derived-from-props state — an
  // effect doing the same would paint the stale search for a frame first.
  //
  // The same transition latches `hasOpened`, which is what lets the read stay
  // unfired until an admin actually asks for it: the sheet is in the tree from
  // the groups panel's first render, and reading a page of accounts for a
  // product page nobody opened a picker on is a cost with no reader. The latch
  // never clears, so closing and reopening keeps the families already in hand.
  const [wasOpen, setWasOpen] = useState(open);
  const [hasOpened, setHasOpened] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setHasOpened(true);
      setSearch("");
      setChoosing(null);
      setAddedIds(new Set());
      setErrorById({});
    }
  }

  const list = useUserList(
    { search, role: "customer", spokenLanguage: null },
    { enabled: hasOpened },
  );

  const families = list.data?.rows ?? [];

  // The sheet body is the scroller, not the page — the document's scroll is
  // held while a sheet is open — so the sentinel is judged against that box.
  const sentinelRef = useKeysetSentinel(list, {
    rootMargin: SENTINEL_ROOT_MARGIN,
    root: bodyRef,
  });

  useEffect(() => {
    if (open) {
      const id = window.setTimeout(() => searchRef.current?.focus(), 120);
      return () => window.clearTimeout(id);
    }
  }, [open]);

  const handleAdd = (participantId: string, name: string) => {
    if (trial === null) {
      void addNow(participantId);
      return;
    }
    setChoosing({ id: participantId, name });
  };

  // A trial's Add, once its date is chosen. A refusal is thrown back to the
  // date step, which says it there; a booking returns the sheet to the list,
  // the person now marked added.
  const addOnDate = async (participantId: string, sessionDate: string) => {
    await onAddParticipant(participantId, sessionDate);
    setAddedIds((prev) => {
      const next = new Set(prev);
      next.add(participantId);
      return next;
    });
    setChoosing(null);
  };

  const addNow = async (participantId: string) => {
    setPendingIds((prev) => {
      const next = new Set(prev);
      next.add(participantId);
      return next;
    });
    setErrorById((prev) => {
      if (!(participantId in prev)) return prev;
      const next = { ...prev };
      delete next[participantId];
      return next;
    });
    try {
      await onAddParticipant(participantId, null);
      setAddedIds((prev) => {
        const next = new Set(prev);
        next.add(participantId);
        return next;
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : t("addFailed");
      setErrorById((prev) => ({ ...prev, [participantId]: message }));
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(participantId);
        return next;
      });
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      {trial !== null && choosing !== null ? (
        <TrialDateStep
          trial={trial}
          person={choosing}
          weeksPastHorizon={weeksPastHorizon}
          onShowLaterDates={() =>
            setWeeksPastHorizon((weeks) => weeks + LATER_DATES_STEP_WEEKS)
          }
          onChoose={(sessionDate) => addOnDate(choosing.id, sessionDate)}
          onBack={() => setChoosing(null)}
          onClose={() => onOpenChange(false)}
        />
      ) : (
      <SheetContent>
        <SheetHeader onClose={() => onOpenChange(false)}>
          {trial?.mode === "waitlist" ? (
            <>
              <SheetTitle>{t("waitlistTitle")}</SheetTitle>
              <SheetDescription>{t("waitlistDescription")}</SheetDescription>
            </>
          ) : (
            <>
              <SheetTitle>{t("title")}</SheetTitle>
              <SheetDescription>{t("description")}</SheetDescription>
            </>
          )}
        </SheetHeader>

        <div className="space-y-2 border-b border-border px-6 py-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              placeholder={t("searchPlaceholder")}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9 focus-visible:ring-border"
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("searchHint")}</p>
        </div>

        <SheetBody ref={bodyRef}>
          {/* A keyset page of 25 off an indexed view lands in a frame or two,
              so nothing stands in for it: no skeleton, no spinner. What must
              not appear meanwhile is either empty line — both are claims about
              who exists, and nobody has been asked yet. */}
          {families.length > 0 ? (
            <div className="space-y-4">
              {families.map((family) => (
                <FamilyBlockRow
                  key={family.id}
                  parent={family}
                  gamers={family.linked_gamers}
                  audience={audience}
                  enrolledParticipantIds={enrolledParticipantIds}
                  waitingFor={trial?.waitingFor ?? NO_ONE_WAITING}
                  addedIds={addedIds}
                  pendingIds={pendingIds}
                  errorById={errorById}
                  onAdd={handleAdd}
                />
              ))}
            </div>
          ) : list.isPending ? null : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {search.trim().length > 0 ? t("noSearchResults") : t("noParents")}
            </p>
          )}
          {/* Below every family, so a revealed page appends into the body's
              own slack and nothing already read moves. */}
          {list.hasNextPage && (
            <div ref={sentinelRef} aria-hidden className="h-px" />
          )}
        </SheetBody>
      </SheetContent>
      )}
    </Sheet>
  );
}

/** The person a trial's date step is choosing a date for. */
interface ChosenPerson {
  id: string;
  name: string;
}

/** A product that books no session has no line to wait in. */
const NO_ONE_WAITING: ReadonlyMap<string, string> = new Map();

interface FamilyBlockRowProps {
  parent: UserListEntry;
  gamers: UserListGamer[];
  audience: ProductAudience;
  enrolledParticipantIds: Set<string>;
  /** On a trial, the session date each waiting participant's place is for. */
  waitingFor: ReadonlyMap<string, string>;
  addedIds: Set<string>;
  pendingIds: Set<string>;
  errorById: Record<string, string>;
  /** Handed the person's first name, which a trial's date step is titled with. */
  onAdd: (participantId: string, name: string) => void;
}

/**
 * Whether a row renders its button at all, which is a different question from
 * whether that button is enabled.
 *
 * The audience decides what to *offer*. But this button is also the sheet's
 * only sign that someone already holds a seat, and a product's audience can be
 * narrowed after seats were given out — `update_product` assigns both columns
 * on every save and nothing guards existing seats. So an
 * already-enrolled person keeps their button, disabled and reading "Added",
 * even once the audience would no longer admit them. Withholding it there would
 * not withdraw an offer; it would hide a fact, and leave a seated person
 * indistinguishable from an unseated one on the only surface that lists both.
 *
 * Asked of the row's own `role` rather than of where it sits in the block: the
 * header is the person the family is keyed on and the nested rows are their
 * linked children, but nothing here has to trust that, and the seat rule is
 * stated about roles. Taking the two fields it reads rather than a whole row is
 * what lets one function answer for a family header and an embedded child
 * alike, which are two different shapes carrying the same two facts.
 */
function showsAddButton(
  person: { id: string; role: UserRole },
  audience: ProductAudience,
  enrolledParticipantIds: Set<string>,
  addedIds: Set<string>,
): boolean {
  return (
    audienceAdmitsRole(audience, person.role) ||
    enrolledParticipantIds.has(person.id) ||
    addedIds.has(person.id)
  );
}

/**
 * One family: the parent as the block header, their children nested beneath.
 *
 * The parent header carries its own Add button now, in the same column as the
 * children's, so "who is this seat for" is one list of buttons down the right
 * edge rather than a header that looks like a label and rows that look like
 * choices. The role badge stays where it was — it is what tells the two kinds
 * of row apart at a glance, and it was already there.
 */
function FamilyBlockRow({
  parent,
  gamers,
  audience,
  enrolledParticipantIds,
  waitingFor,
  addedIds,
  pendingIds,
  errorById,
  onAdd,
}: FamilyBlockRowProps) {
  const c = useTranslations("common");
  return (
    <div className="rounded-lg border border-border">
      <div className="flex items-center justify-between gap-3 p-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar>
            <Identicon id={parent.id} size={36} />
          </Avatar>
          <div className="min-w-0">
            <p className="truncate font-medium">
              {parent.first_name}
            </p>
            {parent.email && (
              <p className="truncate text-xs text-muted-foreground">
                {parent.email}
              </p>
            )}
            {errorById[parent.id] && (
              <p className="flex items-center gap-1.5 text-xs text-foreground">
                <AlertCircle
                  className="h-3.5 w-3.5 shrink-0 text-destructive"
                  aria-hidden
                />
                <span className="truncate">{errorById[parent.id]}</span>
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Badge variant="outline" className={cn(ROLE_BADGE_STYLES[parent.role], "shrink-0")}>
            {c(ROLE_LABEL_KEYS[parent.role])}
          </Badge>
          {showsAddButton(parent, audience, enrolledParticipantIds, addedIds) && (
            <AddButton
              isEnrolled={enrolledParticipantIds.has(parent.id)}
              waitingFor={waitingFor.get(parent.id) ?? null}
              isAdded={addedIds.has(parent.id)}
              isPending={pendingIds.has(parent.id)}
              onAdd={() => onAdd(parent.id, parent.first_name)}
            />
          )}
        </div>
      </div>

      {gamers.length > 0 && (
        <div className="border-t border-border">
          {gamers.map((gamer) => (
            <GamerPickerRow
              key={gamer.id}
              gamer={gamer}
              showsButton={showsAddButton(
                gamer,
                audience,
                enrolledParticipantIds,
                addedIds,
              )}
              isEnrolled={enrolledParticipantIds.has(gamer.id)}
              waitingFor={waitingFor.get(gamer.id) ?? null}
              isAdded={addedIds.has(gamer.id)}
              isPending={pendingIds.has(gamer.id)}
              error={errorById[gamer.id]}
              onAdd={() => onAdd(gamer.id, gamer.first_name)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface GamerPickerRowProps {
  gamer: UserListGamer;
  /** See `showsAddButton` — false renders no button at all, not a disabled one. */
  showsButton: boolean;
  isEnrolled: boolean;
  /** The session date this gamer waits for, or null for none. */
  waitingFor: string | null;
  isAdded: boolean;
  isPending: boolean;
  error: string | undefined;
  onAdd: () => void;
}

function GamerPickerRow({
  gamer,
  showsButton,
  isEnrolled,
  waitingFor,
  isAdded,
  isPending,
  error,
  onAdd,
}: GamerPickerRowProps) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5 pl-14 pr-3">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar className="h-7 w-7">
          <Identicon id={gamer.id} size={28} />
        </Avatar>
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {gamer.first_name}
          </p>
          {error && (
            <p className="flex items-center gap-1.5 text-xs text-foreground">
              <AlertCircle
                className="h-3.5 w-3.5 shrink-0 text-destructive"
                aria-hidden
              />
              <span className="truncate">{error}</span>
            </p>
          )}
        </div>
      </div>
      {showsButton && (
        <AddButton
          isEnrolled={isEnrolled}
          waitingFor={waitingFor}
          isAdded={isAdded}
          isPending={isPending}
          onAdd={onAdd}
        />
      )}
    </div>
  );
}

/**
 * A trial's second step: the date the person picked on the first is booked
 * onto, or waits in the line of. It replaces the list in the same sheet, under
 * a header naming the person, and Back returns to the list.
 *
 * Every date ahead is a choice, with its state beside it. Booking, that is the
 * seats left, or Full — still offered, since an admin may seat a gamer past
 * the cap, and the word is the fact they weigh. Waiting, it is the size of the
 * date's line. A date every group cancelled is shown and refused, named
 * cancelled. A date whose booking has closed is never listed: the read stops
 * at it, and one that closes while the sheet is open is refused by the
 * database, whose sentence lands on its row.
 *
 * Choosing a date is the action. The press latches the step before the write
 * goes out, and only a refusal unlatches it: a booking swaps the sheet back to
 * the list, which takes the latch with it.
 *
 * The dates come from the read the product page already made before it
 * painted, so they are in hand when the step opens and nothing here waits.
 * They run to the family's booking horizon; an admin has none, so each press of
 * "Show later dates" reads the list further on. The dates already offered stay
 * while the longer list loads, and the new ones join at the end, so nothing the
 * admin is looking at moves.
 */
function TrialDateStep({
  trial,
  person,
  weeksPastHorizon,
  onShowLaterDates,
  onChoose,
  onBack,
  onClose,
}: {
  trial: NonNullable<ParticipantPickerSheetProps["trial"]>;
  person: ChosenPerson;
  weeksPastHorizon: number;
  onShowLaterDates: () => void;
  onChoose: (sessionDate: string) => Promise<void>;
  onBack: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("admin.products.participantPicker");
  const tSessions = useTranslations("admin.products.trialSessions");
  const c = useTranslations("common");
  const words = useTrialSessionWords(trial.timeZone, trial.seatCount);
  const later = useSessionSeatCounts(
    trial.productId,
    weeksPastHorizon > 0,
    weeksPastHorizon,
  );
  const sessions = later.data ?? trial.sessions;
  const [committingDate, setCommittingDate] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{
    sessionDate: string;
    message: string;
  } | null>(null);
  const committing = committingDate !== null;

  // The Add that brought the step here is gone, so focus moves to Back, the
  // one control that is in the same place whichever dates are listed.
  const backRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    backRef.current?.focus();
  }, []);

  const choose = async (sessionDate: string) => {
    setCommittingDate(sessionDate);
    setRefusal(null);
    try {
      await onChoose(sessionDate);
    } catch (err) {
      setRefusal({
        sessionDate,
        message: err instanceof Error ? err.message : t("addFailed"),
      });
      setCommittingDate(null);
    }
  };

  return (
    <SheetContent>
      <SheetHeader onClose={onClose}>
        <SheetTitle>
          {trial.mode === "waitlist"
            ? t("waitlistFor", { name: person.name })
            : t("bookOnto", { name: person.name })}
        </SheetTitle>
      </SheetHeader>

      <div className="border-b border-border px-6 py-4">
        <button
          ref={backRef}
          type="button"
          onClick={onBack}
          disabled={committing}
          className="flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:opacity-50"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
          {c("back")}
        </button>
      </div>

      <SheetBody>
        {sessions.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            {tSessions("none")}
          </p>
        ) : (
          <ul className="space-y-2">
            {sessions.map(({ session, bookedCount, waitlistCount }) => (
              <li key={session.date}>
                <TrialDateChoice
                  when={words.when(session)}
                  state={
                    session.cancelled
                      ? tSessions("cancelled")
                      : trial.mode === "waitlist"
                        ? t("lineSize", { count: waitlistCount })
                        : words.availability(bookedCount)
                  }
                  disabled={session.cancelled || committing}
                  isPending={committingDate === session.date}
                  refusal={
                    refusal?.sessionDate === session.date
                      ? refusal.message
                      : null
                  }
                  onChoose={() => void choose(session.date)}
                />
              </li>
            ))}
          </ul>
        )}
        <Button
          type="button"
          variant="link"
          size="sm"
          className="mt-2 h-auto px-0"
          onClick={onShowLaterDates}
        >
          {tSessions("showLaterDates")}
        </Button>
      </SheetBody>
    </SheetContent>
  );
}

/**
 * One date on the date step: a boxed control, its date and time on the left
 * and its state at the end of the row, where the spinner takes the state's
 * place while the choice is written. A refusal is said under the date it was
 * for.
 */
function TrialDateChoice({
  when,
  state,
  disabled,
  isPending,
  refusal,
  onChoose,
}: {
  when: string;
  state: string;
  disabled: boolean;
  isPending: boolean;
  refusal: string | null;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onChoose}
      className="w-full rounded-md border border-border p-3 text-left transition-colors enabled:hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="flex items-center justify-between gap-3">
        <span className="truncate text-sm font-medium">{when}</span>
        {isPending ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground">{state}</span>
        )}
      </span>
      {refusal !== null && (
        <span className="mt-1 flex items-center gap-1.5 text-xs text-foreground">
          <AlertCircle
            className="h-3.5 w-3.5 shrink-0 text-destructive"
            aria-hidden
          />
          <span>{refusal}</span>
        </span>
      )}
    </button>
  );
}

/**
 * The one Add affordance, shared by the parent header and the child rows so the
 * two cannot drift into two spellings of the same states. Somebody already
 * booked, or waiting in a session's line, is refused here, the button naming
 * which — a waiting place names its date, since that is what an admin looks at
 * next on the board.
 */
function AddButton({
  isEnrolled,
  waitingFor,
  isAdded,
  isPending,
  onAdd,
}: {
  isEnrolled: boolean;
  /** The session date this person waits for, or null for none. */
  waitingFor: string | null;
  isAdded: boolean;
  isPending: boolean;
  onAdd: () => void;
}) {
  const t = useTranslations("admin.products.participantPicker");

  const alreadyDone = isEnrolled || isAdded;
  if (!alreadyDone && !isPending && waitingFor !== null) {
    return <WaitingButton sessionDate={waitingFor} />;
  }
  const buttonLabel = isPending
    ? t("adding")
    : isAdded
      ? t("added")
      : isEnrolled
        ? t("alreadyAdded")
        : t("add");

  return (
    <Button
      type="button"
      size="sm"
      variant={alreadyDone ? "outline" : "default"}
      disabled={alreadyDone || isPending}
      onClick={onAdd}
      className="shrink-0"
    >
      {isPending ? (
        <Loader2 className="mr-1 h-4 w-4 animate-spin" />
      ) : alreadyDone ? (
        <Check className="mr-1 h-4 w-4" />
      ) : (
        <Plus className="mr-1 h-4 w-4" />
      )}
      {buttonLabel}
    </Button>
  );
}

/** The refused Add of somebody waiting in a session's line, naming its date. */
function WaitingButton({ sessionDate }: { sessionDate: string }) {
  const t = useTranslations("admin.products.participantPicker");
  const locale = useLocale();
  // A product-local calendar date, so it is formatted zoneless.
  const date = formatDateOnly(sessionDate, locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
  return (
    <Button type="button" size="sm" variant="outline" disabled className="shrink-0">
      <Hourglass className="mr-1 h-4 w-4" />
      {t("waitingFor", { date })}
    </Button>
  );
}
