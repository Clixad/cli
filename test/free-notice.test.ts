/**
 * What the CLI says about the free models (`src/free-tier.ts`).
 *
 * Every figure is the gateway's, so the tests hand in a wallet and check the
 * sentence, never a number derived here.
 */
import { describe, expect, it } from "vitest";
import {
  FREE_NEEDS_AD,
  freeAlternativeLine,
  freeHelpLine,
  freeModelToName,
  freeOnSurface,
  freeTierNotice,
  webSearchCostLine,
  type FreeTier,
  walletSummaryLines,
} from "../src/free-tier.ts";
import { helpText } from "../src/tui/commands.ts";

const FREE: FreeTier = {
  models: ["gpt-5-nano", "gemini-2.5-flash-lite", "deepseek-v4-flash", "gemini-3.5-flash-lite", "kimi-k2.5"],
  daily_credits: 12_000,
  credits_left: 12_000,
  turns_left: {
    "gpt-5-nano": 50,
    "gemini-2.5-flash-lite": 30,
    "deepseek-v4-flash": 24,
    "gemini-3.5-flash-lite": 11,
    "kimi-k2.5": 5,
  },
  recommended: "deepseek-v4-flash",
};

/** A paused tier, as the gateway sends it: an empty allowance, not a flag. */
const PAUSED: FreeTier = {
  ...FREE,
  daily_credits: 0,
  credits_left: 0,
  turns_left: Object.fromEntries(FREE.models.map((id) => [id, 0])),
};

const SPENT: FreeTier = { ...PAUSED, daily_credits: 12_000 };

describe("which model to name", () => {
  it("names the model in use when it is free and has turns", () => {
    expect(freeModelToName(FREE, "gpt-5-nano")).toEqual({ id: "gpt-5-nano", turns: 50 });
  });

  it("names the recommendation for somebody on a paid model", () => {
    expect(freeModelToName(FREE, "claude-opus-5.5")).toEqual({ id: "deepseek-v4-flash", turns: 24 });
  });

  it("never names a model with nothing left", () => {
    const drained = { ...FREE, turns_left: { ...FREE.turns_left, "deepseek-v4-flash": 0, "kimi-k2.5": 0 } };
    expect(freeModelToName(drained, "kimi-k2.5")).toEqual({ id: "gpt-5-nano", turns: 50 });
  });

  it("falls back to the first with turns on a gateway that recommends nothing", () => {
    const { recommended: _r, ...older } = FREE;
    expect(freeModelToName(older, "claude-opus-5.5")?.id).toBe("gpt-5-nano");
  });
});

describe("the notice when the REPL opens", () => {
  it("tells somebody on a free model that it is free, and that there are others", () => {
    const line = freeTierNotice({ model: "deepseek-v4-flash", balance: 25_000, free: FREE })!;
    expect(line).toContain("deepseek-v4-flash is free today");
    expect(line).toContain("about 24 turns left");
    expect(line).toContain("/model");
  });

  it("tells somebody on a paid model how to get to a free one", () => {
    const line = freeTierNotice({ model: "claude-opus-5.5", balance: 25_000, free: FREE })!;
    expect(line).toContain("5 models are free today");
    expect(line).toContain("/model");
    expect(line).toContain("deepseek-v4-flash");
  });

  it("leads with the empty balance when there is one", () => {
    const line = freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: FREE })!;
    expect(line).toMatch(/^Your balance is empty, but deepseek-v4-flash is still free today/);
    expect(line).toContain("/earn");
  });

  it("says when the free turns come back if both are gone", () => {
    const line = freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: SPENT })!;
    expect(line).toContain("midnight UTC");
    expect(line).toContain("/earn");
  });

  it("names the cheapest pack when nothing free is left, and only with the gateway's figure", () => {
    const line = freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: SPENT, cheapestPackUsd: 3 })!;
    expect(line).toBe(
      "Your balance is empty and today's free turns are used up. They come back at midnight UTC, " +
        "and /earn tops up before then, or a pack from $3 with /buy.",
    );
    // No figure from the gateway (an older one, or one that sells nothing): the line as it was.
    for (const cheapestPackUsd of [null, undefined, 0]) {
      expect(freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: SPENT, cheapestPackUsd })).toBe(
        "Your balance is empty and today's free turns are used up. They come back at midnight UTC, " +
          "and /earn tops up before then.",
      );
    }
    // While a free model still has turns, that is the way on, and no pack is named.
    expect(freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: FREE, cheapestPackUsd: 3 })).not.toContain(
      "/buy",
    );
  });

  it("says nothing on a paused tier, an older gateway, or a spent day with credits in hand", () => {
    expect(freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: PAUSED })).toBeUndefined();
    expect(freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: undefined })).toBeUndefined();
    expect(freeTierNotice({ model: "claude-opus-5.5", balance: 9_000, free: SPENT })).toBeUndefined();
  });

  it("puts no dash where a comma or a full stop will do", () => {
    // Public copy follows one house rule about dashes; these lines are public.
    for (const line of [
      freeTierNotice({ model: "deepseek-v4-flash", balance: 1, free: FREE }),
      freeTierNotice({ model: "claude-opus-5.5", balance: 1, free: FREE }),
      freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: FREE }),
      freeTierNotice({ model: "claude-opus-5.5", balance: 0, free: SPENT }),
    ]) {
      expect(line).not.toContain("—");
    }
  });
});

