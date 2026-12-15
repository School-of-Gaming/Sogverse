--
-- Name: seats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    enrollment_id uuid NOT NULL,
    product_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    booking_id uuid,
    started_at timestamp with time zone NOT NULL,
    start_cause public.seat_start_cause NOT NULL,
    started_by uuid,
    ended_at timestamp with time zone,
    end_cause public.seat_end_cause,
    ended_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    session_date date,
    CONSTRAINT chk_seats_ended_by_needs_end CHECK (((ended_at IS NOT NULL) OR (ended_by IS NULL))),
    CONSTRAINT chk_seats_ended_iff_end_cause CHECK (((ended_at IS NULL) = (end_cause IS NULL))),
    CONSTRAINT chk_seats_ends_after_start CHECK ((ended_at > started_at))
);


--
-- Name: TABLE seats; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.seats IS 'A seat held on a product, as a PERIOD within its enrollment: [started_at, ended_at), ended_at NULL while it is open. Live now is is_live_seat(started_at, ended_at), never ended_at IS NULL alone, because a period may start or end at an instant still in the future; the seat cap and the writers'' gates ask instead whether a seat holds its place, is_held_seat(ended_at). On a product that sells seats by session a seat is one date (session_date) and holds that date''s product-local day. A seat that ends is kept, so the history of who held a seat in which club survives; leaving and rejoining adds a new seat to the same enrollment. The one seat deleted outside an erasure is a dated seat whose session has not started yet — a booking cancelled before its session, whose booking records the cancellation (guard_seat_delete). No two seats of one enrollment overlap, closed ones included, and at most one is open (validate_seat_periods and uq_seats_open_per_enrollment); at most one holds its place, since start_seat ends a dated seat whose session is over when the enrollment''s next is written; its start never moves and its end is set once, except that an end still to come may be brought forward. A club switch or a move ends the seat and starts one on the other product''s enrollment, so a seat never changes product. product_id and participant_id are its enrollment''s, carried because capacity, rosters and policies filter on them, and held equal to it by the composite foreign key. A seat may not end while a placement of it is open or runs past its end (validate_seat_end_after_placements), and no seat that holds its place exists beside a waitlist entry of the same participant on the product (validate_seat_has_no_waitlist_entry). A product or a profile still holding a started seat is not deleted outside an erasure.';


--
-- Name: COLUMN seats.customer_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.customer_id IS 'Who pays for this seat: the parent of a gamer, or the participant themselves on a seat they hold for themselves.';


--
-- Name: COLUMN seats.booking_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.booking_id IS 'The booking this seat came from, where the UTM tag and the School of Gaming answer live and which says whether money was involved. A seat started as booked names its booking when it is written, and is the one seat that booking confirms (uq_seats_booked_booking). A promotion or an accepted seat offer carries the waitlist entry''s booking, and a seat started by a switch or a move carries the booking of the seat it replaced, so its booking''s product can differ from the seat''s and one booking can be named by several seats. NULL for a seat an admin or a partner created, and on any seat once an erasure has deleted its booking (ON DELETE SET NULL), which it does before it deletes the seats; so no check requires the booking even on a seat started as booked.';


--
-- Name: COLUMN seats.started_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.started_at IS 'The instant the seat began. No default — every writer names it. Never changed once written.';


--
-- Name: COLUMN seats.started_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.started_by IS 'Who started the seat: the parent whose booking or accepted offer it was, or the admin who enrolled, promoted, switched or moved it. NULL when the system started it with no person acting, and on a seat copied in from before seats were periods.';


--
-- Name: COLUMN seats.ended_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.ended_at IS 'The instant the seat ended, exclusive. NULL while it is open; a dated seat is written with its day''s end. Set once; the one move is an end still to come brought forward to now, when an admin removes a gamer from a dated session under way. Its placement ends at the same instant.';


--
-- Name: COLUMN seats.end_cause; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.end_cause IS 'Why the seat ended; NULL exactly while it is open (chk_seats_ended_iff_end_cause).';


--
-- Name: COLUMN seats.ended_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.ended_by IS 'Who ended the seat: the parent who left or the admin who removed, demoted, switched or moved it. NULL when the Stripe webhook ended it, on every open seat, and on a seat copied in from before seats were periods.';


--
-- Name: COLUMN seats.session_date; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seats.session_date IS 'The date this seat is for, on a product that sells seats by session (sells_seats_by_session): the product-local calendar date that keys a session everywhere else. Set exactly on those products'' seats, and never moved (validate_dated_seat). The seat''s period is that date''s product-local day (dated_seat_period): from its start, or from the moment the seat was written when that was on the day itself, to its end. NULL on every other seat, which is open-ended from the moment it was written.';


