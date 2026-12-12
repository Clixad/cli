/**
 * What a 401 from the gateway URL actually means.
 *
 * Every 401 used to become `AuthError` — "Not logged in. Run `clixad login`
 * first." That is right for a bad bearer token and actively misleading for
 * anything else answering on the gateway URL: a platform SSO page, an auth
 * proxy, an expired tunnel. Those all 401 too, and `clixad login` goes to the
 * same URL and fails the same way, so the advice is a loop with no exit. It
 * matters most exactly when the base URL has just moved.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AuthError,
  GatewayClient,
  LEDGER_REASONS,
  MaintenanceError,
  PromptTooLongError,
  PaywallError,
  PremiumLockedError,
  accessColumn,
  adsPerTaskLabel,
  budgetUntilLabel,
  grantLabel,
  ledgerReasonLabel,
  packsFromClause,
  rewardedAdLine,
  premiumHeadline,
  premiumLocked,
  premiumUnlockHint,
} from "../src/client.ts";
import type { CliConfig } from "../src/config.ts";

const config: CliConfig = {
  gatewayUrl: "http://127.0.0.1:8787",
  dashboardUrl: "http://127.0.0.1:8788",
  token: "adg_test",
  model: "gemini-2.5-flash-lite",
};

/** Stub global fetch with a single canned response. */
function respond(body: string, init: ResponseInit): void {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(body, init)));
}

const JSON_401 = { status: 401, headers: { "content-type": "application/json" } };
const HTML_401 = { status: 401, headers: { "content-type": "text/html" } };

/** Await a call that must reject, and hand back the error it rejected with. */
async function failure(call: Promise<unknown>): Promise<Error> {
  const err = await call.then(
    () => undefined,
    (e: unknown) => e as Error,
  );
  if (!err) throw new Error("expected the call to reject, but it resolved");
  return err;
}

afterEach(() => vi.unstubAllGlobals());

