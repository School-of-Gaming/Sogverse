--
-- Name: klaviyo_profile_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.klaviyo_profile_outbox (
    customer_id uuid NOT NULL,
    seq bigint DEFAULT 1 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    leased_until timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    consent_carry_owed boolean DEFAULT false NOT NULL,
    CONSTRAINT klaviyo_profile_outbox_attempts_nonnegative CHECK ((attempts >= 0)),
    CONSTRAINT klaviyo_profile_outbox_seq_positive CHECK ((seq >= 1))
);


--
-- Name: TABLE klaviyo_profile_outbox; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.klaviyo_profile_outbox IS 'Parents whose Klaviyo profile has something not yet told: one row per parent, filed by enqueue_klaviyo_profiles from triggers on every table the Klaviyo snapshot reads, and deleted by finish_klaviyo_profile_job once a sync has told everything up to the row''s seq and owes no consent carry. NO foreign key to profiles, on purpose: a deleted parent stays filed, the snapshot then returns nothing for them, and the sync deletes their Klaviyo profile by the id klaviyo_profile_links keeps for them. The sync route works it through claim_klaviyo_profile_jobs, which leases rows, because no lock can be held across the HTTP calls a sync makes. A row whose sync has failed 12 times in a row stays, with next_attempt_at at infinity, until the parent changes again. While a parent has a row here, in any state, claim_klaviyo_event_jobs holds their events back. Service role only; RLS on with no policy.';


--
-- Name: COLUMN klaviyo_profile_outbox.customer_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.customer_id IS 'The parent''s profile id, which is also their Klaviyo external id. Not a foreign key: the row must outlive the profile it names.';


--
-- Name: COLUMN klaviyo_profile_outbox.seq; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.seq IS 'Bumped on every enqueue. A sync claims a seq and finishes against it: a finish that finds a different seq knows the parent changed while it ran, and runs again.';


--
-- Name: COLUMN klaviyo_profile_outbox.next_attempt_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.next_attempt_at IS 'When the row is next due: now on every enqueue, pushed out by the backoff on a failed sync, and infinity once 12 syncs in a row have failed.';


--
-- Name: COLUMN klaviyo_profile_outbox.leased_until; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.leased_until IS 'Set when a sync claims the row and cleared when it finishes. While it is in the future no other sync claims the row; one in the past is a sync that died, and the row is claimable again.';


--
-- Name: COLUMN klaviyo_profile_outbox.attempts; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.attempts IS 'Claims since the last enqueue; reset to 0 by every enqueue. Drives the backoff and the 12-attempt stop.';


--
-- Name: COLUMN klaviyo_profile_outbox.last_error; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.last_error IS 'What the last failed sync reported, kept for whoever investigates a stuck row.';


--
-- Name: COLUMN klaviyo_profile_outbox.consent_carry_owed; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_profile_outbox.consent_carry_owed IS 'Whether the parent''s Klaviyo profile owes the address it holds a subscription. Klaviyo keeps email consent with the address, so a subscribed profile moved to a new address is left never subscribed there. The profile sync sets this through record_klaviyo_consent_carry when it finds the profile subscribed at another address than the parent''s, before it moves the address; from then on every sync of the row reads the profile''s standing after its write and subscribes the address it now holds unless that address is subscribed already, unsubscribed or suppressed, and clears this through settle_klaviyo_consent_carry once it has. A parent who changes address again before then is carried to the latest one, since every sync writes the address the parent has now. A failed sync, its backoff, parking and a fresh filing leave it owed; finish_klaviyo_profile_job keeps the row while it is owed, so the row is never finished with the carry undone. A sync that deletes the parent''s Klaviyo profile, the parent being gone, settles it unsent.';


--
-- Name: klaviyo_profile_outbox klaviyo_profile_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.klaviyo_profile_outbox
    ADD CONSTRAINT klaviyo_profile_outbox_pkey PRIMARY KEY (customer_id);


--
-- Name: klaviyo_profile_outbox_next_attempt_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX klaviyo_profile_outbox_next_attempt_at_idx ON public.klaviyo_profile_outbox USING btree (next_attempt_at);


--
-- Name: klaviyo_profile_outbox; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.klaviyo_profile_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE klaviyo_profile_outbox; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.klaviyo_profile_outbox TO service_role;


