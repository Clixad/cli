/**
 * The ad above the input box and the free daily allowance (`/ads`,
 * 2026-12-05, changed 2026-12-06), as the REPL does it:
 *
 *  - only the line the person typed goes with the ad request, with personal
 *    data and credentials taken out, and only where the account said yes;
 *    what an `@` mention attached, answers and earlier messages never do;
 *  - where the rule has started, an account that never answered is asked as
 *    the REPL opens, before anything else: nothing is selected, enter waits
 *    for a choice and esc does not put the question aside, and a first task
 *    from the command line waits behind it;
 *  - once answered, never again when the REPL opens; after a no, at a refused
 *    turn a yes would have made free, the question at most once every 30 days
 *    with a way to stop it, and a row in the chooser every time;
 *  - `/ads` asks with nothing selected, `/ads on` and `/ads off` answer.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "ink";
import { fakeStdin, fakeTerminal, plain, restoreProcessStdout, screenOf, settle, type FakeTerminal } from "./helpers/terminal.tsx";

vi.mock("../src/browser.ts", () => ({ openBrowser: () => undefined }));
import { App } from "../src/tui/app.tsx";
import type { CliConfig } from "../src/config.ts";
import { PaywallError, type AccountSettings, type ChatTurn, type GatewayClient, type WalletInfo } from "../src/client.ts";
import { BOX_MIN_COLS, BOX_MIN_ROWS, ROOM_FOR_AD_NOW, tooSmallForAd } from "../src/sponsor/box.ts";
import { FIRST_PROMPT_HINT } from "../src/tui/app.tsx";
import type { AdFormat } from "../src/sponsor/formats.ts";
import type { DirectAnswer } from "../src/sponsor/direct.ts";
import { AD_CONSENT_TITLE, AD_CONSENT_WORDS, NO_PREFERENCES, type TurnPreferences } from "../src/preferences.ts";

const baseConfig = (): CliConfig => ({
  gatewayUrl: "http://127.0.0.1:8787",
  dashboardUrl: "http://127.0.0.1:8788",
  token: "adg_test",
  login: "FlosGit",
  model: "gemini-2.5-flash-lite",
});

const wallet: WalletInfo = {
  balance: 4988,
  ads_today: 2,
  earned_usd_today: 0.04,
  max_reward_usd_per_day: 0.8,
  grant_per_ad: 1800,
  ledger: [],
};

const DAY = 24 * 60 * 60 * 1000;
const RULE = { required: true, allowed: false, transitionUntil: null, ask: true };

const prefs = (over: Partial<TurnPreferences>): TurnPreferences => ({ ...NO_PREFERENCES, adNetwork: true, ...over });

/**
 * A client whose turns answer at once (after `refusals` paywall refusals a
 * yes would have ended), recording what was saved to the account and
 * answering with the settings as they stand after it.
 */
function client(opts: { start?: Partial<AccountSettings>; refusals?: number; unsaved?: boolean; refusal?: "consent" | "surface" } = {}) {
  const saved: Array<Record<string, unknown>> = [];
  let state: AccountSettings = {
    model: null,
    efforts: {},
    name: null,
    instructions: null,
    sponsorLine: null,
    adContext: null,
    adNetwork: true,
    services: false,
    adAskedAt: null,
    adAskAgain: true,
    freeUse: RULE,
    ...opts.start,
  };
  let refusals = opts.refusals ?? 0;
  let turns = 0;
  const c = {
    models: async () => [{ id: "gemini-2.5-flash-lite", tier: "cheap", est_ads_per_task: 1.2 }],
    wallet: async () => wallet,
    saveSettings: async (change: Record<string, unknown>) => {
      saved.push(change);
      if (opts.unsaved) return null;
      if (typeof change.ad_context === "boolean") {
        // As the gateway answers: a yes opens free use, a no leaves an older
        // account's 30 days as they were.
        const transition = state.freeUse?.transitionUntil ?? null;
        state = {
          ...state,
          adContext: change.ad_context,
          freeUse: change.ad_context
            ? { required: true, allowed: true, transitionUntil: null, ask: true }
            : // Where the rule does not apply yet, a no changes nothing.
              state.freeUse?.required === false
              ? state.freeUse
              : { required: true, allowed: transition !== null, transitionUntil: transition, ask: true },
        };
      }
      if (typeof change.ad_context_ask_again === "boolean") state = { ...state, adAskAgain: change.ad_context_ask_again };
      return state;
    },
    reportDirectImpressions: async () => 0,
    reportSponsorViews: async () => 0,
    chatStream: async (): Promise<ChatTurn> => {
      turns += 1;
      if (refusals > 0) {
        refusals -= 1;
        throw opts.refusal === "surface"
          ? new PaywallError(0, 97, 1800, [], null, null, null, "old CLIs' sentence", false, true)
          : new PaywallError(0, 900, 1800, [], null, null, null, "old CLIs' sentence", true);
      }
      return { message: { role: "assistant", content: "Done." }, finishReason: "stop", creditsCharged: 3, balance: 4985 };
    },
  } as unknown as GatewayClient;
  return { c, saved, turns: () => turns };
}

