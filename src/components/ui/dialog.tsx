"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { Heading } from "@sog/ui";
import { cn } from "@/lib/cn";

/**
 * **A modal locks the document, the lock is counted, and the gutter it frees is
 * paid back.** The document is this app's single scroll container
 * (`src/components/layout/CLAUDE.md`), so `overflow: hidden` on the root element
 * is the whole lock — there is no inner pane to stop as well. Every modal in the
 * app takes it through the same counter, so a second dialog opened over the
 * first changes nothing and closing that second one does not hand the page back
 * to a reader still standing in front of the first; only the last release
 * restores the exact inline values that were there before the first acquire
 * (not empty strings, in case something else had set them). Hiding the overflow
 * takes the scrollbar away and gives its width back to the content, which would
 * shift the whole page sideways under the dialog, so the width the root actually
 * reclaims is **measured** across the lock and added back as `padding-right`.
 * Measured rather than assumed because a page that opted into
 * `scrollbar-gutter: stable` reclaims nothing — the gutter stays reserved — and
 * padding it anyway would produce the very shift this is here to prevent.
 * **The measure is the root's layout box, never `clientWidth`**: once the
 * overflow is hidden, Chrome reports the root's `clientWidth` as the whole
 * viewport even while a stable gutter still holds the content in from the
 * edge, so that reading pays a gutter's width that never came back and pulls
 * the page left. The box is also fractional, where `clientWidth` rounds.
 *
 * **No `touchmove` guard, deliberately.** The trick that needs one is the older
 * `document.body` lock, which iOS Safari lets a touch drag through; hiding the
 * overflow on the *root* element stops the document's own scroller there too. A
 * blanket `touchmove` preventer is also not free — it would have to exempt every
 * scrollable region inside a modal (a sheet's body scrolls by design), and an
 * exemption list is exactly the kind of thing that silently stops matching the
 * markup. If a device is ever found scrolling behind a modal, this is the
 * paragraph to come back to, with that device named.
 */
const scrollLock: {
  count: number;
  previous: { overflow: string; paddingRight: string } | null;
} = { count: 0, previous: null };

function acquireScrollLock() {
  scrollLock.count += 1;
  if (scrollLock.count > 1) return;
  const root = document.documentElement;
  scrollLock.previous = {
    overflow: root.style.overflow,
    paddingRight: root.style.paddingRight,
  };
  const paddingBefore = parseFloat(getComputedStyle(root).paddingRight) || 0;
  const widthBefore = root.getBoundingClientRect().width;
  root.style.overflow = "hidden";
  // Read after the write: the difference is exactly what the vanished scrollbar
  // handed to the content, which is 0 on an overlay-scrollbar OS and on a page
  // holding a stable gutter open.
  const reclaimed = root.getBoundingClientRect().width - widthBefore;
  if (reclaimed > 0) {
    root.style.paddingRight = `${paddingBefore + reclaimed}px`;
  }
}

function releaseScrollLock() {
  scrollLock.count -= 1;
  if (scrollLock.count > 0) return;
  scrollLock.count = 0;
  const root = document.documentElement;
  const previous = scrollLock.previous;
  if (previous === null) return;
  scrollLock.previous = null;
  root.style.overflow = previous.overflow;
  root.style.paddingRight = previous.paddingRight;
}

/**
 * Holds the document's scroll for as long as `locked` is true.
 *
 * Exported so the other modal primitive in the kit — `Sheet`, which is a portal
 * of its own rather than a dialog — takes the same counted lock instead of a
 * second copy of it. Two independent locks would each restore on their own
 * schedule, and a sheet closing over an open dialog would hand the page back.
 */
function useDocumentScrollLock(locked: boolean) {
  React.useEffect(() => {
    if (!locked) return;
    acquireScrollLock();
    return releaseScrollLock;
  }, [locked]);
}

