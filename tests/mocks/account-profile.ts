/**
 * The `profiles` table as the any-authenticated gate reads it.
 *
 * That gate reads the caller's row by primary key — `select("id")`, one `eq`,
 * `maybeSingle()` — and answers 401 when there is none, because a session whose
 * auth user has no profile is not an account. A route test on that posture
 * hands this to its server client's `from("profiles")`, so a signed-in caller
 * is an account unless the case says otherwise.
 *
 * `answer` decides each read: `"account"` (the row, the default), `"none"` (no
 * row) or `"error"` (the read fails).
 */
export function accountProfileTable(
  answer: () => "account" | "none" | "error" = () => "account",
) {
  return {
    select: () => ({
      eq: (_column: string, id: string) => ({
        maybeSingle: () => {
          const result = answer();
          return Promise.resolve(
            result === "error"
              ? { data: null, error: { message: "profile read failed" } }
              : { data: result === "account" ? { id } : null, error: null },
          );
        },
      }),
    }),
  };
}
