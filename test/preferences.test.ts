/**
 * The account's preferences in the CLI (`preferences.ts`): what the account
 * holds wins when the REPL opens, what only this machine knows goes up once,
 * the sponsored line's "off" holds for the session without being saved, the
 * name and instructions reach the model, and the question about the ad that
 * free use needs a yes to is put when it is due and not otherwise.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAccountSettings } from "../src/client.ts";

// CONFIG_PATH is homedir() joined at module load, config.test.ts's reason.
const hoisted = vi.hoisted(() => ({ home: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => hoisted.home };
});

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "adg-prefs-"));
  hoisted.home = home;
  vi.resetModules();
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const file = () => join(home, ".clixad", "config.json");
function write(stored: Record<string, unknown>) {
  mkdirSync(join(home, ".clixad"), { recursive: true });
  writeFileSync(file(), JSON.stringify({ gatewayUrl: "https://gw.test", token: "adg_x", ...stored }), "utf8");
}
const stored = () => JSON.parse(readFileSync(file(), "utf8")) as Record<string, unknown>;

async function load() {
  const config = await import("../src/config.ts");
  const prefs = await import("../src/preferences.ts");
  return { config, prefs };
}

const settings = (over: Partial<ReturnType<typeof parseAccountSettings> & object> = {}) => ({
  model: null,
  efforts: {},
  name: null,
  instructions: null,
  sponsorLine: null,
  adContext: null,
  adNetwork: false,
  services: false,
  adAskedAt: null,
  adAskAgain: true,
  freeUse: null,
  ...over,
});

describe("syncing preferences when the REPL opens", () => {
  it("starts where an account made in the browser started, unless a model was picked here", async () => {
    write({});
    const { config, prefs } = await load();
    const c = config.loadConfig();
    await prefs.syncPreferences({ saveSettings: async () => null }, c, settings({ startModel: "claude-haiku-5.5" }));
    expect(c.model).toBe("claude-haiku-5.5");
    write({ model: "gpt-6-luna" });
    const picked = config.loadConfig();
    await prefs.syncPreferences({ saveSettings: async () => null }, picked, settings({ startModel: "claude-haiku-5.5" }));
    expect(picked.model).toBe("gpt-6-luna");
  });

  it("takes the account's model and efforts over the local ones", async () => {
    write({ model: "gpt-5-nano", effort: { "kimi-k3": "low" } });
    const { config, prefs } = await load();
    const c = config.loadConfig();
    const sent: unknown[] = [];
    await prefs.syncPreferences({ saveSettings: async (x) => (sent.push(x), null) }, c, settings({ model: "kimi-k3", efforts: { "kimi-k3": "high" } }));
    expect(c.model).toBe("kimi-k3");
    expect(stored()).toMatchObject({ model: "kimi-k3", effort: { "kimi-k3": "high" } });
    expect(sent).toEqual([]);
  });

  it("sends what only this machine knows, once", async () => {
    write({ model: "claude-haiku-4.5", effort: { "gpt-6-sol": "high" } });
    const { config, prefs } = await load();
    const sent: unknown[] = [];
    await prefs.syncPreferences({ saveSettings: async (x) => (sent.push(x), null) }, config.loadConfig(), settings());
    expect(sent).toEqual([{ model: "claude-haiku-4.5", efforts: { "gpt-6-sol": "high" } }]);
  });

  it("does not send the fallback model nobody chose", async () => {
    write({});
    const { config, prefs } = await load();
    const sent: unknown[] = [];
    await prefs.syncPreferences({ saveSettings: async (x) => (sent.push(x), null) }, config.loadConfig(), settings());
    expect(sent).toEqual([]);
  });

  it("leaves everything as it was when the account cannot be read", async () => {
    write({ model: "gpt-5-nano" });
    const { config, prefs } = await load();
    const c = config.loadConfig();
    const out = await prefs.syncPreferences({ saveSettings: async () => { throw new Error("down"); } }, c, null);
    expect(out).toEqual({
      name: null, instructions: null, sponsorLine: null, adContext: null, adNetwork: false, services: false,
      adAskedAt: null, adAskAgain: true, freeUse: null,
    });
    expect(c.model).toBe("gpt-5-nano");
  });

  it("never fails because the upload did", async () => {
    write({ model: "claude-haiku-4.5" });
    const { config, prefs } = await load();
    await expect(
      prefs.syncPreferences({ saveSettings: async () => { throw new Error("down"); } }, config.loadConfig(), settings()),
    ).resolves.toMatchObject({ name: null });
  });
});

describe("what a turn is told, and the sponsored line", () => {
  it("says the name and the instructions, or nothing", async () => {
    const { prefs } = await load();
    expect(prefs.preferencesInstruction(undefined)).toBe("");
    expect(prefs.preferencesInstruction(prefs.NO_PREFERENCES)).toBe("");
    expect(prefs.preferencesInstruction({ ...prefs.NO_PREFERENCES, name: "Flo", instructions: "Answer in German." })).toBe(
      "The person's name is Flo.\n\nWhat the person wants you to keep in mind in every answer:\nAnswer in German.",
    );
  });

  it("turns the sponsored line off for the session without saving it", async () => {
    write({});
    const { config, prefs } = await load();
    const c = config.loadConfig();
    expect(prefs.sponsorPreference(c, { ...prefs.NO_PREFERENCES, sponsorLine: false })).toBe(false);
    expect(prefs.sponsorPreference(c, prefs.NO_PREFERENCES)).toBe(c.sponsor);
    expect(stored().sponsor).toBeUndefined();
  });
});

describe("whether a turn's typed message goes with the ad request (/ads)", () => {
  const net = (over: Record<string, unknown> = {}) => ({
    name: null, instructions: null, sponsorLine: null, adContext: null, adNetwork: true, services: false,
    adAskedAt: null, adAskAgain: true, freeUse: null, ...over,
  });

  it("shares nothing without the network, after a no on this machine, or after a no on the account", async () => {
    const { prefs } = await load();
    expect(prefs.shareAdContext({}, net({ adContext: true, adNetwork: false }))).toBe(false);
    expect(prefs.shareAdContext({ adContext: false }, net({ adContext: true }))).toBe(false);
    expect(prefs.shareAdContext({}, net({ adContext: false }))).toBe(false);
    expect(prefs.shareAdContext({}, undefined)).toBe(false);
    expect(prefs.shareAdContext({}, net({ adContext: true }))).toBe(true);
  });

  it("shares nothing unanswered", async () => {
    const { prefs } = await load();
    expect(prefs.shareAdContext({}, net())).toBe(false);
  });

  it("sends a no given on this machine that the account has not got, and forgets it once told", async () => {
    write({ adContext: false });
    const { config, prefs } = await load();
    const sent: unknown[] = [];
    const told = settings({ adContext: false, adNetwork: true });
    const out = await prefs.syncPreferences(
      { saveSettings: async (x) => (sent.push(x), told) },
      config.loadConfig(),
      settings({ adContext: true, adNetwork: true }),
    );
    expect(sent).toEqual([{ ad_context: false }]);
    expect(out.adContext).toBe(false);
    expect(stored().adContext).toBeUndefined();
  });

  it("retries the original version and don't-ask-again choice even if the account already says no", async () => {
    write({ adContext: false, pendingAdDecline: { version: "2026-12-14", askAgain: false } });
    const { config, prefs } = await load();
    const previous = settings({ adContext: false });
    const sent: unknown[] = [];
    const saveSettings = async (x: unknown) => {
      sent.push(x);
      return sent.length === 1 ? null : settings({ adContext: false, adAskAgain: false });
    };
    await prefs.syncPreferences({ saveSettings }, config.loadConfig(), previous);
    expect(stored().pendingAdDecline).toBeDefined();
    await prefs.syncPreferences({ saveSettings }, config.loadConfig(), previous);
    const expected = { ad_context: false, ad_context_version: "2026-12-14", ad_context_ask_again: false };
    expect(sent).toEqual([expected, expected]);
    expect(stored().adContext).toBeUndefined();
    expect(stored().pendingAdDecline).toBeUndefined();
  });

  it("keeps a no the account could not be told, and holds it over the account's yes", async () => {
    write({ adContext: false });
    const { config, prefs } = await load();
    const out = await prefs.syncPreferences({ saveSettings: async () => null }, config.loadConfig(), settings({ adContext: true, adNetwork: true }));
    expect(out.adContext).toBe(false);
    expect(stored().adContext).toBe(false);
  });
});

describe("when the question about the ad is put", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.UTC(2027, 0, 10);
  const rule = (over: Record<string, unknown> = {}) => ({
    ...settings(),
    adNetwork: true,
    freeUse: { required: true, allowed: false, transitionUntil: null, ask: true },
    ...over,
  });

  it("asks when the REPL opens only an account the rule applies to that never answered", async () => {
    const { prefs } = await load();
    expect(prefs.adConsentDue(rule(), "open", NOW)).toBe("start");
    expect(prefs.adConsentDue(rule({ freeUse: { required: true, allowed: true, transitionUntil: NOW + DAY, ask: true } }), "open", NOW)).toBe("start");
    // Answered either way: never again when the REPL opens.
    expect(prefs.adConsentDue(rule({ adContext: false }), "open", NOW)).toBeNull();
    expect(prefs.adConsentDue(rule({ adContext: true }), "open", NOW)).toBeNull();
    // Before the rule starts, and from a gateway that does not say: nothing.
    expect(prefs.adConsentDue(rule({ freeUse: { required: false, allowed: true, transitionUntil: null, ask: false } }), "open", NOW)).toBeNull();
    expect(prefs.adConsentDue(rule({ freeUse: null }), "open", NOW)).toBeNull();
    expect(prefs.adConsentDue(undefined, "open", NOW)).toBeNull();
  });

  it("asks from the day the rule's start is set, at most once a day while an answer changes nothing (2026-12-13)", async () => {
    const { prefs } = await load();
    const early = (adAskedAt: number | null, until = NOW + 20 * DAY) =>
      rule({ adAskedAt, freeUse: { required: false, allowed: true, transitionUntil: until, ask: true } });
    expect(prefs.adConsentDue(early(null), "open", NOW)).toBe("start");
    expect(prefs.adConsentDue(early(NOW - 2 * 60 * 60 * 1000), "open", NOW)).toBeNull();
    expect(prefs.adConsentDue(early(NOW - DAY - 1), "open", NOW)).toBe("start");
    // Answered early: not asked again when the rule starts.
    expect(prefs.adConsentDue(rule({ adContext: false, adAskedAt: NOW - 10 * DAY }), "open", NOW)).toBeNull();
    // Once the day has passed, the rule's own question, every time until answered.
    expect(prefs.adConsentDue(rule({ adAskedAt: NOW - 60_000 }), "open", NOW)).toBe("start");
    // A refused turn is the rule's alone.
    expect(prefs.adConsentDue({ ...early(null), adContext: false }, "refused", NOW)).toBeNull();
    expect(prefs.freeUseUntil(early(null), NOW)).toBe(NOW + 20 * DAY);
    expect(prefs.freeUseUntil(early(null, NOW - 1), NOW)).toBeNull();
  });

  it("after a no, asks again at a refused turn at most once every 30 days, and never after 'don't ask again'", async () => {
    const { prefs } = await load();
    const no = (askedAt: number | null, over: Record<string, unknown> = {}) => rule({ adContext: false, adAskedAt: askedAt, ...over });
    expect(prefs.adConsentDue(no(null), "refused", NOW)).toBe("again");
    expect(prefs.adConsentDue(no(NOW - 31 * DAY), "refused", NOW)).toBe("again");
    expect(prefs.adConsentDue(no(NOW - 29 * DAY), "refused", NOW)).toBeNull();
    expect(prefs.adConsentDue(no(NOW - 31 * DAY, { adAskAgain: false }), "refused", NOW)).toBeNull();
    expect(prefs.adConsentDue(rule({ adContext: true }), "refused", NOW)).toBeNull();
  });
});

describe("reading the settings body", () => {
  it("takes what is well formed and drops the rest", () => {
    expect(
      parseAccountSettings({
        model: "kimi-k3",
        efforts: { "kimi-k3": "high", bad: 3 },
        name: "  ",
        instructions: "Be brief.",
        sponsor_line: false,
        limits: {},
      }),
    ).toEqual({
      model: "kimi-k3",
      efforts: { "kimi-k3": "high" },
      name: null,
      instructions: "Be brief.",
      sponsorLine: false,
      adContext: null,
      adNetwork: false,
      services: false,
      adAskedAt: null,
      adAskAgain: true,
      freeUse: null,
    });
    expect(parseAccountSettings(null)).toBeNull();
    // The sponsored suggestions, in the terminal only where the gateway says so.
    expect(parseAccountSettings({ sponsored_services: { terminal: true, web: false } })?.services).toBe(true);
    expect(parseAccountSettings({ sponsored_services: { terminal: "yes" } })?.services).toBe(false);
    expect(parseAccountSettings({ sponsor_line: "no" })?.sponsorLine).toBeNull();
    expect(
      parseAccountSettings({
        ad_context: false,
        ad_network: true,
        ad_context_asked_at: "2027-01-01T00:00:00.000Z",
        ad_context_ask_again: false,
        free_use: { required: true, allowed: true, transition_until: "2027-01-31T00:00:00.000Z" },
      }),
    ).toMatchObject({
      adContext: false,
      adNetwork: true,
      adAskedAt: Date.UTC(2027, 0, 1),
      adAskAgain: false,
      freeUse: { required: true, allowed: true, transitionUntil: Date.UTC(2027, 0, 31), ask: true },
    });
    // `ask` as sent, and from a gateway that does not send it, the rule's start.
    expect(parseAccountSettings({ free_use: { required: false, allowed: true, transition_until: null, ask: true } })?.freeUse).toEqual({
      required: false,
      allowed: true,
      transitionUntil: null,
      ask: true,
    });
    expect(parseAccountSettings({ free_use: { required: false, allowed: true } })?.freeUse?.ask).toBe(false);
    expect(parseAccountSettings({ ad_context: "yes", ad_network: 1, ad_context_asked_at: 5, free_use: { required: "x" } })).toMatchObject({
      adContext: null,
      adNetwork: false,
      adAskedAt: null,
      freeUse: null,
    });
  });
});

describe("whether the agent may offer a sponsored suggestion (2026-12-11)", () => {
  it("only where the gateway allows it and the account said yes, and never after a no on this machine", async () => {
    const { prefs } = await load();
    const allowed = settings({ adNetwork: true, adContext: true, services: true });
    expect(prefs.turnPreferences(allowed, {}).services).toBe(true);
    expect(prefs.turnPreferences(allowed, { adContext: false }).services).toBe(false);
    expect(prefs.turnPreferences(settings({ adNetwork: true, adContext: null, services: true }), {}).services).toBe(false);
    expect(prefs.turnPreferences(settings({ adNetwork: true, adContext: true, services: false }), {}).services).toBe(false);
  });
});