/** An asker that records the context each ask carried, and the conversation beside it. */
function asking(contexts: Array<string | undefined>, conversations: Array<string | undefined> = []) {
  return async (
    _formats: readonly AdFormat[],
    _cols: number,
    _signal?: AbortSignal,
    context?: string,
    conversation?: string,
  ): Promise<DirectAnswer> => {
    contexts.push(context);
    conversations.push(conversation);
    return { supported: true, lines: [] };
  };
}

const mounted: Array<{ unmount: () => void }> = [];
function mount(term: FakeTerminal, props: Partial<React.ComponentProps<typeof App>>, stdin = fakeStdin()) {
  const app = render(<App client={client().c} config={baseConfig()} wallet={wallet} {...props} />, {
    stdout: term as never,
    stdin: stdin as never,
    patchConsole: false,
    exitOnCtrlC: false,
  });
  mounted.push(app);
  return { app, stdin };
}

afterEach(async () => {
  for (const app of mounted.splice(0)) app.unmount();
  await settle(20);
  restoreProcessStdout();
});

const TYPED = "my password is swordfish, which hosted CI is cheapest?";
const REDACTED = "my password is [secret], which hosted CI is cheapest?";
const answers = (saved: Array<Record<string, unknown>>) => saved.filter((s) => "ad_context" in s);
/** What was written, with every run of whitespace one space: a long sentence wraps at the terminal's width. */
const screen = (term: FakeTerminal) => plain(term.output()).replace(/\s+/g, " ");

async function type(stdin: ReturnType<typeof fakeStdin>, text: string) {
  stdin.send(text);
  await settle(40);
  stdin.send("\r");
  await settle(250);
}

describe("what goes with the ad request", () => {
  it("is the typed line, cleaned, when the account said yes", async () => {
    const contexts: Array<string | undefined> = [];
    mount(fakeTerminal(30, 120), { initialTask: TYPED, preferences: prefs({ adContext: true }), sponsorDirect: asking(contexts) });
    await settle(300);
    expect(contexts).toEqual([REDACTED]);
  });

  it("names the session it belongs to, and nothing of the kind without a message (2026-12-09)", async () => {
    // The network's session id is a keyed hash of the conversation, not of the day.
    const contexts: Array<string | undefined> = [];
    const conversations: Array<string | undefined> = [];
    mount(fakeTerminal(30, 120), {
      initialTask: TYPED,
      session: {
        id: "20261209T101500-a1b2",
        started: "2026-12-09T10:15:00.000Z",
        updated: "2026-12-09T10:15:00.000Z",
        cwd: process.cwd(),
        model: "gpt-5-nano",
        title: "earlier",
        messages: [],
      },
      preferences: prefs({ adContext: true }),
      sponsorDirect: asking(contexts, conversations),
    });
    await settle(300);
    expect(conversations).toEqual(["20261209T101500-a1b2"]);
    const without: Array<string | undefined> = [];
    mount(fakeTerminal(30, 120), { initialTask: TYPED, preferences: prefs({ adContext: false }), sponsorDirect: asking([], without) });
    await settle(300);
    expect(without).toEqual([undefined]);
  });

  it("is the typed line and never what an @ mention attached", async () => {
    const contexts: Array<string | undefined> = [];
    mount(fakeTerminal(30, 120), {
      initialTask: "summarise @package.json for me please",
      preferences: prefs({ adContext: true }),
      sponsorDirect: asking(contexts),
    });
    await settle(300);
    expect(contexts).toEqual(["summarise @package.json for me please"]);
  });

  it("is nothing after a no, without the network, unanswered, or with no preferences", async () => {
    for (const p of [prefs({ adContext: false }), prefs({ adContext: true, adNetwork: false }), prefs({}), undefined]) {
      const contexts: Array<string | undefined> = [];
      mount(fakeTerminal(30, 120), { initialTask: TYPED, ...(p ? { preferences: p } : {}), sponsorDirect: asking(contexts) });
      await settle(300);
      expect(contexts, JSON.stringify(p)).toEqual([undefined]);
      for (const app of mounted.splice(0)) app.unmount();
    }
  });

  it("is nothing after a no given on this machine, whatever the account says", async () => {
    const contexts: Array<string | undefined> = [];
    mount(fakeTerminal(30, 120), {
      config: { ...baseConfig(), adContext: false },
      initialTask: TYPED,
      preferences: prefs({ adContext: true }),
      sponsorDirect: asking(contexts),
    });
    await settle(300);
    expect(contexts).toEqual([undefined]);
  });
});