/**
 * How much of the viewport a dialog is allowed to take.
 *
 * `default` is the width every dialog in the app had before there was a
 * choice; `wide` is for a dialog whose content is a *layout* rather than a
 * message — a browsing grid beside a reference column, where two thirds of a
 * narrow box is two tiles across and unusable.
 *
 * `fullscreen` is the third kind: a dialog whose content *is* the viewport —
 * a picture the reader opened in order to look at it properly. It drops the
 * width cap entirely and takes the wrapper's full height, so a caller can
 * centre something inside the whole screen rather than inside a card. It is a
 * size on the primitive rather than a lightbox of its own precisely because
 * the portal, the backdrop, the z-layer and the one-dialog-answers-Escape
 * register are the parts that are easy to get subtly wrong, and there must go
 * on being exactly one answer to each.
 */
export type DialogSize = "default" | "wide" | "fullscreen";

const DIALOG_SIZE_CLASS: Record<DialogSize, string> = {
  default: "max-w-lg",
  wide: "max-w-6xl",
  // `h-full` is what the width caps do not need: the other two sizes are as
  // tall as their content, and this one has to hand its child the height to
  // centre a picture in.
  fullscreen: "h-full max-w-none",
};

/**
 * **The width is capped in two places, so it travels through context rather
 * than through a prop.** The portal's positioning wrapper caps it (that is what
 * centres the dialog and gives the backdrop something to sit behind) and
 * `DialogContent` caps it again (so a caller composing its own content still
 * gets the box). A `size` passed to one and not the other produces a dialog
 * that is wide in its layout and narrow in its card, which is why the two read
 * one value: `Dialog` publishes it and `DialogContent` consumes it. A caller
 * that wants a one-off width still overrides `DialogContent`'s class, exactly
 * as before — `cn` lets the later class win.
 */
const DialogSizeContext = React.createContext<DialogSize>("default");

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Width cap for both the portal wrapper and `DialogContent`. */
  size?: DialogSize;
  /**
   * The dialog's name when it shows no `DialogTitle` — a picture opened to be
   * looked at has no heading to point at. A rendered title names the dialog
   * instead, and wins over this if both are present.
   */
  "aria-label"?: string;
  children: React.ReactNode;
}

/**
 * **Escape closes one dialog — the one on top.**
 *
 * Every open dialog listens on `document`, because a dialog is a portal and
 * there is no focused subtree to hang the handler off. That is fine until two
 * are open at once, and then one keypress reaches both listeners and closes
 * both: a picker opened from inside a form dialog takes its host down with it,
 * and the parent loses the half-finished thing they were standing in front of.
 *
 * So the open dialogs are held in a module-level register, and a keypress is
 * answered by exactly one of them. Every other dialog sees the same event and
 * declines it.
 *
 * **Which one is on top is read from the tree, not from mount order.** Each
 * dialog publishes its nesting depth through context, so a dialog rendered
 * inside another's children is deeper by construction. Registration order
 * cannot answer this: React runs a child's effects before its parent's, so two
 * dialogs opening in the same commit would register inner-first and hand the
 * keypress to the outer one. Depth is a property of where the dialog *is*,
 * which is the thing the reader can see. Ties — two independent dialogs at the
 * same depth, which nothing in the app currently opens together — fall back to
 * the most recently registered, since that is the one that arrived over the
 * other.
 *
 * **Depth is not the same thing as paint order, and this is the one place that
 * could show.** Both portals mount at `z-50` into `document.body`, so what
 * paints on top is DOM insertion order — which for a *nested* pair agrees with
 * depth, because the inner dialog can only exist once the outer one has. Every
 * pair this app opens is nested, so the two orderings never disagree today. A
 * root-level dialog opened *over* an already-open nested one would be the
 * exception: it would paint on top and still not take Escape, because it is
 * shallower. That is latent rather than broken — no such stacking exists — and
 * it is deliberately not solved here, since comparing portal positions to
 * decide a keypress is real machinery for a case with no caller. If such a
 * stacking ever appears, this is the paragraph to come back to.
 *
 * A single dialog is unaffected: it is the only entry, so it is always the top.
 */
const DialogDepthContext = React.createContext(0);

interface DialogStackEntry {
  depth: number;
  close: () => void;
}

const openDialogs: DialogStackEntry[] = [];

function topmostDialog(): DialogStackEntry | null {
  let top: DialogStackEntry | null = null;
  // `>=` so a tie resolves to the last registered entry.
  for (const entry of openDialogs) {
    if (top === null || entry.depth >= top.depth) top = entry;
  }
  return top;
}

