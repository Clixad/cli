/**
 * What the CLI says about the free models, and where.
 *
 * The free tier existed and almost nobody found it. Most accounts the paywall
 * stopped on a paid model, with their free allowance for the day untouched,
 * never ran a free model afterwards. `/model` marked the free rows, but only for
 * somebody who opened it. So the REPL now says it when it opens, when the balance runs out, and in
 * `/help`, and the one-shot commands say it when they are refused.
 *
 * Every figure here comes from the gateway: `turns_left` and `credits_left` off
 * `/v1/wallet`, or a 402's `free_models`. The wording lives in one place for
 * `streakLabel`'s reason, shared by the TUI and the shell commands, and what
 * crosses into either is a string rather than a figure somebody formats twice.
 */
import { usd, type FreeAlternative, type WalletInfo } from "./client.ts";

export type FreeTier = NonNullable<WalletInfo["free_tier"]>;

const turns = (n: number) => `about ${n.toLocaleString("en-US")} turn${n === 1 ? "" : "s"}`;

/**
 * How the free limit and credits fit together (2026-11-16), in the sentences
 * the earn page, the account page and clixad.io use. A copy, since this
 * program imports nothing from the gateway, and a test in `test/monorepo`
 * holds it to the gateway's. One limit that can be raised, and credits: no
 * amount anywhere carries an expiry, and the one rule about time is `raise`,
 * said of the limit as a whole.
 */
export const HOW_IT_WORKS = {
  freeLimit: "The models marked free are free every day up to a daily limit, which resets at 00:00 UTC.",
  raise: "Our own surveys and the daily login streak raise the limit, each for that day and the next.",
  credits: "You earn credits on the offer walls or buy them. They work on every model and do not expire.",
  order: "Free models use the free limit first, then credits.",
  oldBonus: "Bonus credits from before 14 November stay in your balance and work on budget models.",
} as const;

/**
 * The free figures as they stand where this process is (2026-12-07): under
 * the rule free use comes with the ad above the input box, so figures read
 * while it could be drawn are nothing once it cannot (the line switched off,
 * the terminal made too narrow). Nothing is raised here: a gateway that said
 * `ad_needed` already sent zeros, and a reading taken where the ad is shown
 * is what a new read asks for again.
 */
export function freeOnSurface(free: FreeTier | undefined, adShown: boolean): FreeTier | undefined {
  if (!free || !free.with_ad || adShown || free.ad_needed) return free;
  return {
    ...free,
    daily_credits: 0,
    credits_left: 0,
    turns_left: Object.fromEntries(free.models.map((id) => [id, 0])),
    ad_needed: true,
  };
}

/**
 * What is left of the free limit on one model. The account's own figure
 * (`credits_left`) is not it: a model's free use can have ended while the
 * account still has plenty for the others, and a status line that read "free
 * 299,000" over a model that costs credits was wrong for the rest of the day. A gateway that sends no figure per model still
 * sends the turns, and none left means none.
 */
export type FreeFigures = Pick<FreeTier, "models" | "credits_left"> & Partial<Pick<FreeTier, "turns_left" | "model_credits_left">>;

export function freeLeftOn(free: FreeFigures | undefined, model: string): number {
  if (!free || !free.models.includes(model)) return 0;
  const own = free.model_credits_left?.[model];
  if (own !== undefined) return Math.max(0, Math.min(own, free.credits_left));
  return free.turns_left && !((free.turns_left[model] ?? 0) > 0) ? 0 : free.credits_left;
}

/** The free figures after a free call on `model`: what is left there, and what the account has left over all of them. */
export function afterFreeCall(free: FreeTier, model: string, call: { left?: number; waived: number }): FreeTier {
  if (!free.model_credits_left) return { ...free, credits_left: call.left ?? free.credits_left };
  return {
    ...free,
    credits_left: Math.max(0, free.credits_left - call.waived),
    model_credits_left: { ...free.model_credits_left, ...(call.left === undefined ? {} : { [model]: call.left }) },
  };
}

/** The free figures once a call on `model` was charged, or was refused because its free use has ended: nothing left on it. */
export function freeEndedOn(free: FreeTier, model: string): FreeTier {
  if (!free.models.includes(model)) return free;
  return {
    ...free,
    turns_left: { ...free.turns_left, [model]: 0 },
    ...(free.model_credits_left ? { model_credits_left: { ...free.model_credits_left, [model]: 0 } } : {}),
  };
}