describe("the question when the REPL opens", () => {
  it("is put first, with nothing selected: enter and esc answer nothing", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved } = client();
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: RULE }) });
    await settle(200);
    const out = screen(term);
    expect(out).toContain(AD_CONSENT_TITLE);
    expect(out).toContain(AD_CONSENT_WORDS.start);
    // The first layer (2026-12-14): short, and every detail one key away.
    expect(out).toContain("Gravity (IRIS Inc., USA)");
    expect(out).toContain("a separate controller, gets your IP, hashed IDs");
    expect(out).toContain("We never send files, command output");
    expect(out).toContain("If you decline, use credits or your own key.");
    expect(out).toContain("Change anytime with /ads");
    expect(out).toContain("3. Details");
    expect(out).not.toContain("your email address as a SHA-256 hash");
    // Past the day an answer changes nothing until, there is none to say.
    expect(out).not.toContain("won't affect free use until");
    expect(out).not.toContain("❯ 1.");
    expect(out).not.toContain("❯ 2.");
    // Shown, recorded, and not answered.
    expect(saved).toEqual([{ ad_context_shown: true }]);

    stdin.send("\r");
    await settle(120);
    stdin.send("\u001b");
    await settle(120);
    expect(answers(saved)).toEqual([]);
    expect(screen(term)).toContain("Nothing is selected: choose a row");
    expect(screen(term)).toContain("This one needs an answer");
  });

  it("shows every detail on its row, answers nothing with it, and puts the same question again (2026-12-14)", async () => {
    const term = fakeTerminal(60, 140);
    const { c, saved } = client();
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: RULE }) });
    await settle(200);
    stdin.send("3");
    await settle(150);
    const out = screen(term);
    expect(out).toContain("your email address as a SHA-256 hash");
    expect(out).toContain("it may keep it indefinitely");
    expect(out).toContain("standard contractual clauses");
    expect(out).toContain("clixad.io/privacy.html#ads");
    expect(out).toContain(AD_CONSENT_TITLE);
    expect(answers(saved)).toEqual([]);
    // Still nothing selected, still one key each.
    expect(out).not.toContain("❯ 1.");
    stdin.send("1");
    await settle(200);
    expect(answers(saved)).toEqual([{ ad_context: true, ad_context_ask_again: true, ad_context_version: "2026-12-14" }]);
  });

  it("takes a no by its number, and says what that means", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved } = client();
    const contexts: Array<string | undefined> = [];
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: RULE }), sponsorDirect: asking(contexts) });
    await settle(200);
    stdin.send("2");
    await settle(150);
    expect(answers(saved)).toEqual([{ ad_context: false, ad_context_ask_again: true, ad_context_version: "2026-12-14" }]);
    // Every way on that is still open, one line each (2026-12-25).
    const flat = (t: string) => t.replace(/\s+/g, " ").trim();
    for (const line of AD_CONSENT_WORDS.declined.split("\n")) expect(flat(screen(term))).toContain(flat(line));
    expect(flat(screen(term))).toContain("/local use a model running on your own machine");
    // A no gets no line about what to type; that follows a yes.
    expect(screen(term)).not.toContain(AD_CONSENT_WORDS.next);
    await type(stdin, TYPED);
    expect(contexts).toEqual([undefined]);
  });

  it("takes a yes with the arrow keys and enter, and shares from the next turn", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved } = client();
    const config = baseConfig();
    const contexts: Array<string | undefined> = [];
    const { stdin } = mount(term, { client: c, config, preferences: prefs({ freeUse: RULE }), sponsorDirect: asking(contexts) });
    await settle(200);
    stdin.send("\u001b[B"); // down, to "Agree"
    await settle(40);
    stdin.send("\r");
    await settle(150);
    expect(answers(saved)).toEqual([{ ad_context: true, ad_context_ask_again: true, ad_context_version: "2026-12-14" }]);
    expect(screen(term)).toContain(AD_CONSENT_WORDS.agreed);
    await type(stdin, TYPED);
    expect(contexts).toEqual([REDACTED]);
  });

  it("holds a first task from the command line until it is answered", async () => {
    const term = fakeTerminal(40, 120);
    const { c, turns } = client();
    const contexts: Array<string | undefined> = [];
    const { stdin } = mount(term, {
      client: c,
      initialTask: TYPED,
      preferences: prefs({ freeUse: RULE }),
      sponsorDirect: asking(contexts),
    });
    await settle(300);
    expect(turns()).toBe(0);
    stdin.send("1");
    await settle(400);
    expect(turns()).toBe(1);
    expect(contexts).toEqual([REDACTED]);
  });

  it("tells an older account that declines until when its free use stays", async () => {
    const term = fakeTerminal(40, 120);
    const until = Date.UTC(2027, 0, 31);
    const { c } = client({ start: { freeUse: { required: true, allowed: true, transitionUntil: until, ask: true } } });
    const { stdin } = mount(term, {
      client: c,
      preferences: prefs({ freeUse: { required: true, allowed: true, transitionUntil: until, ask: true } }),
    });
    await settle(200);
    stdin.send("2");
    await settle(150);
    expect(screen(term)).toContain("stays exactly as it is until 31 January 2027");
  });

  it("is put before the rule starts with the day first, can be put aside, and sends the version it showed (2026-12-13)", async () => {
    const term = fakeTerminal(24, 80);
    const until = Date.now() + 36 * 24 * 60 * 60 * 1000;
    const early = { required: false, allowed: true, transitionUntil: until, ask: true };
    const { c, saved } = client({ start: { freeUse: early } });
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: early }) });
    await settle(200);
    const day = new Date(until).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
    const shown = screen(term);
    expect(shown).toContain(AD_CONSENT_TITLE);
    expect(shown).toContain(`A no won't affect free use until ${day}.`);
    const rows = plain(term.output()).split("\n");
    const start = rows.findIndex((l) => l.includes("A no won't affect"));
    const end = rows.findIndex((l) => l.includes("model replies."));
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    expect(end - start + 1).toBeLessThanOrEqual(5);
    expect(shown).toContain("esc: answer later");
    expect(shown).not.toContain("Before you start");
    expect(saved).toEqual([{ ad_context_shown: true }]);
    // esc puts it aside and answers nothing.
    stdin.send("\u001b");
    await settle(150);
    expect(screen(term)).toContain("Clixad asks again tomorrow");
    expect(saved).toEqual([{ ad_context_shown: true }]);
    // /ads answers it, with the version of the words on screen.
    for (const ch of "/ads") stdin.send(ch);
    await settle(60);
    stdin.send("\r");
    await settle(200);
    stdin.send("2");
    await settle(200);
    expect(saved.at(-1)).toMatchObject({ ad_context: false, ad_context_version: "2026-12-14" });
    expect(screen(term)).toContain(`stays exactly as it is until ${day}`);
    expect(screen(term)).not.toContain("Carry on with credits");
  });

  it("is not put once answered, before the rule starts, or by a gateway that does not say", async () => {
    for (const p of [
      prefs({ freeUse: RULE, adContext: false }),
      prefs({ freeUse: { ...RULE, allowed: true }, adContext: true }),
      prefs({ freeUse: { required: false, allowed: true, transitionUntil: null, ask: false } }),
      prefs({ freeUse: null }),
    ]) {
      const term = fakeTerminal(40, 120);
      const { c, saved } = client();
      mount(term, { client: c, preferences: p });
      await settle(200);
      expect(screen(term), JSON.stringify(p)).not.toContain(AD_CONSENT_TITLE);
      expect(saved).toEqual([]);
      for (const app of mounted.splice(0)) app.unmount();
    }
  });

  it("saves a quick answer after the request recording the showing has finished", async () => {
    const term = fakeTerminal(24, 80);
    const { c, saved } = client();
    const save = c.saveSettings;
    let finish!: () => void;
    const showing = new Promise<void>((resolve) => { finish = resolve; });
    c.saveSettings = async (change) => {
      if (change.ad_context_shown) await showing;
      return save(change);
    };
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: RULE }) });
    await settle(180);
    stdin.send("2");
    await settle(100);
    expect(saved).toEqual([]);
    finish();
    await settle(160);
    expect(saved).toMatchObject([{ ad_context_shown: true }, { ad_context: false }]);
  });

  it("keeps a no it could not tell the account on this machine, and says so", async () => {
    const term = fakeTerminal(40, 120);
    const { c } = client({ unsaved: true });
    const config = baseConfig();
    const { stdin } = mount(term, { client: c, config, preferences: prefs({ freeUse: RULE }) });
    await settle(200);
    stdin.send("2");
    await settle(150);
    expect(config.adContext).toBe(false);
    expect(config.pendingAdDecline).toEqual({ version: "2026-12-14", askAgain: true });
    expect(screen(term)).toContain(AD_CONSENT_WORDS.unsaved);
  });
});

