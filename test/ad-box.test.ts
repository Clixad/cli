/**
 * The network's ad as a box above the input (2026-12-10): the arithmetic.
 *
 * The network turned down the one line as too small; what it asked for is a
 * box with an icon, the "Ad" mark and the advertiser, a headline, the text and
 * a button. These tests hold the rules the box keeps at every width: every row
 * exactly the box's inside, the mark first, nothing cut, and below a width no
 * box at all. How the REPL places it is in `direct-sponsor-tui.test.tsx`.
 */
import { describe, expect, it } from "vitest";
import { visibleLength } from "../src/banner.ts";
import { parseServiceCard, type GravityCard } from "../src/sponsor/direct.ts";
import {
  adBox,
  adBoxFits,
  BOX_ICON_MIN_COLS,
  BOX_MAX_BODY_ROWS,
  BOX_MIN_COLS,
  BOX_MIN_ROWS,
  iconLetter,
  joinBoxRow,
  serviceBox,
  serviceCols,
  serviceFits,
  SERVICE_INDENT,
  SERVICE_LINK_COLS,
  SERVICE_MAX_COLS,
  SERVICE_MIN_COLS,
  wrapWhole,
} from "../src/sponsor/box.ts";

const CARD: GravityCard = {
  brand: "Acme",
  headline: "Postgres for every pull request",
  body: "A database branch per PR, ready in seconds. Free for open source.",
  cta: "Try it free",
  domain: "acme.dev",
  impressionPath: "/gravity/i/trygravity.ai/",
  clickPath: "/gravity/c/trygravity.ai/",
};
const SHORT = "trygravity.ai/c/k3p9";

/** Every word of the card, for checking that nothing was cut. */
const words = (card: GravityCard) => [card.headline, card.body, card.cta].join(" ").split(/\s+/);

describe("the box, at every width it is drawn", () => {
  it("is exactly the terminal's width, every row exactly its inside, from the floor to 200 columns", () => {
    for (let cols = BOX_MIN_COLS; cols <= 200; cols++) {
      for (const color of [true, false]) {
        for (const short of [undefined, SHORT]) {
          const box = adBox(CARD, cols, { color, short });
          expect(box, `cols=${cols}`).not.toBeNull();
          expect(box!.width).toBe(cols);
          expect(box!.inner).toBe(cols - 2);
          expect(box!.height).toBe(box!.rows.length + 2);
          for (const row of box!.rows) expect(visibleLength(joinBoxRow(row)), `cols=${cols}`).toBe(cols - 2);
        }
      }
    }
  });

  it("puts the mark first on its first row, in every layout", () => {
    for (let cols = BOX_MIN_COLS; cols <= 200; cols += 7) {
      const box = adBox(CARD, cols, { color: true })!;
      const first = box.rows[0]!.filter((p) => p.role !== "pad" && p.role !== "icon" && p.role !== "iconLetter");
      expect(first[0]).toEqual({ text: " Ad ", role: "mark" });
      const plain = adBox(CARD, cols, { color: false })!;
      expect(plain.rows[0]!.find((p) => p.role === "mark")?.text).toBe("[Ad]");
    }
  });

  it("cuts nothing: every word of the headline, the text and the button is there", () => {
    for (let cols = BOX_MIN_COLS; cols <= 200; cols += 3) {
      const box = adBox(CARD, cols, { color: true })!;
      const drawn = box.rows.map(joinBoxRow).join(" ");
      for (const word of words(CARD)) expect(drawn, `cols=${cols}: ${word}`).toContain(word);
      expect(drawn).not.toContain("…");
    }
  });

  it("has the button beside the text where it fits and under it where it does not, and the icon only where there is room", () => {
    const wide = adBox(CARD, 100, { color: true })!;
    expect(wide).toMatchObject({ button: "side", icon: true, height: 5 });
    const narrow = adBox(CARD, BOX_MIN_COLS, { color: true })!;
    expect(narrow).toMatchObject({ button: "under", icon: false });
    expect(adBox(CARD, BOX_ICON_MIN_COLS - 1, { color: true })!.icon).toBe(false);
    expect(adBox(CARD, BOX_ICON_MIN_COLS, { color: true })!.icon).toBe(true);
    // The icon is the brand's initial.
    expect(wide.rows.flat().find((p) => p.role === "iconLetter")?.text.trim()).toBe("A");
  });

  it("is never taller than the text allows, and no box at all below the floor", () => {
    for (let cols = BOX_MIN_COLS; cols <= 200; cols++) {
      expect(adBox(CARD, cols, { color: true })!.height).toBeLessThanOrEqual(3 + 1 + BOX_MAX_BODY_ROWS + 1);
    }
    expect(adBox(CARD, BOX_MIN_COLS - 1, { color: true })).toBeNull();
    expect(adBox(CARD, 20, { color: true })).toBeNull();
  });

  it("draws no box for a text it would need more rows than allowed for, or a word wider than the column", () => {
    const long = { ...CARD, body: "word ".repeat(60).trim() };
    expect(adBox(long, 60, { color: true })).toBeNull();
    const wideWord = { ...CARD, body: `see ${"x".repeat(80)}` };
    expect(adBox(wideWord, 70, { color: true })).toBeNull();
    expect(adBox(wideWord, 120, { color: true })).not.toBeNull();
  });

  it("leaves the domain off before the brand, and the brand before the short address", () => {
    const tight = adBox(CARD, BOX_MIN_COLS, { color: true, short: SHORT })!;
    const first = joinBoxRow(tight.rows[0]!);
    expect(first).toContain(SHORT);
    expect(first).toContain("Acme");
    expect(first).not.toContain("acme.dev");
    expect(tight.shortShown).toBe(true);
    const roomy = joinBoxRow(adBox(CARD, 120, { color: true, short: SHORT })!.rows[0]!);
    expect(roomy).toMatch(/Ad {2}Acme · acme\.dev +trygravity\.ai\/c\/k3p9 $/);
  });

  it("needs only the text and the button: a box without a headline or a brand is the mark and the text", () => {
    const bare: GravityCard = { body: "Free CI minutes for open source.", cta: "Learn more", impressionPath: "/gravity/i/x" };
    const box = adBox(bare, 80, { color: true })!;
    expect(box.rows.map(joinBoxRow).join(" ")).toContain("Free CI minutes for open source.");
    expect(box.rows.length).toBe(2);
    // The brand stands in for a missing headline, and is then not repeated beside the mark.
    const brandOnly = adBox({ ...bare, brand: "Northwind" }, 80, { color: true })!;
    expect(brandOnly.rows.filter((r) => joinBoxRow(r).includes("Northwind"))).toHaveLength(1);
  });
});

