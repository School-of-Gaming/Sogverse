--
-- Name: klaviyo_seat_records; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.klaviyo_seat_records (
    seat_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    participant_id uuid NOT NULL,
    document_hash text NOT NULL,
    sent_at timestamp with time zone NOT NULL,
    deleted_at timestamp with time zone
);


--
-- Name: TABLE klaviyo_seat_records; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON TABLE public.klaviyo_seat_records IS 'One row per SV Seat record the Klaviyo sync has written: a Klaviyo custom object record per seat a parent has ever had, its record id the seat''s id, linked to the parent''s Klaviyo profile. Two jobs. The sync compares a seat record''s content with the hash it last sent and writes the record only when it changed, because a rewrite can start a Klaviyo flow again. And it is the inventory of seat data held in Klaviyo, which has no way to list a profile''s object records, so an erasure reads here which records to delete in Klaviyo by hand — by the parent, or by the gamer who held the seat — and the sync reads here which records of a parent still there name a seat that no longer exists — a trial booking deleted before its session — asks Klaviyo to delete those records, and stamps their rows deleted_at rather than deleting them. NO foreign keys, on purpose: a row must outlive the seat and the parent it names, since it is what says which Klaviyo records may hold their data. A row lives until an erasure deletes the record it names in Klaviyo and then the row. Service role only; RLS on with no policy.';


--
-- Name: COLUMN klaviyo_seat_records.seat_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_seat_records.seat_id IS 'The seat, which is also the SV Seat record''s id in Klaviyo. Not a foreign key: the row outlives the seat.';


--
-- Name: COLUMN klaviyo_seat_records.customer_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_seat_records.customer_id IS 'The parent whose Klaviyo profile the record is linked to: the seat''s paying customer. Not a foreign key: the row outlives the parent, and an erasure finds the parent''s records by it.';


--
-- Name: COLUMN klaviyo_seat_records.participant_id; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_seat_records.participant_id IS 'Who held the seat: the gamer, or the parent on their own seat. Not a foreign key: the row outlives them. Never sent to Klaviyo; an erasure finds by it the records of an erased gamer whose seat a parent who stays paid for, a seat already deleted included.';


--
-- Name: COLUMN klaviyo_seat_records.document_hash; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_seat_records.document_hash IS 'A hash of the record''s content as it was last written to Klaviyo; the sync writes the record again only when the content it would send hashes differently.';


--
-- Name: COLUMN klaviyo_seat_records.sent_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_seat_records.sent_at IS 'When the record was last written to Klaviyo.';


--
-- Name: COLUMN klaviyo_seat_records.deleted_at; Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON COLUMN public.klaviyo_seat_records.deleted_at IS 'Set when the sync asked Klaviyo to delete the record because its seat no longer exists; null while the record stands for a seat. Klaviyo deletes it later than it accepts the job, so an earlier write of the record landing after the delete can bring it back: the row is kept so that an erasure still deletes the record by its id should it reappear. The sync neither sends nor deletes a stamped row''s record again; a write of the record after the stamp — a drain sending from a snapshot read before the seat went — sets it back to null, so the parent''s next sync deletes the record again.';


--
-- Name: klaviyo_seat_records klaviyo_seat_records_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.klaviyo_seat_records
    ADD CONSTRAINT klaviyo_seat_records_pkey PRIMARY KEY (seat_id);


--
-- Name: klaviyo_seat_records_customer_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX klaviyo_seat_records_customer_id_idx ON public.klaviyo_seat_records USING btree (customer_id);


--
-- Name: klaviyo_seat_records_participant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX klaviyo_seat_records_participant_id_idx ON public.klaviyo_seat_records USING btree (participant_id);


--
-- Name: klaviyo_seat_records; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.klaviyo_seat_records ENABLE ROW LEVEL SECURITY;

--
-- Name: TABLE klaviyo_seat_records; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.klaviyo_seat_records TO service_role;