describe("after a no, at a turn a yes would have made free", () => {
  it("puts the question again once 30 days have passed, with a way to stop it", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved, turns } = client({ start: { adContext: false }, refusals: 1 });
    const { stdin } = mount(term, {
      client: c,
      preferences: prefs({ freeUse: RULE, adContext: false, adAskedAt: Date.now() - 31 * DAY }),
    });
    await settle(150);
    await type(stdin, "build the thing");
    const out = screen(term);
    // After a no, what the turn costs, why it is not free and every way on
    // (2026-12-25), instead of "Out of credits".
    for (const line of AD_CONSENT_WORDS.refusedDeclined(900, 0).split("\n")) expect(out.replace(/\s+/g, " ")).toContain(line);
    expect(out).not.toContain("Out of credits");
    // One thing for enter to do, said once (2026-12-07): it used to be told
    // twice, as two different things, in a block of nine lines.
    expect(out.match(/Press enter/g)).toHaveLength(1);
    expect(out).toContain("Press enter to choose one. Your request is kept.");
    expect(out).not.toContain("I'll continue automatically");
    // The gateway's sentence for older CLIs is not repeated here.
    expect(out).not.toContain("old CLIs' sentence");
    expect(out).toContain(AD_CONSENT_WORDS.again);
    expect(out).toContain("Decline, and don't ask again");
    stdin.send("3");
    await settle(150);
    expect(answers(saved)).toEqual([{ ad_context: false, ad_context_ask_again: false, ad_context_version: "2026-12-14" }]);
    expect(screen(term)).toContain(AD_CONSENT_WORDS.declinedForGood);
    expect(turns()).toBe(1);
  });

  it("only offers it as a row within 30 days, and a yes there runs the turn again", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved, turns } = client({ start: { adContext: false }, refusals: 1 });
    const { stdin } = mount(term, {
      client: c,
      preferences: prefs({ freeUse: RULE, adContext: false, adAskedAt: Date.now() - 2 * DAY }),
    });
    await settle(150);
    await type(stdin, "build the thing");
    expect(screen(term)).not.toContain(AD_CONSENT_WORDS.again);
    expect(saved).toEqual([]);
    // Enter opens the chooser, whose first row puts the question.
    stdin.send("\r");
    await settle(150);
    expect(screen(term)).toContain(AD_CONSENT_WORDS.row.label);
    stdin.send("1");
    await settle(150);
    expect(screen(term)).toContain(AD_CONSENT_TITLE);
    expect(screen(term)).not.toContain("Decline, and don't ask again");
    stdin.send("1");
    await settle(400);
    expect(answers(saved)).toEqual([{ ad_context: true, ad_context_ask_again: true, ad_context_version: "2026-12-14" }]);
    expect(screen(term)).toContain("continuing where you left off");
    expect(turns()).toBe(2);
  });

  it("never puts it after 'don't ask again', and still offers the row", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved } = client({ start: { adContext: false, adAskAgain: false }, refusals: 1 });
    const { stdin } = mount(term, {
      client: c,
      preferences: prefs({ freeUse: RULE, adContext: false, adAskAgain: false, adAskedAt: Date.now() - 90 * DAY }),
    });
    await settle(150);
    await type(stdin, "build the thing");
    expect(screen(term)).not.toContain(AD_CONSENT_WORDS.again);
    expect(saved).toEqual([]);
    stdin.send("\r");
    await settle(150);
    expect(screen(term)).toContain(AD_CONSENT_WORDS.row.label);
  });
});

