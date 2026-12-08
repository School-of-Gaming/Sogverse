"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { GameAccountStatus } from "@/components/game-account";
import { platformForTopic } from "@/lib/products/topics";
import {
  applyDraftToEntry,
  applyPlanDraftToEntry,
  isEditableEntry,
  isPlannableEntry,
  SessionReportSendError,
  type SessionEntryDraft,
  type SessionFeedEntry,
  type SessionReportSendResult,
} from "@/components/gedu/session-feed";
import { GroupWorkspace } from "@/components/group-workspace/GroupWorkspace";
import type { GroupNotesDraft } from "@/components/group-workspace/GroupNotesPanel";
import {
  buildGroupWorkspaceFixture,
  type GroupWorkspaceScenario,
} from "@/components/group-workspace/mock-workspace-fixtures";
import { ATTACHABLE_GAMER_PHOTO_CONSENT_TYPES } from "@/lib/constants/gamer-photo-consents";
import { productLocalDate } from "@/lib/session-occurrence";
import {
  deriveSessionStaffing,
  type SubstitutionRequestInput,
} from "@/lib/session-staffing";
import { useNow } from "@/providers";
import {
  resolveGamerPhotoConsents,
} from "@/services/gamer-photo-consents/resolve-gamer-photo-consents";
import type {
  GamerCreation,
  GeduAssignedProductRosterEntry,
} from "@/types";

/**
 * The gedu's product page built around the session feed, over fixtures.
 *
 * Every editor is fully live against local state: marking each child present or
 * absent (including saving half a roster and coming back to it), typing both
 * session notes on a past *or* a future session — pre-epoch ones included,
 * which open the same record editor — writing the group's standing notes, and,
 * on an in-person product, the site's shared ones, plus correcting a child's
 * game username from the roster — on whichever platform the scenario's topic
 * names, or not at all on the one topic that names none. A flagged session
 * turning into a finished one, and a part-marked one staying flagged, are the
 * two most important things to feel here. Nothing persists past a reload.
 *
 * **The roster's per-member dialog is live too, on every scenario — because the
 * page requires it.** The button at the end of every row opens that member's
 * dialog: the private note on top, the family-facing creations below it, and
 * both halves writing against local state. Most rows are empty, which is the add
 * flow, and saving into either half lights the button while emptying both puts
 * it out again. The club's rail is where the two are seen apart — one row lit by
 * a note, one by a creation, one by both — because the button says only that
 * *something* is there. The newcomer badges are read-only: their meters drain
 * against the scene's frozen clock, which is what lets four ages spread across
 * the window be compared in one screenshot. The two identity scenarios start
 * with nothing lit, which is the quiet roster most real groups are, and their
 * dialogs still write.
 *
 * **The owed marker has a scenario of its own**, because it needs a product
 * flagged as requiring creations whose run has already finished, and no other
 * shape here is that — giving one of them an ended run would cost it the thing
 * it exists to show. On that page the last card reads needs-attention with every
 * ordinary obligation discharged, its timeline marker takes the warning tone,
 * the card itself lists the roster and marks the two it is waiting on, and those
 * two wear the same tone on their roster buttons. Every one of those opens the
 * same dialog every other row's does, which is the point: supplying the creation
 * from either place clears the row, and clearing the last one turns the card
 * green while you watch.
 *
 * **The camp is the same block a month earlier.** It is flagged too, with a run
 * that has not finished, so the last day of it — the top of the future block,
 * behind the divider's reveal — carries the creations block informationally:
 * nought of nine, nothing owed, and every name already a way in to the dialog.
 * That is the half of the signal a finished run cannot show, and it is why the
 * block is not gated on the session having ended.
 *
 * **The camp is where the two marks come apart**: notes on its rows and no badge
 * on any of them, which is the clubs-only badge rule beside a note that has no
 * such gate — and the exact shape the live shell hands a non-club product.
 *
 * **Emailing a report to the families is live too, and reaches nobody.** One
 * press walks the button through all three of its states — send, sending, sent
 * — because what the click runs is a delayed local stamp on the entry rather
 * than a send. That stands in for the refetched row the live page gets back,
 * which is the only way the transition — the flagged card turning finished as
 * the button settles into the time it went — can be looked at at all.
 *
 * **And the send answers three different ways, one per unsent card**, because
 * the fixture says per week what its send does: everything delivered, one
 * address refused, or nothing delivered at all. The three sit within a screen
 * of each other, so the sent line, the partial tally and the error line can be
 * compared against each other in one pass. The failing one succeeds when it is
 * pressed again — a failed send is the only one of the three that leaves a
 * button to press, so the retry is part of what there is to look at.
 *
 * **Photos are part of the edit, and nothing leaves the browser until Save.** A
 * picked or dropped file is prepared here and then sits on the strip as a tile;
 * the ✕ crosses one out; Cancel throws the lot away. Pressing Save is what
 * commits them, which is also the one save in this scene with a pause in it —
 * long enough to see the photo block greyed alongside the register and the two
 * written fields, which is exactly what it did not used to do.
 *
 * **The Roblox scenario is the one whose product asks the photo consent**, so
 * its editors' photo blocks carry the verbal-ask note over a list of who may be
 * photographed, and the other four scenarios are the control — their photo
 * block is exactly what it was before the consent existed. The list is
 * read-only here as it is on the live page: a gedu is told the answer, and only
 * the child's own parent can change it.
 *
 * Every other save resolves immediately, so the in-flight and failure states the
 * live page has are not what this scene is for; the send is the exception on
 * both counts, and its pause is there precisely because the in-flight frame is
 * the one a screenshot cannot show.
 *
 * The fixture is built once from the first `useNow()` value and then held in
 * state — rebuilding it on the 30-second tick would throw away whatever the
 * reviewer had just typed.
 */
