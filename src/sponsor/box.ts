/**
 * The network's ad as a box above the input (2026-12-10).
 *
 * It was one dim line, and the network turned that down as too small to
 * work. What it asked for instead is a box over the input, the way other
 * terminal agents draw theirs: an icon, the "Ad" mark with the advertiser's
 * name, a bold headline, the ad's text, and a button on the right.
 *
 *     ╭──────────────────────────────────────────────────────────────────────╮
 *     │ ▒▒▒▒▒   Ad  Acme · acme.dev                                          │
 *     │ ▒ A ▒  Postgres for every pull request              Try it free ↗   │
 *     │ ▒▒▒▒▒  A database branch per PR, ready in seconds.                   │
 *     ╰──────────────────────────────────────────────────────────────────────╯
 *
 * This file is only the arithmetic, kept apart from the renderer the way
 * `render.ts` keeps the sponsored line's: it answers rows of pieces whose
 * widths add up to exactly the box's inside, so the layout can count the box
 * as the rows it says and nothing wraps behind its back. The renderer picks
 * the colours for each piece's role.
 *
 * The rules it keeps:
 *
 *  - **Never cut.** Every part is drawn whole or the box is not drawn: a
 *    headline wider than its row, a text that needs more than
 *    `BOX_MAX_BODY_ROWS` rows, a word wider than the column, all answer null.
 *    The brand and the domain beside the mark are the advertiser's name and
 *    address, not the ad's copy, and they are left off (domain first) rather
 *    than cut where the row has no room for them.
 *  - **The mark first.** "Ad" is the first thing on the box's first row, in
 *    every layout, and it is never left off.
 *  - **Narrow terminals get a narrower box, then none.** The button moves
 *    under the text where it no longer fits beside it, the icon goes below
 *    `BOX_ICON_MIN_COLS`, and below `BOX_MIN_COLS` there is no box at all.
 *
 * The icon is the brand's initial on a square of the ad colour. The network
 * also sends a picture, but a terminal cannot draw one, and the web chat does
 * not fetch one either (it would be a request to a third party's server from
 * the person's browser), so both draw the same initial.
 */
import { visibleLength } from "../banner.ts";
import type { GravityCard, ServiceCard } from "./direct.ts";

/** Below this many columns there is no box. */
export const BOX_MIN_COLS = 44;
/** Below this many columns the box goes without its icon. */
export const BOX_ICON_MIN_COLS = 60;
/** The most rows the ad's text may take. More, and the box is not drawn. */
export const BOX_MAX_BODY_ROWS = 3;
/** The least a copy column may be: below it a box is all frame and no ad. */
const MIN_COPY_COLS = 16;
/** The icon's width, in columns: five, so that with three rows it reads as a square. */
const ICON_COLS = 5;
/** The icon's height, in rows, when the box has that many. */
const ICON_ROWS = 3;
/** Columns between the icon and the copy, and between the copy and the button. */
const GAP = 2;
/** One column inside the border on each side. */
const PAD = 1;
/** What follows the button's words: a link that leaves the terminal. */
export const BOX_CTA_ARROW = "↗";
/** The mark, as drawn: four columns, the same with colour or without. */
export const BOX_MARK = " Ad ";
const BRAND_SEP = " · ";

/**
 * Rows the box needs to leave the conversation, below which it is not drawn
 * on a short terminal: it is ours, and the answer being read is not.
 */
export const BOX_MIN_FREE_ROWS = 6;
/** The tallest box, its border included: the mark, a headline, the text and the button under it. */
export const BOX_MAX_HEIGHT = 2 + 1 + 1 + 3 + 1;
/**
 * The shortest terminal the box is asked for and drawn in at all, which is
 * also the claim that this terminal shows the ad (the free allowance comes
 * with it): the free row ink keeps, the input and its rules, the working line,
 * the status line, the tallest box and `BOX_MIN_FREE_ROWS`. The layout itself
 * measures what is really left, frame by frame.
 */
export const BOX_MIN_ROWS = 1 + 3 + 2 + 2 + BOX_MAX_HEIGHT + BOX_MIN_FREE_ROWS;

