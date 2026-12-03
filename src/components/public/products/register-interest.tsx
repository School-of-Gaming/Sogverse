"use client";

import {
  createContext,
  useCallback,
  useContext,
  useId,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { useTranslations } from "next-intl";
import { MessageSquarePlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CheckboxRow } from "@/components/ui/checkbox-row";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { FilterChip } from "@/components/ui/filter-chip";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";

// Register interest: a parent telling us about something we do not run yet.
// One form, opened from three places on the browse pages: the empty state of a
// search that found nothing ("I'd join this"), the catch-all strip under the
// list, and the Notify me buttons on the coming-soon panels.
//
// **It saves nothing yet.** There is no backend for interest; the form exists
// so its shape can be judged in the real app. Everything it would send goes
// through `submitInterest` below, which is the one place to wire.

/** When in the week the reader says would suit them. */
export type InterestTime = "weekdayAfternoons" | "weekdayEvenings" | "weekends";

const INTEREST_TIMES: readonly InterestTime[] = [
  "weekdayAfternoons",
  "weekdayEvenings",
  "weekends",
];

/** What opened the form, which decides what it asks first. A tag is one thing
 *  the interest is about, in the reader's words: a lit filter, or the name of
 *  a product we do not sell yet. */
export type InterestSubject =
  /** A search that found nothing: its lit filters, which the reader can drop. */
  | { kind: "match"; tags: string[] }
  /** Anything at all: no tags, and the reader's own words asked for first. */
  | { kind: "open" }
  /** A product we do not sell yet: nothing to ask about days. */
  | { kind: "comingSoon"; tag: string };

/** Everything the form collects. */
export interface InterestRequest {
  about: string[];
  times: InterestTime[];
  email: string;
  message: string;
  /** The reader ticked "Also send me news". Unticked by default. */
  news: boolean;
}

/**
 * Sends a register-interest request.
 *
 * **NOT WIRED TO A BACKEND YET.** It saves nothing and resolves at once, so the
 * form's confirmation shows and nothing is stored or sent anywhere. Wiring it
 * means a route and a store for interest (and, for `news`, the marketing
 * consent Klaviyo owns), then replacing this body with the call to that route.
 * Nothing else in the form needs to change.
 */
export function submitInterest(request: InterestRequest): Promise<void> {
  void request;
  return Promise.resolve();
}

/** The breakpoint from which the form is a dialog; below it, a bottom sheet.
 *  Tailwind's `sm`. */
const WIDE_QUERY = "(min-width: 640px)";

const OpenInterestContext = createContext<
  ((subject: InterestSubject) => void) | null
>(null);

/**
 * Opens the register-interest form. Needs a `RegisterInterestProvider` above
 * it, which every browse page has: the shared browse body puts one around
 * everything it renders, its lead and coming-soon panels included.
 */
export function useRegisterInterest(): (subject: InterestSubject) => void {
  const open = useContext(OpenInterestContext);
  if (open === null) {
    throw new Error("useRegisterInterest needs a RegisterInterestProvider above it");
  }
  return open;
}

interface InterestSession {
  /** A fresh form for every opening, so nothing typed last time lingers. */
  id: number;
  subject: InterestSubject;
  /** Decided when the form opens, from the width the reader is at. */
  shape: "dialog" | "sheet";
}

/**
 * The one register-interest form a page holds, and the way to open it.
 *
 * A dialog from `sm` up, a bottom sheet below it, decided at the moment it
 * opens. The sheet stays mounted closed so it can slide in; the dialog mounts
 * on opening, which is how the shared dialog works.
 */
export function RegisterInterestProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<InterestSession | null>(null);
  const [open, setOpen] = useState(false);

  const openWith = useCallback((subject: InterestSubject) => {
    const shape = window.matchMedia(WIDE_QUERY).matches ? "dialog" : "sheet";
    setSession((previous) => ({ id: (previous?.id ?? 0) + 1, subject, shape }));
    setOpen(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  const onOpenChange = useCallback((next: boolean) => {
    if (!next) setOpen(false);
  }, []);
  // The sheet's form leaves once the sheet has slid away, not as it starts to.
  const onSheetExit = useCallback(() => setSession(null), []);

  return (
    <OpenInterestContext.Provider value={openWith}>
      {children}
      <Dialog open={open && session?.shape === "dialog"} onOpenChange={onOpenChange}>
        {session?.shape === "dialog" && (
          <DialogContent>
            <InterestForm
              key={session.id}
              subject={session.subject}
              shape="dialog"
              onClose={close}
            />
          </DialogContent>
        )}
      </Dialog>
      <Sheet
        open={open && session?.shape === "sheet"}
        onOpenChange={onOpenChange}
        side="bottom"
        onExitComplete={onSheetExit}
      >
        {session?.shape === "sheet" && (
          <SheetContent>
            <InterestForm
              key={session.id}
              subject={session.subject}
              shape="sheet"
              onClose={close}
            />
          </SheetContent>
        )}
      </Sheet>
    </OpenInterestContext.Provider>
  );
}

/**
 * The quiet line at the end of a browse page's lists, for whatever the
 * filters cannot find: it opens the form with nothing filled in and the
 * reader's own words asked for first.
 */
export function RegisterInterestStrip() {
  const t = useTranslations("productBrowse.interest.catchAll");
  const openInterest = useRegisterInterest();
  return (
    <div className="flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3">
      <MessageSquarePlus className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-foreground">{t("text")}</p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="shrink-0"
        onClick={() => openInterest({ kind: "open" })}
      >
        {t("action")}
      </Button>
    </div>
  );
}

function initialTags(subject: InterestSubject): string[] {
  switch (subject.kind) {
    case "match":
      return subject.tags;
    case "comingSoon":
      return [subject.tag];
    case "open":
      return [];
  }
}

function InterestForm({
  subject,
  shape,
  onClose,
}: {
  subject: InterestSubject;
  shape: "dialog" | "sheet";
  onClose: () => void;
}) {
  const t = useTranslations("productBrowse.interest");
  const tFilters = useTranslations("productBrowse.filters");
  const c = useTranslations("common");
  const ids = useId();
  const emailId = `${ids}-email`;
  const messageId = `${ids}-message`;
  const aboutId = `${ids}-about`;
  const timesId = `${ids}-times`;

  const [tags, setTags] = useState(() => initialTags(subject));
  const [times, setTimes] = useState<InterestTime[]>([]);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [news, setNews] = useState(false);
  // Set before the request goes and never cleared: on success the form swaps
  // to its confirmation, and `submitInterest` cannot fail yet. Wiring it to a
  // route that can fail is the moment to clear this on the failure.
  const [committing, setCommitting] = useState(false);
  const [sent, setSent] = useState(false);

  const title = sent
    ? t("sent.title")
    : subject.kind === "open"
      ? t("title.open")
      : subject.kind === "comingSoon"
        ? t("title.comingSoon")
        : t("title.match");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (committing) return;
    setCommitting(true);
    await submitInterest({ about: tags, times, email, message, news });
    setSent(true);
  };

  const toggleTime = (time: InterestTime) =>
    setTimes((current) =>
      current.includes(time)
        ? current.filter((value) => value !== time)
        : [...current, time],
    );

  const timeLabel = (time: InterestTime) => {
    switch (time) {
      case "weekdayAfternoons":
        return t("times.weekdayAfternoons");
      case "weekdayEvenings":
        return t("times.weekdayEvenings");
      case "weekends":
        return t("times.weekends");
    }
  };

  const messageField = (required: boolean) => (
    <Field
      label={required ? t("message.open") : t("message.label")}
      htmlFor={messageId}
      optional={!required}
    >
      <Textarea
        id={messageId}
        rows={3}
        required={required}
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        disabled={committing}
      />
    </Field>
  );

  const fields = sent ? (
    <p className="text-sm text-muted-foreground">{t("sent.body")}</p>
  ) : (
    <div className="space-y-5">
      {subject.kind === "open" && messageField(true)}

      {/* The reader's own filters, each removable: what they would join is
          theirs to narrow, and dropping one here changes only the request,
          never the page behind it. */}
      {tags.length > 0 && (
        <div role="group" aria-labelledby={aboutId} className="space-y-2">
          <p id={aboutId} className="text-sm font-medium leading-none">
            {t("about")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() =>
                  setTags((current) => current.filter((value) => value !== tag))
                }
                aria-label={tFilters("removeFilter", { label: tag })}
                disabled={committing}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-act px-3 py-1.5 text-xs font-medium text-act-foreground shadow-sm"
              >
                {tag}
                <X className="h-3 w-3" aria-hidden />
              </button>
            ))}
          </div>
        </div>
      )}

      {subject.kind !== "comingSoon" && (
        <div role="group" aria-labelledby={timesId} className="space-y-2">
          <p id={timesId} className="text-sm font-medium leading-none">
            {t("times.label")}
            <span className="ml-1 font-normal text-muted-foreground">
              {c("optional")}
            </span>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {INTEREST_TIMES.map((time) => (
              <FilterChip
                key={time}
                active={times.includes(time)}
                onClick={() => toggleTime(time)}
              >
                {timeLabel(time)}
              </FilterChip>
            ))}
          </div>
        </div>
      )}

      <Field label={c("email")} htmlFor={emailId}>
        <Input
          id={emailId}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          disabled={committing}
        />
      </Field>

      {subject.kind !== "open" && messageField(false)}

      <CheckboxRow
        checked={news}
        onCheckedChange={setNews}
        disabled={committing}
        label={t("news")}
      />
    </div>
  );

  // Negative first, affirmative last: the shared footers place the
  // affirmative right in a row and on top in a stack from that one order.
  const buttons = sent ? (
    <Button type="button" onClick={onClose}>
      {c("close")}
    </Button>
  ) : (
    <>
      <Button type="button" variant="outline" onClick={onClose} disabled={committing}>
        {c("cancel")}
      </Button>
      <Button type="submit" disabled={committing}>
        {t("submit")}
      </Button>
    </>
  );

  if (shape === "dialog") {
    return (
      <form onSubmit={(event) => void submit(event)}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="mt-4">{fields}</div>
        <DialogFooter>{buttons}</DialogFooter>
      </form>
    );
  }

  // The header stays outside the form: its Close is a plain button, and inside
  // a form a button with no type submits it.
  return (
    <>
      <SheetHeader className="items-center px-4 py-3" onClose={onClose}>
        <SheetTitle>{title}</SheetTitle>
      </SheetHeader>
      <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
        <SheetBody className="max-h-[65vh] px-4">{fields}</SheetBody>
        {/* Phone only, so always the stack: the affirmative, last, on top. */}
        <div className="flex flex-col-reverse gap-2 border-t border-border px-4 py-3">
          {buttons}
        </div>
      </form>
    </>
  );
}
