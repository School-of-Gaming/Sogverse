import { describe, expect, it } from "vitest";
import { StrictMode, useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * **Every dialog is a dialog to assistive technology, named by what it shows,
 * and it takes focus in and gives it back.**
 *
 * The primitive portals its panel into `document.body`, so nothing about the
 * markup a caller writes says "this is a modal layer" — the panel has to. These
 * pin the parts a caller now gets without asking: the role, the modal flag, the
 * name and description pointing at the title and description actually rendered
 * (whatever id they rendered with), a label for a dialog with no title, focus
 * moving into the panel on open (and staying on a control the caller
 * autofocused), and focus going back to the opener on close — the inner opener,
 * for a nested pair — unless the caller or another dialog has already taken it.
 *
 * **One case is about timing rather than markup**: a screen reader announces the
 * dialog's name as focus lands on it, so the panel has to be labelled *at* that
 * moment, not a commit later. It is read from a focus listener, which sees the
 * panel exactly as it stood when focus arrived.
 */

/** The text an id-list attribute points at, read the way a screen reader would. */
function referencedText(element: Element, attribute: string): string | null {
  const ids = element.getAttribute(attribute);
  if (ids === null) return null;
  return ids
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

/** A page with a button that opens a dialog, which is how every caller opens one. */
function Opener({
  children,
}: {
  children: (close: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        open
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        {children(() => setOpen(false))}
      </Dialog>
    </>
  );
}

/** Clicks the opener, which also focuses it — as a real click would. */
function openFrom(name: string): HTMLElement {
  const opener = screen.getByRole("button", { name });
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

describe("the dialog's role and name", () => {
  it("is a modal dialog named by its title and described by its description", () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Remove the gamer</DialogTitle>
          <DialogDescription>Their sessions stay on record.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "Remove the gamer" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(referencedText(dialog, "aria-labelledby")).toBe("Remove the gamer");
    expect(referencedText(dialog, "aria-describedby")).toBe(
      "Their sessions stay on record.",
    );
  });

  it("is described by none when it shows no description", () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>How to join</DialogTitle>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole("dialog").hasAttribute("aria-describedby")).toBe(false);
  });

  it("is described by every description paragraph it shows", () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle>Locked</DialogTitle>
          <DialogDescription>What is locked.</DialogDescription>
          <DialogDescription>Why it is.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(referencedText(screen.getByRole("dialog"), "aria-describedby")).toBe(
      "What is locked. Why it is.",
    );
  });

  it("points at the id a caller gave the title and the description", () => {
    render(
      <Dialog open onOpenChange={() => {}}>
        <DialogContent>
          <DialogTitle id="caller-title">Add a gamer</DialogTitle>
          <DialogDescription id="caller-description">Who plays.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-labelledby")).toBe("caller-title");
    expect(dialog.getAttribute("aria-describedby")).toBe("caller-description");
  });

  it("takes its name from aria-label when it shows no title", () => {
    render(
      <Dialog open onOpenChange={() => {}} aria-label="Photo 2 of 3">
        <p>a picture</p>
      </Dialog>,
    );

    const dialog = screen.getByRole("dialog", { name: "Photo 2 of 3" });
    expect(dialog.hasAttribute("aria-labelledby")).toBe(false);
  });

  it("drops the name when the title goes away while open", () => {
    function Toggling() {
      const [titled, setTitled] = useState(true);
      return (
        <Dialog open onOpenChange={() => {}}>
          {titled && <DialogTitle>Loaded</DialogTitle>}
          <button type="button" onClick={() => setTitled(false)}>
            untitle
          </button>
        </Dialog>
      );
    }
    render(<Toggling />);
    expect(screen.getByRole("dialog").hasAttribute("aria-labelledby")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "untitle" }));
    expect(screen.getByRole("dialog").hasAttribute("aria-labelledby")).toBe(false);
  });
});

