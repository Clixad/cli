/**
 * Booked lines (step 2) as they reach a terminal.
 *
 * Until the first week is sold the gateway answers every ask with nothing
 * booked, so this file is the only place a booked line, a hold and their
 * reports can be seen before a customer pays for one. Each claim is asserted on
 * what ink wrote to a terminal it believed was real:
 *
 *  - the ask names only the slots that fit the terminal, and is not made with
 *    the sponsored line switched off;
 *  - a booked line takes its slot, marked as an advertisement;
 *  - a `hold` leaves the slot without an advertisement;
 *  - nothing booked, or an older gateway, leaves our own tip;
 *  - a booked line is reported once, after the turn, to its own route, and
 *    only if it was drawn;
 *  - the network's ad is a box above the input (2026-12-10), alone, whole or
 *    not at all, that stays until the next message brings another, gives way
 *    to dialogs and to a short or narrow terminal, and whose impression is
 *    told once, when it is first drawn, through the gateway;
 *  - a fallback line is drawn only where nothing else filled the place,
 *    marked as an advertisement, with its short address after it where
 *    everything fits, and reported to its own route.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "ink";
import { clearCount, fakeStdin, fakeTerminal, isFrame, plain, restoreProcessStdout, settle, type FakeTerminal } from "./helpers/terminal.tsx";

vi.mock("../src/browser.ts", () => ({ openBrowser: () => undefined }));
import { App } from "../src/tui/app.tsx";
import type { CliConfig } from "../src/config.ts";
import type { ChatTurn, GatewayClient, WalletInfo } from "../src/client.ts";
import type { AdFormat } from "../src/sponsor/formats.ts";
import {
  parseDirectLines,
  parseFallbackLines,
  parseGravityCard,
  sanitizeAdText,
  shortLinkText,
  type DirectAnswer,
  type GravityCard,
  type ServedDirectLine,
} from "../src/sponsor/direct.ts";
import { AD_LABEL, SIDEBAR_MIN_COLS } from "../src/sponsor/render.ts";
import { BOX_MIN_COLS, BOX_MIN_ROWS } from "../src/sponsor/box.ts";
import { NO_PREFERENCES, type TurnPreferences } from "../src/preferences.ts";

/** An account that said yes to `/ads`: its typed message goes with the ask. */
const SHARING: TurnPreferences = { ...NO_PREFERENCES, adNetwork: true, adContext: true };

const config: CliConfig = {
  gatewayUrl: "http://127.0.0.1:8787",
  dashboardUrl: "http://127.0.0.1:8788",
  token: "adg_test",
  login: "FlosGit",
  model: "gemini-2.5-flash-lite",
};

const wallet: WalletInfo = {
  balance: 4988,
  ads_today: 2,
  earned_usd_today: 0.04,
  max_reward_usd_per_day: 0.8,
  grant_per_ad: 1800,
  ledger: [],
};

const catalog = [{ id: "gemini-2.5-flash-lite", tier: "cheap", est_ads_per_task: 1.2 }];

const BOOKED_TEXT = "Rehearsal GmbH: deploy previews in one click";

/**
 * A client whose turn hangs until released, recording both kinds of report.
 *
 * Released, the turn ends in an error rather than an answer. The reports go
 * out from `runTurn`'s `finally` either way, and an error leaves
 * `~/.clixad/config.json` alone: a finished turn saves the turn count, and with
 * a config no `loadConfig` handed out that save writes every field, `model`
 * included, into the one test HOME every file shares. That raced the paywall
 * test's own reading of the model it had just saved.
 */
function watchingClient() {
  const impressions: string[] = [];
  const direct: Array<Array<{ format: AdFormat; serveToken: string; visibleMs?: number; link?: string }>> = [];
  const fallback: Array<Array<{ format: AdFormat; serveToken: string }>> = [];
  const views: Array<{ measure: string; places: Array<{ format: AdFormat; visibleMs: number }> }> = [];
  let release: () => void = () => {};
  const client = {
    models: async () => catalog,
    wallet: async () => wallet,
    networkImpression: async (path: string) => {
      impressions.push(path);
      return true;
    },
    reportDirectImpressions: async (items: Array<{ format: AdFormat; serveToken: string }>) => {
      direct.push(items);
      return 0;
    },
    reportAffiliateImpressions: async (items: Array<{ format: AdFormat; serveToken: string }>) => {
      fallback.push(items);
      return items.length;
    },
    reportSponsorViews: async (measure: string, places: Array<{ format: AdFormat; visibleMs: number }>) => {
      views.push({ measure, places });
      return places.length;
    },
    chatStream: async (): Promise<ChatTurn> => {
      await new Promise<void>((r) => {
        release = r;
      });
      throw new Error("turn over");
    },
  } as unknown as GatewayClient;
  return { client, impressions, direct, fallback, views, release: () => release() };
}

/** An asker that records what it was asked and answers `answer`. */
function asking(answer: DirectAnswer, asks: Array<{ formats: readonly AdFormat[]; cols: number }>) {
  return async (formats: readonly AdFormat[], cols: number) => {
    asks.push({ formats, cols });
    return answer;
  };
}

