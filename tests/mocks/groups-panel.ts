import type {
  GroupMemberDetail,
  GroupPanelPerson,
  GroupSeatDetail,
  GroupWaitlistEntryDetail,
} from "@/services/groups/groups.contracts";

/**
 * Items of the admin groups snapshot (`get_product_groups_with_details`), for
 * tests of the groups panel. Each takes its id and overrides; the person half
 * is a child with no game account and no linked parent, which every test
 * bends the one field it is about.
 */

function person(key: string): GroupPanelPerson {
  return {
    participant_id: `gamer-of-${key}`,
    participant_first_name: "Aino",
    participant_birth_year: null,
    participant_birth_month: null,
    participant_gender: null,
    participant_minecraft_username: null,
    participant_minecraft_uuid: null,
    participant_roblox_username: null,
    participant_roblox_user_id: null,
    parent_first_name: null,
    parent_last_name: null,
    parent_email: null,
    participant_email: null,
  };
}

/** A seat in the unassigned inbox. */
export function groupSeat(
  seatId: string,
  overrides: Partial<GroupSeatDetail> = {},
): GroupSeatDetail {
  return {
    ...person(seatId),
    seat_id: seatId,
    enrollment_id: `enrollment-of-${seatId}`,
    seat_started_at: "2026-01-01T00:00:00Z",
    has_live_subscription: false,
    has_payment_marker: false,
    paused: false,
    first_session_back_at: null,
    pause_overdue: false,
    ...overrides,
  };
}

/** A seat placed in a group, with no staff note. */
export function groupMember(
  seatId: string,
  overrides: Partial<GroupMemberDetail> = {},
): GroupMemberDetail {
  return {
    ...groupSeat(seatId),
    placed_at: "2026-01-01T00:00:00Z",
    note: null,
    note_updated_by_first_name: null,
    ...overrides,
  };
}

/** A waitlist entry with no seat offer. */
export function groupWaitlistEntry(
  waitlistEntryId: string,
  overrides: Partial<GroupWaitlistEntryDetail> = {},
): GroupWaitlistEntryDetail {
  return {
    ...person(waitlistEntryId),
    waitlist_entry_id: waitlistEntryId,
    session_date: null,
    waitlisted_at: "2026-01-01T00:00:00Z",
    has_payment_marker: false,
    seat_offer_sent_at: null,
    seat_offer_expiry_notified_at: null,
    seat_offer_deadline: null,
    ...overrides,
  };
}