export function GeduProductPageScene({
  scenario,
}: {
  scenario: GroupWorkspaceScenario;
}) {
  const liveNow = useNow();
  /**
   * One instant for the whole scene: the fixture's sessions are laid out around
   * it, the feed classifies against it, and the editor predicates answer from
   * it. Frozen at mount rather than ticking, for the same reason the live
   * workspace freezes its feed clock while an editor is open — entries built at
   * one instant and liveness read at another come apart, and the card being
   * edited is where that shows up first.
   *
   * A scene loses nothing by holding still: the camp day runs long enough that
   * whichever state was on screen at mount is the state under review.
   */
  const [now] = useState(liveNow);
  const [fixture] = useState(() => buildGroupWorkspaceFixture(now, scenario));
  /**
   * The roster's photo permissions, or `null` where the scenario's product asks
   * nothing — the scene standing in for what both live shells read.
   *
   * Held beside the fixture rather than recomputed on every render for the same
   * reason everything else here is: the rows never change in a scene, and a
   * fresh map each render would give the block a new prop identity for no
   * reason at all.
   */
  const [photoConsents] = useState(() =>
    fixture.photoConsentRows === null
      ? null
      : resolveGamerPhotoConsents(
          fixture.photoConsentRows,
          ATTACHABLE_GAMER_PHOTO_CONSENT_TYPES,
        ),
  );
  const [data, setData] = useState(fixture.data);
  const [entries, setEntries] = useState<SessionFeedEntry[]>(fixture.entries);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [groupNotes, setGroupNotes] = useState(fixture.groupNotes);
  const [groupNotesEditing, setGroupNotesEditing] = useState(false);
  const [site, setSite] = useState(fixture.site);
  const [siteNotesEditing, setSiteNotesEditing] = useState(false);
  const [gameStatuses, setGameStatuses] = useState<
    Record<string, GameAccountStatus>
  >({});
  /**
   * The Gedu notes, live against local state — the club and the camp seed two
   * each, and the identity scenarios start empty, which is the quiet roster
   * every scenario can be written on from here.
   *
   * Held as a record keyed by participant id, exactly as the live read will hand
   * it over: the roster rows only need "does this person have one", and the
   * dialog looks the text up when it opens.
   */
  const [gamerNotes, setGamerNotes] = useState<Record<string, string>>(
    () => fixture.memberFlair.notes,
  );
  const [noteEditors, setNoteEditors] = useState<Record<string, string>>(
    () => fixture.memberFlair.noteEditors,
  );
  /**
   * The creations, live against local state beside the notes.
   *
   * Keyed the same way and holding the same convention: a member with none has
   * **no key**, so removing the last entry drops the key rather than leaving an
   * empty array behind — which is exactly what the live derivation does with the
   * `[]` the RPC emits, and what puts the row's button back out.
   */
  const [gamerCreations, setGamerCreations] = useState<
    Record<string, readonly GamerCreation[]>
  >(() => fixture.memberFlair.creations);
  /**
   * The group's substitution requests as stored rows, live against local state.
   *
   * Held as the **rows** rather than as the finished staffing, because that is
   * what filing an absence actually changes: the derivation below runs again on
   * the new list, and the card's action turning into a status line is that
   * derivation rather than a flag this scene flipped.
   */
  const [substitutions, setSubstitutions] = useState<readonly SubstitutionRequestInput[]>(
    () => fixture.substitutionRequests,
  );

  /**
   * The entries with their staffing derived from the current rows — the one
   * place the two pieces of state meet.
   *
   * The entries carry their own staffing out of the fixture already; deriving
   * it again here is idempotent for a scene nobody has touched and is what
   * makes one that has been touched correct.
   */
  const staffedEntries = useMemo(
    () =>
      entries.map((entry) => ({
        ...entry,
        staffing: deriveSessionStaffing({
          gedus: fixture.staffingGedus,
          requests: substitutions,
          sessionDate: productLocalDate(entry.startsAt, fixture.sourceTimeZone),
          sessionStartsAt: entry.startsAt,
          viewerId: fixture.viewerId,
        }),
      })),
    [entries, substitutions, fixture],
  );

  /**
   * Which identity this scenario's roster shows, read off the fixture's own
   * topic — exactly as the live page reads it off the product's. `null` on the
   * scenario about no game account, where no row renders an editor and this
   * handler is unreachable.
   */
  const platform = platformForTopic(fixture.data.product.topic);

  // Faked latency has to be cancellable, or a reviewer who navigates away
  // mid-flight leaves a timer setting state on an unmounted tree. One set for
  // both of the scene's delayed writes — the game-name check and the send.
  const pendingTimers = useRef(new Set<number>());
  /**
   * What each past card's send does, seeded from the fixture and **mutated in
   * place**: a week whose send fails is flipped to succeeding, so pressing the
   * same card again shows the recovery rather than the same error forever.
   *
   * A ref rather than state because nothing renders from it — the outcome is
   * only ever read inside the send, one tick after a click that already
   * re-rendered the card.
   */
  const sendOutcomes = useRef(new Map(fixture.sendOutcomes));
  /**
   * Which demo picture the next "upload" settles into. A ref, because nothing
   * renders from it and it must not reset a scene's photos when something else
   * re-renders — and a counter rather than a random pick, so two reviewers
   * adding a photo to the same card get the same page.
   */
  const scenePhotoIndex = useRef(0);
  useEffect(() => {
    const timers = pendingTimers.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // Which editor produced the draft is settled by the entry's own kind, not by
  // the caller: a plan can only land on a future session and a write-up only on
  // a past one, so a mismatch leaves the entry exactly as it was rather than
  // corrupting it into a state the feed can't render.
  //
  // It does not close the editor. The feed does that itself, once the save it
  // was handed has settled — which for a scene is immediately, and for the live
  // page is a round trip later.
  const handleSave = (entryId: string, draft: SessionEntryDraft) => {
    setEntries((prev) =>
      prev.map((entry) => {
        if (entry.id !== entryId) return entry;
        // Both predicates take the clock now: since the kind flips at the
        // session's *end*, "may this take a register" is a question about the
        // start and no longer readable off the kind alone.
        if (draft.kind === "plan") {
          return isPlannableEntry(entry, now)
            ? applyPlanDraftToEntry(entry, draft)
            : entry;
        }
        return isEditableEntry(entry, now)
          ? applyDraftToEntry(entry, draft)
          : entry;
      }),
    );
  };

  /**
   * Email a report to the families — locally, and to nobody.
   *
   * The send itself is the one action on this page that would leave the
   * platform, so a scene must not make it. What it does instead is what the
   * live page's refetch does a round trip later: stamp the entry with the
   * instant it went, which is what puts the button into its sent state and
   * turns the warning-toned card finished.
   *
   * **The stamp is deliberately delayed**, alone among this scene's writes. The
   * button is one control in three states — send, sending, sent — and the
   * middle one is the only part of that sequence a reviewer cannot see in a
   * screenshot: whether the spinner lands in the same slot at the same height,
   * and whether anything under the card moves as the label grows into the sent
   * time. A stamp applied on the click would skip straight past it.
   *
   * **Which of the three answers a press gets is the card's own**, read off the
   * fixture by entry id. A scene that always succeeded could only ever show the
   * happy path, and the other two are where the card actually has to do
   * something: hold a tally beside a button that has already gone quiet, or
   * hand the button back with a line under it. Keying it to the week rather
   * than to the click is what keeps the page the same page every time it is
   * opened.
   *
   * A failure is also the only outcome that leaves anything to press, so it
   * flips itself to succeeding on the way out — the second press of that card
   * is the recovery, which is the half of the failure worth reviewing.
   */
  const handleSendReport = (
    entryId: string,
  ): Promise<SessionReportSendResult> =>
    new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pendingTimers.current.delete(timer);
        const outcome = sendOutcomes.current.get(entryId) ?? "sent";

        if (outcome === "fails") {
          // Nothing delivered, so nothing is stamped: the card stays flagged
          // and the button comes back, which is the whole point of this one.
          sendOutcomes.current.set(entryId, "sent");
          reject(new SessionReportSendError("failed"));
          return;
        }

        setEntries((prev) =>
          prev.map((entry) =>
            entry.id === entryId && entry.kind === "past"
              ? { ...entry, reportEmailedAt: now }
              : entry,
          ),
        );
        // A partial send is still a send — the seats that got the mail must not
        // get it twice — so the entry is stamped either way and only the tally
        // differs.
        const roster = fixture.feedMembers.roster.length;
        resolve(
          outcome === "partial"
            ? { sent: roster - 1, failed: 1, skipped: 0 }
            : { sent: roster, failed: 0, skipped: 0 },
        );
      }, SIMULATED_SEND_MS);
      pendingTimers.current.add(timer);
    });

  /**
   * Attach one photo — locally, and to nobody. **Reached only by pressing
   * Save**, once per picture the reviewer staged on the card.
   *
   * The bytes really are decoded, downscaled and re-encoded in the browser at
   * pick time, so what a reviewer picks is what they see on the strip, at the
   * shape it will actually be stored at. What the scene stands in for is only
   * the round trip Save makes: a delay long enough to watch the whole editor —
   * the photo block now included — sit greyed while the card commits, and then
   * the staged tiles reappear on the collapsed card as *stored* photos. The
   * stored id is one of the committed demo pictures rather than the pick,
   * because the scene has no bucket to have put the pick in and a `blob:` id is
   * not something the URL helper can resolve.
   *
   * **The claimed dimensions are the pick's, not the demo picture's**, so a
   * photo occupies the same box before and after the save — the one thing in
   * this sequence a reviewer is here to check.
   */
  const handleAddPhoto = (
    entryId: string,
    photo: { file: Blob; width: number; height: number },
  ): Promise<string> =>
    new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        pendingTimers.current.delete(timer);
        const id = `${SCENE_STORED_PHOTO_ART[
          scenePhotoIndex.current % SCENE_STORED_PHOTO_ART.length
        ]}?n=${scenePhotoIndex.current}`;
        scenePhotoIndex.current += 1;
        setEntries((prev) =>
          prev.map((entry) =>
            entry.id === entryId &&
            entry.kind !== "no_record" &&
            entry.kind !== "cancelled" &&
            entry.kind !== "holiday"
              ? {
                  ...entry,
                  images: [
                    ...entry.images,
                    { id, width: photo.width, height: photo.height },
                  ],
                }
              : entry,
          ),
        );
        resolve(id);
      }, SIMULATED_PHOTO_MS);
      pendingTimers.current.add(timer);
    });

  /**
   * Detach one photo — also only on Save, and immediately once there. The
   * crossing-out itself is what the reviewer sees on the strip; this is the
   * write behind it.
   */
  const handleRemovePhoto = (imageId: string): Promise<void> => {
    setEntries((prev) =>
      prev.map((entry) =>
        entry.kind === "no_record" ||
        entry.kind === "cancelled" ||
        entry.kind === "holiday"
          ? entry
          : {
              ...entry,
              images: entry.images.filter((photo) => photo.id !== imageId),
            },
      ),
    );
    return Promise.resolve();
  };

  /**
   * "I can't make this session", locally and to nobody.
   *
   * It adds a row to the same list the fixture seeded, and the staffing above
   * is derived again from it — so the card's action really does turn into a
   * status line with a Withdraw beside it, and the staffing line really does
   * grow a "Substitute needed" entry, both through the derivation the live page
   * runs. Nothing is stored; a reload puts the scene back.
   *
   * The count is `null`, not a number: a request nobody has offered on yet and
   * a request whose count the reader is not entitled to are different facts,
   * and the seeded one already shows what an offered request reads like.
   */
  const handleRequestSubstitution = (entry: SessionFeedEntry) => {
    const sessionDate = productLocalDate(entry.startsAt, fixture.sourceTimeZone);
    setSubstitutions((prev) => [
      ...prev,
      {
        id: `scene-substitution-${sessionDate}`,
        sessionDate,
        requestedBy: { id: fixture.viewerId, firstName: VIEWER_FIRST_NAME },
        role: "primary",
        status: "open",
        substituteId: null,
        offerCount: null,
      },
    ]);
  };

  /** Take one back — withdrawn rather than removed, as the database does it. */
  const handleWithdrawSubstitutionRequest = (requestId: string) => {
    setSubstitutions((prev) =>
      prev.map((request) =>
        request.id === requestId
          ? { ...request, status: "withdrawn" as const }
          : request,
      ),
    );
  };

  const handleSaveGroupNotes = (draft: GroupNotesDraft) => {
    setGroupNotes({
      publicNote: draft.publicNote.length > 0 ? draft.publicNote : null,
      staffNote: draft.staffNote.length > 0 ? draft.staffNote : null,
    });
    setGroupNotesEditing(false);
  };

  // Site notes belong to the building, so a save here would in reality touch every
  // product running there. In the scene it touches this page's copy and stops —
  // but the panel says out loud what the real write would do, which is the part
  // that has to be right before any of this is wired up.
  const handleSaveSiteNotes = (draft: GroupNotesDraft) => {
    setSite((prev) =>
      prev === null
        ? prev
        : {
            ...prev,
            publicNote: draft.publicNote.length > 0 ? draft.publicNote : null,
            staffNote: draft.staffNote.length > 0 ? draft.staffNote : null,
          },
    );
    setSiteNotesEditing(false);
  };

  /**
   * Rewrite one roster member of the gedu's own group, in place.
   *
   * Two of the three writes below are the same traversal — the group, then the
   * member, then the fields — and the third would have been a third copy of it.
   * Scoped to `my_group_id` the way the real RPC is: a peer group's roster is
   * never even loaded on this page, let alone editable.
   */
  const patchMember = (
    gamerId: string,
    patch: Partial<GeduAssignedProductRosterEntry>,
  ) =>
    setData((prev) => ({
      ...prev,
      groups: prev.groups.map((group) =>
        group.id !== prev.my_group_id || group.roster === null
          ? group
          : {
              ...group,
              roster: group.roster.map((member) =>
                member.participant_id === gamerId
                  ? { ...member, ...patch }
                  : member,
              ),
            },
      ),
    }));

  /**
   * A gedu correcting a mistyped game name, **with the platform's round trip
   * faked at a realistic latency**.
   *
   * The point of doing it here rather than saving instantly is that the check is
   * the whole reason the roster row was redesigned: a name goes in, a spinner
   * sits in a slot that was already holding its space, and about a second later a
   * tick or a cross lands in the same slot without anything moving. That sequence
   * is impossible to judge from a static screenshot and trivial to get wrong, so
   * the scene rehearses it — on either platform, since the interaction is the one
   * thing the two share exactly.
   *
   * **A fixture list of handles stands in for the platform's account database**,
   * and it has to, because there is no rule left to stand in for one. The
   * product asks the platform about every name it is given and takes the
   * platform's word; nothing on our side decides in advance which names could
   * exist. A scene that answered from a format check would be rehearsing a gate
   * the product does not have, and would call a real, live handle impossible for
   * the same reason the removed gate did.
   *
   * So the names below are known and everything else misses — which is also what
   * lets a reviewer see both outcomes on purpose rather than by typing something
   * malformed. One of them carries a space, which no format rule of ours ever
   * allowed and which both platforms have live accounts holding.
   *
   * The write is scoped the way the real one is — only the gedu's own group —
   * and it clears the account key **while the check is in flight**, because a
   * verification belongs to the name it was issued for and keeping the old one
   * would render a new, unchecked name in verified green. A check that comes back
   * valid then lands a key of that platform's own shape, matching what the live
   * route does: the server resolves the name before writing, so a successful gedu
   * edit ends up *verified* rather than pending.
   */
  const handleSaveGameUsername = (gamerId: string, username: string) => {
    // Unreachable on the no-platform scenario, whose rows render no editor at
    // all — the guard is what proves that to the compiler.
    if (platform === null) return;
    const trimmed = username.trim();
    const value = trimmed.length > 0 ? trimmed : null;

    patchMember(
      gamerId,
      platform === "minecraft"
        ? { minecraft_username: value, minecraft_uuid: null }
        : { roblox_username: value, roblox_user_id: null },
    );

    // Cleared rather than checked: there is no name to look up, so the row goes
    // straight back to its resting state.
    if (value === null) {
      setGameStatuses(({ [gamerId]: _cleared, ...rest }) => rest);
      return;
    }

    setGameStatuses((prev) => ({ ...prev, [gamerId]: "checking" }));
    const timer = window.setTimeout(() => {
      const verified = SIMULATED_KNOWN_HANDLES.has(value.toLowerCase());
      setGameStatuses((prev) => ({
        ...prev,
        [gamerId]: verified ? "verified" : "unverified",
      }));
      if (!verified) return;
      patchMember(
        gamerId,
        platform === "minecraft"
          ? { minecraft_uuid: SIMULATED_CHECK_UUID }
          : { roblox_user_id: SIMULATED_CHECK_ROBLOX_ID },
      );
    }, SIMULATED_CHECK_MS);
    pendingTimers.current.add(timer);
  };

  /**
   * A Gedu recording, editing or clearing what a member made.
   *
   * The one thing worth feeling here is that this half is **family-facing**: the
   * dialog says so above the fields, and what is typed in the scene is what a
   * parent would read on their own product page. Like the note beside it, an
   * empty list is a real action — it drops the key, and the row's button goes
   * back out unless a note is still holding it lit.
   */
  const handleSaveCreations = (
    participantId: string,
    creations: readonly GamerCreation[],
  ) => {
    setGamerCreations(({ [participantId]: _cleared, ...rest }) =>
      creations.length > 0 ? { ...rest, [participantId]: creations } : rest,
    );
  };

  /**
   * A Gedu writing, rewriting or retiring a note about one member.
   *
   * The text arrives trimmed, and an empty one is a real action rather than a
   * no-op: it **deletes** the key, which is what puts the row back to an unlit
   * note button and is how a Gedu drops guidance that no longer applies. The
   * editor stamp moves with it — this scene's viewer is Sanna, so a note she
   * rewrites now says so, and a cleared note takes its attribution with it
   * rather than leaving a name attached to nothing.
   *
   * Like every write in this scene bar the send, it resolves immediately: the
   * dialog's disabled-until-saved frame is the live page's to show.
   */
  const handleSaveNote = (participantId: string, text: string) => {
    setGamerNotes(({ [participantId]: _cleared, ...rest }) =>
      text.length > 0 ? { ...rest, [participantId]: text } : rest,
    );
    setNoteEditors(({ [participantId]: _dropped, ...rest }) =>
      text.length > 0 ? { ...rest, [participantId]: SCENE_VIEWER } : rest,
    );
  };

  return (
    <GroupWorkspace
      data={data}
      entries={staffedEntries}
      // The same frozen instant the fixture's sessions were laid out around.
      feedNow={now}
      feedMembers={fixture.feedMembers}
      // Resolved from the fixture's stored rows by the very function the two
      // live shells call, so what the block draws — and in particular that a
      // gamer with no row is "not allowed" — is the product's own rule rather
      // than a fixture's opinion of it. `null` on every scenario whose product
      // asks nothing, which leaves the photo block untouched there.
      photoConsents={photoConsents}
      sourceTimeZone={fixture.sourceTimeZone}
      materialUrl={fixture.materialUrl}
      groupPublicNote={groupNotes.publicNote}
      groupStaffNote={groupNotes.staffNote}
      groupNotesEditing={groupNotesEditing}
      onGroupNotesEditingChange={setGroupNotesEditing}
      onSaveGroupNotes={handleSaveGroupNotes}
      site={site}
      siteNotesEditing={siteNotesEditing}
      onSiteNotesEditingChange={setSiteNotesEditing}
      onSaveSiteNotes={handleSaveSiteNotes}
      editingEntryId={editingEntryId}
      onEditEntry={setEditingEntryId}
      onSaveEntry={handleSave}
      onSendReport={handleSendReport}
      onAddPhoto={handleAddPhoto}
      onRemovePhoto={handleRemovePhoto}
      // The gedu half of the staffing pair, live against local state: this is
      // the shell a gedu meets, so it supplies the two callbacks and no
      // staffing editor. No editor appears anywhere on these scenes as a
      // result, which is itself the thing to check.
      onRequestSubstitution={handleRequestSubstitution}
      onWithdrawSubstitutionRequest={handleWithdrawSubstitutionRequest}
      onSaveGameUsername={handleSaveGameUsername}
      gameStatuses={gameStatuses}
      // Every scenario has one, because the page requires one. Passed whole at
      // mount, badges and note buttons included, so nothing arrives on a row after the
      // roster has painted; the live page hands it over in the same staff-scoped
      // read as the roster itself, so it behaves the same way there.
      memberFlair={{
        // The scene's one frozen instant, so the newcomer meter is measured
        // against the same clock the sessions were laid out around.
        now,
        newcomers: fixture.memberFlair.newcomers,
        notes: gamerNotes,
        noteEditors,
        creations: gamerCreations,
        onSaveNote: handleSaveNote,
        onSaveCreations: handleSaveCreations,
      }}
      trainees={fixture.trainees}
      // A staff document carries every sister group in full, so no row is
      // ever drawn by name alone.
      namedOnlyRoomLock={null}
      // The scene's gedu holds the group outright.
      voiceSessionDates={null}
      // Deliberately not passed. A Roblox render can only be resolved by
      // account id through our own route, and a scene must not reach a
      // third-party host on load — so every figure here is the drawn stand-in,
      // verified rows included. The live page resolves the whole roster in one
      // batched call instead.
    />
  );
}

