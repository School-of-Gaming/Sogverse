import { PausedIcon } from "@/components/member-flair";
import type { AdminGamerPlace } from "@/services/enrollments/enrollments.service";

/**
 * The mark after a club's name in a gamer's places on the admin user page:
 * the seat's pause as the database answered it, or nothing for a waitlist
 * entry, which holds no seat and so no pause.
 */
export function UserPlacePauseMark({ pause }: { pause: AdminGamerPlace["pause"] }) {
  if (pause === null) return null;
  return (
    <PausedIcon
      paused={pause.paused}
      firstSessionBackAt={pause.firstSessionBackAt}
      overdue={pause.overdue}
    />
  );
}