--
-- Name: seats seats_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_id_product_id_key UNIQUE (id, product_id);


--
-- Name: seats seats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_pkey PRIMARY KEY (id);


--
-- Name: idx_seats_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seats_booking ON public.seats USING btree (booking_id) WHERE (booking_id IS NOT NULL);


--
-- Name: idx_seats_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seats_customer ON public.seats USING btree (customer_id);


--
-- Name: idx_seats_enrollment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seats_enrollment ON public.seats USING btree (enrollment_id);


--
-- Name: idx_seats_participant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seats_participant ON public.seats USING btree (participant_id);


--
-- Name: idx_seats_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seats_product ON public.seats USING btree (product_id);


--
-- Name: idx_seats_product_session_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seats_product_session_date ON public.seats USING btree (product_id, session_date) WHERE (session_date IS NOT NULL);


--
-- Name: uq_seats_booked_booking; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_seats_booked_booking ON public.seats USING btree (booking_id) WHERE (start_cause = 'booked'::public.seat_start_cause);


--
-- Name: uq_seats_open_per_enrollment; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_seats_open_per_enrollment ON public.seats USING btree (enrollment_id) WHERE (ended_at IS NULL);


--
-- Name: seats seats_klaviyo_ended; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER seats_klaviyo_ended AFTER UPDATE OF ended_at ON public.seats FOR EACH ROW WHEN ((old.ended_at IS DISTINCT FROM new.ended_at)) EXECUTE FUNCTION public.klaviyo_seat_changed();


--
-- Name: seats seats_klaviyo_written; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER seats_klaviyo_written AFTER INSERT OR DELETE ON public.seats FOR EACH ROW EXECUTE FUNCTION public.klaviyo_seat_changed();


--
-- Name: seats trg_guard_seat_delete; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_guard_seat_delete BEFORE DELETE ON public.seats FOR EACH ROW EXECUTE FUNCTION public.guard_seat_delete();


--
-- Name: seats trg_seats_note_seat_change; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_seats_note_seat_change AFTER INSERT OR DELETE OR UPDATE OF ended_at ON public.seats FOR EACH ROW EXECUTE FUNCTION public.note_product_seat_change();


--
-- Name: seats trg_seats_validate_dated_seat; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_seats_validate_dated_seat BEFORE INSERT OR UPDATE OF session_date ON public.seats FOR EACH ROW EXECUTE FUNCTION public.validate_dated_seat();


--
-- Name: seats trg_validate_seat_end_after_pauses; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_seat_end_after_pauses BEFORE UPDATE OF ended_at ON public.seats FOR EACH ROW EXECUTE FUNCTION public.validate_seat_end_after_pauses();


--
-- Name: seats trg_validate_seat_end_after_placements; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_seat_end_after_placements BEFORE INSERT OR UPDATE OF ended_at ON public.seats FOR EACH ROW EXECUTE FUNCTION public.validate_seat_end_after_placements();


--
-- Name: seats trg_validate_seat_has_no_waitlist_entry; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_seat_has_no_waitlist_entry BEFORE INSERT OR UPDATE OF product_id, participant_id ON public.seats FOR EACH ROW EXECUTE FUNCTION public.validate_seat_has_no_waitlist_entry();


--
-- Name: seats trg_validate_seat_periods; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_seat_periods BEFORE INSERT OR UPDATE OF enrollment_id, started_at, ended_at ON public.seats FOR EACH ROW EXECUTE FUNCTION public.validate_seat_periods();


--
-- Name: seats seats_booking_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES public.bookings(id) ON DELETE SET NULL;


--
-- Name: seats seats_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: seats seats_ended_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: seats seats_enrollment_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_enrollment_fkey FOREIGN KEY (enrollment_id, product_id, participant_id) REFERENCES public.enrollments(id, product_id, participant_id) ON DELETE CASCADE;


--
-- Name: seats seats_started_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seats
    ADD CONSTRAINT seats_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: seats admin_full_access_seats; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_full_access_seats ON public.seats TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: seats customer_select_own_seats; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customer_select_own_seats ON public.seats FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role) AND (customer_id = ( SELECT auth.uid() AS uid))));


--
-- Name: seats gamer_select_own_seats; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gamer_select_own_seats ON public.seats FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role) AND (participant_id = ( SELECT auth.uid() AS uid))));


--
-- Name: seats; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.seats ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE seats; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.seats TO anon;
GRANT SELECT ON TABLE public.seats TO authenticated;
GRANT ALL ON TABLE public.seats TO service_role;


