--
-- Name: seat_pauses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.seat_pauses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    seat_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    resumes_at timestamp with time zone,
    ended_at timestamp with time zone,
    end_cause public.pause_end_cause,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_seat_pauses_ended_iff_end_cause CHECK (((ended_at IS NULL) = (end_cause IS NULL))),
    CONSTRAINT chk_seat_pauses_ends_after_start CHECK ((ended_at >= started_at)),
    CONSTRAINT chk_seat_pauses_resumes_after_start CHECK ((resumes_at > started_at))
);


--
-- Name: TABLE seat_pauses; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.seat_pauses IS 'When a seat''s participant is paused, as PERIODS: a row is one pause of one seat from started_at until ended_at, NULL while it has not ended. A parent pauses a club subscription in Stripe''s customer portal, and the Stripe webhook writes what Stripe says through sync_seat_pause, the one writer besides end_seat. A paused seat stays held and counts toward capacity as before; its participant is out of a session''s room while a pause of the seat has started and not ended (is_seat_paused, asked by session_room_placements), and off the register of a session one pause covers whole (seat_paused_throughout, asked by group_placements_during). A pause scheduled ahead is a row whose start is still to come; removed or re-dated before it starts, it is deleted or its dates replaced, having no history. A pause ends once: when Stripe reports the subscription resumed (resumed), or with its seat (seat_ended); a pause not started when its seat ends is deleted. It lies within its seat''s period, no two pauses of one seat overlap, at most one has not ended (uq_seat_pauses_open_per_seat), its start never moves once it has started, and its end is set once and never ahead of the clock (validate_pause_periods, validate_seat_end_after_pauses). Deleted with its seat. Written by service_role only; read directly by an admin alone (admin_select_seat_pauses) — a family reads a pause only through the functions that tell it the sessions the pause covers.';


--
-- Name: COLUMN seat_pauses.started_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_pauses.started_at IS 'The instant the pause takes or took effect: Stripe''s, never earlier than its seat''s start, and always after the end of the seat''s previous pause. No default — the writer names it. Replaced while still to come, when the pause is re-dated or Stripe reports it started; never moved once it has started.';


--
-- Name: COLUMN seat_pauses.resumes_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_pauses.resumes_at IS 'The instant Stripe plans the subscription to resume, or NULL when Stripe gave none. Not the end: a pause ends only when Stripe reports it resumed. A planned resume more than the grace (seat_pause_resume_grace) behind the clock while the pause has not ended means the resumption did not happen — its payment failed — and the participant counts as paused from it until the pause ends. A later report with no planned resume leaves the stored one; one not after the start is dropped.';


--
-- Name: COLUMN seat_pauses.ended_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_pauses.ended_at IS 'The instant the pause ended: when the writer learned the subscription resumed, or its seat''s end. NULL while it has not ended. Set once, never to an instant ahead of the clock; a pause that never started is deleted rather than ended.';


--
-- Name: COLUMN seat_pauses.end_cause; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.seat_pauses.end_cause IS 'Why the pause ended (pause_end_cause), one value per writer. NULL exactly when ended_at is.';


--
-- Name: seat_pauses seat_pauses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_pauses
    ADD CONSTRAINT seat_pauses_pkey PRIMARY KEY (id);


--
-- Name: idx_seat_pauses_seat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_seat_pauses_seat ON public.seat_pauses USING btree (seat_id);


--
-- Name: uq_seat_pauses_open_per_seat; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_seat_pauses_open_per_seat ON public.seat_pauses USING btree (seat_id) WHERE (ended_at IS NULL);


--
-- Name: seat_pauses trg_validate_pause_periods; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_validate_pause_periods BEFORE INSERT OR UPDATE OF seat_id, started_at, ended_at ON public.seat_pauses FOR EACH ROW EXECUTE FUNCTION public.validate_pause_periods();


--
-- Name: seat_pauses seat_pauses_seat_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.seat_pauses
    ADD CONSTRAINT seat_pauses_seat_fkey FOREIGN KEY (seat_id) REFERENCES public.seats(id) ON DELETE CASCADE;


--
-- Name: seat_pauses admin_select_seat_pauses; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_select_seat_pauses ON public.seat_pauses FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: seat_pauses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.seat_pauses ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE seat_pauses; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.seat_pauses TO authenticated;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.seat_pauses TO service_role;