const booked = (format: AdFormat) => ({ format, text: BOOKED_TEXT, serveToken: `tok_${format}`, clickUrl: "https://clixad.onrender.com/r/x" });

const mounted: Array<{ unmount: () => void }> = [];

function mount(term: FakeTerminal, props: Partial<React.ComponentProps<typeof App>> = {}, stdin = fakeStdin()) {
  const app = render(<App client={watchingClient().client} config={config} wallet={wallet} {...props} />, {
    stdout: term as never,
    stdin: stdin as never,
    patchConsole: false,
    exitOnCtrlC: false,
  });
  mounted.push(app);
  return app;
}

afterEach(async () => {
  for (const app of mounted.splice(0)) app.unmount();
  await settle(20);
  restoreProcessStdout();
  delete process.env.CLIXAD_SPONSOR;
});

const lastFrame = (term: FakeTerminal): string[] => {
  const frames = term.writes.filter(isFrame);
  return plain(frames[frames.length - 1] ?? "").split("\n");
};

describe("the ask", () => {
  it("names only the slots that fit, with the width", async () => {
    const asks: Array<{ formats: readonly AdFormat[]; cols: number }> = [];
    const term = fakeTerminal(30, SIDEBAR_MIN_COLS - 1);
    mount(term, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [] }, asks) });
    await settle(250);
    expect(asks).toEqual([{ formats: ["top_bar", "status_bar"], cols: SIDEBAR_MIN_COLS - 1 }]);
  });

  it("is not made with the sponsored line switched off", async () => {
    process.env.CLIXAD_SPONSOR = "0";
    const asks: Array<{ formats: readonly AdFormat[]; cols: number }> = [];
    mount(fakeTerminal(30, 120), { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [] }, asks) });
    await settle(250);
    expect(asks).toEqual([]);
  });
});

describe("a booked line", () => {
  it("takes the slot, marked as an advertisement", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, direct, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [booked("top_bar")] }, []),
    });
    await settle(300);

    const rows = lastFrame(term);
    const top = rows.findIndex((r) => r.includes(BOOKED_TEXT));
    expect(top).toBeGreaterThan(-1);
    expect(rows[top]).toContain(`${AD_LABEL} ·`);
    expect(clearCount(term)).toBe(0);

    release();
    await settle(150);
    // Its own route, once, with its token. With how long it stayed on screen
    // in one stretch, and how it could be opened: here neither, a test
    // terminal understands no links and the line carries no short address.
    expect(direct).toEqual([[{ format: "top_bar", serveToken: "tok_top_bar", visibleMs: expect.any(Number), link: "none" }]]);
    expect(direct[0]![0]!.visibleMs).toBeGreaterThan(200);
    expect(impressions).toEqual([]);
  });

  it("fills the card and the status bar too", async () => {
    const term = fakeTerminal(30, 120);
    const { client, direct, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [booked("sidebar_card"), booked("status_bar")] }, []),
    });
    await settle(300);
    const out = plain(term.output());
    expect(out.split(BOOKED_TEXT.slice(0, 20)).length - 1).toBeGreaterThanOrEqual(2);
    release();
    await settle(150);
    expect(direct).toHaveLength(1);
    expect(direct[0]!.map((d) => d.format).sort()).toEqual(["sidebar_card", "status_bar"]);
  });

  it("is not reported when the turn ends before it was drawn", async () => {
    const term = fakeTerminal(30, 120);
    const { client, direct } = watchingClient();
    let answer: (a: DirectAnswer) => void = () => {};
    const slow = () => new Promise<DirectAnswer>((r) => (answer = r));
    const app = mount(term, { client, initialTask: "go", sponsorDirect: slow });
    await settle(100);
    app.unmount();
    answer({ supported: true, lines: [booked("top_bar")] });
    await settle(100);
    expect(direct).toEqual([]);
  });
});

describe("hold, nothing booked, and an older gateway", () => {
  it("a hold leaves the slot without an advertisement, and no fallback either", async () => {
    const term = fakeTerminal(30, 120);
    const { client, fallback, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [{ format: "top_bar", hold: true }], fallbacks: ALL_FALLBACKS.slice(1) }, []),
    });
    await settle(300);
    const top = lastFrame(term).find((r) => r.includes("✦ clixad ·"));
    expect(top).toBeTruthy();
    expect(top).not.toContain(`${AD_LABEL} ·`);
    release();
    await settle(150);
    expect(fallback.flat().map((f) => f.format).sort()).toEqual(["sidebar_card", "status_bar"]);
  });

  it("nothing booked and nothing else leaves our own tip, and no advertisement anywhere", async () => {
    const term = fakeTerminal(30, 120);
    mount(term, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [] }, []) });
    await settle(300);
    const out = plain(term.output());
    expect(out).toContain("✦ clixad ·");
    expect(out).not.toContain(`${AD_LABEL} ·`);
  });

  it("an asker that throws is nothing booked, not a crash", async () => {
    const term = fakeTerminal(30, 120);
    const throwing = () => {
      throw new Error("boom");
    };
    mount(term, { initialTask: "go", sponsorDirect: throwing as never });
    await settle(300);
    expect(plain(term.output())).toContain("✦ clixad ·");
  });
});

