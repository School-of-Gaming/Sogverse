--
-- Name: klaviyo_profile_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.klaviyo_profile_links (
    customer_id uuid NOT NULL,
    klaviyo_profile_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT klaviyo_profile_links_klaviyo_profile_id_not_empty CHECK ((klaviyo_profile_id <> ''::text))
);


--
-- Name: TABLE klaviyo_profile_links; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.klaviyo_profile_links IS 'Which Klaviyo profile is each parent''s: one row per parent the sync has given a Klaviyo profile, made by bind_klaviyo_profile and by nothing else. Every Klaviyo write after the bind names the bound id rather than finding the profile again by address or external id, which is what keeps two syncs running at once from creating a second profile for one parent. A row is never overwritten: a parent keeps the id they were bound to until unbind_klaviyo_profile removes it — when Klaviyo answers that it no longer holds that profile, or once the sync has deleted it. NO foreign key to profiles, on purpose: the row must outlive the parent, because deleting a gone parent''s Klaviyo profile needs its id after the parent row is gone. claim_klaviyo_event_jobs sends a registered parent''s events only once they are bound. Service role only; RLS on with no policy.';


--
-- Name: COLUMN klaviyo_profile_links.customer_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_links.customer_id IS 'The parent''s profile id, which is also their Klaviyo external id. Not a foreign key: the row must outlive the profile it names.';


--
-- Name: COLUMN klaviyo_profile_links.klaviyo_profile_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_links.klaviyo_profile_id IS 'Klaviyo''s own id for the parent''s profile. Unique: one Klaviyo profile is never two parents''.';


--
-- Name: COLUMN klaviyo_profile_links.created_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_links.created_at IS 'When the parent was bound.';


--
-- Name: klaviyo_profile_links klaviyo_profile_links_klaviyo_profile_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.klaviyo_profile_links
    ADD CONSTRAINT klaviyo_profile_links_klaviyo_profile_id_key UNIQUE (klaviyo_profile_id);


--
-- Name: klaviyo_profile_links klaviyo_profile_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.klaviyo_profile_links
    ADD CONSTRAINT klaviyo_profile_links_pkey PRIMARY KEY (customer_id);


--
-- Name: klaviyo_profile_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.klaviyo_profile_links ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE klaviyo_profile_links; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.klaviyo_profile_links TO service_role;