describe("focus", () => {
  it("moves into the panel on open, already labelled when it lands", () => {
    render(
      <Opener>
        {() => (
          <DialogContent>
            <DialogTitle>Confirm</DialogTitle>
            <DialogDescription>Nothing is undone.</DialogDescription>
          </DialogContent>
        )}
      </Opener>,
    );

    // What the panel carried at the instant focus arrived, not afterwards.
    const atFocus: { labelledBy: string | null; describedBy: string | null }[] = [];
    const record = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (event.target.getAttribute("role") !== "dialog") return;
      atFocus.push({
        labelledBy: referencedText(event.target, "aria-labelledby"),
        describedBy: referencedText(event.target, "aria-describedby"),
      });
    };
    document.addEventListener("focusin", record);
    try {
      openFrom("open");
    } finally {
      document.removeEventListener("focusin", record);
    }

    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    expect(atFocus).toEqual([
      { labelledBy: "Confirm", describedBy: "Nothing is undone." },
    ]);
  });

  it("leaves focus on a control the caller autofocused", () => {
    render(
      <Opener>
        {(close) => (
          <DialogContent>
            <DialogTitle>Locked</DialogTitle>
            <button type="button" autoFocus onClick={close}>
              OK
            </button>
          </DialogContent>
        )}
      </Opener>,
    );

    openFrom("open");

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "OK" }));
  });

  // Development runs every effect twice, handing focus back to the opener in
  // between; the second run must land on the same control, not on the panel.
  it("leaves focus on the autofocused control under StrictMode too", () => {
    render(
      <StrictMode>
        <Opener>
          {(close) => (
            <DialogContent>
              <DialogTitle>Locked</DialogTitle>
              <button type="button" autoFocus onClick={close}>
                OK
              </button>
            </DialogContent>
          )}
        </Opener>
      </StrictMode>,
    );

    const opener = openFrom("open");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "OK" }));

    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to the opener on close", () => {
    render(
      <Opener>
        {(close) => (
          <DialogContent>
            <DialogTitle>Confirm</DialogTitle>
            <button type="button" onClick={close}>
              done
            </button>
          </DialogContent>
        )}
      </Opener>,
    );

    const opener = openFrom("open");
    fireEvent.click(screen.getByRole("button", { name: "done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to the opener on Escape", () => {
    render(
      <Opener>
        {() => (
          <DialogContent>
            <DialogTitle>Confirm</DialogTitle>
          </DialogContent>
        )}
      </Opener>,
    );

    const opener = openFrom("open");
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to the control inside the outer dialog when the inner one closes", () => {
    function Nested() {
      const [inner, setInner] = useState(false);
      return (
        <Opener>
          {() => (
            <DialogContent>
              <DialogTitle>Outer</DialogTitle>
              <button type="button" onClick={() => setInner(true)}>
                open inner
              </button>
              <Dialog open={inner} onOpenChange={setInner}>
                <DialogContent>
                  <DialogTitle>Inner</DialogTitle>
                  <button type="button" onClick={() => setInner(false)}>
                    close inner
                  </button>
                </DialogContent>
              </Dialog>
            </DialogContent>
          )}
        </Opener>
      );
    }
    render(<Nested />);

    const outerOpener = openFrom("open");
    const innerOpener = openFrom("open inner");
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Inner" }));

    fireEvent.click(screen.getByRole("button", { name: "close inner" }));
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(document.activeElement).toBe(innerOpener);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(outerOpener);
  });

  it("returns focus to the outer opener when a nested pair closes together", () => {
    function Nested() {
      const [inner, setInner] = useState(false);
      return (
        <Opener>
          {(closeOuter) => (
            <DialogContent>
              <DialogTitle>Outer</DialogTitle>
              <button type="button" onClick={() => setInner(true)}>
                open inner
              </button>
              <Dialog open={inner} onOpenChange={setInner}>
                <DialogContent>
                  <DialogTitle>Inner</DialogTitle>
                  <button type="button" onClick={closeOuter}>
                    close both
                  </button>
                </DialogContent>
              </Dialog>
            </DialogContent>
          )}
        </Opener>
      );
    }
    render(<Nested />);

    const outerOpener = openFrom("open");
    openFrom("open inner");
    fireEvent.click(screen.getByRole("button", { name: "close both" }));

    // The inner opener left the document with the outer dialog, so it is
    // skipped rather than focused on its way out.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(outerOpener);
  });

  // Safari's click never focuses a button, so a gallery's opener is whatever
  // held focus before the thumbnail was pressed; the gallery focuses the
  // thumbnail itself, and that has to survive the restore.
  it("leaves focus where the caller put it on close", () => {
    function Returning() {
      const [open, setOpen] = useState(false);
      const target = useRef<HTMLButtonElement>(null);
      return (
        <>
          <button type="button">composer</button>
          <button type="button" ref={target} onClick={() => setOpen(true)}>
            thumbnail
          </button>
          <Dialog
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) target.current?.focus();
            }}
          >
            <DialogContent>
              <DialogTitle>Photo</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Returning />);

    const composer = screen.getByRole("button", { name: "composer" });
    composer.focus();
    fireEvent.click(screen.getByRole("button", { name: "thumbnail" }));
    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(composer.isConnected).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "thumbnail" }),
    );
  });

  it("leaves focus in a dialog that opens as another closes", () => {
    function Steps() {
      const [step, setStep] = useState<"none" | "first" | "second">("none");
      return (
        <>
          <button type="button" onClick={() => setStep("first")}>
            start
          </button>
          <Dialog open={step === "first"} onOpenChange={() => setStep("none")}>
            <DialogContent>
              <DialogTitle>First</DialogTitle>
              <button type="button" onClick={() => setStep("second")}>
                next
              </button>
            </DialogContent>
          </Dialog>
          <Dialog open={step === "second"} onOpenChange={() => setStep("none")}>
            <DialogContent>
              <DialogTitle>Second</DialogTitle>
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Steps />);

    openFrom("start");
    fireEvent.click(screen.getByRole("button", { name: "next" }));

    expect(screen.queryByRole("dialog", { name: "First" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Second" }));
  });
});
