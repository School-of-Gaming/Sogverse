-- A parent cancels an enrolment from My SOG, and may say why.
--
-- One door for every seat the parent holds. A seat with no live subscription
-- (a free product, a municipality contract, a comped seat, a camp or event
-- paid once) ends at once through end_participation with the new end reason
-- parent_left. A seat with a live subscription does not end here: the parent
-- is sent to Stripe's portal to cancel it, and the subscription-deleted
-- webhook ends the seat as it always has. Either way the parent's reason and
-- comment, when given, are kept in leaving_feedback.

ALTER TYPE public.participation_end_reason ADD VALUE 'parent_left';

COMMENT ON TYPE public.participation_end_reason IS 'Why a seat ended. subscription_cancelled: its Stripe subscription was deleted (customer.subscription.deleted), whether the family cancelled in the portal or Stripe gave up on the payments. admin_removed: an admin took the seat away (admin_remove_participation). parent_left: the parent who holds the seat cancelled it from My SOG, on a seat with no live subscription to cancel (cancel_my_enrolment).';

CREATE TYPE public.leaving_reason AS ENUM (
  'too_expensive',
  'no_time',
  'schedule_doesnt_fit',
  'lost_interest',
  'too_demanding',
  'friends_left',
  'not_good_enough',
  'too_far',
  'gedu_mismatch',
  'moving_away',
  'not_what_we_expected',
  'moving_to_another_club',
  'other'
);

COMMENT ON TYPE public.leaving_reason IS 'The reasons a parent picks from when cancelling an enrolment, stored on leaving_feedback.';

CREATE TABLE public.leaving_feedback (
  id uuid DEFAULT gen_random_uuid() NOT NULL,
  participation_id uuid NOT NULL,
  reason public.leaving_reason,
  comment text,
  given_by uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT leaving_feedback_pkey PRIMARY KEY (id),
  CONSTRAINT leaving_feedback_participation_id_fkey FOREIGN KEY (participation_id)
    REFERENCES public.participations(id) ON DELETE CASCADE,
  CONSTRAINT leaving_feedback_given_by_fkey FOREIGN KEY (given_by)
    REFERENCES public.profiles(id) ON DELETE SET NULL,
  CONSTRAINT chk_leaving_feedback_says_something CHECK (reason IS NOT NULL OR comment IS NOT NULL),
  CONSTRAINT chk_leaving_feedback_comment_length CHECK (comment IS NULL OR char_length(comment) BETWEEN 1 AND 2000)
);

CREATE INDEX idx_leaving_feedback_participation ON public.leaving_feedback USING btree (participation_id);

COMMENT ON TABLE public.leaving_feedback IS 'Why a family left: the reason and comment a parent gave when cancelling an enrolment, one row per time they gave one. A known gap, accepted because it is rare: on a monthly club the answer is written before the parent reaches the billing page, so a parent who tries again after that page failed to open, who backs out of it and cancels later, or who cancels from two tabs leaves more than one row for the same seat, and nothing merges them. Kept apart from participations because it is a different fact: end_reason records how a seat ended, this records why the family says they left, and for a subscription it is given before the seat ends, which may never happen if the parent changes their mind in the portal. participations is also read by gamers and gedus, and this is for admins alone. Written only by cancel_my_enrolment, and only when the parent gave a reason or a comment (chk_leaving_feedback_says_something); readable by admins, writable by no Data API role.';
COMMENT ON COLUMN public.leaving_feedback.participation_id IS 'The seat the parent was cancelling. Its product and family are read through it; the row goes with the seat when the seat is erased.';
COMMENT ON COLUMN public.leaving_feedback.reason IS 'The reason the parent picked, or NULL when they picked none and wrote a comment.';
COMMENT ON COLUMN public.leaving_feedback.comment IS 'What the parent wrote, trimmed, at most 2000 characters; NULL when they wrote nothing, never an empty string.';
COMMENT ON COLUMN public.leaving_feedback.given_by IS 'The parent who gave the feedback, from auth.uid() inside cancel_my_enrolment and never from a caller. ON DELETE SET NULL rather than cascading: the seat already says which family it was, and the feedback stays the family''s answer if the account that typed it is removed while the seat is not. NULL therefore means that account has since been removed, never unknown at the time.';
COMMENT ON COLUMN public.leaving_feedback.created_at IS 'When the feedback was given, stamped by the server.';

ALTER TABLE public.leaving_feedback ENABLE ROW LEVEL SECURITY;

CREATE POLICY admins_read_leaving_feedback ON public.leaving_feedback
  FOR SELECT TO authenticated
  USING ((SELECT public.is_admin()));

GRANT SELECT ON TABLE public.leaving_feedback TO authenticated;
GRANT ALL ON TABLE public.leaving_feedback TO service_role;