/** What every surface says about the free limit where no ad is shown. */
export const FREE_NEEDS_AD = "comes with the ad above the input box, and none is shown here";

/** The explanation as `/help` prints it: the four rules, not the one about old bonus credits. */
export function howItWorksLines(): string[] {
  return [HOW_IT_WORKS.freeLimit, HOW_IT_WORKS.raise, HOW_IT_WORKS.credits, HOW_IT_WORKS.order];
}

/**
 * What `/wallet` says about the free limit and the credits, before anything
 * about offers or the streak. The free limit's figure is what is left today,
 * with no expiry beside it; the credits' bonus part, the bonus credits from
 * before 14 November, is named only where an account still holds some.
 */
export function walletSummaryLines(o: {
  balance: number;
  free: FreeTier | undefined;
  /** What a premium call may spend: the credits from offers and purchases, unless every credit opens premium. */
  premium?: { unlocked: boolean; credits: number } | undefined;
}): string[] {
  const n = (v: number) => Math.max(0, v).toLocaleString("en-US");
  const lines: string[] = [];
  // Free use comes with the ad (2026-12-07), and from here none is shown.
  if (o.free?.ad_needed) {
    lines.push(`free limit: ${FREE_NEEDS_AD}`);
  } else if (o.free?.consent_needed) {
    // The free daily allowance waits for the account's yes to the ad (2026-12-06).
    lines.push(
      o.free.credits_left > 0
        ? `free limit: ${n(o.free.credits_left)} left from surveys and the streak; the daily allowance needs your OK (/ads)`
        : "free limit: the daily allowance needs your OK to the ad matched to what you type (/ads)",
    );
  } else if (o.free && o.free.daily_credits > 0) {
    lines.push(
      o.free.credits_left > 0
        ? `free limit: ${n(o.free.credits_left)} left today on the free models`
        : "free limit: used up today, back at 00:00 UTC",
    );
  }
  lines.push(`credits: ${n(o.balance)} · they work on every model and do not expire`);
  const bonus = o.premium && !o.premium.unlocked ? o.balance - Math.min(o.balance, Math.max(0, o.premium.credits)) : 0;
  if (bonus > 0) lines.push(`  ${n(bonus)} of them are bonus credits from before 14 November, for budget models only`);
  return lines;
}

/**
 * Which free model to name, with the turns it has left, or undefined.
 *
 * The one in use when it is free and has turns left, since that is the model
 * the next turn runs on. Otherwise the gateway's recommendation, the model new
 * accounts start on. Otherwise the first in the list with anything left. A
 * model with no turns left is never named: pointing at it would send somebody
 * to a model the next request refuses.
 */
export function freeModelToName(free: FreeTier, current?: string): { id: string; turns: number } | undefined {
  const left = (id: string) => free.turns_left[id] ?? 0;
  const usable = (id: string | undefined): id is string =>
    id !== undefined && free.models.includes(id) && left(id) > 0;
  const id = usable(current) ? current : usable(free.recommended) ? free.recommended : free.models.find(usable);
  return id === undefined ? undefined : { id, turns: left(id) };
}

/**
 * The line the REPL prints when it opens, and again once the balance runs out,
 * or undefined when there is nothing to say.
 *
 * Silent on a gateway with no free tier and on a paused one (both arrive as a
 * zero daily allowance), and silent too when the allowance is spent while the
 * wallet still holds credits: that account's next turn runs, and a notice about
 * something it cannot use today is a notice that teaches people to skip them.
 */
