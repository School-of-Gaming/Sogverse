--
-- Name: waitlist_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.waitlist_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    booking_id uuid,
    waitlisted_at timestamp with time zone NOT NULL,
    seat_offer_sent_at timestamp with time zone,
    seat_offer_expiry_notified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    session_date date,
    CONSTRAINT chk_waitlist_entries_offer_notice_needs_offer CHECK (((seat_offer_expiry_notified_at IS NULL) OR (seat_offer_sent_at IS NOT NULL)))
);


--
-- Name: TABLE waitlist_entries; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.waitlist_entries IS 'A place in a product''s waitlist: a participant waiting for a seat, holding none. On a product that sells seats by session a place waits for one date (session_date), and each date is its own line; on any other product the product is one line. A line is ordered by waitlisted_at, then id. An entry is deleted when it leaves the line — the family leaves or declines an offer, an admin promotes or removes it, the family accepts an offer, or the waitlist is turned off — and its history goes with it. A demoted seat ends and files an entry in its place. An entry whose date''s session has ended is dead: every reader of the line asks waitlist_entry_is_open, and the participant''s next join, booking or enrolment deletes it (drop_dead_waitlist_entry). One entry per (product, participant), and none while the participant holds a seat on the product that holds its place (validate_waitlist_entry_has_no_seat, with its twin on seats).';


--
-- Name: COLUMN waitlist_entries.id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.waitlist_entries.id IS 'The entry''s id, which the emailed seat-offer token signs, so it is never reused for anything else.';


--
-- Name: COLUMN waitlist_entries.booking_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.waitlist_entries.booking_id IS 'The booking the family joined the waitlist with, or — on an entry a demotion filed — the booking of the seat that ended. Its purchase shape tells the promote dialog whether money was involved. NULL when there was none.';


--
-- Name: COLUMN waitlist_entries.waitlisted_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.waitlist_entries.waitlisted_at IS 'The place in the line: the ordering key, ORDER BY waitlisted_at, id. Stamped with clock_timestamp() under the product lock by the writer, so concurrent joins follow the order they were serialised in. No default.';


--
-- Name: COLUMN waitlist_entries.seat_offer_sent_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.waitlist_entries.seat_offer_sent_at IS 'When a seat offer was last sent to this entry, truncated to milliseconds. NULL on an entry never offered a seat. The offer is LIVE while seat_offer_deadline(entry) > now(), the one definition of when it lapses: five days after this stamp, or sooner when the product''s booking closes first. The millisecond truncation is load-bearing rather than cosmetic — the emailed token is signed over this exact instant and compared back through JavaScript, whose Date cannot represent microseconds.';


--
-- Name: COLUMN waitlist_entries.seat_offer_expiry_notified_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.waitlist_entries.seat_offer_expiry_notified_at IS 'When staff were emailed that this offer ran out with no answer. Orthogonal to whether the offer is live or expired: it records that a notification happened, not the offer''s standing. Claimed atomically, by an UPDATE ... WHERE seat_offer_expiry_notified_at IS NULL, which makes the mail exactly-once under concurrency with no lock held across the send. Cleared whenever a fresh offer is stamped, so a re-offer that expires again notifies again.';


--
-- Name: COLUMN waitlist_entries.session_date; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.waitlist_entries.session_date IS 'The date this place in line waits for, on a product that sells seats by session (sells_seats_by_session): the product-local calendar date that keys a session everywhere else, as on the seat it would become. Set exactly on those products'' entries, on the plan when written, and never moved (validate_waitlist_entry_date). Each date is its own line, ordered by waitlisted_at then id. The entry is open while that date''s session has not ended (waitlist_entry_is_open), and dead after it. NULL on every other entry, which waits for any seat of the product.';


--
-- Name: waitlist_entries waitlist_entries_booking_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_booking_id_key UNIQUE (booking_id);


--
-- Name: waitlist_entries waitlist_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_pkey PRIMARY KEY (id);


--
-- Name: waitlist_entries waitlist_entries_product_id_participant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_product_id_participant_id_key UNIQUE (product_id, participant_id);


--
-- Name: idx_waitlist_entries_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_waitlist_entries_customer ON public.waitlist_entries USING btree (customer_id);


--
-- Name: idx_waitlist_entries_line; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_waitlist_entries_line ON public.waitlist_entries USING btree (product_id, session_date, waitlisted_at);


--
-- Name: idx_waitlist_entries_participant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_waitlist_entries_participant ON public.waitlist_entries USING btree (participant_id);


--
-- Name: idx_waitlist_entries_unnotified_seat_offers; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_waitlist_entries_unnotified_seat_offers ON public.waitlist_entries USING btree (seat_offer_sent_at) WHERE ((seat_offer_sent_at IS NOT NULL) AND (seat_offer_expiry_notified_at IS NULL));


--
-- Name: waitlist_entries trg_validate_waitlist_entry_has_no_seat; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_waitlist_entry_has_no_seat BEFORE INSERT OR UPDATE OF product_id, participant_id ON public.waitlist_entries FOR EACH ROW EXECUTE FUNCTION public.validate_waitlist_entry_has_no_seat();


--
-- Name: waitlist_entries trg_waitlist_entries_note_seat_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_waitlist_entries_note_seat_change AFTER INSERT OR DELETE ON public.waitlist_entries FOR EACH ROW EXECUTE FUNCTION public.note_product_seat_change();


--
-- Name: waitlist_entries trg_waitlist_entries_validate_date; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_waitlist_entries_validate_date BEFORE INSERT OR UPDATE OF session_date ON public.waitlist_entries FOR EACH ROW EXECUTE FUNCTION public.validate_waitlist_entry_date();


--
-- Name: waitlist_entries waitlist_entries_klaviyo_offered; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER waitlist_entries_klaviyo_offered AFTER UPDATE OF seat_offer_sent_at ON public.waitlist_entries FOR EACH ROW WHEN ((old.seat_offer_sent_at IS DISTINCT FROM new.seat_offer_sent_at)) EXECUTE FUNCTION public.klaviyo_waitlist_entry_changed();


--
-- Name: waitlist_entries waitlist_entries_klaviyo_written; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER waitlist_entries_klaviyo_written AFTER INSERT OR DELETE ON public.waitlist_entries FOR EACH ROW EXECUTE FUNCTION public.klaviyo_waitlist_entry_changed();


--
-- Name: waitlist_entries waitlist_entries_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL;


--
-- Name: waitlist_entries waitlist_entries_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: waitlist_entries waitlist_entries_participant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: waitlist_entries waitlist_entries_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.waitlist_entries
    ADD CONSTRAINT waitlist_entries_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: waitlist_entries admin_full_access_waitlist_entries; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_full_access_waitlist_entries ON public.waitlist_entries TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: waitlist_entries customer_select_own_waitlist_entries; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customer_select_own_waitlist_entries ON public.waitlist_entries FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role) AND (customer_id = ( SELECT auth.uid() AS uid))));


--
-- Name: waitlist_entries gamer_select_own_waitlist_entries; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gamer_select_own_waitlist_entries ON public.waitlist_entries FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role) AND (participant_id = ( SELECT auth.uid() AS uid))));


--
-- Name: waitlist_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.waitlist_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE waitlist_entries; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.waitlist_entries TO anon;
GRANT SELECT ON TABLE public.waitlist_entries TO authenticated;
GRANT ALL ON TABLE public.waitlist_entries TO service_role;