describe("/ads", () => {
  it("off answers no in one line, here and on the account, from the next turn", async () => {
    const term = fakeTerminal(30, 120);
    const { c, saved } = client({ start: { adContext: true } });
    const contexts: Array<string | undefined> = [];
    const { stdin } = mount(term, { client: c, preferences: prefs({ adContext: true }), sponsorDirect: asking(contexts) });
    await settle(150);
    await type(stdin, TYPED);
    await type(stdin, "/ads off");
    await type(stdin, TYPED);
    expect(answers(saved)).toEqual([{ ad_context: false, ad_context_ask_again: true, ad_context_version: "2026-12-14" }]);
    expect(contexts).toEqual([REDACTED, undefined]);
  });

  it("on answers yes in one line", async () => {
    const term = fakeTerminal(30, 120);
    const { c, saved } = client({ start: { adContext: false } });
    const contexts: Array<string | undefined> = [];
    const { stdin } = mount(term, { client: c, preferences: prefs({ adContext: false }), sponsorDirect: asking(contexts) });
    await settle(150);
    await type(stdin, "/ads on");
    await type(stdin, TYPED);
    expect(answers(saved)).toEqual([{ ad_context: true, ad_context_ask_again: true, ad_context_version: "2026-12-14" }]);
    expect(contexts).toEqual([REDACTED]);
  });

  it("alone asks with nothing selected, and esc changes nothing", async () => {
    const term = fakeTerminal(40, 120);
    const { c, saved } = client({ start: { adContext: true } });
    const { stdin } = mount(term, { client: c, preferences: prefs({ adContext: true }) });
    await settle(150);
    await type(stdin, "/ads");
    expect(screen(term)).toContain(AD_CONSENT_TITLE);
    stdin.send("\u001b");
    await settle(150);
    expect(saved).toEqual([]);
    expect(screen(term)).toContain(AD_CONSENT_WORDS.later);
  });

  it("refuses anything but on or off", async () => {
    const term = fakeTerminal(30, 120);
    const { c, saved } = client();
    const { stdin } = mount(term, { client: c, preferences: prefs({}) });
    await settle(150);
    await type(stdin, "/ads maybe");
    expect(saved).toEqual([]);
    expect(screen(term)).toContain("/ads takes on or off");
  });
});