export function freeTierNotice(o: {
  model: string;
  balance: number;
  free: FreeTier | undefined;
  /** The cheapest pack (the gateway's figure), named where nothing free is left; null or absent says nothing. */
  cheapestPackUsd?: number | null;
}): string | undefined {
  const free = o.free;
  // Where no ad is shown the REPL's own notice says why nothing is free.
  if (!free || free.ad_needed || !(free.daily_credits > 0)) return undefined;
  const pick = free.credits_left > 0 ? freeModelToName(free, o.model) : undefined;

  if (!pick) {
    if (o.balance > 0) return undefined;
    const pack = o.cheapestPackUsd;
    return (
      "Your balance is empty and today's free turns are used up. They come back at midnight UTC, and /earn tops up before then" +
      (typeof pack === "number" && pack > 0 ? `, or a pack from ${usd(pack)} with /buy.` : ".")
    );
  }
  if (pick.id === o.model) {
    return `${pick.id} is free today, ${turns(pick.turns)} left. /model shows the other free models.`;
  }
  if (o.balance <= 0) {
    return `Your balance is empty, but ${pick.id} is still free today (${turns(pick.turns)}). /model switches to it, /earn tops up.`;
  }
  return `${free.models.length} models are free today. /model switches, and ${pick.id} has ${turns(pick.turns)} left.`;
}

/**
 * What the REPL says about the free models as it opens (2026-12-11): good news
 * as a short fact in the banner, and only what somebody needs to act on as a
 * line under it. The banner says "~124 free turns today" for the model in use,
 * or how many models are free; an empty balance keeps its sentence.
 */
export function freeTierStart(o: Parameters<typeof freeTierNotice>[0]): { fact?: string; notice?: string } {
  const notice = freeTierNotice(o);
  if (!notice) return {};
  const free = o.free!;
  const pick = free.credits_left > 0 ? freeModelToName(free, o.model) : undefined;
  if (pick && pick.id === o.model) {
    return { fact: `~${pick.turns.toLocaleString("en-US")} free turn${pick.turns === 1 ? "" : "s"} today` };
  }
  if (pick && o.balance > 0) return { fact: `${free.models.length} free models · /model` };
  return { notice };
}

/**
 * The sentence that says a web search is paid from the balance, or undefined
 * when the gateway quoted no price.
 *
 * Said because the free models made it easy to miss: a free turn charges
 * nothing for its model calls and still charges for every search in it. The
 * figure is the gateway's flat price per search; the few tokens a search rides
 * on come on top, which "about" covers and the tool row then shows exactly.
 */
export function webSearchCostLine(credits: number | undefined, onFreeModel: boolean): string | undefined {
  if (credits === undefined || !(credits > 0)) return undefined;
  const each = `about ${credits.toLocaleString("en-US")} credits each`;
  return onFreeModel
    ? `Web searches are not free: ${each}, from your balance, also on a free model.`
    : `Web searches cost ${each} from your balance, on top of the model's tokens.`;
}

/**
 * The `/help` line about the free models, or undefined when there are none.
 *
 * Quotes `credits_left` rather than a turn count: the REPL keeps that figure
 * current from every free call's usage event, while `turns_left` is only as
 * fresh as the last wallet read, and `/help` is typed at any point in a session.
 */
export function freeHelpLine(
  free: FreeTier | undefined,
  /** What one web search is charged, when search is on; the line then says it is not free. */
  searchCredits?: number,
): { label: string; desc: string } | undefined {
  if (free?.ad_needed) return { label: "free limit", desc: FREE_NEEDS_AD };
  if (!free || !(free.daily_credits > 0)) return undefined;
  const search =
    searchCredits !== undefined && searchCredits > 0
      ? ` · web searches are not free, ~${searchCredits.toLocaleString("en-US")} credits each`
      : "";
  if (free.credits_left <= 0) return { label: "free limit", desc: `used up today, back at 00:00 UTC${search}` };
  return {
    label: "free limit",
    desc: `${free.credits_left.toLocaleString("en-US")} left today on ${free.models.length} free models · /model switches${search}`,
  };
}

/**
 * The line a one-shot command prints under "Out of credits" when something is
 * still free, or undefined.
 *
 * Runnable from a shell, since that is where it is read: `clixad model <id>`,
 * never `/model`, which is `NOT_SIGNED_IN`'s lesson about naming a command the
 * reader cannot type where they are.
 */
export function freeAlternativeLine(
  freeModels: readonly FreeAlternative[],
  { rerun = true }: { rerun?: boolean } = {},
): string | undefined {
  const first = freeModels.find((m) => m.turnsLeft > 0);
  if (!first) return undefined;
  return (
    `${first.id} is still free today (${turns(first.turnsLeft)}). ` +
    `Switch with \`clixad model ${first.id}\`${rerun ? " and run it again" : ""}.`
  );
}
