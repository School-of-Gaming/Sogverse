-- A product's seat counts are derived when they are read, and the stored rollup
-- goes. The rollup counted the seats holding their place at the moment of the
-- last write on the product, which held only while no seat ended at an instant
-- still to come; a dated seat is written with its day's end, so after that day
-- the rollup would go on counting its seats until somebody next wrote.
--
-- What the parent-facing counter needs live is not a count but word that one
-- may have changed: its realtime callback only invalidates the query that reads
-- the counts. A count changes only when a seat starts or ends, or a waitlist
-- entry is filed or leaves — a held seat's end passing by the clock is a dated
-- seat's day ending, which leaves every count of a date still ahead as it was
-- — so the counter subscribes to product_seat_changes, a row per product
-- stamped by those writes, public like the rollup was and carrying no count.

-- ---------------------------------------------------------------------------
-- The rollup goes.
-- ---------------------------------------------------------------------------

DROP TRIGGER trg_seats_refresh_counts_ins ON public.seats;
DROP TRIGGER trg_seats_refresh_counts_upd ON public.seats;
DROP TRIGGER trg_seats_refresh_counts_del ON public.seats;
DROP TRIGGER trg_waitlist_entries_refresh_counts_ins ON public.waitlist_entries;
DROP TRIGGER trg_waitlist_entries_refresh_counts_del ON public.waitlist_entries;
DROP TRIGGER trg_products_seed_seat_counts ON public.products;

DROP FUNCTION public.trg_refresh_product_seat_counts();
DROP FUNCTION public.refresh_product_seat_counts(uuid);
DROP FUNCTION public.trg_seed_product_seat_counts();

ALTER PUBLICATION supabase_realtime DROP TABLE public.product_seat_counts;
DROP TABLE public.product_seat_counts;

-- ---------------------------------------------------------------------------
-- The signal the counter subscribes to.
-- ---------------------------------------------------------------------------

CREATE TABLE public.product_seat_changes (
    product_id uuid NOT NULL,
    changed_at timestamp with time zone NOT NULL,
    CONSTRAINT product_seat_changes_pkey PRIMARY KEY (product_id),
    CONSTRAINT product_seat_changes_product_id_fkey FOREIGN KEY (product_id)
      REFERENCES public.products(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.product_seat_changes IS 'Per product, when a seat on it last started or ended or a waitlist entry was last filed or left — word that the product''s seat counts may have changed, for the parent-facing counter to subscribe to live (it is in the supabase_realtime publication) and then read the counts again. It carries no count: the counts are derived when read, by get_product_seat_counts and get_session_seat_counts. Written only by the triggers on seats and waitlist_entries; a product nobody has booked has no row. Public like the counts it announces.';

COMMENT ON COLUMN public.product_seat_changes.changed_at IS 'The clock at the last write that may have changed the product''s counts.';

ALTER TABLE public.product_seat_changes ENABLE ROW LEVEL SECURITY;

CREATE POLICY public_read_product_seat_changes ON public.product_seat_changes
  FOR SELECT TO anon, authenticated USING (true);

GRANT SELECT ON TABLE public.product_seat_changes TO anon;
GRANT SELECT ON TABLE public.product_seat_changes TO authenticated;
GRANT ALL ON TABLE public.product_seat_changes TO service_role;

ALTER PUBLICATION supabase_realtime ADD TABLE public.product_seat_changes;

CREATE FUNCTION public.note_product_seat_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_product_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_product_id := OLD.product_id;
  ELSE
    v_product_id := NEW.product_id;
  END IF;
  -- A product being deleted takes its seats and entries with it, and its own
  -- row is already gone by the time theirs are: there is nobody left to tell.
  INSERT INTO public.product_seat_changes (product_id, changed_at)
  SELECT p.id, clock_timestamp()
    FROM public.products p
   WHERE p.id = v_product_id
  ON CONFLICT (product_id) DO UPDATE SET changed_at = EXCLUDED.changed_at;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.note_product_seat_change() IS 'Trigger on seats (insert, an end, a delete) and waitlist_entries (insert, delete): stamps the product''s product_seat_changes row with the clock, so the parent-facing counter hears that the counts may have changed. Writes nothing for a product that is being deleted. Granted to nobody.';

REVOKE ALL ON FUNCTION public.note_product_seat_change() FROM PUBLIC;

CREATE TRIGGER trg_seats_note_seat_change
  AFTER INSERT OR DELETE OR UPDATE OF ended_at ON public.seats
  FOR EACH ROW EXECUTE FUNCTION public.note_product_seat_change();

CREATE TRIGGER trg_waitlist_entries_note_seat_change
  AFTER INSERT OR DELETE ON public.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION public.note_product_seat_change();

-- ---------------------------------------------------------------------------
-- The capacity rule: held seats overlapping a period.
-- ---------------------------------------------------------------------------

DROP FUNCTION public.count_held_seats(uuid);

CREATE FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone DEFAULT NULL) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT COUNT(*)::INTEGER
    FROM public.seats s
   WHERE s.product_id = p_product_id
     AND public.is_held_seat(s.ended_at)
     AND tstzrange(s.started_at, s.ended_at, '[)')
         && tstzrange(p_starts_at, p_ends_at, '[)');
$$;

COMMENT ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) IS 'The seats on a product that hold their place (is_held_seat) and overlap the period [p_starts_at, p_ends_at), p_ends_at NULL meaning open-ended — the number a product''s seat cap is measured against for a new seat with that period, since the cap says that at no instant are more than seat_count seats live at once. A club''s new seat starts now and is open, and every held seat overlaps it, so a club counts every held seat; a dated seat''s new seat is one day (dated_seat_period), and only the seats of that date overlap it. A waitlist entry and a pending booking hold no seat and are not counted. Asked by a writer holding the product lock, and by the seat-count reads. service_role only.';