/** Whether a terminal this size can show the box at all. */
export function adBoxFits(cols: number, rows: number): boolean {
  return cols >= BOX_MIN_COLS && rows >= BOX_MIN_ROWS;
}

/**
 * What the REPL says when free use is closed only because the window is too
 * small for the box (2026-12-25): the size it is, the size it needs, and what
 * to do. `refused` is the turn that was just refused; without it, the line
 * said as the REPL opens.
 */
export function tooSmallForAd(cols: number, rows: number, refused: boolean): string {
  const lines = [
    "Free use comes with the ad above the input box, and this window is too small for it.",
    `It is ${cols} × ${rows} (columns × rows); the ad needs at least ${BOX_MIN_COLS} × ${BOX_MIN_ROWS}.`,
    refused
      ? "Make the window larger or zoom out, then press enter to send your request again. It is kept."
      : "Make the window larger or zoom out, and your turns are free again.",
  ];
  return lines.join("\n");
}

/** Said when the window has grown enough for the box while a refused request waits. */
export const ROOM_FOR_AD_NOW = "There is room for the ad now. Press enter to send your request again.";

/** What a piece of a row is, which is all the renderer needs to colour it. */
export type BoxRole =
  | "pad"
  | "icon"
  | "iconLetter"
  | "mark"
  | "brand"
  | "sep"
  | "domain"
  | "short"
  | "headline"
  | "body"
  | "cta";

export interface BoxPiece {
  text: string;
  role: BoxRole;
}

export interface AdBoxLayout {
  /** Rows, the border included. */
  height: number;
  /** Columns, the border included: the terminal's width. */
  width: number;
  /** Columns inside the border; every row's pieces add up to exactly this. */
  inner: number;
  /** Each row inside the border, top to bottom. */
  rows: BoxPiece[][];
  /** Whether the button sits beside the text (`side`) or under it (`under`). */
  button: "side" | "under";
  /** Whether the icon is drawn. */
  icon: boolean;
  /** Whether the short address was printed (a terminal that cannot link). */
  shortShown: boolean;
}

/** The button's words as drawn: ` Try it free ↗ `, the width the same with colour or without. */
export function ctaLabel(cta: string, color: boolean): string {
  return color ? ` ${cta} ${BOX_CTA_ARROW} ` : `[${cta} ${BOX_CTA_ARROW}]`;
}

/** The mark as drawn: a filled ` Ad ` in colour, `[Ad]` without; another word the same way. */
export function markLabel(color: boolean, word = "Ad"): string {
  return color ? ` ${word} ` : `[${word}]`;
}

/** The icon's letter: the first letter or digit of the brand, the headline or the domain. */
export function iconLetter(card: Pick<GravityCard, "brand" | "headline" | "domain">): string {
  for (const source of [card.brand, card.headline, card.domain]) {
    const m = source?.match(/[A-Za-z0-9À-ɏ]/);
    if (m) return m[0].toUpperCase();
  }
  return "✦";
}

/**
 * `text` in rows no wider than `width`, words whole, or null where a word is
 * wider than the row or the rows run past `max`: the text is never cut.
 */
export function wrapWhole(text: string, width: number, max: number): string[] | null {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (width <= 0 || words.length === 0) return null;
  const rows: string[] = [];
  let row = "";
  for (const word of words) {
    if (visibleLength(word) > width) return null;
    if (!row) row = word;
    else if (visibleLength(row) + 1 + visibleLength(word) <= width) row = `${row} ${word}`;
    else {
      rows.push(row);
      row = word;
    }
  }
  if (row) rows.push(row);
  return rows.length <= max ? rows : null;
}

const fill = (n: number): string => " ".repeat(Math.max(0, n));
/** `text` with spaces after it to `width` columns. */
const padTo = (text: string, width: number): string => text + fill(width - visibleLength(text));

/**
 * The box for `card` at `cols` columns, or null where it cannot be drawn
 * whole. `short` is the short address to print, given only where the terminal
 * cannot make the box a link; `color` decides how the mark and the button
 * are spelt (the same widths either way).
 */