describe("401 handling", () => {
  it("treats the gateway's own JSON error as an auth failure", async () => {
    respond(JSON.stringify({ error: "invalid token" }), JSON_401);
    await expect(new GatewayClient(config).wallet()).rejects.toBeInstanceOf(AuthError);
  });

  // The case that used to send people round in circles.
  it("does not blame the token when 401 came from an SSO/proxy page", async () => {
    respond("<!doctype html><title>Authentication Required</title>", HTML_401);
    const err = await failure(new GatewayClient(config).wallet());
    expect(err).not.toBeInstanceOf(AuthError);
    expect(err.message).toContain("without a Clixad error body");
    expect(err.message).toContain("CLIXAD_GATEWAY_URL");
  });

  // A JSON content-type is not enough on its own — proxies emit JSON errors too,
  // just not in our shape.
  it("does not blame the token for a JSON 401 that isn't ours", async () => {
    respond(JSON.stringify({ message: "Unauthorized", requestId: "abc" }), JSON_401);
    const err = await failure(new GatewayClient(config).wallet());
    expect(err).not.toBeInstanceOf(AuthError);
  });

  it("does not choke on a JSON content-type with an unparseable body", async () => {
    respond("not json at all", JSON_401);
    const err = await failure(new GatewayClient(config).wallet());
    expect(err).not.toBeInstanceOf(AuthError);
    expect(err.message).toContain("without a Clixad error body");
  });

  it("applies to the metered paths too, naming the call that failed", async () => {
    respond("<html>login</html>", HTML_401);
    const streamErr = await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "gemini-2.5-flash-lite"),
    );
    expect(streamErr).not.toBeInstanceOf(AuthError);
    expect(streamErr.message).toMatch(/^chat:/);

    respond("<html>login</html>", HTML_401);
    const buyErr = await failure(
      new GatewayClient(config).checkout("starter", {
        requestImmediatePerformance: true,
        acknowledgeLossOfWithdrawal: true,
        at: "2026-09-08T00:00:00.000Z",
      }),
    );
    expect(buyErr.message).toMatch(/^checkout:/);
  });

  // Missing token is a client-side condition and never reaches the network, so it
  // stays an AuthError regardless of what the URL would have answered.
  it("still reports a missing token as an auth failure without calling out", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const anon = new GatewayClient({ ...config, token: undefined });
    await expect(anon.wallet()).rejects.toBeInstanceOf(AuthError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

/**
 * Every credit figure the CLI shows before an offer has been completed goes
 * through `grantLabel`. One number stands in for a wall whose payouts spread
 * widely, so it may only appear labelled as the median, with "on completion"
 * beside it; a bare figure next to a balance reads as what the next offer pays.
 */
describe("pre-completion earn figures", () => {
  it("labels the figure as the median, with the condition and no plus sign", () => {
    const label = grantLabel(51_000);
    expect(label).toBe("~51,000 credits on completion (median)");
    expect(label).not.toContain("+");
  });

  it("prints no figure at all when the gateway gives none it can use", () => {
    for (const missing of [undefined, 0, -1, Number.NaN]) {
      expect(grantLabel(missing), String(missing)).toBe("credits on completion");
      expect(grantLabel(missing), String(missing)).not.toMatch(/\d/);
    }
  });

  it("carries grant_per_ad from a 402 onto the paywall error", async () => {
    respond(
      JSON.stringify({ error: "insufficient_credits", balance: 12, estimated_cost: 1190, grant_per_ad: 51_000 }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "gemini-2.5-flash-lite"),
    )) as PaywallError;
    expect(err).toBeInstanceOf(PaywallError);
    expect(err.grantPerAd).toBe(51_000);
    expect(grantLabel(err.grantPerAd)).toBe("~51,000 credits on completion (median)");
  });

  it("carries the free models a 402 offers, as the way out that costs nothing", async () => {
    respond(
      JSON.stringify({
        error: "insufficient_credits",
        balance: 12,
        estimated_cost: 1190,
        grant_per_ad: 51_000,
        free_models: [
          { id: "gpt-5-nano", turns_left: 31 },
          { id: "kimi-k2.5", turns_left: 3 },
        ],
      }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-opus-5.5"),
    )) as PaywallError;
    // Order is the gateway's — cheapest first, so the first row is the one that
    // buys the most turns — and it is not re-sorted here.
    expect(err.freeModels).toEqual([
      { id: "gpt-5-nano", turnsLeft: 31 },
      { id: "kimi-k2.5", turnsLeft: 3 },
    ]);
  });

  it("carries the cheapest pack a 402 names, and nothing for a figure it cannot use", async () => {
    const cases: [Record<string, unknown>, number | null][] = [
      [{ cheapest_pack_usd: 3 }, 3],
      [{}, null], // an older gateway, or one that sells no packs
      [{ cheapest_pack_usd: "3" }, null],
      [{ cheapest_pack_usd: 0 }, null],
      [{ cheapest_pack_usd: null }, null],
    ];
    for (const [extra, expected] of cases) {
      respond(
        JSON.stringify({ error: "insufficient_credits", balance: 12, estimated_cost: 1190, grant_per_ad: 1, ...extra }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
      const err = (await failure(
        new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-haiku-4.5"),
      )) as PaywallError;
      expect(err.cheapestPackUsd, JSON.stringify(extra)).toBe(expected);
    }
    expect(packsFromClause(3)).toBe(", from $3");
    expect(packsFromClause(7.5)).toBe(", from $7.50");
    expect(packsFromClause(null)).toBe("");
  });

  it("carries the own survey a 402 offers, and nothing for a body it cannot use (2026-10-19)", async () => {
    const cases: [Record<string, unknown>, { credits: number; leftToday: number } | null][] = [
      [{ own_survey: { credits: 10_000, left_today: 4 } }, { credits: 10_000, leftToday: 4 }],
      [{}, null], // an older gateway, a premium model, or no survey open
      [{ own_survey: { credits: "10000", left_today: 4 } }, null],
      [{ own_survey: { credits: 10_000, left_today: 0 } }, null],
      [{ own_survey: null }, null],
    ];
    for (const [extra, expected] of cases) {
      respond(
        JSON.stringify({ error: "insufficient_credits", balance: 12, estimated_cost: 1190, grant_per_ad: 1, ...extra }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
      const err = (await failure(
        new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "kimi-k2.5"),
      )) as PaywallError;
      expect(err.ownSurvey, JSON.stringify(extra)).toEqual(expected);
    }
  });

  it("carries the short ad a 402 offers, read like the own survey (2026-11-02)", async () => {
    const cases: [Record<string, unknown>, { credits: number; leftToday: number } | null][] = [
      [{ rewarded_ad: { credits: 240, left_today: 10 } }, { credits: 240, leftToday: 10 }],
      [{}, null], // an older gateway, or nothing on offer
      [{ rewarded_ad: { credits: 240, left_today: 0 } }, null],
      [{ rewarded_ad: "yes" }, null],
    ];
    for (const [extra, expected] of cases) {
      respond(
        JSON.stringify({ error: "insufficient_credits", balance: 12, estimated_cost: 1190, grant_per_ad: 1, ...extra }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
      const err = (await failure(
        new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "kimi-k2.5"),
      )) as PaywallError;
      expect(err.rewardedAd, JSON.stringify(extra)).toEqual(expected);
    }
    expect(rewardedAdLine({ credits: 240, leftToday: 10 })).toBe(
      "  Or watch a short ad on the earn page (/earn): 240 credits for watching one to the end, 10 left today.\n",
    );
    expect(rewardedAdLine(null)).toBe("");
  });

  it("offers nothing when the gateway says nothing, and treats the three silences alike", async () => {
    // An older gateway sends no field; a paused tier sends an empty list; a 402
    // for something never free (a web search) sends no field either. A caller
    // has the same thing to do in all three cases, so they arrive the same way.
    for (const extra of [{}, { free_models: [] }, { free_models: null }]) {
      respond(
        JSON.stringify({ error: "insufficient_credits", balance: 0, estimated_cost: 9, grant_per_ad: 1, ...extra }),
        { status: 402, headers: { "content-type": "application/json" } },
      );
      const err = (await failure(
        new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-opus-5.5"),
      )) as PaywallError;
      expect(err.freeModels).toEqual([]);
    }
  });

  it("drops entries it cannot use rather than the whole refusal", async () => {
    // The body comes from a server this CLI does not ship with. A malformed row
    // costs that row; a 402 that failed to parse would cost somebody the notice
    // telling them why their turn stopped.
    respond(
      JSON.stringify({
        error: "insufficient_credits",
        balance: 0,
        estimated_cost: 9,
        grant_per_ad: 1,
        free_models: [
          { id: "gpt-5-nano", turns_left: 4 },
          { id: "", turns_left: 9 },
          { id: "spent", turns_left: 0 },
          { id: "broken", turns_left: "lots" },
          null,
        ],
      }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-opus-5.5"),
    )) as PaywallError;
    expect(err.freeModels).toEqual([{ id: "gpt-5-nano", turnsLeft: 4 }]);
  });

  // A gateway deployed before 2026-09-15 still sends the advertised range. It is
  // not carried anywhere: printed, it would be a spread with no wall, count or date.
  it("does not carry a grant_per_ad_range an older gateway still sends", async () => {
    respond(
      JSON.stringify({
        error: "insufficient_credits",
        balance: 12,
        estimated_cost: 1190,
        grant_per_ad: 51_000,
        grant_per_ad_range: [40_000, 300_000],
      }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "gemini-2.5-flash-lite"),
    )) as PaywallError;
    expect(err.grantPerAd).toBe(51_000);
    expect("grantRange" in err).toBe(false);
  });
});

describe("the effort estimate", () => {
  it("names the median and the condition, and never rounds down to zero", () => {
    expect(adsPerTaskLabel(2.8)).toBe("~2.8 ads/task on completion (median)");
    expect(adsPerTaskLabel(0.04)).toBe("<1 ad/task on completion (median)");
  });
});

/**
 * A reversal is the only ledger entry a user cannot account for on their own:
 * the ad network charges a conversion back long after the reward was granted,
 * credits they had already earned disappear, and nothing they did caused it.
 */
describe("ledger reason labels", () => {
  it("explains a reversal as the provider's action, not an unexplained loss", () => {
    const label = ledgerReasonLabel("ad_reversal");
    expect(label).toBe("offer reward reversed by the provider");
    expect(label).not.toContain("_");
  });

  it("names every reason the store can write", () => {
    // Every ledger reason the gateway's store can write. Asserted
    // against the map rather than the function, because the function's fallback
    // would happily paper over a missing entry — which is how `ad_reversal`
    // reached a user's screen as `ad_reversal` in the first place.
    for (const reason of ["signup_bonus", "ad_reward", "purchase", "usage", "refund", "ad_reversal"]) {
      expect(LEDGER_REASONS, reason).toHaveProperty(reason);
      expect(ledgerReasonLabel(reason), reason).not.toContain("_");
    }
  });

  it("degrades to readable text for a reason it does not know", () => {
    expect(ledgerReasonLabel("some_new_reason")).toBe("some new reason");
  });
});

/** An SSE stream from raw text. */
function sse(text: string): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

describe("chatStream survives a frame it cannot parse", () => {
  it("skips it and still reports the answer and the credits", async () => {
    globalThis.fetch = (async () =>
      sse(
        `: keep-alive\n\n` +
        `data: {"choices":[{"delta":{"content":"hel"}}]}\n\n` +
        `data: <html>something in the middle wrote this</html>\n\n` +
        `data: {"choices":[{"delta":{"content":"lo"}}]}\n\n` +
        `data: {"choices":[{"delta":{},"finish_reason":"stop"}],"clixad":{"credits_charged":7,"balance":93}}\n\n` +
        `data: [DONE]\n\n`,
      )) as typeof fetch;
    const turn = await new GatewayClient({ ...config }).chatStream([{ role: "user", content: "hi" }], "gpt-5-nano");
    expect(turn.message.content).toBe("hello");
    expect(turn.creditsCharged).toBe(7);
    expect(turn.balance).toBe(93);
    expect(turn.finishReason).toBe("stop");
  });
});

describe("the maintenance refusal", () => {
  const MESSAGE = "Clixad is currently down due to high demand. Please check again later.";
  const JSON_503 = { status: 503, headers: { "content-type": "application/json" } };

  it("is a MaintenanceError carrying the gateway's sentence, from a stream frame with no credits block", async () => {
    globalThis.fetch = (async () =>
      sse(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "error" }],
          error: { type: "maintenance", message: MESSAGE },
        })}\n\n` + `data: [DONE]\n\n`,
      )) as typeof fetch;
    const err = await failure(new GatewayClient({ ...config }).chatStream([{ role: "user", content: "hi" }], "kimi-k2.5"));
    expect(err).toBeInstanceOf(MaintenanceError);
    expect(err.message).toBe(MESSAGE);
  });

  it("is a MaintenanceError from a non-streamed 503 of the gateway's", async () => {
    respond(JSON.stringify({ error: "maintenance", message: MESSAGE }), JSON_503);
    const err = await failure(new GatewayClient({ ...config }).chat([{ role: "user", content: "hi" }], "kimi-k2.5"));
    expect(err).toBeInstanceOf(MaintenanceError);
    expect(err.message).toBe(MESSAGE);
  });

  it("leaves any other 503 of the gateway's as the failure it was", async () => {
    respond(JSON.stringify({ error: "database_stalled" }), JSON_503);
    const err = await failure(new GatewayClient({ ...config }).chatStream([{ role: "user", content: "hi" }], "kimi-k2.5"));
    expect(err).not.toBeInstanceOf(MaintenanceError);
    expect(err.message).toContain("chat failed: 503");
  });

  it("is a MaintenanceError from a web search too, and a plain 503 there still means no search key", async () => {
    respond(JSON.stringify({ error: "maintenance", message: MESSAGE }), JSON_503);
    const client = new GatewayClient({ ...config });
    const err = await failure(client.webSearch("vitest"));
    expect(err).toBeInstanceOf(MaintenanceError);
    respond(JSON.stringify({ error: "search_not_configured", message: "…" }), JSON_503);
    expect((await failure(client.webSearch("vitest"))).message).toContain("isn't enabled");
  });
});

describe("the refusal of a conversation too long for its model", () => {
  const MESSAGE =
    "This conversation is too long for Claude Haiku 5.5. From 100,000 tokens its providers charge more than Clixad sells it for, so the request was not sent.\n" +
    "Run /clear to start over, or /model to switch to a model that takes longer conversations.\n" +
    "Nothing was charged for this request.";

  it("is a PromptTooLongError carrying the gateway's sentence, from a stream frame", async () => {
    globalThis.fetch = (async () =>
      sse(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "error" }],
          error: { type: "prompt_too_long", message: MESSAGE },
        })}\n\n` + `data: [DONE]\n\n`,
      )) as typeof fetch;
    const err = await failure(new GatewayClient({ ...config }).chatStream([{ role: "user", content: "hi" }], "claude-haiku-5.5"));
    expect(err).toBeInstanceOf(PromptTooLongError);
    expect(err.message).toBe(MESSAGE);
  });

  it("is a PromptTooLongError from a non-streamed 400 of the gateway's", async () => {
    respond(JSON.stringify({ error: "prompt_too_long", message: MESSAGE }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
    const err = await failure(new GatewayClient({ ...config }).chat([{ role: "user", content: "hi" }], "claude-haiku-5.5"));
    expect(err).toBeInstanceOf(PromptTooLongError);
    expect(err.message).toBe(MESSAGE);
  });

  it("leaves a provider failure mid-stream as the plain error it was", async () => {
    globalThis.fetch = (async () =>
      sse(
        `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "error" }], error: { message: "provider down" } })}\n\n` +
          `data: [DONE]\n\n`,
      )) as typeof fetch;
    const err = await failure(new GatewayClient({ ...config }).chatStream([{ role: "user", content: "hi" }], "claude-haiku-5.5"));
    expect(err).not.toBeInstanceOf(PromptTooLongError);
    expect(err.message).toBe("provider down");
  });
});

describe("what a web search cost", () => {
  const ok = (body: unknown) => respond(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  it("carries the charge and the balance after it alongside the results", async () => {
    ok({ results: [{ title: "Vitest", url: "https://vitest.dev/", snippet: "docs" }], credits_charged: 1_069, balance: 8_931 });
    const out = await new GatewayClient({ ...config }).webSearch("vitest");
    expect(out).toEqual({
      results: [{ title: "Vitest", url: "https://vitest.dev/", snippet: "docs" }],
      creditsCharged: 1_069,
      balance: 8_931,
      cached: false,
    });
  });

  it("says a cached answer was cached, and invents no charge from a gateway that sends none", async () => {
    ok({ results: [], cached: true });
    expect(await new GatewayClient({ ...config }).webSearch("vitest")).toEqual({ results: [], cached: true });
    ok({ results: [] });
    expect(await new GatewayClient({ ...config }).webSearch("vitest")).toEqual({ results: [], cached: false });
  });

  it("is told to the model when the balance cannot pay for one, and is never the paywall", async () => {
    const message = "Web search needs 1,050 credits and the balance is 0.";
    for (const status of [429, 402]) {
      respond(JSON.stringify({ error: "insufficient_credits", message, balance: 0, estimated_cost: 1_050 }), {
        status,
        headers: { "content-type": "application/json" },
      });
      const err = await failure(new GatewayClient({ ...config }).webSearch("vitest"));
      expect(err).not.toBeInstanceOf(PaywallError);
      expect(err.message).toBe(message);
    }
  });

  it("reads the flat price off the catalog, and nothing from a gateway that sends none", async () => {
    const client = new GatewayClient({ ...config });
    ok({ data: [], web_search_credits: 1_050 });
    await client.models();
    expect(client.webSearchCredits).toBe(1_050);
    ok({ data: [], web_search_credits: "lots" });
    await client.models();
    expect(client.webSearchCredits).toBeUndefined();
  });
});

describe("the network's ad", () => {
  it("is asked for by naming the box, only where the box fits, and read off the answer (2026-12-10)", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            lines: [],
            gravity: { body: "Free CI minutes.", cta: "Try it", impression_path: "/gravity/i/api.trygravity.ai/track/imp?p=1" },
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const answer = await new GatewayClient(config).directSponsor(["top_bar"], 80, undefined, undefined, undefined, true);
    expect(answer.gravity).toEqual({ body: "Free CI minutes.", cta: "Try it", impressionPath: "/gravity/i/api.trygravity.ai/track/imp?p=1" });
    const [url] = fetchSpy.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${config.gatewayUrl}/v1/sponsor/direct?gravity=2`);
    // Where the box does not fit, the ad is not asked for at all.
    await new GatewayClient(config).directSponsor(["top_bar"], 40);
    expect((fetchSpy.mock.calls[1] as unknown as [string])[0]).toBe(`${config.gatewayUrl}/v1/sponsor/direct`);
  });

  it("asks for a sponsored suggestion with the agent's words and the conversation, and never throws (2026-12-11)", async () => {
    const service = {
      name: "Neon",
      text: "Serverless Postgres.",
      url: "https://index.trygravity.com/go/9b3f6a1e-0000-4000-8000-000000000003",
      cta: "Learn more",
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ service }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const client = new GatewayClient(config);
    expect(await client.suggestService("Postgres for Next.js", "20261211T101500-a1b2")).toEqual(service);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${config.gatewayUrl}/v1/sponsor/service`);
    expect(JSON.parse(String(init.body))).toEqual({ query: "Postgres for Next.js", conversation: "20261211T101500-a1b2", surface: "terminal" });
    respond("{}", { status: 200 });
    expect(await client.suggestService("db", "20261211T101500-a1b2")).toBeNull();
    respond("nope", { status: 404 });
    expect(await client.suggestService("db", "20261211T101500-a1b2")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await client.suggestService("db", "20261211T101500-a1b2")).toBeNull();
  });

  it("sends the conversation only beside a typed message", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ lines: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const client = new GatewayClient(config);
    await client.directSponsor(["top_bar"], 80, undefined, "which CI?", "20261209T101500-a1b2");
    await client.directSponsor(["top_bar"], 80, undefined, undefined, "20261209T101500-a1b2");
    const bodies = fetchSpy.mock.calls.map((c) => JSON.parse(String((c as unknown as [string, RequestInit])[1].body)));
    expect(bodies[0]).toEqual({ formats: ["top_bar"], cols: 80, context: "which CI?", conversation: "20261209T101500-a1b2" });
    expect(bodies[1]).toEqual({ formats: ["top_bar"], cols: 80 });
  });

  it("tells its impression to the gateway only, without the account's token, and never throws", async () => {
    const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchSpy);
    const client = new GatewayClient(config);
    expect(await client.networkImpression("/gravity/api.trygravity.ai/track/imp?p=1")).toBe(true);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${config.gatewayUrl}/gravity/api.trygravity.ai/track/imp?p=1`);
    expect(JSON.stringify(init.headers ?? {})).not.toContain("adg_");
    // Never followed: a redirect cannot take it off the gateway.
    expect(init.redirect).toBe("manual");
    // Anything that is not a path on the gateway is never fetched.
    expect(await client.networkImpression("https://api.trygravity.ai/track/imp")).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed");
    }));
    expect(await client.networkImpression("/gravity/x.trygravity.ai/track/imp")).toBe(false);
  });
});

// The device-flow poll is idempotent, so a failure that is not the gateway's own
// answer is something to poll through rather than the end of a login.
describe("devicePoll", () => {
  const signedOut: CliConfig = { ...config, token: undefined };

  it("reads an edge 5xx with no answer of ours in it as unavailable", async () => {
    respond("<html>502 Bad Gateway</html>", { status: 502, headers: { "content-type": "text/html" } });
    expect(await new GatewayClient(signedOut).devicePoll("s")).toEqual({ status: "unavailable", error: "http 502" });
    respond("", { status: 503 });
    expect(await new GatewayClient(signedOut).devicePoll("s")).toEqual({ status: "unavailable", error: "http 503" });
  });

  it("passes the gateway's own refusal through as it is", async () => {
    respond(JSON.stringify({ status: "error", error: "login_unavailable" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
    expect(await new GatewayClient(signedOut).devicePoll("s")).toEqual({ status: "error", error: "login_unavailable" });
    respond(JSON.stringify({ status: "error", error: "unknown_session" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
    expect(await new GatewayClient(signedOut).devicePoll("s")).toEqual({ status: "error", error: "unknown_session" });
  });

  it("keeps a 4xx with no answer of ours as an error", async () => {
    respond("nope", { status: 404 });
    expect(await new GatewayClient(signedOut).devicePoll("s")).toEqual({ status: "error", error: "http 404" });
  });
});

describe("asking for booked lines", () => {
  const ask = () => new GatewayClient(config).directSponsor(["top_bar"], 80);

  it("reads a 404 as a gateway that does not know the route", async () => {
    respond(JSON.stringify({ error: "not found" }), { status: 404 });
    expect(await ask()).toEqual({ supported: false, lines: [] });
  });

  it("reads every other failure as nothing known this time, never as a throw", async () => {
    // `failed`: the caller draws nothing but its own tip that turn.
    respond("upstream", { status: 503 });
    expect(await ask()).toEqual({ supported: true, lines: [], failed: true });
    respond("{not json", { status: 200 });
    expect(await ask()).toEqual({ supported: true, lines: [], failed: true });
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed");
    }));
    expect(await ask()).toEqual({ supported: true, lines: [], failed: true });
  });

  it("sends the slots and the width, and reads the lines", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ lines: [{ format: "top_bar", hold: true }] }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    expect(await ask()).toEqual({ supported: true, lines: [{ format: "top_bar", hold: true }] });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${config.gatewayUrl}/v1/sponsor/direct`);
    expect(JSON.parse(String(init.body))).toEqual({ formats: ["top_bar"], cols: 80 });
  });

  it("reports drawn booked lines to their own route, and never throws", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ credited: 5 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await new GatewayClient(config).reportDirectImpressions([{ format: "status_bar", serveToken: "tok" }])).toBe(5);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${config.gatewayUrl}/v1/sponsor/direct/impression`);
    expect(JSON.parse(String(init.body))).toEqual({ impressions: [{ format: "status_bar", serve_token: "tok" }] });
    expect(await new GatewayClient(config).reportDirectImpressions([])).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed");
    }));
    expect(await new GatewayClient(config).reportDirectImpressions([{ format: "top_bar", serveToken: "t" }])).toBe(0);
  });

  it("says how long a booked line was on screen and how it could be opened (2026-11-07)", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ credited: 5 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    await new GatewayClient(config).reportDirectImpressions([{ format: "top_bar", serveToken: "tok", visibleMs: 12_345.6, link: "address" }]);
    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      impressions: [{ format: "top_bar", serve_token: "tok", visible_ms: 12_346, link: "address" }],
    });
  });

  it("reads the turn's measure and the short address, and drops a short address it could not print as it opens", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              lines: [
                { format: "top_bar", text: "Acme: ship", serve_token: "t1", click_url: "https://app.clixad.io/go?c=x", short_url: "https://app.clixad.io/a/k3p9xq" },
                { format: "status_bar", text: "Acme: ship", serve_token: "t2", click_url: "https://app.clixad.io/go?c=y", short_url: "https://app.clixad.io/a?x=1" },
              ],
              measure: "m.1",
            }),
            { status: 200 },
          ),
      ),
    );
    const answer = await new GatewayClient(config).directSponsor(["top_bar", "status_bar"], 120);
    expect(answer.measure).toBe("m.1");
    expect(answer.lines[0]).toMatchObject({ format: "top_bar", shortUrl: "https://app.clixad.io/a/k3p9xq" });
    expect(answer.lines[1]).not.toHaveProperty("shortUrl");
  });

  it("reports the turn's places with their times on screen to their own route, and never throws", async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ counted: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    expect(await new GatewayClient(config).reportSponsorViews("m.1", [{ format: "top_bar", visibleMs: 12_000.4 }])).toBe(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${config.gatewayUrl}/v1/sponsor/direct/views`);
    expect(JSON.parse(String(init.body))).toEqual({ measure: "m.1", places: [{ format: "top_bar", visible_ms: 12_000 }] });
    expect(await new GatewayClient(config).reportSponsorViews("m.1", [])).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("fetch failed");
    }));
    expect(await new GatewayClient(config).reportSponsorViews("m.1", [{ format: "top_bar", visibleMs: 1 }])).toBe(0);
  });
});

