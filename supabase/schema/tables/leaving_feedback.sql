--
-- Name: leaving_feedback; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leaving_feedback (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    participation_id uuid NOT NULL,
    reason public.leaving_reason,
    comment text,
    given_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chk_leaving_feedback_comment_length CHECK (((comment IS NULL) OR ((char_length(comment) >= 1) AND (char_length(comment) <= 2000)))),
    CONSTRAINT chk_leaving_feedback_says_something CHECK (((reason IS NOT NULL) OR (comment IS NOT NULL)))
);


--
-- Name: TABLE leaving_feedback; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.leaving_feedback IS 'Why a family left: the reason and comment a parent gave when cancelling an enrolment, one row per time they gave one. A known gap, accepted because it is rare: on a monthly club the answer is written before the parent reaches the billing page, so a parent who tries again after that page failed to open, who backs out of it and cancels later, or who cancels from two tabs leaves more than one row for the same seat, and nothing merges them. Kept apart from participations because it is a different fact: end_reason records how a seat ended, this records why the family says they left, and for a subscription it is given before the seat ends, which may never happen if the parent changes their mind in the portal. participations is also read by gamers and gedus, and this is for admins alone. Written only by cancel_my_enrolment, and only when the parent gave a reason or a comment (chk_leaving_feedback_says_something); readable by admins, writable by no Data API role.';


--
-- Name: COLUMN leaving_feedback.participation_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leaving_feedback.participation_id IS 'The seat the parent was cancelling. Its product and family are read through it; the row goes with the seat when the seat is erased.';


--
-- Name: COLUMN leaving_feedback.reason; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leaving_feedback.reason IS 'The reason the parent picked, or NULL when they picked none and wrote a comment.';


--
-- Name: COLUMN leaving_feedback.comment; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leaving_feedback.comment IS 'What the parent wrote, trimmed, at most 2000 characters; NULL when they wrote nothing, never an empty string.';


--
-- Name: COLUMN leaving_feedback.given_by; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leaving_feedback.given_by IS 'The parent who gave the feedback, from auth.uid() inside cancel_my_enrolment and never from a caller. ON DELETE SET NULL rather than cascading: the seat already says which family it was, and the feedback stays the family''s answer if the account that typed it is removed while the seat is not. NULL therefore means that account has since been removed, never unknown at the time.';


--
-- Name: COLUMN leaving_feedback.created_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.leaving_feedback.created_at IS 'When the feedback was given, stamped by the server.';


--
-- Name: leaving_feedback leaving_feedback_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leaving_feedback
    ADD CONSTRAINT leaving_feedback_pkey PRIMARY KEY (id);


--
-- Name: idx_leaving_feedback_participation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leaving_feedback_participation ON public.leaving_feedback USING btree (participation_id);


--
-- Name: leaving_feedback leaving_feedback_given_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leaving_feedback
    ADD CONSTRAINT leaving_feedback_given_by_fkey FOREIGN KEY (given_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: leaving_feedback leaving_feedback_participation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leaving_feedback
    ADD CONSTRAINT leaving_feedback_participation_id_fkey FOREIGN KEY (participation_id) REFERENCES public.participations(id) ON DELETE CASCADE;


--
-- Name: leaving_feedback admins_read_leaving_feedback; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admins_read_leaving_feedback ON public.leaving_feedback FOR SELECT TO authenticated USING (( SELECT public.is_admin() AS is_admin));


--
-- Name: leaving_feedback; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leaving_feedback ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE leaving_feedback; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.leaving_feedback TO authenticated;
GRANT ALL ON TABLE public.leaving_feedback TO service_role;


