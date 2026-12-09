/**
 * **Product pages** — a family's product page scrolled to its sessions, and the
 * admin product page with the participant picker open. Signed in, against a
 * server on a local stack built from `supabase/rich-seed.sql`.
 *
 *   node scripts/preview-export/export.mjs --preset product-pages --base http://localhost:3021
 *
 * It is the preset that shows what the tool is for: each capture is the screen
 * as the device shows it, scrolled to the section that matters or with the
 * sheet open, rather than a whole page to hunt through.
 *
 * **Reached by clicking, because the rich seed's ids are generated.** Every
 * account and product gets `gen_random_uuid()` (the avatar identicon is drawn
 * from the id's bytes), so no route can name a product or an enrolment up
 * front. Each entry starts on a page whose path is fixed — the parent's
 * dashboard, the admin's product list narrowed to municipality clubs — and
 * clicks through to the page under review, the way its reader gets there.
 *
 * - **The family page** is Milo's Minecraft Java Club: the one club of
 *   `parent@example.com`'s children that no sibling shares, so its card is the
 *   only link with that name on the dashboard. Shot in English and Finnish,
 *   the two languages the seed names the club in.
 * - **The admin page** is the Youth Centre Game Club, a municipality club: a
 *   paid consumer club has no "Add participant" (only a subscription can seat
 *   anyone there), so the picker needs a product an admin can comp a seat on.
 *   Desktop and English only — admin pages are not reviewed at phone width.
 */

/** The club's name on its dashboard card, as the seed writes it per locale. */
const JAVA_CLUB = { en: "Minecraft Java Club", fi: "Minecraft Java -kerho" };

/** The family product page's sessions feed, by its heading, in any locale. */
const SESSIONS_HEADING = {
  role: "heading",
  name: { message: "familyProduct.feedHeading" },
};

const preset = {
  title: "Product pages",
  description:
    "A family's product page at its sessions feed, and the admin product page with the participant picker open.",
  groups: [
    {
      label: "Family product page",
      entries: [
        {
          slug: "family--sessions",
          label: "Family product page — sessions",
          viewer: "parent",
          route: "/parent",
          locales: ["en", "fi"],
          steps: [
            { click: { role: "link", name: (locale) => JAVA_CLUB[locale] } },
            { waitFor: SESSIONS_HEADING },
          ],
          focus: SESSIONS_HEADING,
        },
      ],
    },
    {
      label: "Admin product page",
      entries: [
        {
          slug: "admin--participant-picker",
          label: "Admin product page — add participant",
          viewer: "admin",
          route: "/admin/products?type=municipality-clubs",
          viewports: ["desktop"],
          locales: ["en"],
          steps: [
            { click: { text: "Youth Centre Game Club" } },
            {
              click: {
                role: "button",
                name: { message: "admin.products.groupsPanel.unassigned.addParticipant" },
              },
            },
            // The sheet's title, not a dialog: a sheet is a panel with no
            // dialog role. It stays mounted while closed, inert, so its title
            // only counts once the sheet is open.
            {
              waitFor: {
                role: "heading",
                name: { message: "admin.products.participantPicker.title" },
              },
            },
          ],
        },
      ],
    },
  ],
};

export default preset;