describe("the pieces", () => {
  it("wraps whole words, or refuses", () => {
    expect(wrapWhole("one two three four", 9, 3)).toEqual(["one two", "three", "four"]);
    expect(wrapWhole("one two three four", 9, 2)).toBeNull();
    expect(wrapWhole("unbreakable", 5, 3)).toBeNull();
    expect(wrapWhole("", 10, 3)).toBeNull();
  });

  it("takes the icon's letter from the brand, then the headline, then the domain", () => {
    expect(iconLetter({ brand: "acme" })).toBe("A");
    expect(iconLetter({ headline: "  42 ways" })).toBe("4");
    expect(iconLetter({ domain: "northwind.example" })).toBe("N");
    expect(iconLetter({})).toBe("✦");
  });

  it("says a terminal shows the box only from its width and its height", () => {
    expect(adBoxFits(BOX_MIN_COLS, BOX_MIN_ROWS)).toBe(true);
    expect(adBoxFits(BOX_MIN_COLS - 1, 40)).toBe(false);
    expect(adBoxFits(120, BOX_MIN_ROWS - 1)).toBe(false);
  });
});

describe("a sponsored suggestion's card (2026-12-11)", () => {
  const SERVICE = {
    name: "Neon",
    category: "Database",
    text: "Serverless Postgres with a free tier and a branch for every pull request.",
    domain: "neon.tech",
    url: "https://index.trygravity.com/go/9b3f6a1e-0000-4000-8000-000000000003",
    cta: "Learn more",
  };

  it("reads only a whole suggestion with the network's own link", () => {
    expect(parseServiceCard({ service: SERVICE })).toEqual(SERVICE);
    expect(parseServiceCard({})).toBeUndefined();
    for (const url of ["http://index.trygravity.com/go/x", "https://evil.example/go/x", "https://index.trygravity.com.evil.example/go/x", 3]) {
      expect(parseServiceCard({ service: { ...SERVICE, url } })).toBeUndefined();
    }
    expect(parseServiceCard({ service: { ...SERVICE, name: "" } })).toBeUndefined();
    expect(parseServiceCard({ service: { ...SERVICE, text: "x".repeat(161) } })).toBeUndefined();
    expect(parseServiceCard({ service: { ...SERVICE, domain: "not a host" } })).toBeUndefined();
    // Escape sequences are taken out, as from every ad.
    expect(parseServiceCard({ service: { ...SERVICE, name: "Ne\u001b[31mon" } })?.name).toBe("Neon");
  });

  it("is marked Sponsored first, at most seven rows with its border, every row the card's inside, at every width it fits", () => {
    for (let cols = SERVICE_MIN_COLS; cols <= 200; cols++) {
      for (const color of [true, false]) {
        const layout = serviceBox(SERVICE, serviceCols(cols), { color });
        expect(layout, `${cols}`).not.toBeNull();
        expect(layout!.height).toBeLessThanOrEqual(7);
        expect(layout!.width).toBe(Math.min(cols - SERVICE_INDENT, SERVICE_MAX_COLS));
        for (const row of layout!.rows) expect(visibleLength(joinBoxRow(row))).toBe(layout!.inner);
        const first = joinBoxRow(layout!.rows[0]!);
        // Nothing before the mark but the icon's ground.
        expect(first.trimStart()).toMatch(color ? /^Sponsored {2}Database/ : /^\[Sponsored\] Database/);
      }
    }
  });

  it("prints the link whole where the terminal cannot open one, and only where it fits", () => {
    for (let cols = SERVICE_MIN_COLS; cols <= 200; cols++) {
      const layout = serviceBox(SERVICE, serviceCols(cols), { color: false, url: SERVICE.url });
      expect(Boolean(layout), `${cols}`).toBe(serviceFits(cols, false));
      if (layout) {
        expect(layout.rows.map(joinBoxRow).join("\n")).toContain(SERVICE.url);
        expect(layout.height).toBeLessThanOrEqual(8);
      }
    }
    expect(SERVICE.url.length).toBe(SERVICE_LINK_COLS);
    expect(serviceFits(SERVICE_MIN_COLS - 1, true)).toBe(false);
  });
});
