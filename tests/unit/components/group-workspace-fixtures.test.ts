import { describe, expect, it } from "vitest";
import {
  entryCompleteness,
  entryOwesCreations,
  isOwedCreationOnEntry,
  type CreationsObligation,
  type PastSessionFeedEntry,
} from "@/components/gedu/session-feed";
import {
  buildGroupWorkspaceFixture,
  GROUP_WORKSPACE_SCENARIOS,
} from "@/components/group-workspace/mock-workspace-fixtures";
import { sessionEntryId } from "@/lib/session-occurrence";

/**
 * ============================================================================
 * The workspace preview fixtures, checked against the derivations they feed.
 * ============================================================================
 *
 * A preview scenario fails **silently**: nothing throws when a fixture stops
 * producing the state its label promises, the page simply renders the ordinary
 * one and a reviewer sees a roster with no marks on it and assumes that is what
 * the feature looks like. The `owed` scenario is the one most exposed to that,
 * because the state it exists to show is an *alignment* between four separate
 * things — a flag, an end date, a schedule and a roster's creations — none of
 * which is wrong on its own when it drifts.
 *
 * So the alignment is asserted here, against the real derivations rather than a
 * restatement of them. Nothing is rendered: what could go wrong is arithmetic.
 *
 * **One line is restated rather than imported, deliberately.** `obligationFor`
 * below rebuilds the obligation the workspace body derives, and every part of
 * it but one is the real thing — the document's final session and
 * `sessionEntryId` are what the page reads. The exception is the `withCreations` set, whose
 * derivation in the body is a one-line filter over a map the shell has already
 * built; extracting a shared helper for it would cost a module and an import to
 * spare a single `list.length > 0`. The drift it leaves exposed is
 * correspondingly small, and it is the one thing in this file a reader should
 * check by eye rather than trust.
 */

/** The instant every fixture below is built around — a Wednesday. */
const NOW = new Date("2026-03-18T09:00:00.000Z");

/** The obligation the workspace body derives, rebuilt from the fixture here. */
function obligationFor(
  fixture: ReturnType<typeof buildGroupWorkspaceFixture>,
): CreationsObligation | null {
  const { product, my_group_id: groupId } = fixture.data;
  if (!product.requires_gamer_creations) return null;
  // The document's final session, exactly as the workspace body reads it.
  const date = fixture.data.final_session_date;
  return {
    finalEntryId: date === null ? null : sessionEntryId(groupId, date),
    withCreations: new Set(
      Object.entries(fixture.memberFlair.creations)
        .filter(([, list]) => list.length > 0)
        .map(([participantId]) => participantId),
    ),
  };
}

describe("every workspace scenario", () => {
  for (const scenario of GROUP_WORKSPACE_SCENARIOS) {
    /**
     * The ids the live page derives are `(group, product-local date)` pairs —
     * the row's own key in Postgres — and the workspace looks entries up by
     * building one. A fixture keying its entries any other way cannot be found
     * by anything that does that, which is a whole class of scenario that
     * renders but shows nothing.
     */
    it(`${scenario}: keys its entries the way the live page does`, () => {
      const fixture = buildGroupWorkspaceFixture(NOW, scenario);
      const groupId = fixture.data.my_group_id;

      expect(fixture.entries.length).toBeGreaterThan(0);
      for (const entry of fixture.entries) {
        // A holiday line is keyed by its break, as the builder keys it.
        expect(
          entry.id.startsWith(entry.kind === "holiday" ? "holiday:" : `${groupId}:`),
        ).toBe(true);
      }
      // Unique, or two sessions would share a card's identity — which is what
      // the (group, date) key guarantees in the database too.
      expect(new Set(fixture.entries.map((e) => e.id)).size).toBe(
        fixture.entries.length,
      );
    });

    /**
     * The fixture states the run's final session the way the database hands
     * it over: the last date of its plan inside the term that the feed has not
     * cancelled, on a weekday the schedule names — or the obligation hangs off
     * a day the scenario never meant. An open-ended run has none.
     */
    it(`${scenario}: names the final session its plan names`, () => {
      const { data, entries } = buildGroupWorkspaceFixture(NOW, scenario);
      const { start_date: startDate, end_date: endDate } = data.product;
      if (endDate === null) {
        expect(data.final_session_date).toBeNull();
        return;
      }
      const cancelled = new Set(
        entries.flatMap((entry) =>
          entry.kind === "cancelled" ? [entry.sessionDate] : [],
        ),
      );
      const running = data.planned_sessions
        .map((session) => session.date)
        .filter(
          (date) =>
            date >= startDate &&
            date <= endDate &&
            !cancelled.has(date),
        );
      expect(data.final_session_date).toBe(running.at(-1) ?? null);
      if (data.final_session_date !== null) {
        // 0 = Monday, as the slots store it; the bare date is UTC-pinned.
        const weekday =
          (new Date(`${data.final_session_date}T00:00:00Z`).getUTCDay() + 6) % 7;
        expect(
          data.product.schedule_slots.map((slot) => slot.weekday),
        ).toContain(weekday);
      }
    });
  }

  it("flags exactly the two products the creations signal has states for", () => {
    // A flagged run has two states worth a page and each needs a run of its
    // own: one still going (the camp, nothing owed and no block yet) and one
    // finished (`owed`, amber). A third flagged scenario would be a signal
    // turned on somewhere that shows nothing the other two do not.
    const flagged = GROUP_WORKSPACE_SCENARIOS.filter(
      (s) =>
        buildGroupWorkspaceFixture(NOW, s).data.product
          .requires_gamer_creations,
    );
    expect(flagged).toEqual(["camp", "owed"]);
  });
});