/**
 * **The panel names itself after the title and the description it actually
 * renders, and they tell it their ids.** A screen reader announces a dialog by
 * its `aria-labelledby` and `aria-describedby`, which have to point at ids the
 * panel cannot know when it renders: the title and description render below it,
 * a caller may hand either one an id of its own, and either may be absent. So
 * each of them registers the id it rendered with, through this context, from a
 * layout effect, and the panel lists every id registered — a dialog with two
 * description paragraphs is described by both, in the order they mount.
 *
 * **The registry writes the two attributes straight onto the panel rather than
 * through React state**, because of when the panel takes focus. A screen
 * reader reads the name at the moment focus lands, so the panel has to carry
 * it by then; state set from a child's layout effect only reaches the DOM in
 * the *next* commit, after the panel's own layout effect has already moved
 * focus. A child's layout effects run before its parent's, so a direct write
 * from the registration lands first. React renders neither attribute, so it
 * never overwrites the write.
 *
 * Null outside a dialog: a title or description rendered on its own registers
 * nowhere.
 */
type DialogLabelKind = "title" | "description";

/** Lists an id on the panel; the returned function takes it off again. */
type RegisterDialogLabel = (kind: DialogLabelKind, id: string) => () => void;

const DialogLabellingContext = React.createContext<RegisterDialogLabel | null>(null);

const LABEL_ATTRIBUTE: Record<DialogLabelKind, string> = {
  title: "aria-labelledby",
  description: "aria-describedby",
};

function createDialogLabelling(): {
  register: RegisterDialogLabel;
  /** The panel's ref: the element arrives after the children's effects run. */
  attach: (panel: HTMLDivElement | null) => void;
  /** The panel element, once attached — for the focus move. */
  attached: () => HTMLDivElement | null;
} {
  const entries: { kind: DialogLabelKind; id: string }[] = [];
  let element: HTMLDivElement | null = null;

  const write = () => {
    if (element === null) return;
    for (const kind of ["title", "description"] as const) {
      const ids = entries.filter((entry) => entry.kind === kind).map((entry) => entry.id);
      if (ids.length === 0) element.removeAttribute(LABEL_ATTRIBUTE[kind]);
      else element.setAttribute(LABEL_ATTRIBUTE[kind], ids.join(" "));
    }
  };

  return {
    register: (kind, id) => {
      const entry = { kind, id };
      entries.push(entry);
      write();
      return () => {
        entries.splice(entries.indexOf(entry), 1);
        write();
      };
    },
    // On the first commit the panel's ref attaches after every registration
    // below it has run, so this write is the one that labels a fresh panel.
    attach: (panel) => {
      element = panel;
      write();
    },
    attached: () => element,
  };
}

/** Registers the id a title or description rendered with on its dialog's panel. */
function useDialogLabel(kind: DialogLabelKind, id: string) {
  const register = React.useContext(DialogLabellingContext);
  React.useLayoutEffect(() => register?.(kind, id), [register, kind, id]);
}

