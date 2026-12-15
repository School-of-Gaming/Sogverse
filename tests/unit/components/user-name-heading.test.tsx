import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { UserNameHeading } from "@/components/admin/user-name-heading";
import { createMockGamerProfile, createMockProfile } from "../../mocks/supabase";

/**
 * **The admin user page's title names a gamer by first name alone**, and anyone
 * else by first and last name.
 */

vi.mock("@/services/users/users.queries", () => ({
  useProfile: () => ({ data: undefined }),
}));

describe("the admin user page's title", () => {
  it("names an adult in full", () => {
    render(
      <UserNameHeading
        userId="5a1d7e3c-9b2f-4c86-a0e4-7f3b2c1d9e85"
        initialProfile={createMockProfile({ first_name: "Marja", last_name: "Virtanen" })}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Marja Virtanen");
  });

  it("names a gamer by first name alone", () => {
    render(
      <UserNameHeading
        userId="9b0c6f1e-3a52-4c1d-8f4e-2d7a6b9c1e30"
        initialProfile={createMockGamerProfile({ first_name: "Aino", last_name: "Virtanen" })}
      />,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Aino");
  });
});
