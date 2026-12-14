-- One payment per Stripe invoice, by the database rather than by a check
-- before the insert. The webhook records a subscription invoice's payment from
-- two events — invoice.paid, and the update that takes a subscription out of a
-- pause, for the resumption invoice Stripe sends no invoice.paid for — each
-- under its own event id, and each asking first whether the invoice is
-- recorded. Two processed at once both find it unrecorded, and the event id's
-- UNIQUE lets both rows in: the revenue counted twice. Production and staging
-- held no invoice id twice when this was written, so the index builds there.
--
-- It replaces the plain partial index on the column, which it covers.

DROP INDEX public.idx_payments_invoice;

CREATE UNIQUE INDEX uq_payments_invoice ON public.payments USING btree (stripe_invoice_id) WHERE (stripe_invoice_id IS NOT NULL);

COMMENT ON COLUMN public.payments.stripe_invoice_id IS 'The Stripe invoice the payment settled: on every subscription invoice recorded (a renewal, a resumption after a pause, and the checkout that started a subscription), and on a one-off checkout only when Stripe raised an invoice for it. NULL otherwise. Unique where set (uq_payments_invoice): one invoice is one payment, so the webhook''s two recorders of a subscription invoice — invoice.paid and the update leaving a pause — meeting at once record it once, the second answering 23505, which the webhook reads as already recorded.';