/**
 * The box a dialog's content sits in, and the element assistive technology
 * meets as the dialog: `role="dialog"`, modal, named and described by what it
 * renders.
 *
 * **It exists only while the dialog is open**, which is what gives each opening
 * its own opener, its own registry and its own focus move without anything to
 * reset on close.
 *
 * **Focus goes in on open and back out on close.** A keyboard or screen-reader
 * user left on the control behind the scrim is told nothing happened. So on
 * open the panel takes focus itself — unless something inside already holds
 * it, which is a control the caller marked `autoFocus` (React focuses those
 * during the commit, ahead of every effect) and is the better place to land.
 * On close, focus returns to whatever held it when the dialog opened, as long
 * as that element is still in the document.
 *
 * **The opener is read while the panel first renders**, the last moment before
 * the commit. An effect would be too late: by then `autoFocus` has already
 * moved focus inside, and the opener would be read as the dialog's own button.
 *
 * **The return is a passive effect's cleanup**, which React runs after the DOM
 * has gone and from the outermost component inwards. So a nested dialog closing
 * alone hands focus back to the control inside the outer one that opened it,
 * and a pair closing together hands it to the outer one's opener — the inner
 * one's opener has left the document by then and is skipped. The restore does
 * not scroll: the opener was on screen when pressed and the page is still
 * scroll-locked, and a plain `focus()` can still scroll an opener under
 * scroll-padding (a sticky header, the bottom tab bar) or inside an inner
 * scroller — moving an element that survived the dialog.
 *
 * **Two known gaps.** A nested pair mounting already open ends with focus on
 * the outer panel: the inner one's focus move runs first, and the outer one's
 * cannot see it, since the inner panel is a portal outside it. And if one
 * dialog closes and a sibling opens in the same commit — a step handing off to
 * the next — the closing one's restore runs after the opening one's focus move
 * and pulls focus back to the first opener. No caller does either today.
 *
 * **The element focused on open is remembered**, so a second run of the open
 * effect (React's development double-invoke, which returns focus to the opener
 * between the two runs) lands on the same element rather than mistaking the
 * opener for "nothing inside" and taking focus off an `autoFocus` control.
 *
 * Its outline is suppressed, as SOG-UI's own heading does for a focus target
 * that only ever receives focus from code: it is a landing point, not a control
 * the reader can operate, and a ring around the whole dialog would read as one.
 * Tabbing out of the dialog is not trapped.
 */
function DialogPanel({
  size,
  ariaLabel,
  children,
}: {
  size: DialogSize;
  ariaLabel: string | undefined;
  children: React.ReactNode;
}) {
  const [{ register, attach, attached }] = React.useState(createDialogLabelling);
  const [opener] = React.useState(() => document.activeElement);
  const landedOn = React.useRef<HTMLElement | null>(null);

  React.useLayoutEffect(() => {
    const panel = attached();
    // The panel's ref attaches before this effect runs, every time it runs.
    if (panel === null) throw new Error("the dialog panel was not attached");
    if (landedOn.current === null) {
      const active = document.activeElement;
      landedOn.current =
        active instanceof HTMLElement && panel.contains(active) ? active : panel;
    }
    landedOn.current.focus();
  }, [attached]);

  React.useEffect(
    () => () => {
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    },
    [opener]
  );

  return (
    <DialogLabellingContext.Provider value={register}>
      <div
        ref={attach}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        tabIndex={-1}
        className={cn("relative z-50 w-full focus:outline-none", DIALOG_SIZE_CLASS[size])}
      >
        {children}
      </div>
    </DialogLabellingContext.Provider>
  );
}

function Dialog({
  open,
  onOpenChange,
  size = "default",
  "aria-label": ariaLabel,
  children,
}: DialogProps) {
  const depth = React.useContext(DialogDepthContext);
  useDocumentScrollLock(open);
  // The register entry has to outlive a re-render with a new `onOpenChange`
  // identity — re-registering would move this dialog to the end of the array
  // and change who wins a tie, for no reason the reader could see. So the
  // handler is read through a ref and the entry is created once per open.
  const onOpenChangeRef = React.useRef(onOpenChange);
  React.useEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  });

  React.useEffect(() => {
    if (!open) return;
    const entry: DialogStackEntry = {
      depth,
      close: () => onOpenChangeRef.current(false),
    };
    openDialogs.push(entry);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (topmostDialog() !== entry) return;
      entry.close();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      // By identity, not by popping: a dialog can close from the middle of the
      // register (the host of an open picker unmounting, a route change), and
      // popping would evict somebody else's entry.
      const index = openDialogs.indexOf(entry);
      if (index !== -1) openDialogs.splice(index, 1);
    };
  }, [open, depth]);

  if (!open) return null;

  return createPortal(
    <DialogDepthContext.Provider value={depth + 1}>
      <DialogSizeContext.Provider value={size}>
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          // **A submit inside a dialog never reaches the page behind it**, and
          // the portal is the reason that is not already true.
          //
          // The DOM node moves to `document.body`, so a *browser* can never
          // submit a host form from in here. React can: it dispatches on the
          // tree it rendered, not the one the browser laid out, and in that
          // tree the dialog is still a child of whatever opened it. So a dialog
          // carrying a `<form>` of its own, opened from inside another form,
          // hands its submit straight to that form's `onSubmit` —
          // indistinguishable from the user pressing the page's own Save.
          //
          // Not hypothetical: naming a new site from the product form's site
          // picker saved the product — with the *old* site, since the pick
          // lands a round trip later — and navigated off the edit page while
          // the create request was still in the air. `preventDefault` in the
          // inner handler does not touch it; that cancels the browser's default
          // action, and the host's handler is another React listener on the
          // same event.
          //
          // **It is contained here rather than in each dialog** because the
          // trap belongs to portals rather than to any one dialog: it fails
          // silently, only when a dialog is opened from inside a form, and the
          // dialog's author is rarely the person who chose to mount it there.
          // One line at the portal's own root makes the class impossible for
          // every dialog, present and future, and it can cost nothing
          // legitimate — a form inside a dialog is by definition the dialog's
          // own, and every handler *within* the dialog still runs, since those
          // sit below this node rather than above it. `Sheet` carries the same
          // line for the same reason.
          onSubmit={(event) => event.stopPropagation()}
        >
          <div
            className="fixed inset-0 bg-scrim"
            onClick={() => onOpenChange(false)}
          />
          <DialogPanel size={size} ariaLabel={ariaLabel}>
            {children}
          </DialogPanel>
        </div>
      </DialogSizeContext.Provider>
    </DialogDepthContext.Provider>,
    document.body
  );
}