/**
 * Who is looking at this page. The rail names Sanna and Petra as the group's
 * gedus and Sanna writes most of the fixture's sessions up, so she is the one
 * whose name a note rewritten here should carry — a scene that stamped a third
 * name would be showing a colleague nobody on this product is.
 */
const SCENE_VIEWER = "Sanna";

/**
 * Roughly what a Mojang lookup costs over a home connection. Long enough that
 * the spinner is genuinely seen, short enough that nobody reviewing the page
 * thinks it has hung.
 */
const SIMULATED_CHECK_MS = 800;

/**
 * The viewer's own first name, for the request this scene files on their
 * behalf.
 *
 * It is the one name a scene has to know that the fixture's ids do not carry:
 * the live page's request comes back from the database with the requester's
 * name on it, and here there is nobody to ask.
 */
const VIEWER_FIRST_NAME = "Sanna";

/**
 * Roughly what a fan-out of a dozen mails costs the live route, and longer than
 * the lookup above for the same reason the real one is: the send waits on a
 * provider accepting every address, not on one name being resolved. Long enough
 * to watch the spinner sit in the button's own slot and see that nothing under
 * the card moves when the label lands.
 */
const SIMULATED_SEND_MS = 1400;

/**
 * Roughly what a few hundred KB of JPEG costs over a home connection's upstream.
 *
 * Shorter than the send's, because a save can carry several photos and they go
 * one after another — five staged pictures at the send's latency would leave a
 * reviewer watching a frozen editor for seven seconds. Long enough, at this
 * value, to see the one thing photos changed about a save: the block greys with
 * the rest of the card instead of going on working beside it.
 */
