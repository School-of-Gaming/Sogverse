"use client";

import { useRef } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CancelEnrollmentResponse } from "@/services/enrollments/enrollments.contracts";
import {
  CancelEnrolmentForm,
  type CancelEnrolmentFeedback,
  type CancelEnrolmentPlace,
} from "./CancelEnrolmentForm";

/**
 * "Cancel enrolment" as My SOG opens it: the shared cancel form
 * (`CancelEnrolmentForm`, which holds every word, field and outcome) in a
 * dialog's frame. Every way out of the form closes the dialog — keeping the
 * place, the confirmation's button, and a seat that turned out to be no longer
 * one to cancel.
 *
 * **Hosted by the page, not by the card that opens it.** The cancel's refetch
 * takes the `⋯` off the card on `ended`, and the whole card (and, on a
 * reader's last seat, their section) on a trial's `booking_cancelled` — so a
 * dialog mounted inside the card would vanish before its confirmation could be
 * read. Whoever renders it holds a snapshot of the place taken when it opened.
 *
 * **Not the shared confirm dialog**, because it carries form content: the
 * fields are disabled by the same committing flag as the buttons, so the form
 * keeps the flag and this frame only reads it, to refuse the two close paths
 * the primitive owns (backdrop, Escape) while the request is in the air.
 */
export function CancelEnrolmentDialog({
  open,
  onOpenChange,
  place,
  onCancel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  place: CancelEnrolmentPlace;
  /**
   * The cancel, resolving with the server's answer once the reads that follow
   * it have settled.
   */
  onCancel: (feedback: CancelEnrolmentFeedback) => Promise<CancelEnrollmentResponse>;
}) {
  /**
   * Whether the request is in the air — out here, because the dialog's own
   * close paths have to be refused while it is, and the form, which raises
   * it, unmounts on close.
   */
  const committingRef = useRef(false);
  /** Closes past the committing guard — for the ways out the form decides. */
  const close = () => onOpenChange(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (committingRef.current) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[90svh] overflow-y-auto">
        <CancelEnrolmentForm
          place={place}
          onCancel={onCancel}
          onDismiss={close}
          onDone={close}
          onNothingToCancel={close}
          committingRef={committingRef}
        >
          {({ title, description, body, actions }) => (
            <>
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription>{description}</DialogDescription>
              </DialogHeader>
              {body}
              <DialogFooter>{actions}</DialogFooter>
            </>
          )}
        </CancelEnrolmentForm>
      </DialogContent>
    </Dialog>
  );
}