describe("/help", () => {
  it("leads with the free models while there are any", () => {
    const text = helpText(freeHelpLine({ ...FREE, credits_left: 8_400 }));
    expect(text.split("\n")[0]).toContain("free limit");
    expect(text.split("\n")[0]).toContain("8,400 left today on");
    expect(text.split("\n")[0]).toContain("/model");
  });

  it("says when they come back once they are gone", () => {
    expect(helpText(freeHelpLine(SPENT)).split("\n")[0]).toContain("used up today, back at 00:00 UTC");
  });

  it("is the old list on a gateway with no free tier", () => {
    expect(freeHelpLine(PAUSED)).toBeUndefined();
    expect(helpText(freeHelpLine(undefined))).toBe(helpText());
    // How the free limit and credits fit leads, then the commands.
    expect(helpText().split("\n")[0]).toContain("The models marked free are free every day up to a daily limit");
    expect(helpText()).toContain("/help");
  });

  it("says web searches are not free when search is on, and nothing about them when it is off", () => {
    expect(freeHelpLine(FREE, 1_050)!.desc).toContain("web searches are not free, ~1,050 credits each");
    expect(freeHelpLine(SPENT, 1_050)!.desc).toContain("web searches are not free");
    expect(freeHelpLine(FREE)!.desc).not.toContain("web search");
  });
});

describe("what a web search costs, said before one runs", () => {
  it("says on a free model that a search is paid from the balance anyway", () => {
    expect(webSearchCostLine(1_050, true)).toBe(
      "Web searches are not free: about 1,050 credits each, from your balance, also on a free model.",
    );
  });

  it("says it on a paid model as a cost on top of the tokens", () => {
    expect(webSearchCostLine(1_050, false)).toBe(
      "Web searches cost about 1,050 credits each from your balance, on top of the model's tokens.",
    );
  });

  it("says nothing without the gateway's figure", () => {
    expect(webSearchCostLine(undefined, true)).toBeUndefined();
    expect(webSearchCostLine(0, true)).toBeUndefined();
  });
});

describe("a one-shot command refused for credits", () => {
  it("names a free model with the shell command that switches to it", () => {
    const line = freeAlternativeLine([{ id: "deepseek-v4-flash", turnsLeft: 24 }])!;
    expect(line).toContain("clixad model deepseek-v4-flash");
    expect(line).not.toContain("/model");
    expect(line).toContain("run it again");
  });

  it("says nothing when nothing is free", () => {
    expect(freeAlternativeLine([])).toBeUndefined();
    expect(freeAlternativeLine([{ id: "kimi-k2.5", turnsLeft: 0 }])).toBeUndefined();
  });
});

describe("/wallet's first lines (2026-11-16)", () => {
  it("says the free limit and the credits apart, with no expiry beside either", () => {
    const lines = walletSummaryLines({ balance: 120_000, free: { ...FREE, credits_left: 45_000 }, premium: { unlocked: false, credits: 120_000 } });
    expect(lines).toEqual([
      "free limit: 45,000 left today on the free models",
      "credits: 120,000 · they work on every model and do not expire",
    ]);
    expect(lines.join(" ")).not.toMatch(/tomorrow|expires|free usage/);
  });

  it("names old bonus credits only where the account still holds some", () => {
    const lines = walletSummaryLines({ balance: 120_000, free: SPENT, premium: { unlocked: false, credits: 87_000 } });
    expect(lines).toEqual([
      "free limit: used up today, back at 00:00 UTC",
      "credits: 120,000 · they work on every model and do not expire",
      "  33,000 of them are bonus credits from before 14 November, for budget models only",
    ]);
    // Every credit opens premium for an account that bought before 19 October.
    expect(walletSummaryLines({ balance: 120_000, free: undefined, premium: { unlocked: true, credits: 120_000 } })).toHaveLength(1);
  });
});

describe("free figures that come with the ad (2026-12-07)", () => {
  const withAd: FreeTier = {
    models: ["gpt-5-nano", "deepseek-v4.1-flash"],
    daily_credits: 60_000,
    credits_left: 60_000,
    turns_left: { "gpt-5-nano": 250, "deepseek-v4.1-flash": 102 },
    with_ad: true,
  };

  it("are read as nothing where the ad cannot be drawn, and as they are where it can", () => {
    expect(freeOnSurface(withAd, true)).toBe(withAd);
    const none = freeOnSurface(withAd, false)!;
    expect(none).toMatchObject({ daily_credits: 0, credits_left: 0, ad_needed: true });
    expect(Object.values(none.turns_left)).toEqual([0, 0]);
    // Figures that do not depend on the ad are never touched.
    const before = { ...withAd, with_ad: undefined };
    expect(freeOnSurface(before, false)).toBe(before);
    expect(freeOnSurface(undefined, false)).toBeUndefined();
  });

  it("are never announced where nothing is free, and say why instead of 'used up'", () => {
    const none = freeOnSurface(withAd, false);
    expect(freeTierNotice({ model: "deepseek-v4.1-flash", balance: 0, free: none })).toBeUndefined();
    expect(freeHelpLine(none)).toEqual({ label: "free limit", desc: FREE_NEEDS_AD });
    const lines = walletSummaryLines({ balance: 0, free: none });
    expect(lines[0]).toBe(`free limit: ${FREE_NEEDS_AD}`);
    expect(lines.join("\n")).not.toMatch(/used up/);
  });
});