describe("a booked line's link", () => {
  afterEach(() => {
    delete process.env.FORCE_HYPERLINK;
  });

  it("is a link to the gateway's click address where the terminal understands one, and still one row", async () => {
    process.env.FORCE_HYPERLINK = "1";
    const term = fakeTerminal(30, 120);
    mount(term, {
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [booked("top_bar"), booked("status_bar")] }, []),
    });
    await settle(300);
    const raw = term.output();
    expect(raw).toContain(`\u001b]8;;https://clixad.onrender.com/r/x\u0007`);
    expect(clearCount(term)).toBe(0);
    const rows = lastFrame(term).filter((r) => r.includes(BOOKED_TEXT));
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });

  it("is plain text everywhere else", async () => {
    process.env.FORCE_HYPERLINK = "0";
    const term = fakeTerminal(30, 120);
    mount(term, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [booked("top_bar")] }, []) });
    await settle(300);
    expect(term.output()).not.toContain("\u001b]8;;");
    expect(lastFrame(term).some((r) => r.includes(BOOKED_TEXT))).toBe(true);
  });
});

describe("measured the way the market measures it (2026-11-07)", () => {
  afterEach(() => {
    delete process.env.FORCE_HYPERLINK;
  });
  const SHORT = "https://app.clixad.io/a/k3p9xq";
  const withShort = (format: AdFormat) => ({ ...booked(format), shortUrl: SHORT });

  it("prints the short address where the terminal cannot make the line a link, and reports it as one to open", async () => {
    process.env.FORCE_HYPERLINK = "0";
    const term = fakeTerminal(30, 120);
    const { client, direct, release } = watchingClient();
    mount(term, { client, initialTask: "go", sponsorDirect: asking({ supported: true, lines: [withShort("top_bar")] }, []) });
    await settle(300);
    const row = lastFrame(term).find((r) => r.includes("Rehearsal GmbH"))!;
    expect(row).toContain("app.clixad.io/a/k3p9xq");
    expect(term.output()).not.toContain("\u001b]8;;");
    expect(clearCount(term)).toBe(0);
    release();
    await settle(150);
    expect(direct[0]![0]).toMatchObject({ format: "top_bar", link: "address" });
  });

  it("keeps the address at 80 columns, cutting the copy to make room for it", async () => {
    process.env.FORCE_HYPERLINK = "0";
    const term = fakeTerminal(30, 80);
    mount(term, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [withShort("top_bar")] }, []) });
    await settle(300);
    const row = lastFrame(term).find((r) => r.includes("Rehearsal"))!;
    expect(row).toContain("app.clixad.io/a/k3p9xq");
    expect(row).toContain("…");
    expect(clearCount(term)).toBe(0);
  });

  it("reports a line drawn as a link as one to open, and prints no address beside it", async () => {
    process.env.FORCE_HYPERLINK = "1";
    const term = fakeTerminal(30, 120);
    const { client, direct, release } = watchingClient();
    mount(term, { client, initialTask: "go", sponsorDirect: asking({ supported: true, lines: [withShort("top_bar")] }, []) });
    await settle(300);
    expect(plain(term.output())).not.toContain("app.clixad.io/a/k3p9xq");
    release();
    await settle(150);
    expect(direct[0]![0]).toMatchObject({ format: "top_bar", link: "link" });
  });

  it("reports how long each place it asked about stayed on screen, with the turn's measure", async () => {
    const term = fakeTerminal(30, 120);
    const { client, views, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [booked("top_bar")], measure: "measure_1" }, []),
    });
    await settle(300);
    release();
    await settle(150);
    expect(views).toHaveLength(1);
    expect(views[0]!.measure).toBe("measure_1");
    expect(views[0]!.places.map((p) => p.format).sort()).toEqual(["sidebar_card", "status_bar", "top_bar"]);
    // The top bar held a line from the answer on; the two others were never drawn here.
    expect(views[0]!.places.find((p) => p.format === "top_bar")!.visibleMs).toBeGreaterThan(200);
    expect(views[0]!.places.find((p) => p.format === "status_bar")!.visibleMs).toBe(0);
  });

  it("reports no measure to a gateway that sent none", async () => {
    const term = fakeTerminal(30, 120);
    const { client, views, release } = watchingClient();
    mount(term, { client, initialTask: "go", sponsorDirect: asking({ supported: true, lines: [booked("top_bar")] }, []) });
    await settle(300);
    release();
    await settle(150);
    expect(views).toEqual([]);
  });
});

