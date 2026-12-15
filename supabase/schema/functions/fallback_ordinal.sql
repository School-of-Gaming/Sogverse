--
-- Name: fallback_ordinal(public.product_groups); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.fallback_ordinal(public.product_groups) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $_$
  -- The group is read by its id, never from the row handed in, so a row made up
  -- by the caller answers about nothing but the stored group with that id.
  SELECT ranked.ordinal::integer
    FROM (
          SELECT sibling.id,
                 sibling.name,
                 row_number() OVER (ORDER BY sibling.created_at, sibling.id) AS ordinal,
                 count(*) OVER () AS group_count
            FROM public.product_groups self
            JOIN public.product_groups sibling ON sibling.product_id = self.product_id
           WHERE self.id = ($1).id
         ) AS ranked
   WHERE ranked.id = ($1).id
     AND ranked.name IS NULL
     AND ranked.group_count > 1;
$_$;


--
-- Name: FUNCTION fallback_ordinal(public.product_groups); Type: COMMENT; Schema: public; Owner: -
--

COMMENT ON FUNCTION public.fallback_ordinal(public.product_groups) IS 'Where an unnamed group stands among its product''s groups, for the label the app shows in place of a name: its 1-based place in the product''s groups ordered by (created_at, id), named groups counted too, which the app turns into a letter (1 is A, 27 is AA). NULL when the group is named, since a name is always shown, and when it is its product''s only group, which shows no group name at all. Derived on every read, never stored, so adding or deleting a group moves the labels after it. A computed field: a direct read selects fallback_ordinal beside the group''s name, and every function that returns a group''s name returns this beside it. SECURITY DEFINER because the sibling groups it counts are not the caller''s to read — a family sees only its own child''s group — and it hands back one number and nothing of the other groups. It reads the stored group by the id of the row it is handed and trusts none of that row''s other fields, so its answer depends on nobody''s identity and is the same for every caller who holds the group.';


--
-- Name: FUNCTION fallback_ordinal(public.product_groups); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fallback_ordinal(public.product_groups) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fallback_ordinal(public.product_groups) TO authenticated;
GRANT ALL ON FUNCTION public.fallback_ordinal(public.product_groups) TO service_role;