/**
 * The premium gate (2026-10-04) on the wire. A streamed refusal is an error
 * frame, which every published CLI prints as it stands; this CLI reads the
 * frame's `clixad.premium` too and builds a chooser from it. Neither shape may
 * turn into a `PaywallError`, whose every sentence would be wrong next to a
 * balance of bonus credits.
 */
describe("a premium refusal", () => {
  const PREMIUM_BODY = {
    model: "claude-opus-5.5",
    needed_credits: 16_500,
    premium_credits: 3_200,
    unlock_usd: 5,
    grant_per_ad: 41_000,
    free_models: [{ id: "deepseek-v4-flash", turns_left: 82 }],
  };
  const SENTENCE = "Premium: complete a survey or unlock from $5. Claude Opus 5.5 is a premium model.";

  it("is read out of the stream's error frame, with the gateway's figures", async () => {
    globalThis.fetch = (async () =>
      sse(
        `data: ${JSON.stringify({
          choices: [{ delta: {}, finish_reason: "error" }],
          error: { type: "premium_locked", message: SENTENCE },
          clixad: { credits_charged: 0, balance: 25_000, premium: PREMIUM_BODY },
        })}\n\n` + "data: [DONE]\n\n",
      )) as typeof fetch;
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-opus-5.5"),
    )) as PremiumLockedError;
    expect(err).toBeInstanceOf(PremiumLockedError);
    expect(err).not.toBeInstanceOf(PaywallError);
    expect(err.message).toBe(SENTENCE);
    expect(err.neededCredits).toBe(16_500);
    expect(err.premiumCredits).toBe(3_200);
    expect(err.unlockUsd).toBe(5);
    expect(err.grantPerAd).toBe(41_000);
    expect(err.freeModels).toEqual([{ id: "deepseek-v4-flash", turnsLeft: 82 }]);
  });

  it("is read out of a 402 too, told apart from the wallet's by its error", async () => {
    respond(
      JSON.stringify({ error: "premium_locked", message: SENTENCE, balance: 25_000, premium: PREMIUM_BODY }),
      { status: 402, headers: { "content-type": "application/json" } },
    );
    const err = await failure(new GatewayClient(config).chat([{ role: "user", content: "hi" }], "claude-opus-5.5"));
    expect(err).toBeInstanceOf(PremiumLockedError);
  });

  it("costs a malformed field that field, never the refusal", async () => {
    globalThis.fetch = (async () =>
      sse(
        `data: ${JSON.stringify({
          error: { type: "premium_locked", message: SENTENCE },
          clixad: { credits_charged: 0, balance: 1, premium: { unlock_usd: "five", free_models: "none" } },
        })}\n\n` + "data: [DONE]\n\n",
      )) as typeof fetch;
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-opus-5.5"),
    )) as PremiumLockedError;
    expect(err).toBeInstanceOf(PremiumLockedError);
    expect(err.model).toBe("claude-opus-5.5");
    expect(err.unlockUsd).toBeNull();
    expect(err.freeModels).toEqual([]);
  });

  it("ignores a streak block an older gateway still sends", async () => {
    // The login streak allowance ended on 2026-10-19; a gateway from before
    // then may still put one on the refusal, and it costs nothing.
    globalThis.fetch = (async () =>
      sse(
        `data: ${JSON.stringify({
          error: { type: "premium_locked", message: SENTENCE },
          clixad: {
            credits_charged: 0,
            balance: 1,
            premium: { ...PREMIUM_BODY, streak: { day: 2, min_day: 3, daily_credits: 10_000, credits_left: 0 } },
          },
        })}\n\n` + "data: [DONE]\n\n",
      )) as typeof fetch;
    const err = (await failure(
      new GatewayClient(config).chatStream([{ role: "user", content: "hi" }], "claude-opus-5.5"),
    )) as PremiumLockedError;
    expect(err).toBeInstanceOf(PremiumLockedError);
    expect(err).not.toHaveProperty("streak");
  });

  it("asks the wallet for premium access only when told to", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response(JSON.stringify({ balance: 1, ledger: [] }), { status: 200 });
      }),
    );
    const client = new GatewayClient(config);
    await client.wallet();
    await client.wallet(undefined, { premium: true });
    expect(urls).toEqual(["http://127.0.0.1:8787/v1/wallet", "http://127.0.0.1:8787/v1/wallet?premium=1"]);
  });

  it("reads the unlock price off the catalog, and nothing where none is sent", async () => {
    respond(JSON.stringify({ data: [], premium_unlock_usd: 5 }), { status: 200 });
    const client = new GatewayClient(config);
    await client.models();
    expect(client.premiumUnlockUsd).toBe(5);
    respond(JSON.stringify({ data: [] }), { status: 200 });
    await client.models();
    expect(client.premiumUnlockUsd).toBeNull();
  });
});

