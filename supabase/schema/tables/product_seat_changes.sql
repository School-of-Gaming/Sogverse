--
-- Name: product_seat_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_seat_changes (
    product_id uuid NOT NULL,
    changed_at timestamp with time zone NOT NULL
);


--
-- Name: TABLE product_seat_changes; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.product_seat_changes IS 'Per product, when a seat on it last started or ended, a waitlist entry was last filed or left, or a pause of one of its seats was last written — word that the product''s seat counts, or who on it is paused, may have changed, for a view to subscribe to live (it is in the supabase_realtime publication) and then read again. It carries no count: the counts are derived when read, by get_product_seat_counts and get_session_seat_counts. Written only by the triggers on seats, waitlist_entries and seat_pauses; a product nobody has booked has no row. Public like the counts it announces.';


--
-- Name: COLUMN product_seat_changes.changed_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.product_seat_changes.changed_at IS 'The clock at the last write that may have changed the product''s counts.';


--
-- Name: product_seat_changes product_seat_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_seat_changes
    ADD CONSTRAINT product_seat_changes_pkey PRIMARY KEY (product_id);


--
-- Name: product_seat_changes product_seat_changes_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_seat_changes
    ADD CONSTRAINT product_seat_changes_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(id) ON DELETE CASCADE;


--
-- Name: product_seat_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_seat_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: product_seat_changes public_read_product_seat_changes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY public_read_product_seat_changes ON public.product_seat_changes FOR SELECT TO authenticated, anon USING (true);


--
-- Name: TABLE product_seat_changes; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.product_seat_changes TO anon;
GRANT SELECT ON TABLE public.product_seat_changes TO authenticated;
GRANT ALL ON TABLE public.product_seat_changes TO service_role;


