import { describe, it, expect, beforeAll } from "vitest";
import { SITE_ORIGIN } from "../../mocks/site-origin";
import {
  buildSessionReportEmail,
  sessionReportSubject,
  type SessionReportSpotlight,
} from "@/lib/email-templates/session-report";
import { getEmailTranslator, type EmailTranslator } from "@/lib/email-templates/translator";
import {
  PHOTO_MAX_HEIGHT,
  PHOTO_PHONE_COLUMN,
  sessionPhotoBox,
  type SessionReportPhoto,
} from "@/lib/email-templates/session-photos";
import { GROUND_TONES } from "@/lib/email-templates/utils";
import { unhold } from "../../helpers/email-holds";
import { MAIL_SPACE } from "@/lib/email-templates/type-scale";
import { BRAND, DARK_THEME, STATUS } from "@/lib/constants/colors";

let t: EmailTranslator;

beforeAll(async () => {
  t = await getEmailTranslator("en");
});

const PRODUCT_URL = `${SITE_ORIGIN}/parent/clubs/3f9c2b7e-5d14-4a8e-9c61-0b2f7e8d4a15`;

const mail = {
  geduName: "Marianne",
  productName: "Minecraft: Cozy Adventures",
  groupName: "Usvalaakso: Kettukallio",
  sessionDate: "Thursday, 20 August 2026",
  sessionTime: "16:30–18:00 EEST",
  reportMarkdown: "# **Lanterns over the Harbour**\n\nToday we welcomed a new member.\n\n## Next week\n\nMore building.",
  productUrl: PRODUCT_URL,
};

/** A family's mail, about one child. */
const base = { ...mail, gamerName: "Aino" };

/** The staff copy, which is about the group and names no child. */
const staff = { ...mail, staffCopy: true as const };

