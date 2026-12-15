--
-- Name: seat_placements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seat_placements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    seat_id uuid NOT NULL,
    group_id uuid NOT NULL,
    product_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    start_cause public.placement_start_cause NOT NULL,
    started_by uuid,
    ended_at timestamp with time zone,
    end_cause public.placement_end_cause,
    ended_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_seat_placements_ended_by_needs_end CHECK (((ended_at IS NOT NULL) OR (ended_by IS NULL))),
    CONSTRAINT chk_seat_placements_ended_iff_end_cause CHECK (((ended_at IS NULL) = (end_cause IS NULL))),
    CONSTRAINT chk_seat_placements_ends_after_start CHECK ((ended_at > started_at))
);


--
-- Name: TABLE seat_placements; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.seat_placements IS 'Which group a seat sits in, as PERIODS: a row is one seat in one group from started_at until ended_at, NULL while open. A dated seat''s placement is written with its seat for the booked date''s product-local day, from the day''s start, or from the moment of writing when that is on the day itself, to its end. A placement holds the seat''s place in its group until it ends, whether it has started or is still to start (is_held_placement), and a seat with no placement holding a place is in its product''s unassigned inbox. Moving a seat between groups ends its placement and starts the next at one instant (regrouped), the next running to the seat''s end; a placement that has not started yet is replaced rather than ended, since it has no history to keep. A seat''s end ends its placement at the same instant (seat_ended). No two placements of one seat overlap, at most one is open (uq_seat_placements_open_per_seat), and each lies within its seat''s period (validate_placement_periods); its start never moves and its end is set once, except that a regroup may bring an end still to come forward. The two composite foreign keys hold the group and the seat on one product. Deleting a group deletes its placements, as it does its assignments and sessions, which leaves its members unassigned. A gamer is on a session''s register when a placement of theirs in the group overlaps the session (group_placements_during); a reader meaning now asks for the placement holding a place (group_members_now).';


--
-- Name: COLUMN seat_placements.started_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_placements.started_at IS 'The instant the seat entered the group. No default — every writer names it. Never changed once written. Never before its seat''s start.';


--
-- Name: COLUMN seat_placements.started_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_placements.started_by IS 'The admin who placed the seat in the group, or the person who started the seat when it was placed with it. NULL when the system acted, and on a placement copied in from before seats were periods.';


--
-- Name: COLUMN seat_placements.ended_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_placements.ended_at IS 'The instant the seat leaves or left the group, exclusive. NULL while open; a dated seat''s placement is written with the end of its date''s product-local day, its seat''s end. Set once and never moved later; an end still to come may be brought forward by a regroup, never to before the regroup''s instant. Never after its seat''s end.';


--
-- Name: COLUMN seat_placements.ended_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_placements.ended_by IS 'The admin who moved the seat out of the group, or the person who ended the seat. NULL while current, when the system acted, and on a placement copied in from before seats were periods.';


--
-- Name: seat_placements seat_placements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_placements
    ADD CONSTRAINT seat_placements_pkey PRIMARY KEY (id);


--
-- Name: idx_seat_placements_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seat_placements_group ON public.seat_placements USING btree (group_id);


--
-- Name: idx_seat_placements_seat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seat_placements_seat ON public.seat_placements USING btree (seat_id);


--
-- Name: uq_seat_placements_open_per_seat; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_seat_placements_open_per_seat ON public.seat_placements USING btree (seat_id) WHERE (ended_at IS NULL);


--
-- Name: seat_placements seat_placements_klaviyo_changed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER seat_placements_klaviyo_changed AFTER UPDATE OF group_id, started_at, ended_at ON public.seat_placements FOR EACH ROW WHEN (((old.group_id IS DISTINCT FROM new.group_id) OR (old.started_at IS DISTINCT FROM new.started_at) OR (old.ended_at IS DISTINCT FROM new.ended_at))) EXECUTE FUNCTION public.klaviyo_seat_placement_changed();


--
-- Name: seat_placements seat_placements_klaviyo_written; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER seat_placements_klaviyo_written AFTER INSERT OR DELETE ON public.seat_placements FOR EACH ROW EXECUTE FUNCTION public.klaviyo_seat_placement_changed();


--
-- Name: seat_placements trg_validate_placement_periods; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_placement_periods BEFORE INSERT OR UPDATE OF seat_id, started_at, ended_at ON public.seat_placements FOR EACH ROW EXECUTE FUNCTION public.validate_placement_periods();


--
-- Name: seat_placements seat_placements_ended_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_placements
    ADD CONSTRAINT seat_placements_ended_by_fkey FOREIGN KEY (ended_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: seat_placements seat_placements_group_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_placements
    ADD CONSTRAINT seat_placements_group_fkey FOREIGN KEY (group_id, product_id) REFERENCES public.product_groups(id, product_id) ON DELETE CASCADE;


--
-- Name: seat_placements seat_placements_seat_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_placements
    ADD CONSTRAINT seat_placements_seat_fkey FOREIGN KEY (seat_id, product_id) REFERENCES public.seats(id, product_id) ON DELETE CASCADE;


--
-- Name: seat_placements seat_placements_started_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_placements
    ADD CONSTRAINT seat_placements_started_by_fkey FOREIGN KEY (started_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: seat_placements admin_full_access_seat_placements; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_full_access_seat_placements ON public.seat_placements TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: seat_placements customer_select_own_seat_placements; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customer_select_own_seat_placements ON public.seat_placements FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role) AND (EXISTS ( SELECT 1
   FROM public.seats s
  WHERE ((s.id = seat_placements.seat_id) AND (s.customer_id = ( SELECT auth.uid() AS uid)))))));


--
-- Name: seat_placements gamer_select_own_seat_placements; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gamer_select_own_seat_placements ON public.seat_placements FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role) AND (EXISTS ( SELECT 1
   FROM public.seats s
  WHERE ((s.id = seat_placements.seat_id) AND (s.participant_id = ( SELECT auth.uid() AS uid)))))));


--
-- Name: seat_placements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.seat_placements ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE seat_placements; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.seat_placements TO anon;
GRANT SELECT ON TABLE public.seat_placements TO authenticated;
GRANT ALL ON TABLE public.seat_placements TO service_role;


