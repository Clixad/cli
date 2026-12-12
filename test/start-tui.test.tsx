/**
 * How a conversation starts (2026-12-11).
 *
 * Up to five lines used to follow the banner on every start: the streak, the
 * free models, the /init hint, the cost of a web search and the files loaded.
 * Now the banner carries what is news (the free turns, today's streak, the
 * files, /init as its tip), the cost of a search is said at the first search,
 * and only what somebody has to act on is a line under the banner. These
 * tests hold that at the widths people use, wide and narrow, and that nothing
 * the lines said is lost.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render } from "ink";
import { clearCount, fakeStdin, fakeTerminal, plain, restoreProcessStdout, screenOf, settle, type FakeTerminal } from "./helpers/terminal.tsx";
import { App } from "../src/tui/app.tsx";
import type { CliConfig } from "../src/config.ts";
import type { GatewayClient, StreakInfo, WalletInfo } from "../src/client.ts";
import { INIT_TIP } from "../src/context.ts";
import { MIN_BANNER_WIDTH, NARROW_DUCK_MIN_WIDTH } from "../src/banner.ts";
import { CREDIT_MODEL_NOTICE_ID } from "../src/announcements.ts";

const FREE = "deepseek-v4.1-flash";

const config = (model = FREE): CliConfig => ({
  gatewayUrl: "http://127.0.0.1:8787",
  dashboardUrl: "http://127.0.0.1:8788",
  token: "adg_test",
  login: "FlosGit",
  model,
  // The sponsored line is off here, so the free figures do not depend on the box.
  sponsor: false,
  // The one-time note of 14 November was read long ago on this install.
  seenNotices: [CREDIT_MODEL_NOTICE_ID],
});

const wallet = (balance: number): WalletInfo => ({
  balance,
  ads_today: 0,
  earned_usd_today: 0,
  max_reward_usd_per_day: 0,
  grant_per_ad: 40_800,
  free_tier: {
    models: [FREE, "gpt-5-nano"],
    daily_credits: 60_000,
    credits_left: 60_000,
    turns_left: { [FREE]: 124, "gpt-5-nano": 250 },
    recommended: FREE,
  },
  ledger: [],
});

const STREAK: StreakInfo = { day: 3, credits: 600, claimed: true, balance: 4_988, schedule: [200, 400, 600, 800, 1000], length: 5, freeAllowance: true };

const client = {
  models: async () => [],
  wallet: async () => wallet(4_988),
  claimStreak: async () => null,
  retiredModels: {},
  get capabilities() {
    return { web_search: true };
  },
  get webSearchCredits() {
    return 1_050;
  },
} as unknown as GatewayClient;

const mounted: Array<{ unmount: () => void }> = [];
let dir: string;
let cwd: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "clixad-start-")));
  cwd = vi.spyOn(process, "cwd").mockReturnValue(dir);
});

afterEach(async () => {
  for (const app of mounted.splice(0)) app.unmount();
  await settle(20);
  restoreProcessStdout();
  cwd.mockRestore();
  rmSync(dir, { recursive: true, force: true });
});

function mount(term: FakeTerminal, props: Partial<React.ComponentProps<typeof App>>) {
  const app = render(<App client={client} config={config()} wallet={wallet(4_988)} streak={STREAK} {...props} />, {
    stdout: term as never,
    stdin: fakeStdin() as never,
    patchConsole: false,
    exitOnCtrlC: false,
  });
  mounted.push(app);
  return app;
}

/** The rows ink wrote, the last frame included. */
const rows = (term: FakeTerminal) => plain(term.output()).split("\n");

/** What is on screen between the banner and the input box: nothing but blank rows in the ordinary case. */
function between(term: FakeTerminal): string[] {
  const shown = screenOf(term);
  const r = [...shown.scrollback, ...shown.rows];
  const end = r.findIndex((x) => x.startsWith("╰"));
  const input = r.findIndex((x, i) => i > end && x.startsWith("─"));
  return r.slice(end + 1, input).filter((x) => x.trim() !== "");
}