export function adBox(
  card: Pick<GravityCard, "brand" | "headline" | "body" | "cta" | "domain">,
  cols: number,
  opts: {
    color: boolean;
    short?: string | undefined;
    /** The mark's word: "Ad" for the box, "Sponsored" for a suggestion. */
    mark?: string;
    /** The icon's letter, where it is not the brand's. */
    letter?: string;
    /** The most rows the text may take. */
    maxBodyRows?: number;
    /** An address printed whole on a row of its own, for a terminal that cannot link; no room for it, no box. */
    urlRow?: string | undefined;
  },
): AdBoxLayout | null {
  if (cols < BOX_MIN_COLS) return null;
  const inner = cols - 2;
  const content = inner - 2 * PAD;
  const cta = ctaLabel(card.cta, opts.color);
  const ctaCols = visibleLength(cta);
  // The headline, or the brand standing in for one; then the brand beside the
  // mark only where it is not already the headline.
  const headline = card.headline ?? card.brand;
  const brand = card.brand && card.brand.toLowerCase() !== headline?.toLowerCase() ? card.brand : undefined;
  const letter = opts.letter ?? iconLetter(card);

  const variants: Array<{ icon: boolean; button: "side" | "under" }> = [
    { icon: true, button: "side" },
    { icon: true, button: "under" },
    { icon: false, button: "side" },
    { icon: false, button: "under" },
  ];
  for (const v of variants) {
    if (v.icon && cols < BOX_ICON_MIN_COLS) continue;
    const left = v.icon ? ICON_COLS + GAP : 0;
    const column = content - left;
    const copy = v.button === "side" ? column - GAP - ctaCols : column;
    if (copy < MIN_COPY_COLS || ctaCols > column) continue;
    if (headline && visibleLength(headline) > copy) continue;
    const body = wrapWhole(card.body, copy, opts.maxBodyRows ?? BOX_MAX_BODY_ROWS);
    if (!body) continue;
    if (opts.urlRow && visibleLength(opts.urlRow) > column) continue;

    // The first row: the mark, then the brand and the domain as far as they
    // fit whole, and the short address at the right where it is printed.
    const mark = markLabel(opts.color, opts.mark);
    const label = (withBrand: boolean, withDomain: boolean): BoxPiece[] => {
      const pieces: BoxPiece[] = [{ text: mark, role: "mark" }];
      if (withBrand && brand) pieces.push({ text: ` ${brand}`, role: "brand" });
      if (withDomain && card.domain) {
        pieces.push({ text: withBrand && brand ? BRAND_SEP : " ", role: "sep" });
        pieces.push({ text: card.domain, role: "domain" });
      }
      return pieces;
    };
    const width = (pieces: BoxPiece[]) => pieces.reduce((n, p) => n + visibleLength(p.text), 0);
    const shortCols = opts.short ? visibleLength(opts.short) + GAP : 0;
    let labelPieces: BoxPiece[] | null = null;
    let shortShown = false;
    for (const [b, d, s] of [
      [true, true, true],
      [true, false, true],
      [false, false, true],
      [true, true, false],
      [true, false, false],
      [false, false, false],
    ] as const) {
      if (s && !opts.short) continue;
      const pieces = label(b, d);
      if (width(pieces) + (s ? shortCols : 0) <= column) {
        labelPieces = pieces;
        shortShown = s;
        break;
      }
    }
    if (!labelPieces) continue;
    if (shortShown && opts.short) {
      labelPieces.push({ text: fill(column - width(labelPieces) - visibleLength(opts.short)), role: "pad" });
      labelPieces.push({ text: opts.short, role: "short" });
    } else {
      labelPieces.push({ text: fill(column - width(labelPieces)), role: "pad" });
    }

    // The copy column's rows, each `column` wide, the button where it goes.
    const copyRows: BoxPiece[][] = [labelPieces];
    const beside = (text: string, role: "headline" | "body", withButton: boolean): BoxPiece[] =>
      v.button === "side"
        ? [
            { text: padTo(text, copy), role },
            { text: fill(GAP), role: "pad" },
            withButton ? { text: cta, role: "cta" } : { text: fill(ctaCols), role: "pad" },
          ]
        : [{ text: padTo(text, column), role }];
    let buttonPlaced = false;
    if (headline) {
      copyRows.push(beside(headline, "headline", true));
      buttonPlaced = true;
    }
    for (const line of body) {
      copyRows.push(beside(line, "body", !buttonPlaced));
      buttonPlaced = true;
    }
    if (v.button === "under") copyRows.push([{ text: cta, role: "cta" }, { text: fill(column - ctaCols), role: "pad" }]);
    if (opts.urlRow) copyRows.push([{ text: opts.urlRow, role: "short" }, { text: fill(column - visibleLength(opts.urlRow)), role: "pad" }]);

    // The icon down the left, three rows where there are three, the letter in
    // the middle one.
    const iconRows = Math.min(ICON_ROWS, copyRows.length);
    const letterRow = iconRows >= 2 ? 1 : 0;
    const rows = copyRows.map((pieces, i): BoxPiece[] => {
      const lead: BoxPiece[] = [{ text: fill(PAD), role: "pad" }];
      if (v.icon) {
        if (i < iconRows) {
          lead.push(
            i === letterRow
              ? { text: `  ${letter}  `, role: "iconLetter" }
              : { text: fill(ICON_COLS), role: "icon" },
          );
        } else lead.push({ text: fill(ICON_COLS), role: "pad" });
        lead.push({ text: fill(GAP), role: "pad" });
      }
      return [...lead, ...pieces, { text: fill(PAD), role: "pad" }];
    });
    return { height: rows.length + 2, width: cols, inner, rows, button: v.button, icon: v.icon, shortShown };
  }
  return null;
}