describe("an ask that fails", () => {
  it("draws nothing but our own tip that turn, whatever the last answer was", async () => {
    const term = fakeTerminal(30, 120);
    const { client, fallback, release } = watchingClient();
    let n = 0;
    const flaky = async (): Promise<DirectAnswer> => {
      n += 1;
      if (n === 1) return { supported: true, lines: [{ format: "top_bar", hold: true }], fallbacks: ALL_FALLBACKS.slice(1) };
      return { supported: true, lines: [], failed: true };
    };
    const stdin = fakeStdin();
    mount(term, { client, initialTask: "go", sponsorDirect: flaky }, stdin);
    await settle(250);
    release();
    await settle(150);
    expect(fallback).toHaveLength(1);
    // A second turn, whose ask fails: nothing is drawn but the tip.
    stdin.send("again");
    await settle(40);
    stdin.send("\r");
    await settle(300);
    expect(n).toBe(2);
    expect(lastFrame(term).some((r) => r.includes(`${AD_LABEL} ·`))).toBe(false);
    release();
    await settle(100);
    expect(fallback).toHaveLength(1);
  });
});

describe("reading the answer", () => {
  it("drops every entry that is not exactly one of the two shapes", () => {
    const lines = parseDirectLines({
      lines: [
        { format: "top_bar", text: "ok", serve_token: "t", click_url: "https://x.test/r" },
        { format: "top_bar", hold: true }, // a second entry for one slot
        { format: "banner", hold: true },
        { format: "status_bar", text: "", serve_token: "t", click_url: "https://x.test" },
        { format: "status_bar", text: "x", serve_token: "t", click_url: "javascript:alert(1)" },
        { format: "sidebar_card", hold: "yes" },
        "nonsense",
      ],
    });
    expect(lines).toEqual([{ format: "top_bar", text: "ok", serveToken: "t", clickUrl: "https://x.test/r" }]);
    expect(parseDirectLines({ lines: "x" })).toEqual([]);
    expect(parseDirectLines(null)).toEqual([]);
  });

  it("takes every escape, control and invisible character out of the copy", () => {
    expect(sanitizeAdText("\u001b[31mRed\u001b[0m text")).toBe("Red text");
    expect(sanitizeAdText("Link \u001b]8;;https://evil.test\u0007here\u001b]8;;\u0007")).toBe("Link here");
    expect(sanitizeAdText("abc‮dcba")).toBe("abcdcba");
    expect(sanitizeAdText("zero​width⁠join")).toBe("zerowidthjoin");
    expect(sanitizeAdText("two\nlines\r\there")).toBe("two lines here");
    expect(sanitizeAdText("\u0007bell\u009bcsi")).toBe("bell csi");
  });
});

// ---- fallback lines ------------------------------------------------------------

const FALLBACK: Record<AdFormat, string> = {
  top_bar: "Railway: $20 in credits at signup",
  sidebar_card: "Railway: $20 credits when you sign up",
  status_bar: "$300 Vultr credit to test, 30 days",
};
const SLOT_CODE: Record<AdFormat, string> = { top_bar: "t", sidebar_card: "c", status_bar: "s" };
const fallbackFor = (format: AdFormat): ServedDirectLine => ({
  format,
  text: FALLBACK[format],
  serveToken: `aff_${format}`,
  clickUrl: `https://app.clixad.io/r/${format === "status_bar" ? "vultr" : "railway"}/${SLOT_CODE[format]}`,
});
const ALL_FALLBACKS = (["top_bar", "sidebar_card", "status_bar"] as const).map(fallbackFor);