describe("buildSessionReportEmail", () => {
  it("names the gamer, the gedu, the product, the group, the date and the time", () => {
    const html = buildSessionReportEmail(t, "en", base);
    for (const value of [
      "Aino",
      "Marianne",
      "Minecraft: Cozy Adventures",
      "Usvalaakso: Kettukallio",
      "Thursday, 20 August 2026",
      "16:30–18:00 EEST",
    ]) {
      expect(html).toContain(value);
    }
    expect(html).toContain("<!DOCTYPE html>");
  });

  /**
   * The group's label arrives resolved — a name, or a letter among several —
   * and a product's only, unnamed group has none: then the mail does not
   * mention a group at all, neither in its facts nor in the staff copy's intro.
   */
  describe("the group", () => {
    const GROUP_ROW = ">Group</td>";

    it("states a named group in the facts", () => {
      const html = buildSessionReportEmail(t, "en", base);
      expect(html).toContain(GROUP_ROW);
      expect(html).toContain("Usvalaakso: Kettukallio");
    });

    it("states a lettered group in the facts", () => {
      const html = buildSessionReportEmail(t, "en", { ...base, groupName: "Group B" });
      expect(html).toContain(GROUP_ROW);
      expect(html).toContain(">Group B</td>");
    });

    it("drops the row, and nothing else, for a group with no label", () => {
      const html = buildSessionReportEmail(t, "en", { ...base, groupName: null });
      expect(html).not.toContain(GROUP_ROW);
      expect(html).toContain("Thursday, 20 August 2026");
      expect(html).toContain("16:30–18:00 EEST");
      expect(html).toContain("Aino");
    });

    it("names the group in the staff copy's intro, where a family's names the child", () => {
      const html = buildSessionReportEmail(t, "en", staff);
      expect(html).toContain("’s report from ");
      expect(html).not.toContain("Aino");
      expect(html.split("Usvalaakso: Kettukallio").length - 1).toBe(2);
    });

    it("names only the product's session in the staff copy of a group with no label", () => {
      const html = buildSessionReportEmail(t, "en", { ...staff, groupName: null });
      expect(html).toContain("’s report from the ");
      expect(html).toContain("Minecraft: Cozy Adventures");
      expect(html).not.toContain(GROUP_ROW);
    });
  });

  /**
   * The mail goes to every family in the group, whether the child came, was
   * absent or was paused, so neither intro may say the child was there: each
   * names the child's group instead. The attendance claims listed per locale
   * are what must not appear.
   */
  describe("the intro claims membership, never attendance", () => {
    const values = { geduName: "Marianne", gamerName: "Aino", productName: "Minecraft Club" };
    const cases = [
      { locale: "en", claims: ["Aino’s Minecraft Club session", "your Minecraft Club session"], group: "group" },
      { locale: "fi", claims: ["Mukana oli"], group: "ryhmä" },
      { locale: "sv", claims: ["Ainos pass", "ditt pass"], group: "grupp" },
      { locale: "fr", claims: ["la session de Aino", "ta session"], group: "groupe" },
      { locale: "tlh", claims: ["poH Aino ghompu’", "poHlIj"], group: "ghom" },
    ] as const;

    for (const { locale, claims, group } of cases) {
      it(`in ${locale}`, async () => {
        const translate = await getEmailTranslator(locale);
        const intro = translate("sessionReport.intro", values);
        const gamerIntro = translate("sessionReport.gamerIntro", values);
        for (const text of [intro, gamerIntro]) {
          expect(text.toLowerCase()).toContain(group);
          for (const claim of claims) expect(text).not.toContain(claim);
        }
        expect(intro).toContain("Aino");
      });
    }
  });

  it("renders the report's markdown as headings and paragraphs", () => {
    const html = buildSessionReportEmail(t, "en", base);
    // Under the feed variant's outline, as the family's feed paints them.
    expect(html).toMatch(/<h3 [^>]*><strong [^>]*>Lanterns over the Harbour<\/strong><\/h3>/);
    expect(html).toMatch(/<h4 [^>]*>Next week<\/h4>/);
    expect(html).toContain("Today we welcomed a new member.");
  });

  it("strips a link in the report down to its label", () => {
    const html = buildSessionReportEmail(t, "en", {
      ...base,
      reportMarkdown: "Read [the wiki](https://evil.example/page) first.",
    });
    expect(html).toContain("Read the wiki first.");
    expect(html).not.toContain("evil.example");
    // The only anchor in the mail is the My SOG button.
    expect(html.match(/<a /g)).toHaveLength(1);
  });

  it("escapes HTML typed into the report", () => {
    const html = buildSessionReportEmail(t, "en", {
      ...base,
      reportMarkdown: "Tricky <img src=x onerror=alert(1)> text & more",
    });
    // Shown as its own literal text, as the app shows it — never as markup.
    expect(html).not.toContain("<img");
    expect(html).toContain("Tricky &lt;img src=x onerror=alert(1)&gt; text &amp; more");
  });

  it("escapes the facts the caller passes in", () => {
    const html = buildSessionReportEmail(t, "en", { ...base, groupName: "A <b>&</b> B" });
    expect(html).toContain("A &lt;b&gt;&amp;&lt;/b&gt; B");
  });

  it("links the product's page in My SOG, where the reports live", () => {
    const html = buildSessionReportEmail(t, "en", base);
    expect(html).toContain(`href="${PRODUCT_URL}"`);
    expect(html).toContain("View in My SOG");
  });

  /**
   * Gmail flips a button label's colour by luminance and theme; the label
   * carries a class the layout pins to one colour through the Gmail-only
   * background-clip rule. Both halves have to be present for it to work.
   */
  it("pins the button label's colour against Gmail's theme rewriting", () => {
    const html = buildSessionReportEmail(t, "en", base);
    expect(html).toMatch(/<a href="[^"]+" target="_blank" class="pin-dark"/);
    expect(html).toContain("u + .body .pin-dark");
  });

  /**
   * One hairline, between the report and what the mail asks next, and it
   * states the furniture step on both sides of itself rather than leaning on
   * whatever the block above it left. The report's own wrapper carries the
   * block step under it, as any block does.
   */
  it("rules the report off once, with the furniture step on both sides", () => {
    const html = buildSessionReportEmail(t, "en", base);
    const rules = html.match(/<td style="border-top:1px solid [^"]*font-size:0;line-height:0;">/g);
    expect(rules).toHaveLength(1);
    expect(html).toContain(
      `cellspacing="0" style="margin:${MAIL_SPACE.furniture}px 0;">
      <tr>
        <td style="border-top:1px solid ${DARK_THEME.border};`,
    );
    // The report's wrapper is the block that holds its first heading.
    const wrapper = html.indexOf(`<div style="margin:0 0 ${MAIL_SPACE.block}px;">`);
    expect(wrapper).toBeGreaterThan(0);
    expect(html.indexOf("<h3 ")).toBeGreaterThan(wrapper);
  });

  it("keeps brand color out of the report body", () => {
    const html = buildSessionReportEmail(t, "en", base);
    // From the report's title to its last paragraph — the button below it is
    // brand-filled by design. Both ends must be found, or the slice is empty
    // and the assertion below passes on nothing.
    const from = html.indexOf("Lanterns over the Harbour");
    const to = html.indexOf("More building.");
    expect(from).toBeGreaterThanOrEqual(0);
    expect(to).toBeGreaterThan(from);
    const body = html.slice(from, to);
    expect(body).not.toContain(BRAND.act);
    expect(body).not.toContain(BRAND.world);
  });
});

