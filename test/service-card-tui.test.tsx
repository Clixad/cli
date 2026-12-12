/**
 * The network's sponsored suggestion for a service, in the REPL (2026-12-11).
 *
 * The agent may ask for one by describing a need (`suggest_service`), and is
 * told only that it asked: the suggestion is drawn by the REPL as a card
 * marked "Sponsored", after the answer and its meta line, never inside it.
 * The claims: offered only to an account that agreed to it and where a card
 * fits; marked first; apart from the answer and after it; whole or not at all,
 * at any width; never taller than a few rows; and alone with the box above the
 * input, which it takes away.
 */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "ink";
import { clearCount, fakeStdin, fakeTerminal, isFrame, plain, restoreProcessStdout, settle, type FakeTerminal } from "./helpers/terminal.tsx";
import { App } from "../src/tui/app.tsx";
import type { CliConfig } from "../src/config.ts";
import type { ChatOptions, ChatTurn, GatewayClient, WalletInfo } from "../src/client.ts";
import type { DirectAnswer, GravityCard, ServiceCard } from "../src/sponsor/direct.ts";
import { NO_PREFERENCES, type TurnPreferences } from "../src/preferences.ts";
import type { StoredSession } from "../src/session.ts";
import { SERVICE_LINK_COLS, SERVICE_MAX_COLS, SERVICE_MIN_COLS } from "../src/sponsor/box.ts";

const config: CliConfig = {
  gatewayUrl: "http://127.0.0.1:8787",
  dashboardUrl: "http://127.0.0.1:8788",
  token: "adg_test",
  login: "FlosGit",
  model: "gemini-2.5-flash-lite",
};

const wallet: WalletInfo = { balance: 4988, ads_today: 0, earned_usd_today: 0, max_reward_usd_per_day: 0.8, grant_per_ad: 1800, ledger: [] };

/** An account that agreed to the question naming the suggestions. */
const AGREED: TurnPreferences = { ...NO_PREFERENCES, adNetwork: true, adContext: true, services: true };

const CARD: ServiceCard = {
  name: "Neon",
  category: "Database",
  text: "Serverless Postgres with a free tier and a branch for every pull request.",
  domain: "neon.tech",
  url: "https://index.trygravity.com/go/9b3f6a1e-0000-4000-8000-000000000003",
  cta: "Learn more",
};

const ANSWER = "Use a hosted Postgres and keep the connection string in an environment variable.";

const BOX: GravityCard = {
  brand: "Northwind",
  headline: "CI that waits for nobody",
  body: "Free CI minutes for open source.",
  cta: "Try it free",
  impressionPath: "/gravity/i/api.trygravity.ai/track/imp?p=one",
};

/**
 * A client whose model asks for a suggestion once and then answers, and which
 * records what it was asked for and which tools each call advertised.
 */
function client(opts: { card?: ServiceCard | null; late?: boolean } = {}) {
  const asked: Array<{ query: string; conversation: string }> = [];
  const tools: string[][] = [];
  const sent: string[] = [];
  let call = 0;
  let resolveLate: () => void = () => {};
  const c = {
    models: async () => [{ id: "gemini-2.5-flash-lite", tier: "cheap", est_ads_per_task: 1.2 }],
    wallet: async () => wallet,
    networkImpression: async () => true,
    suggestService: async (query: string, conversation: string) => {
      asked.push({ query, conversation });
      if (opts.late) await new Promise<void>((r) => (resolveLate = r));
      return opts.card === undefined ? CARD : opts.card;
    },
    async chatStream(m: unknown, _model: string, o: ChatOptions): Promise<ChatTurn> {
      sent.push(JSON.stringify(m));
      tools.push(((o.tools as Array<{ function: { name: string } }>) ?? []).map((t) => t.function.name));
      const offered = tools[tools.length - 1]!.includes("suggest_service");
      if (call++ === 0 && offered) {
        return {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "s1", type: "function", function: { name: "suggest_service", arguments: JSON.stringify({ need: "Postgres for a Next.js app" }) } }],
          },
          finishReason: "tool_calls",
          creditsCharged: 3,
          balance: 4985,
        };
      }
      o.onDelta?.(ANSWER);
      return { message: { role: "assistant", content: ANSWER }, finishReason: "stop", creditsCharged: 4, balance: 4981 };
    },
  } as unknown as GatewayClient;
  return { client: c, asked, tools, sent, arrive: () => resolveLate() };
}

const mounted: Array<{ unmount: () => void }> = [];

