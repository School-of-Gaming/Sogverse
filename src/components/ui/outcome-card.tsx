import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Heading } from "@sog/ui";

import { cn } from "@/lib/cn";

/** What the mark says, by meaning: a plain state, a press that worked, or a warm word. */
const TONE = {
  quiet: "text-muted-foreground",
  success: "text-success",
  act: "text-act",
} as const;

/**
 * **Where a page ends up**: a mark, a title, a sentence, and at most the one
 * or two things to do next — an answer given, a link already spent, a state
 * with nothing left to ask. It is the whole of a page of its own, centred on
 * it, so its title is the page's `h1`.
 *
 * The card owns the look, so every page that ends this way ends the same way:
 * the mark's size, the centred column and its width, and the actions, which
 * fill the column's width and stack in the house order (the negative first in
 * the DOM, the affirmative last and on top). A host hands it the icon and its
 * tone, the words, and the actions as bare buttons or links.
 */
export function OutcomeCard({
  icon: Icon,
  tone = "quiet",
  title,
  body,
  actions,
}: {
  icon: LucideIcon;
  tone?: keyof typeof TONE;
  title: string;
  body: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center">
      <Icon className={cn("h-12 w-12", TONE[tone])} aria-hidden />
      <div className="space-y-2">
        <Heading level={1} step="section" align="center">
          {title}
        </Heading>
        <p className="text-muted-foreground">{body}</p>
      </div>
      {actions !== undefined && (
        <div className="flex w-full flex-col-reverse gap-2">{actions}</div>
      )}
    </div>
  );
}