const SIMULATED_PHOTO_MS = 600;

/**
 * What a scene's "uploaded" photo settles into.
 *
 * The scene has no bucket, so it cannot hand back the picture that was picked —
 * a `blob:` URL is not something the session-image helper can resolve into a
 * stored object. These are the committed demo pictures instead, taking turns,
 * each one carrying a counter so that adding the same art twice still gives two
 * distinct ids and so two React keys. The counter rides as a query string, which
 * the static file server ignores by definition — a fragment would also have
 * worked, but only because fetch happens to drop one, which is a detail of the
 * transport rather than a property of the URL.
 */
const SCENE_STORED_PHOTO_ART = [
  "/preview-art/session-build.jpg",
  "/preview-art/session-tower.jpg",
  "/preview-art/session-badge.jpg",
] as const;

/**
 * The account key a passed check lands, one per platform, standing in for what
 * the real lookup would return.
 *
 * Each looks like the thing it stands in for — a real generated UUIDv4 where
 * Mojang hands out UUIDs, a positive integer in Roblox's own range where Roblox
 * hands out int64s — rather than a readable string. The roster row treats a
 * non-null key as proof the name is verified, and the fixtures elsewhere in this
 * feature all hold themselves to the same bar. **A scene never fetches the
 * figure it unlocks**: the bundled stand-in is what a preview draws, because a
 * preview must not reach a third-party host on load.
 */
const SIMULATED_CHECK_UUID = "0f0f7f2c-1a5b-4a2a-9d0f-6a2f2b6f4b1e";
const SIMULATED_CHECK_ROBLOX_ID = 2748301956;

/**
 * The handles this scene's stand-in platform knows about, lower-cased because
 * both real lookups are case-insensitive.
 *
 * **A list, not a rule.** Every handle the roster already carries is here, so
 * re-saving a child's own name lands verified rather than reading as a
 * regression; anything else misses and shows the unverified row with its
 * sentence. `Old Timer` is the one that is not on the roster and is the point of
 * the list: a name with a space in it, which our own format checks used to call
 * impossible and which both platforms have been issuing accounts under for
 * longer than they have had signup validators.
 */
const SIMULATED_KNOWN_HANDLES: ReadonlySet<string> = new Set([
  "ainobuilds",
  "vainothebold",
  "eliasredstone",
  "elias_builds",
  "hildahollow",
  "linnealoops",
  "oskarore",
  "siirisky",
  "old timer",
]);