describe("the camp scenario", () => {
  const fixture = buildGroupWorkspaceFixture(NOW, "camp");

  it("has a final session, and it is still ahead of now", () => {
    // The pre-end half of the signal, and the same alignment the owed scenario
    // needs: the end date, the schedule's weekdays and the furthest-away entry
    // all naming one day. Without it the derivation looks up an entry nothing
    // carries and the scenario is not showing the state it is for.
    const obligation = obligationFor(fixture);
    expect(obligation).not.toBeNull();
    const final = fixture.entries.find(
      (entry) => entry.id === obligation!.finalEntryId,
    );
    expect(final).toBeDefined();
    expect(final!.kind).toBe("future");
    expect(final!.endsAt.getTime()).toBeGreaterThan(NOW.getTime());
  });

  it("owes nothing yet, and its final session owes no creation from anybody", () => {
    // Nobody has published anything and nothing is owed, because a session that
    // has not happened cannot be behind on anything — and with nobody marked
    // present on it yet, there is nobody the block would list.
    const obligation = obligationFor(fixture);
    expect(obligation!.withCreations.size).toBe(0);
    const final = fixture.entries.find(
      (entry) => entry.id === obligation!.finalEntryId,
    )!;
    expect(entryCompleteness(final, fixture.feedRoster, obligation)).toBeNull();
    if (final.kind !== "future") throw new Error("The camp's run has ended.");
    expect(
      fixture.feedRoster.filter((gamer) => isOwedCreationOnEntry(final, gamer)),
    ).toEqual([]);
  });
});

describe("the owed scenario", () => {
  const fixture = buildGroupWorkspaceFixture(NOW, "owed");

  /** The run's final session, which in this scenario has been and gone. */
  function finalPastEntry(
    obligation: CreationsObligation | null,
  ): PastSessionFeedEntry {
    const final = fixture.entries.find(
      (e) => e.id === obligation!.finalEntryId,
    );
    if (final?.kind !== "past") throw new Error("No past final session.");
    return final;
  }

  it("has a final session, and it is an entry the feed actually holds", () => {
    // The whole alignment in one assertion: the end date, the schedule's
    // weekday and the newest entry's date all have to name the same day, or
    // the derivation looks up an id nothing carries and the page goes quiet.
    const obligation = obligationFor(fixture);
    expect(obligation).not.toBeNull();
    expect(obligation!.finalEntryId).not.toBeNull();
    expect(fixture.entries.map((e) => e.id)).toContain(
      obligation!.finalEntryId,
    );
  });

  it("has finished: its final session is the newest entry, and it is past", () => {
    const obligation = obligationFor(fixture);
    const final = fixture.entries.find(
      (e) => e.id === obligation!.finalEntryId,
    );
    expect(final?.kind).toBe("past");
    // Newest, because a run with sessions after its last one is not over.
    expect(final?.id).toBe(fixture.entries[0].id);
    expect(final!.endsAt.getTime()).toBeLessThan(NOW.getTime());
  });

  it("leaves at least two members owing, and most of the roster done", () => {
    const obligation = obligationFor(fixture);
    const final = finalPastEntry(obligation);
    // Owing is the final session's own question: present at it, and no
    // creation in yet.
    const owing = fixture.feedRoster.filter(
      (member) =>
        isOwedCreationOnEntry(final, member) &&
        !obligation!.withCreations.has(member.id),
    );
    // Two, so the marker is seen more than once and never reads as a quirk of
    // one row; and a minority, so the warning tone has a lit roster to stand
    // out against rather than becoming the roster's default.
    expect(owing.length).toBeGreaterThanOrEqual(2);
    expect(owing.length).toBeLessThan(fixture.feedRoster.length / 2);
  });

  it("owes creations and nothing else on the final session", () => {
    // The point of the scenario: one cause for the amber, so a reviewer is not
    // left guessing which of four obligations the card is complaining about.
    const obligation = obligationFor(fixture);
    const final = finalPastEntry(obligation);

    expect(entryOwesCreations(final, fixture.feedRoster, obligation)).toBe(true);
    expect(entryCompleteness(final, fixture.feedRoster, obligation)).toBe(
      "needs_attention",
    );
    // Without the obligation the very same entry is finished — which is what
    // proves the other three are discharged rather than merely assumed.
    expect(entryCompleteness(final, fixture.feedRoster, null)).toBe("complete");
  });

  it("leaves every earlier session complete", () => {
    // The contrast is what makes the amber legible: one flagged card at the
    // top of a run of green ones.
    for (const entry of fixture.entries.slice(1)) {
      expect(entryCompleteness(entry, fixture.feedRoster, null)).toBe(
        "complete",
      );
    }
  });
});