/** A row as one plain string, for measuring and for tests. */
export function joinBoxRow(row: BoxPiece[]): string {
  return row.map((p) => p.text).join("");
}

/** The most rows a suggestion's text may take: it sits in the transcript, after the answer. */
export const SERVICE_MAX_BODY_ROWS = 2;
/** Columns the card is set in from the left, under the answer's text. */
export const SERVICE_INDENT = 2;
/** The widest card: on a wide terminal a card the width of the screen reads as a banner, not a note. */
export const SERVICE_MAX_COLS = 96;
/** The narrowest terminal a card is asked for and drawn in. */
export const SERVICE_MIN_COLS = BOX_MIN_COLS + SERVICE_INDENT;

/** The card's width at `cols` terminal columns. */
export function serviceCols(cols: number): number {
  return Math.min(cols - SERVICE_INDENT, SERVICE_MAX_COLS);
}

/**
 * The network's link as it is printed where a terminal cannot open one:
 * `https://index.trygravity.com/go/` and a 36-character id, unchanged.
 */
export const SERVICE_LINK_COLS = 68;

/**
 * Whether a card fits at `cols`: from `SERVICE_MIN_COLS` where the terminal
 * opens links, and where it does not, only where the link fits whole on a
 * row of its own. A suggestion is not asked for where it could not be drawn.
 */
export function serviceFits(cols: number, linkable: boolean): boolean {
  if (cols < SERVICE_MIN_COLS) return false;
  return linkable || serviceCols(cols) - 2 - 2 * PAD >= SERVICE_LINK_COLS;
}
/** The suggestion's mark. */
export const SERVICE_MARK = "Sponsored";

/**
 * A sponsored suggestion as a card, laid out like the box: "Sponsored" first,
 * the category and the service's site beside it, the name as the bold row,
 * its reason in at most `SERVICE_MAX_BODY_ROWS` rows, the button. `url` is
 * given only where the terminal cannot link: it is then printed whole on a
 * row of its own, and a card with no room for it is not drawn, since an ad
 * nobody can open is not one to show. At most seven rows, border included.
 */
export function serviceBox(
  card: Pick<ServiceCard, "name" | "category" | "text" | "domain" | "cta">,
  cols: number,
  opts: { color: boolean; url?: string | undefined },
): AdBoxLayout | null {
  return adBox(
    {
      ...(card.category ? { brand: card.category } : {}),
      headline: card.name,
      body: card.text,
      cta: card.cta,
      ...(card.domain ? { domain: card.domain } : {}),
    },
    cols,
    {
      color: opts.color,
      mark: SERVICE_MARK,
      letter: iconLetter({ brand: card.name }),
      maxBodyRows: SERVICE_MAX_BODY_ROWS,
      urlRow: opts.url,
    },
  );
}
