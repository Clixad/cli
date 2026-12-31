/**
 * Going on free with another model when one stops being free (2026-12-31).
 * The gateway decides and words it; what is pinned here is that the REPL shows
 * it once, uses the other model from then on, keeps the saved default unless
 * the end is for good, and lets somebody stay by picking the model again.
 */
import React from "react"; // classic JSX transform needs React in scope
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "ink-testing-library";

const saved: { model?: string }[] = [];
vi.mock("../src/browser.ts", () => ({ openBrowser: () => undefined }));
vi.mock("../src/config.ts", async (original) => ({
  ...(await original<typeof import("../src/config.ts")>()),
  saveConfig: (c: { model?: string }) => void saved.push({ ...c }),
}));
import { GatewayClient, parseFreeSwitch } from "../src/client.ts";
import type { CliConfig } from "../src/config.ts";
import { App } from "../src/tui/app.tsx";
import { frameIn } from "./helpers/wait.ts";

const HAIKU = "claude-haiku-5.5";
const DEEPSEEK = "deepseek-v4.1-flash";
const MESSAGE = "Claude Haiku 5.5 is not free at the moment.\nYou go on free with DeepSeek V4.1 Flash.\nTo stay on Claude Haiku 5.5 and pay with your credits, pick it again with /model.";
const SWITCH = { from: HAIKU, to: DEEPSEEK, message: MESSAGE };
const config = (): CliConfig => ({ gatewayUrl: "http://127.0.0.1:8787", dashboardUrl: "http://127.0.0.1:8788", token: "adg_test", login: "x", model: HAIKU });

/** A gateway that moves requests for Haiku unless they say to stay; records every request. */
function gateway(o: { forGood?: boolean; walletSays?: boolean } = {}) {
  const chats: { model: string; free_switch?: boolean }[] = [];
  const s = { ...SWITCH, ...(o.forGood ? { for_good: true } : {}) };
  vi.stubGlobal("fetch", async (input: string | URL, init?: { body?: string }) => {
    const url = String(input);
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("/v1/chat/completions")) {
      const body = JSON.parse(init?.body ?? "{}") as { model: string; free_switch?: boolean };
      chats.push({ model: body.model, free_switch: body.free_switch });
      const move = body.model === HAIKU && body.free_switch !== false;
      const free = body.model !== HAIKU || move;
      const frames = [
        ...(move ? [{ choices: [{ delta: {} }], clixad: { free_switch: s } }] : []),
        { choices: [{ delta: { content: "the answer" } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], clixad: free ? { credits_charged: 0, balance: 9_000, free: true, credits_waived: 50, free_credits_left: 200_000 } : { credits_charged: 40, balance: 8_960 } },
      ];
      return new Response(`${frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join("")}data: [DONE]\n\n`, { status: 200 });
    }
    if (url.includes("/v1/models"))
      return json({
        data: [HAIKU, DEEPSEEK].map((id) => ({ id, access: "budget", free: id === DEEPSEEK, credits_per_mtoken_input: 15_000, credits_per_mtoken_output: 75_000, est_ads_per_task: 0.1 })),
        free_models: [DEEPSEEK],
      });
    if (url.includes("/v1/wallet"))
      return json({
        balance: 9_000, ads_today: 0, earned_usd_today: 0, grant_per_ad: 41_000, ledger: [],
        free_tier: { models: [HAIKU, DEEPSEEK], daily_credits: 300_000, credits_left: 250_000, turns_left: { [DEEPSEEK]: 300 }, ...(o.walletSays ? { free_switches: { [HAIKU]: s } } : {}) },
      });
    return json({});
  });
  return chats;
}
afterEach(() => {
  vi.unstubAllGlobals();
  saved.length = 0;
});

const type = async (r: ReturnType<typeof render>, text: string) => {
  for (const c of text) r.stdin.write(c);
  await new Promise((d) => setTimeout(d, 60));
  r.stdin.write("\r");
};
const start = () => {
  const cfg = config();
  const client = new GatewayClient(cfg);
  return { cfg, client, r: render(<App client={client} config={cfg} />) };
};

describe("a model that is not free any more", () => {
  it("is said once in the answer, and the next request asks for the other model itself", async () => {
    const chats = gateway();
    const { cfg, r } = start();
    await type(r, "hello");
    await frameIn(r.lastFrame, { has: ["You go on free with DeepSeek V4.1 Flash.", "the answer"] });
    await frameIn(r.lastFrame, { has: [DEEPSEEK] });
    await type(r, "again");
    await vi.waitFor(() => expect(chats).toHaveLength(2));
    expect(chats).toEqual([{ model: HAIKU, free_switch: true }, { model: DEEPSEEK, free_switch: true }]);
    expect(r.frames.at(-1)!.split("You go on free with").length).toBe(2);
    // Free again tomorrow, so the default stays the person's own choice.
    expect(cfg.model).toBe(HAIKU);
    expect(saved.some((c) => c.model === DEEPSEEK)).toBe(false);
    r.unmount();
  });

  it("is replaced as the default when its free use does not come back", async () => {
    gateway({ forGood: true });
    const { cfg, r } = start();
    await type(r, "hello");
    await frameIn(r.lastFrame, { has: ["You go on free with"] });
    await vi.waitFor(() => expect(cfg.model).toBe(DEEPSEEK));
    expect(saved.at(-1)!.model).toBe(DEEPSEEK);
    r.unmount();
  });

  it("is moved off before anything is sent when the wallet already says so, and stays where it is picked again", async () => {
    const chats = gateway({ walletSays: true });
    const { client, r } = start();
    await frameIn(r.lastFrame, { has: ["You go on free with DeepSeek V4.1 Flash."] });
    await type(r, "/model");
    await frameIn(r.lastFrame, { has: ["Select model"] });
    // One row up from DeepSeek is Haiku, now a choice made by hand.
    r.stdin.write("\u001b[A");
    await new Promise((d) => setTimeout(d, 60));
    r.stdin.write("\r");
    await frameIn(r.lastFrame, { has: [`model → ${HAIKU}`] });
    expect(client.staysOn(HAIKU)).toBe(true);
    await type(r, "hello");
    await vi.waitFor(() => expect(chats).toHaveLength(1));
    expect(chats[0]).toEqual({ model: HAIKU, free_switch: false });
    r.unmount();
  });
});

describe("the client", () => {
  it("says nothing about a switch it cannot show", async () => {
    const chats = gateway();
    await new GatewayClient(config()).chatStream([{ role: "user", content: "hi" }], HAIKU);
    expect(chats[0]).toEqual({ model: HAIKU, free_switch: undefined });
  });

  it("uses only a complete switch", () => {
    expect(parseFreeSwitch({ ...SWITCH, for_good: true })).toEqual({ ...SWITCH, forGood: true });
    for (const bad of [null, {}, { ...SWITCH, to: HAIKU }, { ...SWITCH, message: "" }, { ...SWITCH, to: 5 }]) expect(parseFreeSwitch(bad)).toBeUndefined();
  });
});
