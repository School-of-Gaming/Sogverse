---
name: create-admin-account
description: Create a new admin account on staging or prod by hand, since no UI or route mints one — a passwordless auth user through the Admin API, then the admin profile inserted over psql.
---

# Creating an admin account by hand

There is no registration route, script, or admin UI that mints an **admin** account —
`create_parent`, `create_gedu` and `create_gamer` each write their own role, and no
function writes `admin`. Admins are made by hand, in two steps (connection details:
the `remote-supabase` skill):

1. `POST {SUPABASE_URL}/auth/v1/admin/users` with the service-role key — `email`,
   `email_confirm: true`, and `user_metadata: { display_name }` (the label the Supabase
   Auth dashboard shows; nothing reads it to build the account). This makes the sign-in
   only: no profile exists yet, and an auth user without one is not an account — the app
   treats it as a sign-up that never finished.
2. Over psql, the profile, in the same session as the check that it is missing:
   `INSERT INTO public.profiles (id, email, role, first_name, last_name, locale, registration_completed_at)
   SELECT id, email, 'admin', '<First>', '<Last>', '<locale>', now() FROM auth.users WHERE id = '<uuid>'`.
   The address comes from `auth.users`, so the two halves start identical. The locale is
   one the app ships (`src/lib/constants/locales.ts`, e.g. `fi`): the language the admin
   reads the app and their mail in, and the column's CHECK refuses a malformed one.
   `registration_completed_at` is stamped as every create function stamps it: a NULL
   there reads as an account that never finished signing up, to anything still reading
   the column.
   There is **no `admin_profiles` extension table** and no `customer_profiles` row — an
   admin is a bare `profiles` row. (Two legacy staging admins still carry a stale
   `customer_profiles` row; that is drift, not the pattern.)

- **Do step 2 promptly.** Until the profile exists the auth user is a leftover, and the
  next registration or address change naming that address deletes it to take the address.
- **Omit `password` entirely — owner's ruling, 2026-08-21.** The person sets their own
  through `/api/auth/forgot-password`, which needs only a `profiles` row matching the
  email — no role check, no prior password — and mails in `profiles.locale`.
- **Get it right on the first call.** There is no clean way to unset a password
  afterwards — the admin PATCH takes a new password but will not clear one. If an
  account was created with one, DELETE the auth user and re-create it passwordless (the
  `profiles` row cascades away, so re-run step 2) — cheap only while the account is
  brand new and nothing references it.
- **Caveat (2026-08-21):** GoTrue writes a 60-char bcrypt hash into
  `auth.users.encrypted_password` even when the create call sends no `password` key.
  Neither `""` nor `" "` authenticates, so the account is unusable-by-password as
  intended.

**Verify:** `SELECT p.role, p.email = u.email AS same_address, p.locale,
p.registration_completed_at IS NOT NULL AS stamped FROM public.profiles p
JOIN auth.users u ON u.id = p.id WHERE p.id = '<uuid>'` returns `admin`, `true`, the
locale you set and `true`, and `SELECT 1 FROM public.customer_profiles WHERE user_id = '<uuid>'`
returns nothing.