REVOKE ALL ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.count_held_seats(p_product_id uuid, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone) TO service_role;

-- ---------------------------------------------------------------------------
-- The counts, derived when read.
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) RETURNS TABLE(product_id uuid, held_count integer, waitlist_count integer)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT p.id,
         public.count_held_seats(p.id, now(), NULL),
         (SELECT COUNT(*)::integer
            FROM public.waitlist_entries w
           WHERE w.product_id = p.id)
    FROM public.products p
   WHERE p.id = ANY (p_product_ids)
   ORDER BY p.id;
$$;

COMMENT ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) IS 'Per product asked for that exists: held_count, the seats holding their place now (count_held_seats from now, open-ended — every seat that holds its place), the number a club''s seat cap is measured against and the parent-facing counter shows; and waitlist_count, its waitlist entries. On a product that sells seats by session held_count is every date still held, which no cap is measured against; its per-date counts are get_session_seat_counts. SECURITY DEFINER because it is an aggregate over other families'' seats and entries, which no caller may read: it hands back the two numbers alone, identical for every caller, anon included, as the public rollup it replaces did. A live view subscribes to product_seat_changes and reads this again.';

REVOKE ALL ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO anon;
GRANT EXECUTE ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_product_seat_counts(p_product_ids uuid[]) TO service_role;

-- is_held_seat names the counts by where they are now derived.
COMMENT ON FUNCTION public.is_held_seat(p_ended_at timestamp with time zone) IS 'Whether a seat whose period ends at p_ended_at holds its place on the product: it has not ended by the clock at the moment of asking (clock_timestamp()) — it is open, or ends at an instant still to come — whether it has started or is still to start. The question capacity and the seat writers'' gates ask: the seat cap and the seat counts read for families (count_held_seats), whether a participant already holds a seat, and the exclusion between a seat and a waitlist entry. A writer asks under the product lock, and its now() is its transaction''s start, which predates the lock, so neither side of the question can be asked of now(). The start is not asked at all: a seat another writer started while this one queued began after this one''s now(), is not yet live to it (is_live_seat), and yet holds its place. The end is asked of the clock: writers stamp an end with their own now(), so a seat another writer ended while this one queued can carry an end later than this one''s now(), and read against now() it would still hold its place — a paid booking confirmed as a duplicate, a rejoin refused, a place counted twice. The clock when asked is past every end a committed writer stamped and every end this transaction stamped itself, so none of those seats holds its place. Readers asking who is in the club now — rosters, access — ask is_live_seat. VOLATILE because it reads the clock.';