describe("a fallback line", () => {
  afterEach(() => {
    delete process.env.FORCE_HYPERLINK;
  });

  it("fills every place nothing else fills, marked as an advertisement, with its short address after it", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, direct, fallback, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [], fallbacks: ALL_FALLBACKS }, []),
    });
    await settle(300);

    const rows = lastFrame(term);
    const top = rows.find((r) => r.includes(FALLBACK.top_bar));
    expect(top).toContain(`${AD_LABEL} · ${FALLBACK.top_bar} · app.clixad.io/r/railway/t`);
    expect(rows.some((r) => r.includes(`${FALLBACK.status_bar} · app.clixad.io/r/vultr/s`))).toBe(true);
    // The card: the address on the label's row, the copy whole on its own.
    expect(rows.some((r) => r.includes(`✦ ${AD_LABEL} · app.clixad.io/r/railway/c`))).toBe(true);
    expect(rows.some((r) => r.includes(FALLBACK.sidebar_card))).toBe(true);
    expect(clearCount(term)).toBe(0);

    release();
    await settle(150);
    // Reported to its own route, once, and never as a booked line.
    expect(fallback).toHaveLength(1);
    expect(fallback[0]!.map((f) => f.serveToken).sort()).toEqual(["aff_sidebar_card", "aff_status_bar", "aff_top_bar"]);
    expect(direct).toEqual([]);
    expect(impressions).toEqual([]);
  });

  it("never takes a booked or held place, even if one arrives for it", async () => {
    const term = fakeTerminal(30, 120);
    const { client, fallback, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking(
        {
          supported: true,
          lines: [booked("top_bar"), { format: "status_bar", hold: true }],
          fallbacks: ALL_FALLBACKS,
        },
        [],
      ),
    });
    await settle(300);
    const out = plain(term.output());
    expect(out).toContain(BOOKED_TEXT);
    expect(out).not.toContain(FALLBACK.top_bar);
    expect(out).not.toContain(FALLBACK.status_bar);
    release();
    await settle(150);
    expect(fallback.flat().map((f) => f.format)).toEqual(["sidebar_card"]);
  });

  it("replaces our own tip in the top bar, and the tip stays when there is no fallback", async () => {
    const withTerm = fakeTerminal(30, 120);
    mount(withTerm, {
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [], fallbacks: [fallbackFor("top_bar")] }, []),
    });
    await settle(300);
    const withRow = lastFrame(withTerm).find((r) => r.includes("✦"));
    expect(withRow).toContain(FALLBACK.top_bar);

    for (const app of mounted.splice(0)) app.unmount();
    const without = fakeTerminal(30, 120);
    mount(without, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [] }, []) });
    await settle(300);
    const row = lastFrame(without).find((r) => r.includes("✦"));
    expect(row).toContain("✦ clixad ·");
    expect(row).not.toContain(`${AD_LABEL} ·`);
  });

  it("drops the address, never the offer, when the terminal is too narrow for both", async () => {
    const term = fakeTerminal(30, 60);
    mount(term, {
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [], fallbacks: [fallbackFor("top_bar")] }, []),
    });
    await settle(300);
    const row = lastFrame(term).find((r) => r.includes(FALLBACK.top_bar));
    expect(row).toBeTruthy();
    expect(row).not.toContain("app.clixad.io");
    expect(clearCount(term)).toBe(0);
  });

  it("is a link to the short address where the terminal understands one, and still one row", async () => {
    process.env.FORCE_HYPERLINK = "1";
    const term = fakeTerminal(30, 120);
    mount(term, {
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [], fallbacks: [fallbackFor("top_bar")] }, []),
    });
    await settle(300);
    expect(term.output()).toContain("\u001b]8;;https://app.clixad.io/r/railway/t\u0007");
    expect(clearCount(term)).toBe(0);
    expect(lastFrame(term).filter((r) => r.includes(FALLBACK.top_bar))).toHaveLength(1);
  });
});

// ---- the network's ad -----------------------------------------------------------

const GRAVITY: GravityCard = {
  brand: "Northwind",
  headline: "CI that waits for nobody",
  body: "Free CI minutes for every open source project.",
  cta: "Try it free",
  domain: "northwind.example",
  impressionPath: "/gravity/i/api.trygravity.ai/track/imp?p=enc_imp",
  clickPath: "/gravity/c/api.trygravity.ai/track/click?p=enc_click",
};

/** The rows of the last frame from the box's top border to its bottom one, or []. */
const boxRows = (rows: string[]): string[] => {
  const mark = rows.findIndex((r) => /^│\s+Ad {2}/.test(r));
  if (mark < 1 || !rows[mark - 1]!.startsWith("╭")) return [];
  const bottom = rows.findIndex((r, i) => i > mark && r.startsWith("╰"));
  return bottom < 0 ? [] : rows.slice(mark - 1, bottom + 1);
};
/** The row the input's prompt is on. */
const promptRow = (rows: string[]): number => rows.findIndex((r) => r.includes("❯"));

/** An asker that records whether it said the box fits (`gravity=2`). */
function askingBox(answer: DirectAnswer | ((n: number) => DirectAnswer), boxes: boolean[]) {
  return async (_f: readonly AdFormat[], _c: number, _s?: AbortSignal, _ctx?: string, _conv?: string, box?: boolean) => {
    boxes.push(box === true);
    return typeof answer === "function" ? answer(boxes.length) : answer;
  };
}

