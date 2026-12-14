"use client";

import { Heading } from "@sog/ui";
import { useProfile } from "@/services/users/users.queries";
import type { Profile } from "@/types";

/**
 * A person's name as the title of their admin detail page.
 *
 * A client island on the same seeded profile query as the address and username
 * lines under it, because a gamer's name is corrected from the personal-details
 * dialog on this page: the save seeds that query, so the dialog closes onto the
 * new name in place rather than the old one until a reload.
 */
export function UserNameHeading({
  userId,
  initialProfile,
}: {
  userId: string;
  initialProfile: Profile;
}) {
  const { data } = useProfile(userId, { initialData: initialProfile });
  const profile = data ?? initialProfile;

  return (
    <Heading level={1} step="section">
      {[profile.first_name, profile.last_name].filter(Boolean).join(" ")}
    </Heading>
  );
}