describe("the free figures on screen (2026-12-07)", () => {
  const MODEL = "gemini-2.5-flash-lite";
  const open: NonNullable<WalletInfo["free_tier"]> = {
    models: [MODEL],
    daily_credits: 60_000,
    credits_left: 60_000,
    turns_left: { [MODEL]: 102 },
    recommended: MODEL,
    with_ad: true,
  };
  /** The status line: the last row ink drew that names the model. */
  const status = (term: FakeTerminal) =>
    plain(term.output())
      .split("\n")
      .filter((l) => l.includes(`${MODEL} ·`))
      .at(-1) ?? "";

  it("are read again once the question is answered, so the status line never says free 0 after a yes", async () => {
    const term = fakeTerminal(40, 120);
    const { c } = client();
    // Read before the answer: no daily allowance yet.
    const before = { ...wallet, free_tier: { ...open, daily_credits: 0, credits_left: 0, turns_left: { [MODEL]: 0 }, consent_needed: true } };
    let reads = 0;
    (c as unknown as { wallet: () => Promise<WalletInfo> }).wallet = async () => {
      reads += 1;
      return { ...wallet, free_tier: open };
    };
    const { stdin } = mount(term, { client: c, wallet: before, preferences: prefs({ freeUse: RULE }) });
    await settle(200);
    // Nothing to pay a call with: no figure at all, rather than "free 0".
    expect(status(term)).not.toMatch(/free \d/);
    stdin.send("1");
    await settle(250);
    expect(reads).toBeGreaterThan(0);
    expect(status(term)).toContain("free 60,000");
  });

  it("are not offered where the line is off: no turn count beside the notice that says free use is off here", async () => {
    process.env.CLIXAD_SPONSOR = "0";
    try {
      const term = fakeTerminal(40, 120);
      const { c } = client({ start: { adContext: true, freeUse: { required: true, allowed: true, transitionUntil: null, ask: true } } });
      mount(term, {
        client: c,
        wallet: { ...wallet, free_tier: open },
        preferences: prefs({ adContext: true, freeUse: { required: true, allowed: true, transitionUntil: null, ask: true } }),
      });
      await settle(250);
      const out = screen(term);
      expect(out).toContain(AD_CONSENT_WORDS.noSurface);
      expect(out).not.toContain("is free today");
      expect(status(term)).not.toMatch(/free \d/);
    } finally {
      delete process.env.CLIXAD_SPONSOR;
    }
  });

  it("leave out a figure too small to pay for the next call, and show one that pays", async () => {
    const yes = { required: true, allowed: true, transitionUntil: null, ask: true };
    const rated = {
      id: MODEL,
      tier: "cheap",
      est_ads_per_task: 1.2,
      free: true,
      credits_per_mtoken_input: 22_500,
      credits_per_mtoken_output: 90_000,
    };
    for (const [left, shown] of [
      [180, false],
      [5_000, true],
    ] as const) {
      const term = fakeTerminal(40, 120);
      const { c } = client({ start: { adContext: true, freeUse: yes } });
      (c as unknown as { models: () => Promise<unknown[]> }).models = async () => [rated];
      const app = mount(term, {
        client: c,
        wallet: { ...wallet, balance: 0, free_tier: { ...open, credits_left: left, call_output_tokens: 1_500 } },
        preferences: prefs({ adContext: true, freeUse: yes }),
      });
      await settle(250);
      // A key, so the frame is drawn again with the catalog in hand.
      app.stdin.send("x");
      await settle(120);
      if (shown) expect(status(term), String(left)).toContain(`free ${left.toLocaleString("en-US")}`);
      else expect(status(term), String(left)).not.toMatch(/free \d/);
      for (const m of mounted.splice(0)) m.unmount();
    }
  });

  it("are shown where the line is on, with the turn count", async () => {
    const term = fakeTerminal(40, 120);
    const { c } = client({ start: { adContext: true, freeUse: { required: true, allowed: true, transitionUntil: null, ask: true } } });
    mount(term, {
      client: c,
      wallet: { ...wallet, free_tier: open },
      preferences: prefs({ adContext: true, freeUse: { required: true, allowed: true, transitionUntil: null, ask: true } }),
    });
    await settle(250);
    const out = screen(term);
    // In the banner since 2026-12-11.
    expect(out).toContain("~102 free turns today");
    expect(out).not.toContain(AD_CONSENT_WORDS.noSurface);
    expect(status(term)).toContain("free 60,000");
  });
});

