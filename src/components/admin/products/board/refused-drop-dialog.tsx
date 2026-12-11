"use client";

import { useTranslations } from "next-intl";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface RefusedDropDialogProps {
  title: string;
  /** Why the drop wrote nothing, in the admin's words. */
  description: string;
  /** The way forward, where the admin has one to take outside the board. */
  nextStep?: string;
  onClose: () => void;
}

/**
 * Says why a card let go on the board moved nothing — the one dialog every
 * board explains a refused drop with, whichever side refused it: the adapter's
 * own rules, before anything is written, or the database, after.
 *
 * Acknowledge-only by design: nothing was written and there is no "do it
 * anyway". The card is back where it was, and the dialog names why.
 */
export function RefusedDropDialog({
  title,
  description,
  nextStep,
  onClose,
}: RefusedDropDialogProps) {
  const t = useTranslations("admin.products.board.refusedDrop");

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {/* The way forward, not a second warning — so the alert's edge and its
            glyph carry the warning tone and the sentence is read through. */}
        {nextStep !== undefined && (
          <Alert variant="warning" className="mt-4">
            <AlertDescription>{nextStep}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button onClick={onClose}>{t("acknowledge")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