describe("the start of a conversation", () => {
  it.each([MIN_BANNER_WIDTH, 80, 100, 140])("at %i columns puts the free turns and the streak in the banner, and nothing under it", async (cols) => {
    const term = fakeTerminal(40, cols);
    mount(term, {});
    await settle(250);
    const r = rows(term);
    const banner = r.slice(0, r.findIndex((x) => x.startsWith("╰")) + 1);
    expect(banner.join("\n")).toContain("~124 free turns today");
    expect(banner.join("\n")).toContain("streak 3/5 · free +600");
    // The box is as wide as the terminal, and no row of it is wider.
    for (const row of banner) expect([...row].length).toBeLessThanOrEqual(cols);
    expect(between(term)).toEqual([]);
    // Nothing the lines said there is drawn there any more.
    const out = plain(term.output());
    for (const gone of ["daily streak:", "is free today", "Web searches are not free", "context:"]) expect(out).not.toContain(gone);
    expect(clearCount(term)).toBe(0);
  });

  it.each([40, NARROW_DUCK_MIN_WIDTH, 62, MIN_BANNER_WIDTH - 1])(
    "at %i columns draws the narrow banner in the wide one's frame, the wallet a row each under its heading",
    async (cols) => {
      const term = fakeTerminal(40, cols);
      mount(term, {});
      await settle(250);
      const r = rows(term);
      const top = r.findIndex((x) => x.startsWith("╭─ Clixad"));
      const bottom = r.findIndex((x) => x.startsWith("╰"));
      expect(top).toBeGreaterThanOrEqual(0);
      const banner = r.slice(top, bottom + 1);
      // Every row is the terminal's width and inside the frame.
      for (const row of banner) expect([...row].length).toBe(cols);
      for (const row of banner.slice(1, -1)) expect(row).toMatch(/^│ .* │$/);
      // The wallet: its heading, then the balance, the free turns and the streak, each on its own row.
      const at = (t: string) => banner.findIndex((x) => x.includes(t));
      expect(at("Wallet")).toBeGreaterThan(0);
      expect(at("4,988 credits")).toBe(at("Wallet") + 1);
      expect(at("~124 free turns today")).toBe(at("Wallet") + 2);
      expect(at("streak 3/5 · free +600")).toBe(at("Wallet") + 3);
      // No balance glued to the tip's row any more (a tip may say "credits", never a figure).
      expect(banner.find((x) => x.includes("◆"))).not.toMatch(/\d[\d,]* credits/);
      // The duck stands beside the text where it fits.
      expect(banner.some((x) => x.includes("▀▀▀▀▀▀▀▀▀▀▀▀▀▀"))).toBe(cols >= NARROW_DUCK_MIN_WIDTH);
      expect(between(term)).toEqual([]);
      expect(clearCount(term)).toBe(0);
    },
  );

  it("names the instruction files beside the directory, and makes /init the tip where there are none", async () => {
    writeFileSync(join(dir, "CLIXAD.md"), "# notes");
    const withFile = fakeTerminal(40, 100);
    mount(withFile, {});
    await settle(250);
    expect(plain(withFile.output())).toMatch(/clixad-start-\S* · CLIXAD\.md/);

    for (const app of mounted.splice(0)) app.unmount();
    rmSync(join(dir, "CLIXAD.md"));
    const without = fakeTerminal(40, 100);
    mount(without, { initHint: { returning: true } });
    await settle(250);
    expect(plain(without.output())).toContain(`◆ ${INIT_TIP.key} ${INIT_TIP.desc}`);
    expect(between(without)).toEqual([]);
  });

  it("keeps a line for what somebody has to act on: an empty balance with the free turns on another model", async () => {
    const term = fakeTerminal(40, 100);
    mount(term, { config: config("kimi-k2.5"), wallet: wallet(0), streak: null });
    await settle(250);
    expect(between(term).join(" ")).toBe(
      `  Your balance is empty, but ${FREE} is still free today (about 124 turns). /model switches to it, /earn tops up.`,
    );
  });

  it("says nothing of today's streak once it was counted, and how many models are free on a paid one", async () => {
    const term = fakeTerminal(40, 100);
    mount(term, { config: config("kimi-k2.5"), streak: { ...STREAK, claimed: false, credits: 0 } });
    await settle(250);
    const out = plain(term.output());
    expect(out).not.toContain("streak 3/5");
    expect(out).toContain("2 free models · /model");
    expect(between(term)).toEqual([]);
  });
});