describe("the network's ad, as a box above the input (2026-12-10)", () => {
  afterEach(() => {
    delete process.env.FORCE_HYPERLINK;
  });

  it("is a box right above the input, marked first, the width of the terminal, and alone: no fallback and nothing in the other places", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, fallback, release } = watchingClient();
    const boxes: boolean[] = [];
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: askingBox({ supported: true, lines: [], fallbacks: ALL_FALLBACKS, gravity: GRAVITY }, boxes),
    });
    await settle(300);
    expect(boxes).toEqual([true]);
    const rows = lastFrame(term);
    const box = boxRows(rows);
    expect(box.length).toBeGreaterThanOrEqual(5);
    // Every row of it the terminal's width, nothing cut.
    for (const row of box) expect([...row].length).toBe(120);
    const inside = box.join("\n");
    expect(box[1]).toMatch(/^│\s+Ad {2}Northwind · northwind\.example\s+│$/);
    for (const part of [GRAVITY.headline!, GRAVITY.body, `${GRAVITY.cta} ↗`]) expect(inside).toContain(part);
    // Right above the input: the row under the box is the input's top rule.
    const bottom = rows.indexOf(box[box.length - 1]!);
    expect(promptRow(rows)).toBe(bottom + 2);
    const out = plain(term.output());
    for (const text of Object.values(FALLBACK)) expect(out).not.toContain(text);
    // One advertisement mark on screen, the box's.
    expect(rows.filter((r) => r.includes(`${AD_LABEL} ·`)).length).toBe(0);
    expect(clearCount(term)).toBe(0);
    release();
    await settle(150);
    expect(fallback).toEqual([]);
    expect(impressions).toEqual([GRAVITY.impressionPath]);
  });

  it("stays above the input after the turn, and tells its impression once however often the frame repaints", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, release } = watchingClient();
    let answer: (a: DirectAnswer) => void = () => {};
    const slow = () => new Promise<DirectAnswer>((r) => (answer = r));
    mount(term, { client, initialTask: "go", sponsorDirect: slow });
    await settle(200);
    // Asked, not yet answered: nothing drawn, nothing told.
    expect(impressions).toEqual([]);
    answer({ supported: true, lines: [], gravity: GRAVITY });
    await settle(600);
    expect(boxRows(lastFrame(term)).join("\n")).toContain(GRAVITY.headline);
    expect(impressions).toEqual([GRAVITY.impressionPath]);
    release();
    await settle(300);
    // The turn is over and the box is still there, right above the input.
    const rows = lastFrame(term);
    const box = boxRows(rows);
    expect(box.join("\n")).toContain(GRAVITY.headline);
    expect(promptRow(rows)).toBe(rows.indexOf(box[box.length - 1]!) + 2);
    expect(impressions).toHaveLength(1);
    expect(clearCount(term)).toBe(0);
  });

  it("is painted for the message it was asked for even when that turn has ended, and told once it is drawn", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, release } = watchingClient();
    let answer: (a: DirectAnswer) => void = () => {};
    const slow = () => new Promise<DirectAnswer>((r) => (answer = r));
    mount(term, { client, initialTask: "go", sponsorDirect: slow });
    await settle(150);
    release();
    await settle(150);
    answer({ supported: true, lines: [], gravity: GRAVITY });
    await settle(250);
    expect(boxRows(lastFrame(term)).join("\n")).toContain(GRAVITY.headline);
    expect(impressions).toEqual([GRAVITY.impressionPath]);
  });

  it("is replaced by the next message's ad, taken away by a booked line, and stays when nothing new comes", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, release } = watchingClient();
    const SECOND: GravityCard = { ...GRAVITY, headline: "Builds in half the time", impressionPath: "/gravity/i/api.trygravity.ai/track/imp?p=two" };
    const answers: DirectAnswer[] = [
      { supported: true, lines: [], gravity: GRAVITY },
      { supported: true, lines: [], gravity: SECOND },
      { supported: true, lines: [], fallbacks: ALL_FALLBACKS },
      { supported: true, lines: [booked("status_bar")] },
    ];
    const stdin = fakeStdin();
    const contexts: Array<string | undefined> = [];
    const ask = askingBox((n) => answers[n - 1]!, []);
    mount(
      term,
      {
        client,
        initialTask: "go",
        preferences: SHARING,
        sponsorDirect: (f, c, sig, ctx, conv, box) => {
          contexts.push(ctx);
          return ask(f, c, sig, ctx, conv, box);
        },
      },
      stdin,
    );
    const send = async (text: string) => {
      release();
      await settle(150);
      stdin.send(text);
      await settle(40);
      stdin.send("\r");
      await settle(300);
    };
    await settle(300);
    expect(boxRows(lastFrame(term)).join("\n")).toContain(GRAVITY.headline);
    await send("second");
    expect(boxRows(lastFrame(term)).join("\n")).toContain(SECOND.headline);
    expect(boxRows(lastFrame(term)).join("\n")).not.toContain(GRAVITY.headline);
    // No new ad: the one on screen stays, and alone, so no fallback either.
    await send("third");
    expect(boxRows(lastFrame(term)).join("\n")).toContain(SECOND.headline);
    expect(plain(term.output())).not.toContain(FALLBACK.top_bar);
    // A booked line, in any place: the box goes.
    await send("fourth");
    expect(boxRows(lastFrame(term))).toEqual([]);
    expect(plain(lastFrame(term).join("\n"))).toContain(BOOKED_TEXT);
    release();
    await settle(150);
    // The first turn is the task the REPL opened with, which carries no typed line.
    expect(contexts).toEqual([undefined, "second", "third", "fourth"]);
    expect(impressions).toEqual([GRAVITY.impressionPath, SECOND.impressionPath]);
  });

  it("goes at the next message when no ad can come for it: the account does not share the message", async () => {
    const term = fakeTerminal(30, 120);
    const { client, release } = watchingClient();
    const stdin = fakeStdin();
    let n = 0;
    let answer: (a: DirectAnswer) => void = () => {};
    mount(
      term,
      {
        client,
        initialTask: "go",
        sponsorDirect: () => {
          n += 1;
          if (n === 1) return Promise.resolve({ supported: true, lines: [], gravity: GRAVITY });
          return new Promise<DirectAnswer>((r) => (answer = r));
        },
      },
      stdin,
    );
    await settle(300);
    expect(boxRows(lastFrame(term)).length).toBeGreaterThan(0);
    release();
    await settle(150);
    stdin.send("again");
    await settle(40);
    stdin.send("\r");
    await settle(200);
    // Asked, not answered, and no typed message went: the box is already gone.
    expect(n).toBe(2);
    expect(boxRows(lastFrame(term))).toEqual([]);
    answer({ supported: true, lines: [] });
    release();
    await settle(100);
  });

  it("goes with the conversation: /clear takes it away", async () => {
    const term = fakeTerminal(30, 120);
    const { client, release } = watchingClient();
    const stdin = fakeStdin();
    mount(term, { client, initialTask: "go", sponsorDirect: askingBox({ supported: true, lines: [], gravity: GRAVITY }, []) }, stdin);
    await settle(300);
    release();
    await settle(200);
    expect(boxRows(lastFrame(term)).length).toBeGreaterThan(0);
    stdin.send("/clear");
    await settle(60);
    stdin.send("\r");
    await settle(250);
    expect(boxRows(lastFrame(term))).toEqual([]);
  });

  it("gives way to a dialog, and comes back after it without a second impression", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, release } = watchingClient();
    const stdin = fakeStdin();
    mount(term, { client, initialTask: "go", sponsorDirect: askingBox({ supported: true, lines: [], gravity: GRAVITY }, []) }, stdin);
    await settle(300);
    release();
    await settle(200);
    expect(boxRows(lastFrame(term)).length).toBeGreaterThan(0);
    stdin.send("/model");
    await settle(60);
    stdin.send("\r");
    await settle(250);
    expect(boxRows(lastFrame(term))).toEqual([]);
    stdin.send("\u001b");
    await settle(250);
    expect(boxRows(lastFrame(term)).join("\n")).toContain(GRAVITY.headline);
    expect(impressions).toEqual([GRAVITY.impressionPath]);
    expect(clearCount(term)).toBe(0);
  });

  it("is not asked for, and not drawn or told, where the terminal is too narrow or too short for it; the fallback takes the place", async () => {
    for (const [height, width] of [
      [30, BOX_MIN_COLS - 1],
      [BOX_MIN_ROWS - 1, 120],
    ] as const) {
      const term = fakeTerminal(height, width);
      const { client, impressions, release } = watchingClient();
      const boxes: boolean[] = [];
      mount(term, {
        client,
        initialTask: "go",
        sponsorDirect: askingBox({ supported: true, lines: [], fallbacks: [fallbackFor("top_bar")], gravity: GRAVITY }, boxes),
      });
      await settle(300);
      expect(boxes, `${height}x${width}`).toEqual([false]);
      expect(plain(term.output())).not.toContain("Northwind");
      expect(lastFrame(term).some((r) => r.includes(FALLBACK.top_bar))).toBe(true);
      release();
      await settle(150);
      expect(impressions).toEqual([]);
      expect(clearCount(term)).toBe(0);
      for (const app of mounted.splice(0)) app.unmount();
    }
  });

  it("never overflows the terminal, from the narrowest box to a wide one", async () => {
    for (const [height, width] of [
      [BOX_MIN_ROWS, BOX_MIN_COLS],
      [BOX_MIN_ROWS, 60],
      [24, 80],
      [40, 200],
    ] as const) {
      const term = fakeTerminal(height, width);
      const { client, release } = watchingClient();
      mount(term, { client, initialTask: "go", sponsorDirect: askingBox({ supported: true, lines: [], gravity: GRAVITY }, []) });
      await settle(300);
      const box = boxRows(lastFrame(term));
      expect(box.length, `${height}x${width}`).toBeGreaterThan(0);
      for (const row of box) expect([...row].length, `${height}x${width}`).toBe(width);
      release();
      await settle(200);
      expect(clearCount(term), `${height}x${width}`).toBe(0);
      for (const app of mounted.splice(0)) app.unmount();
    }
  });

  it("gives way to a booked line, even one in another place", async () => {
    const term = fakeTerminal(30, 120);
    const { client, impressions, release } = watchingClient();
    mount(term, {
      client,
      initialTask: "go",
      sponsorDirect: asking({ supported: true, lines: [booked("status_bar")], gravity: GRAVITY }, []),
    });
    await settle(300);
    const out = plain(term.output());
    expect(out).not.toContain("Northwind");
    expect(out).toContain(BOOKED_TEXT);
    release();
    await settle(150);
    expect(impressions).toEqual([]);
  });

  it("links its headline and its button to the gateway's click address where the terminal understands one", async () => {
    process.env.FORCE_HYPERLINK = "1";
    const term = fakeTerminal(30, 120);
    mount(term, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [], gravity: GRAVITY }, []) });
    await settle(300);
    const open = `\u001b]8;;http://127.0.0.1:8787${GRAVITY.clickPath}\u0007`;
    expect(term.output()).toContain(`${open}${GRAVITY.headline}`);
    expect(term.output()).toContain(`${open} ${GRAVITY.cta} ↗ `);
    expect(clearCount(term)).toBe(0);
  });

  it("prints the network's short address on its first row where the terminal cannot link", async () => {
    process.env.FORCE_HYPERLINK = "0";
    const withShort = { ...GRAVITY, shortUrl: "https://trygravity.ai/c/k3p9" };
    const term = fakeTerminal(30, 120);
    mount(term, { initialTask: "go", sponsorDirect: asking({ supported: true, lines: [], gravity: withShort }, []) });
    await settle(300);
    expect(boxRows(lastFrame(term))[1]).toMatch(/Ad {2}Northwind · northwind\.example +trygravity\.ai\/c\/k3p9 │$/);
    expect(term.output()).not.toContain("\u001b]8;;");
  });

  it("is not asked for with the sponsored line switched off", async () => {
    process.env.CLIXAD_SPONSOR = "0";
    const asks: Array<{ formats: readonly AdFormat[]; cols: number }> = [];
    const { client, impressions } = watchingClient();
    mount(fakeTerminal(30, 120), { client, initialTask: "go", sponsorDirect: asking({ supported: true, lines: [], gravity: GRAVITY }, asks) });
    await settle(250);
    expect(asks).toEqual([]);
    expect(impressions).toEqual([]);
  });
});

