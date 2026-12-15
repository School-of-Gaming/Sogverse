--
-- Name: enrollments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.enrollments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    product_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: TABLE enrollments; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.enrollments IS 'One participant on one product, ever: what a family''s My SOG card and the family product page are about. Its seats are the periods it held a seat in; leaving and rejoining adds a seat to the same enrollment, never a second enrollment. Live while any of its seats is live (is_live_seat) — derived, never stored. Written only together with its first seat: a booking, an admin''s enrolment, a promotion or a switch that is the participant''s first on the product creates it. It can be left holding no seat: erasing a parent deletes the seats they paid for (seats.customer_id ON DELETE CASCADE) and keeps the enrollment, which is the participant''s. Deleted with its product or participant, which takes its seats with it, and by erase_enrollments.';


--
-- Name: COLUMN enrollments.participant_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.enrollments.participant_id IS 'The profile enrolled: a gamer enrolled by their parent, or — on a product whose audience admits adults — the paying customer themselves. Who pays is on each seat (seats.customer_id), since two guardians may pay different seats of one enrollment.';


--
-- Name: enrollments enrollments_id_product_id_participant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.enrollments
    ADD CONSTRAINT enrollments_id_product_id_participant_id_key UNIQUE (id, product_id, participant_id);


--
-- Name: CONSTRAINT enrollments_id_product_id_participant_id_key ON enrollments; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON CONSTRAINT enrollments_id_product_id_participant_id_key ON public.enrollments IS 'The target of the seats'' composite foreign key, which is what keeps a seat''s product_id and participant_id equal to its enrollment''s.';


--
-- Name: enrollments enrollments_participant_id_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.enrollments
    ADD CONSTRAINT enrollments_participant_id_product_id_key UNIQUE (participant_id, product_id);


--
-- Name: enrollments enrollments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.enrollments
    ADD CONSTRAINT enrollments_pkey PRIMARY KEY (id);


--
-- Name: idx_enrollments_product; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_enrollments_product ON public.enrollments USING btree (product_id);


--
-- Name: enrollments enrollments_participant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.enrollments
    ADD CONSTRAINT enrollments_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: enrollments enrollments_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.enrollments
    ADD CONSTRAINT enrollments_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: enrollments admin_full_access_enrollments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_full_access_enrollments ON public.enrollments TO authenticated USING (( SELECT public.is_admin() AS is_admin)) WITH CHECK (( SELECT public.is_admin() AS is_admin));


--
-- Name: enrollments customer_select_own_enrollments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customer_select_own_enrollments ON public.enrollments FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'customer'::public.user_role) AND (EXISTS ( SELECT 1
   FROM public.seats s
  WHERE ((s.enrollment_id = enrollments.id) AND (s.customer_id = ( SELECT auth.uid() AS uid)))))));


--
-- Name: enrollments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.enrollments ENABLE ROW LEVEL SECURITY;

--
-- Name: enrollments gamer_select_own_enrollments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY gamer_select_own_enrollments ON public.enrollments FOR SELECT TO authenticated USING (((( SELECT public.get_user_role() AS get_user_role) = 'gamer'::public.user_role) AND (participant_id = ( SELECT auth.uid() AS uid))));


--
-- Name: TABLE enrollments; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.enrollments TO anon;
GRANT SELECT ON TABLE public.enrollments TO authenticated;
GRANT ALL ON TABLE public.enrollments TO service_role;