describe("the first steps (2026-12-25)", () => {
  const flat = (t: string) => t.replace(/\s+/g, " ").trim();

  it("says what to type after a yes, and the empty box shows an example until the first message", async () => {
    const term = fakeTerminal(40, 120);
    const { c } = client();
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: RULE }) });
    await settle(200);
    stdin.send("1");
    await settle(250);
    expect(screen(term)).toContain(flat(AD_CONSENT_WORDS.next));
    expect(screenOf(term).rows.join("\n")).toContain(FIRST_PROMPT_HINT.trim());
    await type(stdin, "explain this");
    await settle(150);
    expect(screen(term)).toContain("Done.");
    // Once the conversation has a message, the box is empty and says nothing.
    expect(screenOf(term).rows.join("\n")).not.toContain(FIRST_PROMPT_HINT.trim());
  });

  it("says the window's size and the size the ad needs instead of out of credits, and sends again once it fits", async () => {
    const small = BOX_MIN_ROWS - 4;
    const term = fakeTerminal(small, 100);
    const { c, turns } = client({ start: { adContext: true }, refusals: 1, refusal: "surface" });
    const agreed = { required: true, allowed: true, transitionUntil: null, ask: true };
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: agreed, adContext: true }) });
    await settle(200);
    // As the REPL opens: the same in numbers, before anything is typed.
    for (const line of tooSmallForAd(100, small, false).split("\n")) expect(screen(term)).toContain(flat(line));
    await type(stdin, "fix the test");
    const out = screen(term);
    for (const line of tooSmallForAd(100, small, true).split("\n")) expect(out).toContain(flat(line));
    // A refused first message is not in the conversation, and the example does not come back.
    expect(screenOf(term).rows.join("\n")).not.toContain(FIRST_PROMPT_HINT.trim());
    expect(out).toContain(`the ad needs at least ${BOX_MIN_COLS} × ${BOX_MIN_ROWS}`);
    expect(out).not.toContain("Out of credits");
    expect(turns()).toBe(1);
    // Larger: said once, and enter sends the kept request again.
    term.resize(BOX_MIN_ROWS + 2, 100);
    await settle(400);
    expect(screen(term)).toContain(ROOM_FOR_AD_NOW);
    stdin.send("\r");
    await settle(400);
    expect(turns()).toBe(2);
    expect(screen(term)).toContain("Done.");
  });

  it("says the window is too small right after a yes in it", async () => {
    const small = BOX_MIN_ROWS - 4;
    const term = fakeTerminal(small, 100);
    const { c } = client();
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: RULE }) });
    await settle(200);
    stdin.send("1");
    await settle(250);
    expect(screen(term)).toContain(flat(AD_CONSENT_WORDS.next));
    for (const line of tooSmallForAd(100, small, false).split("\n")) expect(screen(term)).toContain(flat(line));
  });

  it("says it again on enter while the window is still too small, and offers the other ways", async () => {
    const small = BOX_MIN_ROWS - 4;
    const term = fakeTerminal(small, 100);
    const { c, turns } = client({ start: { adContext: true }, refusals: 1, refusal: "surface" });
    const agreed = { required: true, allowed: true, transitionUntil: null, ask: true };
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: agreed, adContext: true }), localProbe: async () => [] });
    await settle(200);
    await type(stdin, "fix the test");
    stdin.send("\r");
    await settle(300);
    expect(turns()).toBe(1);
    expect(screen(term)).toContain("earn credits instead");
    expect(screen(term)).toContain("Too small for the ad");
    expect(screen(term)).not.toContain("Out of credits");
  });
});