/**
 * The staff copy is the same mail with one thing added, and both halves of that
 * matter: the banner has to be there when the copy is asked for, and it has to
 * be absent from every family mail — a parent reading "this is a copy that went
 * to the group's families" would be worse than the confusion the banner exists
 * to end.
 */
describe("the staff copy's banner", () => {
  const LABEL = "Gedu and Admin copy";
  const IS_A_COPY = "This is a copy of the session report that went to the group";
  const PRIVACY = "Every family received their own separate email";

  it("opens the staff copy by saying what it is and what the families got", () => {
    const html = buildSessionReportEmail(t, "en", staff);

    expect(html).toContain(LABEL);
    expect(html).toContain(IS_A_COPY);
    expect(html).toContain(PRIVACY);
  });

  it("says all of it above the intro, where the reader's alarm already is", () => {
    const html = buildSessionReportEmail(t, "en", staff);

    // The gedu's name is in the intro sentence and nowhere else in the mail.
    const intro = html.indexOf("Marianne");
    expect(intro).toBeGreaterThan(0);
    expect(html.indexOf(LABEL)).toBeLessThan(intro);
    expect(html.indexOf(PRIVACY)).toBeLessThan(intro);
  });

  /**
   * The first block of a mail sits flush: the banner states the furniture step
   * under itself and nothing above, so the staff copy does not open on a gap
   * the family mail does not have.
   */
  it("sits flush at the top of the mail", () => {
    const html = buildSessionReportEmail(t, "en", staff);
    // The outer of the panel's two tables: the one painted in the info edge.
    const start = html.lastIndexOf("<table ", html.indexOf(`background-color:${STATUS.info};`));
    expect(html.slice(start, html.indexOf(">", start))).toContain(
      `style="margin:0 0 ${MAIL_SPACE.furniture}px;`,
    );
    expect(html.indexOf(LABEL)).toBeGreaterThan(start);
  });

  it("is absent from the mail a family receives", () => {
    for (const html of [
      buildSessionReportEmail(t, "en", base),
      buildSessionReportEmail(t, "en", { ...base, staffCopy: false }),
    ]) {
      expect(html).not.toContain(LABEL);
      expect(html).not.toContain(IS_A_COPY);
      expect(html).not.toContain(PRIVACY);
    }
  });

  /**
   * The flag's default is the family mail: an absent `staffCopy` and an explicit
   * `false` produce the identical document, byte for byte. That is what this
   * pins — two renders of the current builder against each other, not this
   * builder against the one that predated the flag, which no assertion here can
   * reach.
   */
  it("renders the same family mail whether the flag is absent or false", () => {
    expect(buildSessionReportEmail(t, "en", { ...base, staffCopy: false })).toBe(
      buildSessionReportEmail(t, "en", base),
    );
  });

  /**
   * The banner is the app's `Alert` in its `info` variant, not a treatment of
   * its own: no ground, a full border in the info hue, the label in that hue
   * and every sentence under it in ink. It carried a 3px brand-orange rule down
   * one edge before that, which is a shape the app has nowhere and which read
   * as a warning — so the brand colours are asserted *absent* here, not merely
   * relocated.
   */
  it("takes its prominence from the info border, not from coloured text", () => {
    const html = buildSessionReportEmail(t, "en", staff);
    // The banner's own two tables, from the outer one's opening tag to its
    // close, so nothing the shell around it emits can satisfy or break these.
    const edge = `background-color:${STATUS.info};background-image:linear-gradient(${STATUS.info},${STATUS.info});`;
    const start = html.lastIndexOf("<table", html.indexOf(edge));
    const innerClose = html.indexOf("</table>", html.indexOf(LABEL));
    const banner = html.slice(start, html.indexOf("</table>", innerClose + 1) + "</table>".length);

    // The Alert's full 1px edge, in the status's own hue: with no ground
    // left, the edge is what brings the eye to the panel. It is drawn as a
    // pinned fill one pixel wide, because a status colour cannot be held and a
    // plain border colour drifts on Gmail iOS — so there is no `border` at all.
    expect(banner).toContain(edge);
    expect(banner).toContain("padding:1px;");
    expect(banner).not.toContain("border:1px solid");
    expect(banner).not.toContain("border-left:");
    // No wash: inside the edge the panel paints the ground it sits on, through
    // the shared tone that follows the shell's two grounds.
    const fills = [...banner.matchAll(/background-color:(#[0-9a-fA-F]{6})/g)].map((m) => m[1]);
    expect(fills).toEqual([STATUS.info, GROUND_TONES.match.base]);
    expect(banner).toContain(`class="${GROUND_TONES.match.className}"`);
    // No brand colour anywhere in it: the accent moved, it did not move over.
    expect(banner).not.toContain(BRAND.act);
    expect(banner).not.toContain(BRAND.world);
    // The label takes the status colour and every sentence under it stays ink,
    // which is the app's Alert under the label rule: colour on a label, never
    // on something the reader reads through. The label is pinned in that
    // colour, since a status colour cannot be held, and the ink is held.
    const colors = [
      ...banner.matchAll(/<p [^>]*?style="[^"]*color:(#[0-9a-fA-F]{6})/g),
    ].map((match) => match[1]);
    expect(colors.length).toBeGreaterThan(1);
    expect(banner).toContain(`<p class="pin-info" style=`);
    expect(colors[0]).toBe(STATUS.info);
    for (const color of colors.slice(1)) {
      expect(color).toBe(DARK_THEME.foreground);
    }
  });
});

/**
 * The photos, and the render that decides how they are built: none of them
 * loading.
 *
 * A parent reads this mail with images off — the default in a large share of
 * inboxes — or reads it a month later, after a photo was deleted and its URL
 * started 404ing. Neither is an edge case, so every assertion here is about the
 * mail that arrives with nothing fetched: a well whose height was known before
 * any byte of JPEG, painted, in the right place, whatever shape the picture is.
 *
 * The second thing under test is that the arrangement needs no stylesheet. One
 * photo per row is the layout at every width, so a client that drops the
 * shell's `<style>` block gets the same grid as one that keeps it.
 */
describe("the photos under the report", () => {
  const BUCKET = "https://xyz.supabase.co/storage/v1/object/public/session-images";

  /** The three shapes real photos come in, as the stored dimensions say. */
  const PHOTOS = {
    landscape: { src: `${BUCKET}/a.jpg`, width: 1600, height: 900 },
    portrait: { src: `${BUCKET}/b.jpg`, width: 900, height: 1600 },
    square: { src: `${BUCKET}/c.jpg`, width: 1200, height: 1200 },
  } as const satisfies Record<string, SessionReportPhoto>;

  const HEADING = "Photos from this session";

  function withPhotos(photos: SessionReportPhoto[], staffCopy = false): string {
    return buildSessionReportEmail(
      t,
      "en",
      staffCopy ? { ...staff, photos } : { ...base, photos },
    );
  }

  /**
   * Every `<img>` in the mail, as its src and the width cap on it. A photo is
   * fluid in every CSS-capable client — the cap lives in `max-width` — so that
   * is the number this suite reads; the pixel attributes beside it are the
   * Word engine's copy of the phone box and are asserted separately.
   */
  function images(html: string): { src: string; maxWidth: number | null }[] {
    return [...html.matchAll(/<img src="([^"]*)"[^>]*>/g)].map((match) => ({
      src: match[1],
      maxWidth: Number(/max-width:(\d+)px/.exec(match[0])?.[1] ?? Number.NaN),
    })).map((image) => ({
      ...image,
      maxWidth: Number.isFinite(image.maxWidth) ? image.maxWidth : null,
    }));
  }

  /** The photos alone — the shell's brand mark is an image too. */
  function photoImages(html: string) {
    return images(html).filter((image) => image.src.startsWith(BUCKET));
  }

  it("renders every photo, in the order it was given them", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]);

    expect(html).toContain(HEADING);
    expect(photoImages(html).map((image) => image.src)).toEqual([
      PHOTOS.landscape.src,
      PHOTOS.portrait.src,
      PHOTOS.square.src,
    ]);
  });

  /**
   * The lead-in and the grid are one piece of furniture: the furniture step
   * above and below the pair, and the lead-in the tight step above the first
   * photo.
   */
  it("sets the photos apart as furniture, under a lead-in", () => {
    const html = unhold(withPhotos([PHOTOS.landscape]));
    const label = html.lastIndexOf("<p ", html.indexOf(HEADING));
    const section = html.lastIndexOf("<div ", label);
    expect(html.slice(section, label).trim()).toBe(
      `<div style="margin:${MAIL_SPACE.furniture}px 0;">`,
    );
    expect(html.slice(label, html.indexOf(">", label))).toContain(
      `margin:0 0 ${MAIL_SPACE.tight}px;`,
    );
  });

  /**
   * The mail this template sent before photos existed is still the mail most
   * reports are. No heading, no empty grid, no space held open for something
   * that is not coming — and an absent array and an empty one mean the same.
   */
  it("leaves a photo-less report exactly as it was", () => {
    const none = buildSessionReportEmail(t, "en", base);

    expect(none).not.toContain(HEADING);
    expect(photoImages(none)).toEqual([]);
    expect(withPhotos([])).toBe(none);
  });

  /**
   * The picture takes the column it is given, and stops at the cap its own
   * ratio buys. A 16:9 is capped above any column this mail has, so it fills
   * one at every width; a 9:16 stops at 225px and never becomes a tower.
   */
  it("draws every photo fluid, under a cap derived from its own ratio", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]);

    for (const photo of [PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]) {
      const box = sessionPhotoBox(photo.width, photo.height);
      expect(html).toContain(`width:100%;height:auto;max-width:${box.maxWidth}px`);
      // The wrapping table is capped to the same number and centred, so a
      // photo narrower than the column is not stretched across it.
      expect(html).toContain(`margin:0 auto;width:100%;max-width:${box.maxWidth}px;`);
    }

    const cap = (photo: SessionReportPhoto) =>
      sessionPhotoBox(photo.width, photo.height).maxWidth;
    // 16:9 at a 400px cap is 711px — wider than the mail's own 560px column,
    // which is what "fills the column at any width" means in arithmetic.
    expect(cap(PHOTOS.landscape)).toBe(711);
    expect(cap(PHOTOS.portrait)).toBe(225);
    expect(cap(PHOTOS.square)).toBe(PHOTO_MAX_HEIGHT);
  });

  /**
   * Outlook on Windows renders through Word, which reads no `max-width` and
   * honours `width="100%"` literally — so a fluid picture with no pixel pair
   * beside it arrives there at the whole column whatever its shape. The pixel
   * attributes are the phone box, which is exactly the layout the card-less
   * shell already gives that client, and every CSS-capable client overrides
   * them with the fluid style asserted above.
   */
  it("states the phone box in pixels, for the engine that reads no CSS", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]);

    for (const photo of [PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]) {
      const box = sessionPhotoBox(photo.width, photo.height);
      expect(html).toContain(
        `<img src="${photo.src}" width="${box.phoneWidth}" height="${box.wellHeight}"`,
      );
      // The wrapping table carries the same width, because Word sizes the
      // table from the attribute too.
      expect(html).toContain(`<table role="presentation" width="${box.phoneWidth}"`);
      // Never wider than the phone's own content column, whatever the cap is.
      expect(box.phoneWidth).toBeLessThanOrEqual(PHOTO_PHONE_COLUMN);
    }

    // A 16:9 fills the phone column; a portrait sits at its cap inside it.
    expect(sessionPhotoBox(1600, 900).phoneWidth).toBe(PHOTO_PHONE_COLUMN);
    expect(sessionPhotoBox(900, 1600).phoneWidth).toBe(225);
    // And a small stored picture is never upscaled into the column.
    expect(sessionPhotoBox(100, 60).phoneWidth).toBe(100);
  });

  /**
   * The whole point of storing the dimensions: the well is a real rectangle
   * before a byte of JPEG is fetched, stated as an attribute *and* in the
   * style, so a client honouring either one holds the space.
   *
   * The height is the one the photo has at the phone's content column, because
   * a cell's height is a minimum: on a desktop column a loaded landscape grows
   * past it, and a blocked one leaves a hole shorter than the picture rather
   * than taller.
   */
  it("reserves a well before a byte of JPEG is fetched", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait]);

    for (const photo of [PHOTOS.landscape, PHOTOS.portrait]) {
      const box = sessionPhotoBox(photo.width, photo.height);
      expect(html).toContain(`height="${box.wellHeight}"`);
      expect(html).toContain(`height:${box.wellHeight}px;font-size:0;line-height:0;`);
    }

    // The arithmetic, spelled out: the phone column is 328px, so a 16:9 is
    // 185px tall there and a 9:16 hits the cap exactly.
    expect(sessionPhotoBox(1600, 900).wellHeight).toBe(185);
    expect(sessionPhotoBox(900, 1600).wellHeight).toBe(PHOTO_MAX_HEIGHT);
    expect(sessionPhotoBox(1200, 1200).wellHeight).toBe(PHOTO_PHONE_COLUMN);
  });

  /**
   * The requirement in one assertion: a blocked portrait must not reserve a
   * screen and a half of nothing. Both numbers stay budgeted whatever shape
   * the stored pair is, the degenerate ones included.
   */
  it("budgets a portrait's height instead of letting it fill the column", () => {
    for (const [width, height] of [
      [1600, 900],
      [1200, 1200],
      [900, 1600],
      [4000, 3000],
      [100, 60],
    ]) {
      const box = sessionPhotoBox(width, height);
      expect(box.wellHeight).toBeLessThanOrEqual(PHOTO_MAX_HEIGHT);
      expect(box.wellHeight).toBeGreaterThan(0);
      expect(box.maxWidth).toBeGreaterThan(0);
      // Never upscaled: a stored width is a ceiling of its own.
      expect(box.maxWidth).toBeLessThanOrEqual(width);
    }
  });

  /**
   * Two kinds of unusable pair take the same square fallback.
   *
   * A dimension that cannot make a ratio must not put NaN in an attribute. And
   * a pair further from square than the aspect limit is not a photo we can
   * size. *Clamping* it to the limit would build the box at 4:1 while the
   * picture drew itself at its true ratio — a stored 1×4096 would get a 1px
   * cap and a 4px well holding a 4096px sliver, a hole nothing fills and a
   * picture nothing contains. The square reserves a sane rectangle instead.
   */
  it("falls back to a square rather than sizing a pair it cannot believe", () => {
    for (const [width, height] of [
      [0, 0],
      [-4, 3],
      [Number.NaN, 900],
      [4096, 1],
      [1, 4096],
    ]) {
      expect(sessionPhotoBox(width, height)).toEqual({
        maxWidth: PHOTO_MAX_HEIGHT,
        phoneWidth: PHOTO_PHONE_COLUMN,
        wellHeight: PHOTO_PHONE_COLUMN,
      });
    }
    // The limit itself is inside the believable range, either way up.
    expect(sessionPhotoBox(4000, 1000).maxWidth).toBe(1600);
    expect(sessionPhotoBox(1000, 4000).maxWidth).toBe(100);
  });

  /**
   * One per row, at every width — no pairs, no spanning tail, and nothing for a
   * media query to stack. The arrangement is the same table in a client that
   * reads the shell's stylesheet and in one that drops it, which is the
   * property the pairs could not have.
   */
  it("gives every photo a row of its own, with no stylesheet to help", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]);

    expect(html).not.toContain('colspan="2"');
    expect(html).not.toContain('width="50%"');
    expect(html).not.toContain("photo-cell");

    const stripped = html.replace(/<style>[\s\S]*?<\/style>/g, "");
    for (const photo of [PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]) {
      expect(stripped).toContain(photo.src);
    }
    expect(photoImages(stripped)).toEqual(photoImages(html));

    // Rows are separated by padding on the cell rather than by a gutter around
    // the whole table, so every photo but the last carries one gap — the tight
    // step. The grid states no margin of its own: the section placing it does.
    expect(html).toContain('cellspacing="0" style="margin:0;"');
    const gapped = `<td align="center" valign="top" style="padding-bottom:${MAIL_SPACE.tight}px;">`;
    expect(html.split(gapped)).toHaveLength(3);
    expect(html.match(/<td align="center" valign="top" style="">/g)).toHaveLength(1);
  });

  /**
   * The well is what the reader sees when nothing loads, so it is a real
   * surface: a palette tone declared twice (Gmail's dark theme rewrites a
   * background-color and leaves a gradient alone) inside the app's own border
   * colour — which is drawn as a pinned fill one pixel wide rather than as a
   * `border`, since a picture cannot be held and a plain border grey comes
   * back near-white on Gmail iOS.
   */
  it("paints the reserved box as a toned well, declared twice", () => {
    const html = withPhotos([PHOTOS.landscape]);

    // The inline tone is the card's, because the inline layout is the phone's
    // and there the well sits on the shell's bare ground.
    expect(html).toContain(
      `background-color:${DARK_THEME.card};background-image:linear-gradient(${DARK_THEME.card},${DARK_THEME.card});`,
    );
    expect(html).toContain(
      `background-color:${DARK_THEME.border};background-image:linear-gradient(${DARK_THEME.border},${DARK_THEME.border});`,
    );
    const well = html.slice(html.lastIndexOf("<table", html.indexOf("<img ", html.indexOf(PHOTOS.landscape.src) - 400)));
    expect(well.slice(0, well.indexOf("<img "))).not.toContain("border:1px solid");
  });

  /**
   * A well is a tone one step off the ground it sits on, and the shell has two
   * grounds: the bare one on a phone, the card above the breakpoint. So the
   * same cell is card-toned inline and ground-toned inside the shell's own
   * wide-viewport rule, which reaches it through the shared "step" class — the
   * same one the staff help-request mail's quoted box takes, so this is one
   * mechanism rather than a rule the photo module owns.
   *
   * It is a re-tone rather than a layout the stylesheet holds up: strip the
   * block and a card-toned well on the dark ground is exactly right, because
   * the dark ground is the only one a client that dropped the block will draw.
   */
  it("re-tones the well against the card, through a class the shell names", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait]);

    // Counted by splitting rather than by a built regex: the class name is a
    // constant, not a pattern.
    expect(html.split(`class="${GROUND_TONES.step.className}"`).length - 1).toBe(2);
    const query = html.slice(html.indexOf("@media"), html.indexOf("</style>"));
    expect(query).toContain(`.${GROUND_TONES.step.className}`);
    expect(query).toContain(`background-color:${DARK_THEME.bg} !important`);
    expect(query).toContain(
      `background-image:linear-gradient(${DARK_THEME.bg},${DARK_THEME.bg}) !important`,
    );
  });

  /**
   * Nothing to read out and nothing to leave behind in a blocked render: the
   * line above the grid is what says what these are.
   */
  it("gives every photo an empty alt", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]);

    const tags = html.match(/<img [^>]*>/g) ?? [];
    expect(tags.length).toBe(photoImages(html).length);
    for (const tag of tags) {
      expect(tag).toContain('alt=""');
    }
  });

  /** The staff copy is the same mail behind a banner, pictures included. */
  it("carries the same photos into the staff copy", () => {
    const family = photoImages(withPhotos([PHOTOS.landscape, PHOTOS.square]));
    const staff = photoImages(withPhotos([PHOTOS.landscape, PHOTOS.square], true));

    expect(staff).toEqual(family);
  });

  /** No `<a>` around a photo: the grid adds no destination the mail did not have. */
  it("adds no link to the mail", () => {
    const html = withPhotos([PHOTOS.landscape, PHOTOS.portrait, PHOTOS.square]);

    expect(html.match(/<a /g)).toHaveLength(1);
  });
});
/**
 * The child's own copy: one sentence addressed to the child instead of to the
 * parent about them, and nothing else different. Both halves are pinned —
 * that the sentence turns, and that the report under it does not — because
 * the second is what makes the first safe to send: a child's copy that drifted
 * in its body would be a fourth mail nobody reviews.
 */