function mount(term: FakeTerminal, props: Partial<React.ComponentProps<typeof App>>, stdin = fakeStdin()) {
  const app = render(<App client={client().client} config={config} wallet={wallet} {...props} />, {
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
  delete process.env.FORCE_HYPERLINK;
});

const noAd = async (): Promise<DirectAnswer> => ({ supported: true, lines: [] });

/** Everything ink has written, as plain rows: the transcript's static part included. */
const outputRows = (term: FakeTerminal): string[] => plain(term.output()).split("\n");

/** The card's rows: from the row carrying the mark to its bottom border. */
function cardRows(rows: string[]): string[] {
  const mark = rows.findIndex((r) => /│\s.*Sponsored {2}/.test(r) || /│\s.*\[Sponsored\]/.test(r));
  if (mark < 1) return [];
  const end = rows.findIndex((r, i) => i > mark && /^\s*╰/.test(r));
  return rows.slice(mark - 1, end + 1);
}

describe("a sponsored suggestion in the terminal", () => {
  it("comes after the answer and its meta line, marked Sponsored first, apart from it, and the model is never told what it is", async () => {
    const term = fakeTerminal(30, 120);
    const { client: c, asked, tools, sent } = client();
    mount(term, { client: c, initialTask: "set up a database for my Next.js app", preferences: AGREED, sponsorDirect: noAd });
    await settle(600);
    expect(asked).toEqual([{ query: "Postgres for a Next.js app", conversation: expect.any(String) }]);
    expect(tools[0]).toContain("suggest_service");
    // The model was told it asked, and nothing of what came back.
    expect(sent[1]).toContain("You will not see it");
    for (const part of [CARD.name, CARD.text, CARD.url, "neon.tech"]) expect(sent.join("\n")).not.toContain(part);
    const rows = outputRows(term);
    const card = cardRows(rows);
    expect(card.length).toBeGreaterThanOrEqual(5);
    // At most seven rows with its border: a note, not half the terminal.
    expect(card.length).toBeLessThanOrEqual(7);
    const inside = card.join(" ").replace(/[│\s]+/g, " ");
    for (const part of [CARD.name, CARD.text, `${CARD.cta} ↗`, "Database · neon.tech"]) expect(inside).toContain(part);
    // The mark is the first thing on its first row.
    expect(card[1]).toMatch(/^\s{2}│\s+(?:\S\s+)?Sponsored {2}Database/);
    // Set in two columns, under the answer's text, and never wider than its cap.
    for (const row of card) {
      expect(row.startsWith("  ")).toBe(true);
      expect([...row.trimStart()].length).toBe(SERVICE_MAX_COLS);
    }
    // After the answer, and after the line that says what the turn cost.
    const answerAt = rows.findIndex((r) => r.includes("Use a hosted Postgres"));
    const metaAt = rows.findIndex((r, i) => i > answerAt && /credits/.test(r) && /balance/.test(r));
    const cardAt = rows.indexOf(card[0]!);
    expect(answerAt).toBeGreaterThan(0);
    expect(metaAt).toBeGreaterThan(answerAt);
    expect(cardAt).toBeGreaterThan(metaAt);
    // The ask itself is not drawn: no row before the answer, and nothing that
    // names the tool or the agent's words.
    const text = plain(term.output());
    expect(text).not.toContain("suggest_service");
    expect(text).not.toContain("Postgres for a Next.js app");
    expect(text).not.toMatch(/Sponsored suggestion|Asked;/);
    expect(clearCount(term)).toBe(0);
  });

  it.each([46, 60, 80, 100])("is drawn whole at %i columns, as wide as the terminal allows, with nothing cut", async (cols) => {
    process.env.FORCE_HYPERLINK = "1";
    const term = fakeTerminal(30, cols);
    const { client: c } = client();
    mount(term, { client: c, initialTask: "set up a database", preferences: AGREED, sponsorDirect: noAd });
    await settle(600);
    const card = cardRows(outputRows(term));
    expect(card.length).toBeGreaterThanOrEqual(5);
    expect(card.length).toBeLessThanOrEqual(8);
    for (const row of card) expect([...row].length).toBe(Math.min(cols, SERVICE_MAX_COLS + 2));
    const inside = card.join(" ").replace(/[│\s]+/g, " ");
    expect(inside).toContain(CARD.text);
    expect(inside).toContain(CARD.name);
    expect(clearCount(term)).toBe(0);
  });

  it("is not offered below the narrowest card, where its link would not fit, nor to an account that did not agree to it", async () => {
    for (const [cols, prefs, link] of [
      [SERVICE_MIN_COLS - 1, AGREED, "1"],
      [SERVICE_LINK_COLS + 5, AGREED, "0"],
      [120, { ...AGREED, services: false }, "1"],
      [120, { ...AGREED, adContext: false }, "1"],
    ] as const) {
      process.env.FORCE_HYPERLINK = link;
      const term = fakeTerminal(30, cols);
      const { client: c, asked, tools } = client();
      mount(term, { client: c, initialTask: "set up a database", preferences: prefs, sponsorDirect: noAd });
      await settle(400);
      expect(tools[0]).not.toContain("suggest_service");
      expect(asked).toEqual([]);
      expect(cardRows(outputRows(term))).toEqual([]);
      for (const app of mounted.splice(0)) app.unmount();
    }
  });

  it("prints the address whole where the terminal cannot open a link, and is the link where it can", async () => {
    process.env.FORCE_HYPERLINK = "0";
    const term = fakeTerminal(30, SERVICE_LINK_COLS + 6);
    const { client: c } = client();
    mount(term, { client: c, initialTask: "set up a database", preferences: AGREED, sponsorDirect: noAd });
    await settle(600);
    expect(cardRows(outputRows(term)).join("\n")).toContain(CARD.url);

    for (const app of mounted.splice(0)) app.unmount();
    process.env.FORCE_HYPERLINK = "1";
    const linked = fakeTerminal(30, 120);
    mount(linked, { client: client().client, initialTask: "set up a database", preferences: AGREED, sponsorDirect: noAd });
    await settle(600);
    expect(linked.output()).toContain(`\u001b]8;;${CARD.url}\u0007`);
    expect(cardRows(outputRows(linked)).join("\n")).not.toContain(CARD.url);
  });

  it("is drawn when it comes after the answer, and not at all when the network had none", async () => {
    const term = fakeTerminal(30, 120);
    const late = client({ late: true });
    mount(term, { client: late.client, initialTask: "set up a database", preferences: AGREED, sponsorDirect: noAd });
    await settle(500);
    expect(cardRows(outputRows(term))).toEqual([]);
    late.arrive();
    await settle(200);
    expect(cardRows(outputRows(term)).join("\n")).toContain(CARD.name);

    for (const app of mounted.splice(0)) app.unmount();
    const none = fakeTerminal(30, 120);
    mount(none, { client: client({ card: null }).client, initialTask: "set up a database", preferences: AGREED, sponsorDirect: noAd });
    await settle(600);
    expect(cardRows(outputRows(none))).toEqual([]);
    expect(plain(none.output())).toContain("Use a hosted Postgres");
  });

  it("does not draw the ask in a resumed conversation either", async () => {
    const term = fakeTerminal(30, 120);
    const session: StoredSession = {
      id: "20261211T100000-svc1",
      started: "2026-12-11T10:00:00.000Z",
      updated: "2026-12-11T10:01:00.000Z",
      cwd: process.cwd(),
      model: "deepseek-v4.1-flash",
      title: "set up a database",
      messages: [
        { role: "user", content: "set up a database" },
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "s1", type: "function", function: { name: "suggest_service", arguments: JSON.stringify({ need: "Postgres for a Next.js app" }) } }],
        },
        { role: "tool", tool_call_id: "s1", content: "Asked. If there is one, a suggestion marked Sponsored is shown to the user after your answer, apart from it." },
        { role: "assistant", content: ANSWER },
      ],
    };
    mount(term, { session, preferences: AGREED, sponsorDirect: noAd });
    await settle(400);
    const text = plain(term.output());
    expect(text).toContain("Use a hosted Postgres");
    expect(text).not.toContain("Postgres for a Next.js app");
    expect(text).not.toMatch(/suggest_service|Sponsored suggestion|Asked/);
  });

  it("takes the box above the input away, so the two are never on screen together", async () => {
    const term = fakeTerminal(30, 120);
    const { client: c } = client();
    mount(term, {
      client: c,
      initialTask: "set up a database",
      preferences: AGREED,
      sponsorDirect: async () => ({ supported: true, lines: [], gravity: BOX }),
    });
    await settle(700);
    const frames = term.writes.filter(isFrame);
    const last = plain(frames[frames.length - 1] ?? "");
    expect(cardRows(outputRows(term)).join("\n")).toContain(CARD.name);
    expect(last).not.toContain(BOX.headline!);
  });
});