describe("the access column", () => {
  const premiumModel = { tier: "premium", access: "premium" as const };

  it("is the class, and locked only when the gateway said there is nothing to pay with", () => {
    expect(accessColumn({ tier: "mid", access: "budget" }, undefined)).toBe("budget  ");
    expect(accessColumn(premiumModel, undefined)).toBe("premium ");
    expect(accessColumn(premiumModel, { unlocked: false, credits: 0 })).toBe("locked  ");
    expect(accessColumn(premiumModel, { unlocked: false, credits: 1 })).toBe("premium ");
    expect(accessColumn(premiumModel, { unlocked: true, credits: 0 })).toBe("premium ");
    expect(premiumLocked(undefined)).toBe(false);
  });

  it("says until when a premium model is a budget one, only with the gateway's date", () => {
    const lent = { access: "budget" as const, access_until: "2027-01-15T00:00:00Z" };
    expect(budgetUntilLabel(lent)).toBe("budget until January 15, 2027, 00:00 UTC");
    // Nothing to say without a date, with one that cannot be read, or once the
    // gateway calls the model premium again.
    expect(budgetUntilLabel({ access: "budget" })).toBe("");
    expect(budgetUntilLabel({ access: "budget", access_until: "soon" })).toBe("");
    expect(budgetUntilLabel({ access: "premium", access_until: "2027-01-15T00:00:00Z" })).toBe("");
  });

  it("falls back to the tier on a gateway that sends no access", () => {
    expect(accessColumn({ tier: "mid" }, { unlocked: false, credits: 0 })).toBe("mid     ");
  });

  it("names the pack price only where there is one", () => {
    // "Offer-wall": our own surveys pay bonus credits, which never reach premium.
    expect(premiumUnlockHint(5)).toBe("premium: an offer-wall survey or $5 unlocks it");
    expect(premiumUnlockHint(null)).toBe("premium: an offer-wall survey unlocks it");
    expect(premiumHeadline(5)).toBe("Premium: complete an offer-wall survey or buy credits from $5.");
    expect(premiumHeadline(null)).toBe("Premium: complete an offer-wall survey to unlock it.");
  });
});

describe("where the ad is shown (2026-12-06)", () => {
  /** The headers of the one request a client call makes. */
  async function headersOf(setup: (c: GatewayClient) => void): Promise<Headers> {
    const seen: Headers[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return new Response(JSON.stringify({ balance: 1 }), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    const client = new GatewayClient(config);
    setup(client);
    await client.wallet().catch(() => undefined);
    return seen[0]!;
  }

  it("says none by default, as clixad -p and the one-shot commands do", async () => {
    // Never absent (2026-12-07): a CLI from before the ad sends nothing, and
    // the gateway tells that one to update instead.
    expect((await headersOf(() => {})).get("x-clixad-ad-surface")).toBe("none");
  });

  it("says terminal while the REPL can show the ad, read afresh for every request", async () => {
    let on = true;
    expect((await headersOf((c) => c.setAdSurface(() => (on ? "terminal" : null)))).get("x-clixad-ad-surface")).toBe("terminal");
    on = false;
    expect((await headersOf((c) => c.setAdSurface(() => (on ? "terminal" : null)))).get("x-clixad-ad-surface")).toBe("none");
  });
});