CREATE FUNCTION public.cancel_my_enrolment(
  p_participation_id uuid,
  p_reason public.leaving_reason DEFAULT NULL,
  p_comment text DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_uid          uuid;
  v_product_id   uuid;
  v_status       public.participation_status;
  v_comment      text;
  v_sub_id       text;
  v_customer_id  text;
  v_sub_status   text;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Keyed to the adult who holds the seat (customer_id: a child's parent, or
  -- the adult on their own seat), never to the row's existence: someone
  -- else's seat is answered exactly like one that never existed.
  SELECT product_id INTO v_product_id
    FROM public.participations
   WHERE id = p_participation_id
     AND customer_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- The product before the seat: the lock order every seat writer follows.
  PERFORM 1 FROM public.products WHERE id = v_product_id FOR UPDATE;

  -- Re-read under the lock: an admin removal or a subscription ending can land
  -- between the read above and the lock.
  SELECT status INTO v_status
    FROM public.participations
   WHERE id = p_participation_id
     AND customer_id = v_uid;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('kind', 'not_found');
  END IF;

  -- Only a held seat is cancelled here. A place in line has its own leave, and
  -- an ended seat has nothing left to cancel.
  IF v_status <> 'active'::public.participation_status THEN
    RETURN jsonb_build_object('kind', 'not_active', 'status', v_status::text);
  END IF;

  -- A live subscription is one that can still bill: any status but cancelled,
  -- the predicate admin_remove_participation and demote_to_waitlist share. A
  -- dunning-dead one is stored cancelled and bills nobody, so its seat ends
  -- here like a free one.
  SELECT stripe_subscription_id, stripe_customer_id, status
    INTO v_sub_id, v_customer_id, v_sub_status
    FROM public.family_subscriptions
   WHERE participation_id = p_participation_id
     AND status <> 'cancelled';

  -- A seat bought through a subscription Checkout whose subscription row has
  -- not landed yet: the webhook confirms the seat first and writes the row
  -- after. Ending it now would leave the subscription that arrives next
  -- billing a family whose seat is over, so the parent is asked to try again.
  IF v_sub_id IS NULL AND EXISTS (
    SELECT 1
      FROM public.participations p
      JOIN public.bookings b ON b.id = p.booking_id
     WHERE p.id = p_participation_id
       AND b.purchase_shape = 'subscription_monthly'
       AND NOT EXISTS (
         SELECT 1 FROM public.family_subscriptions fs
          WHERE fs.participation_id = p_participation_id
       )
  ) THEN
    RETURN jsonb_build_object('kind', 'subscription_pending');
  END IF;

  v_comment := NULLIF(btrim(p_comment), '');
  IF p_reason IS NOT NULL OR v_comment IS NOT NULL THEN
    INSERT INTO public.leaving_feedback (participation_id, reason, comment, given_by)
    VALUES (p_participation_id, p_reason, v_comment, v_uid);
  END IF;

  -- The seat stays until Stripe says the subscription is gone; the caller
  -- sends the parent to the portal to cancel it.
  IF v_sub_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'kind', 'subscription',
      'stripe_subscription_id', v_sub_id,
      'stripe_customer_id', v_customer_id,
      'subscription_status', v_sub_status
    );
  END IF;

  PERFORM public.end_participation(p_participation_id, 'parent_left');

  RETURN jsonb_build_object('kind', 'ended', 'product_id', v_product_id);
END;
$$;

COMMENT ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) IS 'A parent cancels a seat they hold, from My SOG. Crosses the grant lock on participations and leaving_feedback for the adult the seat belongs to (customer_id = auth.uid()); a seat that is not theirs, or not there, answers kind=not_found alike. Under the product lock: a seat that is not active answers kind=not_active with its status and changes nothing. A seat bought through a subscription Checkout whose subscription row has not arrived yet answers kind=subscription_pending and changes nothing. Otherwise the reason and comment (trimmed, empty as none) are written to leaving_feedback when either is given, and then: a seat with a live subscription (any family_subscriptions status but cancelled) is left as it is and answers kind=subscription with stripe_subscription_id, stripe_customer_id and subscription_status, for the caller to open the portal on; any other seat ends through end_participation with reason parent_left and answers kind=ended with product_id. Calls nothing outside the database.';

REVOKE EXECUTE ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_my_enrolment(p_participation_id uuid, p_reason public.leaving_reason, p_comment text) TO service_role;

COMMENT ON FUNCTION public.admin_remove_participation(p_product_id uuid, p_participation_id uuid) IS 'Admin-gated un-enrollment. Refuses a participation that is not on the named product, or one with a LIVE Stripe subscription — a family_subscriptions row whose status is anything but ''cancelled'' — which must be cancelled through Stripe first, or ending the seat would leave it billing; otherwise delegates to end_participation with reason admin_removed, which ends a held seat (keeping the row and its group) and deletes a waitlisted row. A dunning-dead subscription is stored as ''cancelled'' and does NOT refuse: counting it would leave the seat with no admin exit. Product type is not consulted.';
