import { describe, it, expect } from "vitest";
import { searchTerms } from "@/lib/search";

/**
 * The tokenizer that decides what "matches what I typed" is *made of*.
 *
 * Every people surface asks the shared read, so that one rule decides what
 * matches everywhere — two surfaces each matching for themselves could find
 * different people for one query. What a term *is* belongs here and what a
 * *match* is belongs to the database; the service tests pin the terms
 * reaching the request.
 */

describe("searchTerms", () => {
  it("splits a full name into one term per word", () => {
    expect(searchTerms("Anna Virtanen")).toEqual(["Anna", "Virtanen"]);
  });

  // A comma is how a name gets typed surname-first.
  it("cuts on a comma as well as whitespace", () => {
    expect(searchTerms("Virtanen, Anna")).toEqual(["Virtanen", "Anna"]);
  });

  // PostgREST reads `*` as an ilike wildcard before the pattern reaches SQL, so
  // a stray one would match everybody rather than nobody.
  it("cuts on a wildcard", () => {
    expect(searchTerms("Anna*")).toEqual(["Anna"]);
  });

  it("yields nothing for a query with no searchable term", () => {
    expect(searchTerms("  ,  ")).toEqual([]);
  });
});