describe("reading the network's ad", () => {
  const ok = {
    brand: "Northwind",
    headline: "CI that waits for nobody",
    body: "Free CI minutes.",
    cta: "Try it free",
    domain: "northwind.example",
    impression_path: "/gravity/i/api.trygravity.ai/track/imp?p=1",
    click_path: "/gravity/c/api.trygravity.ai/track/click?p=2",
    short_url: "https://trygravity.ai/c/x",
  };

  it("reads the box's parts, and takes paths on the gateway only", () => {
    expect(parseGravityCard({ gravity: ok })).toEqual({
      brand: "Northwind",
      headline: "CI that waits for nobody",
      body: "Free CI minutes.",
      cta: "Try it free",
      domain: "northwind.example",
      impressionPath: ok.impression_path,
      clickPath: ok.click_path,
      shortUrl: ok.short_url,
    });
    // An address anywhere but the gateway's proxy is never fetched.
    expect(parseGravityCard({ gravity: { ...ok, impression_path: "https://api.trygravity.ai/track/imp" } })).toBeUndefined();
    expect(parseGravityCard({ gravity: { ...ok, impression_path: undefined } })).toBeUndefined();
    // A click address that is not the proxy's is left off; the ad stays.
    expect(parseGravityCard({ gravity: { ...ok, click_path: "javascript:alert(1)" } })).not.toHaveProperty("clickPath");
    expect(parseGravityCard({ lines: [] })).toBeUndefined();
    expect(parseGravityCard(null)).toBeUndefined();
  });

  it("drops the whole ad when any part is wrong, and never reads the line it replaced", () => {
    expect(parseGravityCard({ gravity: { ...ok, body: "\u001b[2J" } })).toBeUndefined();
    expect(parseGravityCard({ gravity: { ...ok, body: undefined } })).toBeUndefined();
    expect(parseGravityCard({ gravity: { ...ok, cta: "" } })).toBeUndefined();
    expect(parseGravityCard({ gravity: { ...ok, headline: 42 } })).toBeUndefined();
    expect(parseGravityCard({ gravity: { ...ok, domain: "evil.test/path" } })).toBeUndefined();
    expect(parseGravityCard({ gravity: { ...ok, headline: "x".repeat(81) } })).toBeUndefined();
    // The shape from before the box: one line, which the network declined.
    expect(parseGravityCard({ gravity: { text: "Northwind: free CI", impression_path: ok.impression_path } })).toBeUndefined();
    // Escapes are taken out of a part rather than drawn.
    expect(parseGravityCard({ gravity: { ...ok, headline: "\u001b[31mRed\u001b[0m CI" } })?.headline).toBe("Red CI");
  });
});

