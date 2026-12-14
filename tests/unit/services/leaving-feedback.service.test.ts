import { describe, expect, it, vi } from "vitest";
import {
  createFetchStubbedClient,
  postgrestPage,
} from "../../mocks/postgrest-fetch";
import { LeavingFeedbackService } from "@/services/leaving-feedback/leaving-feedback.service";

/**
 * **The person a leaving answer is about is named by their role.** The place
 * may be a child's or, on a product for adults, the parent's own, so one list
 * holds both: a gamer is named by first name alone, an adult in full.
 */

function row(id: string, participant: Record<string, unknown>) {
  return {
    id,
    reason: "schedule",
    comment: null,
    created_at: "2026-11-02T10:00:00Z",
    seat: {
      ended_at: "2026-11-30T10:00:00Z",
      is_held: false,
      end_cause: "cancelled",
      enrollment: {
        product: {
          id: "6c1f0b8e-2d4a-4b7e-9a35-0e8d7c6b5a41",
          product_type: "consumer_club",
          translations: [{ locale: "en", name: "Minecraft Club" }],
        },
        participant,
      },
      subscription: null,
    },
  };
}

describe("LeavingFeedbackService.getAdminLeavingFeedback", () => {
  it("names a gamer by first name alone and an adult in full", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    fetchMock.mockResolvedValue(
      postgrestPage(
        [
          row("a", {
            id: "0d6f3a2b-7c84-4e19-b5a0-91c2d3e4f5a6",
            first_name: "Aino",
            last_name: "Virtanen",
            role: "gamer",
          }),
          row("b", {
            id: "7e2c9b14-3f5d-4a68-8c07-d1e2f3a4b5c6",
            first_name: "Marja",
            last_name: "Virtanen",
            role: "customer",
          }),
        ],
        { from: 0, total: 2 },
      ),
    );

    const service = new LeavingFeedbackService(createFetchStubbedClient(fetchMock));
    const answers = await service.getAdminLeavingFeedback("en");

    expect(answers.map((a) => a.participant.name)).toEqual(["Aino", "Marja Virtanen"]);
  });
});