describe("the child's own copy", () => {
  const family = () => buildSessionReportEmail(t, "en", base);
  const child = () => buildSessionReportEmail(t, "en", { ...base, gamerCopy: true });

  it("addresses the framing sentence to the child", () => {
    expect(child()).toContain("report from your ");
    expect(child()).toContain("Hi ");
    expect(family()).not.toContain("report from your ");
  });

  it("leaves everything under the intro byte-for-byte the family's", () => {
    const from = (html: string) => html.slice(html.indexOf("Group"));
    expect(from(child())).toBe(from(family()));
  });

  it("carries no staff banner", () => {
    expect(child()).not.toContain("Gedu and Admin copy");
    expect(child()).not.toContain(`color:${STATUS.info}`);
  });

  it("renders the family mail when the flag is absent or false", () => {
    expect(buildSessionReportEmail(t, "en", { ...base, gamerCopy: false })).toBe(family());
  });
});

/**
 * The spotlights: every enabled one at the foot of the mail, newest first as
 * given, each a picture, a title and a body — open, ruled off, never boxed.
 */
describe("the spotlights at the foot of the mail", () => {
  const BUCKET = "https://xyz.supabase.co/storage/v1/object/public/spotlight-images";

  const SPOTLIGHTS: SessionReportSpotlight[] = [
    {
      title: "Autumn camps <open>",
      body: `Book a place [in the shop](${SITE_ORIGIN}/shop).`,
      image: { url: `${BUCKET}/a.jpg`, width: 1200, height: 600 },
    },
    {
      title: "A new Roblox club",
      body: "# Not a heading\n\nStarts next month.",
      image: { url: `${BUCKET}/b.jpg`, width: 1200, height: 600 },
    },
  ];

  const withSpotlights = (spotlights: SessionReportSpotlight[], extra = {}) =>
    buildSessionReportEmail(t, "en", { ...base, spotlights, ...extra });

  it("leaves a report with none exactly as it was", () => {
    expect(withSpotlights([])).toBe(buildSessionReportEmail(t, "en", base));
  });

  it("puts every spotlight after the My SOG button, in the order given", () => {
    const html = withSpotlights(SPOTLIGHTS);
    const button = html.indexOf(t("sessionReport.productButton"));
    const first = html.indexOf("Autumn camps");
    const second = html.indexOf("A new Roblox club");
    expect(button).toBeGreaterThan(-1);
    expect(first).toBeGreaterThan(button);
    expect(second).toBeGreaterThan(first);
  });

  it("puts one hairline above each spotlight and no heading over them", () => {
    const html = withSpotlights(SPOTLIGHTS);
    const rule = `border-top:1px solid ${DARK_THEME.border};`;
    const button = html.indexOf(t("sessionReport.productButton"));
    const first = html.indexOf(`<img src="${BUCKET}/a.jpg"`);
    const second = html.indexOf(`<img src="${BUCKET}/b.jpg"`);
    // Exactly one rule between the button and the first picture, and one
    // between the first spotlight and the second — and nothing else there.
    expect(html.slice(button, first).split(rule)).toHaveLength(2);
    expect(html.slice(first, second).split(rule)).toHaveLength(2);
    expect(html.slice(button, first)).not.toMatch(/<h[1-6]/);
  });

  it("draws the picture, then the title, then the body", () => {
    const html = withSpotlights(SPOTLIGHTS.slice(0, 1));
    const image = html.indexOf(`<img src="${BUCKET}/a.jpg"`);
    const title = html.indexOf("Autumn camps");
    const body = html.indexOf("Book a place");
    expect(image).toBeGreaterThan(-1);
    expect(title).toBeGreaterThan(image);
    expect(body).toBeGreaterThan(title);
  });

  it("boxes the picture from its stored size, like a session photo", () => {
    const html = withSpotlights(SPOTLIGHTS.slice(0, 1));
    const box = sessionPhotoBox(1200, 600);
    expect(html).toContain(
      `<img src="${BUCKET}/a.jpg" width="${box.phoneWidth}" height="${box.wellHeight}" alt=""`,
    );
    expect(html).toContain(`width:100%;height:auto;max-width:${box.maxWidth}px`);
  });

  it("escapes the title and sets it as a subheading", () => {
    const html = withSpotlights(SPOTLIGHTS.slice(0, 1));
    expect(html).toContain("Autumn camps &lt;open&gt;</h3>");
    expect(html).not.toContain("<open>");
  });

  it("keeps a link in the body, and no heading", () => {
    const html = withSpotlights(SPOTLIGHTS);
    expect(/<a href="([^"]*)"[^>]*>in the shop<\/a>/.exec(html)?.[1]).toBe(`${SITE_ORIGIN}/shop`);
    expect(html).not.toMatch(/<h[1-6][^>]*>Not a heading/);
    expect(html).toContain("Not a heading");
  });

  it("adds exactly one hairline per spotlight to the mail, and no other", () => {
    const rule = `border-top:1px solid ${DARK_THEME.border};font-size:0;line-height:0;`;
    const count = (html: string) => html.split(rule).length - 1;
    expect(count(withSpotlights(SPOTLIGHTS))).toBe(
      count(buildSessionReportEmail(t, "en", base)) + SPOTLIGHTS.length,
    );
  });

  it("carries the same spotlights into the staff copy", () => {
    const from = (html: string) => html.slice(html.indexOf("Autumn camps"));
    const family = from(withSpotlights(SPOTLIGHTS));
    expect(
      from(buildSessionReportEmail(t, "en", { ...staff, spotlights: SPOTLIGHTS })),
    ).toBe(family);
  });

  it("draws no spotlight section in the child's copy, even when given some", () => {
    const html = withSpotlights(SPOTLIGHTS, { gamerCopy: true });
    expect(html).toBe(buildSessionReportEmail(t, "en", { ...base, gamerCopy: true }));
    expect(html).not.toContain("Autumn camps");
    expect(html).not.toContain(BUCKET);
  });
});

describe("sessionReportSubject", () => {
  it("names the product and the session date", () => {
    expect(sessionReportSubject(t, base)).toBe(
      "Session report – Minecraft: Cozy Adventures, Thursday, 20 August 2026",
    );
  });
});