describe("reading the fallbacks", () => {
  it("reads them by the line rules, one per place, and never a hold", () => {
    const lines = parseFallbackLines({
      fallbacks: [
        { format: "top_bar", text: "ok", serve_token: "t", click_url: "https://app.clixad.io/r/a/t" },
        { format: "top_bar", text: "second", serve_token: "t", click_url: "https://app.clixad.io/r/b/t" },
        { format: "status_bar", hold: true },
        { format: "sidebar_card", text: "x", serve_token: "t", click_url: "ftp://x.test" },
      ],
    });
    expect(lines).toEqual([{ format: "top_bar", text: "ok", serveToken: "t", clickUrl: "https://app.clixad.io/r/a/t" }]);
    expect(parseFallbackLines({ lines: [] })).toEqual([]);
    expect(parseFallbackLines(null)).toEqual([]);
  });

  it("prints an address only when it is exactly where a click goes, and short", () => {
    expect(shortLinkText("https://app.clixad.io/r/railway/t")).toBe("app.clixad.io/r/railway/t");
    // A signed click address is long and carries a query: never printed.
    expect(shortLinkText("https://app.clixad.io/go?c=abc.def")).toBeUndefined();
    expect(shortLinkText("http://app.clixad.io/r/railway/t")).toBeUndefined();
    expect(shortLinkText(`https://app.clixad.io/r/${"x".repeat(40)}/t`)).toBeUndefined();
    expect(shortLinkText("not a url")).toBeUndefined();
  });
});