describe("a no that does not end free use says so (2026-12-25)", () => {
  const flat = (t: string) => t.replace(/\s+/g, " ").trim();

  it("tells an older account in its 30 days until when it stays free, without the list of ways", async () => {
    const term = fakeTerminal(40, 120);
    const until = Date.now() + 20 * DAY;
    const transition = { required: true, allowed: true, transitionUntil: until, ask: true };
    const { c } = client({ start: { freeUse: transition } });
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: transition }) });
    await settle(200);
    stdin.send("2");
    await settle(250);
    const out = screen(term);
    expect(out).toContain(flat(AD_CONSENT_WORDS.transition(until)));
    expect(out).not.toContain("turns are not free");
    expect(out).not.toContain("/local use a model running on your own machine");
  });

  it("does not claim turns are not free where the rule does not apply yet", async () => {
    const term = fakeTerminal(40, 120);
    const open = { required: false, allowed: true, transitionUntil: null, ask: true };
    const { c } = client({ start: { freeUse: open } });
    const { stdin } = mount(term, { client: c, preferences: prefs({ freeUse: open }) });
    await settle(200);
    await type(stdin, "/ads off");
    const out = screen(term);
    expect(out).toContain(flat(AD_CONSENT_WORDS.declinedOpen));
    expect(out).not.toContain("turns are not free");
  });

  it("never says a turn costs credits without the allowance to an account in its 30 days", async () => {
    const term = fakeTerminal(40, 120);
    const transition = { required: true, allowed: true, transitionUntil: Date.now() + 20 * DAY, ask: true };
    const { c } = client({ start: { adContext: false, freeUse: transition }, refusals: 1 });
    const { stdin } = mount(term, {
      client: c,
      preferences: prefs({ freeUse: transition, adContext: false, adAskedAt: Date.now() - DAY }),
    });
    await settle(150);
    await type(stdin, "build the thing");
    const out = screen(term);
    expect(out).not.toContain("Without the free allowance");
    expect(out).toContain("This turn would be free with your OK to the ad matched to what you type.");
  });
});