function DialogContent({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  const size = React.useContext(DialogSizeContext);
  return (
    <div
      className={cn(
        "w-full rounded-lg border border-border bg-card p-6 shadow-lg",
        DIALOG_SIZE_CLASS[size],
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * Where a dialog title's lines sit when its call site does not say.
 *
 * **It travels through context because the header decides it.** A header
 * centres its words on a phone and starts them from `md`, and a heading states
 * its own alignment rather than inheriting one, so a title inside a header has
 * to be told what the header is doing; a title set straight into the content,
 * with no header around it, starts at every width like the content does.
 */
type DialogTitleAlign = "start" | "center-narrow";

const DialogTitleAlignContext = React.createContext<DialogTitleAlign>("start");

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <DialogTitleAlignContext.Provider value="center-narrow">
      <div
        className={cn("flex flex-col space-y-1.5 text-center md:text-left", className)}
        {...props}
      />
    </DialogTitleAlignContext.Provider>
  );
}

interface DialogTitleProps {
  children: React.ReactNode;
  /**
   * For `aria-labelledby` on a control the title also names. Without one the
   * title takes a generated id; the dialog points at whichever it renders.
   */
  id?: string;
  /**
   * Overrides the header's alignment — for a header that starts its words at
   * every width, or a title that sits in a row beside an icon.
   */
  align?: DialogTitleAlign;
}

/**
 * The dialog's title: an `h2`, because a dialog is a new layer above the page
 * and its title is that layer's first region, at the `card-title` step because
 * a dialog is an object rather than a page.
 */
function DialogTitle({ children, id, align }: DialogTitleProps) {
  const headerAlign = React.useContext(DialogTitleAlignContext);
  const generatedId = React.useId();
  const renderedId = id ?? generatedId;
  useDialogLabel("title", renderedId);
  return (
    <Heading level={2} step="card-title" id={renderedId} align={align ?? headerAlign}>
      {children}
    </Heading>
  );
}

function DialogDescription({
  className,
  id,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  const generatedId = React.useId();
  const renderedId = id ?? generatedId;
  useDialogLabel("description", renderedId);
  return (
    <p
      id={renderedId}
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      // The app-wide button order rule (`src/CLAUDE.md`, "Button Order"):
      // affirmative on the right in a row, on top in a stack. Footers are
      // authored DOM-order [negative, …, affirmative], and this one class list
      // places them both ways — `sm:flex-row sm:justify-end` reads left→right
      // with the affirmative last (rightmost), and `flex-col-reverse` stacks
      // that same last child on top. `gap-2` (not `space-x`) so the stacked
      // mobile buttons get vertical spacing too.
      className={cn(
        "mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  useDocumentScrollLock,
};
