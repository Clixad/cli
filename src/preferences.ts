/**
 * The account's preferences in the CLI: kept with the account,
 * so a model, a reasoning setting, a name and instructions set in the
 * browser's chat or on its account page hold here too, and the other way round.
 *
 * Two rules decide every disagreement:
 *
 *  - **What the account holds wins.** When the REPL opens, a model or an effort
 *    the account names replaces the local one in `config.json`, because the
 *    most recent choice may have been made in the browser. From then on `/model`
 *    and `/effort` write to both, so the account stays the latest word.
 *  - **What only this machine knows goes up once.** An install from before this
 *    release has a model and efforts the account has never heard of; on the
 *    first sync they are sent, so the browser's chat starts where the CLI is.
 *
 * The sponsored line is the one preference applied without being written to
 * `config.json`: "off" on the account turns it off for the session, and
 * clearing it there turns it back on, which a copy saved locally would stop.
 * The name and the instructions are said to the model on every turn
 * (`preferencesInstruction`), like the permission mode.
 *
 * The question about the ad above the input box (`/ads`) is the account's
 * too: whether it may be matched to the message typed, which since 2026-12-06
 * is what the free daily allowance needs a yes to. It is put once, when the
 * REPL opens, to an account that never answered, and after a no at most once
 * every 30 days, only when the free allowance would have served a refused
 * turn (`adConsentDue`). A "no" given here that the account could not be told
 * is kept in `config.json` and sent with the next sync, so it holds.
 *
 * Everything here is best-effort: a gateway that cannot answer leaves the
 * REPL as it was, since a preference is never a reason for it not to open.
 */
import type { AccountSettings, FreeUse } from "./client.ts";
import { FALLBACK_MODEL, saveConfig, saveEffort, type CliConfig } from "./config.ts";

/** What a turn needs from the account's preferences. */
export interface TurnPreferences {
  name: string | null;
  instructions: string | null;
  /** False when the account turned the sponsored line off. */
  sponsorLine: boolean | null;
  /** The account's answer to `/ads`: true, false, or null for not answered. */
  adContext: boolean | null;
  /** Whether the network's ad can reach this account at all. */
  adNetwork: boolean;
  /** Whether the agent may offer the network's sponsored suggestions (`suggest_service`). */
  services: boolean;
  /** When the question was last shown, in ms, or null. */
  adAskedAt: number | null;
  /** False after "Decline, and don't ask again". */
  adAskAgain: boolean;
  /** Where the account stands on free use under the rule; null from an older gateway. */
  freeUse: FreeUse | null;
}

/** Preferences of an account that could not be read: nothing set, nothing shared, nothing asked. */
export const NO_PREFERENCES: TurnPreferences = {
  name: null,
  instructions: null,
  sponsorLine: null,
  adContext: null,
  adNetwork: false,
  services: false,
  adAskedAt: null,
  adAskAgain: true,
  freeUse: null,
};

/** The part of the client this needs, so a test can stand in for it. */
export interface SettingsWriter {
  /** The settings as the account holds them after the change, or null when it could not be told. */
  saveSettings(change: Record<string, unknown>): Promise<AccountSettings | null>;
}

/**
 * Bring `config` and the account's preferences into line, as the REPL opens.
 * Returns what a turn needs; never throws.
 */
export async function syncPreferences(
  client: SettingsWriter,
  config: CliConfig,
  settings: AccountSettings | null,
): Promise<TurnPreferences> {
  if (!settings) return { ...NO_PREFERENCES };
  const upload: Record<string, unknown> = {};

  if (settings.model && settings.model !== config.model) {
    config.model = settings.model;
    saveConfig(config);
  } else if (!settings.model && config.model && config.model !== FALLBACK_MODEL) {
    upload.model = config.model;
  }

  const local = config.effort ?? {};
  for (const [model, level] of Object.entries(settings.efforts)) {
    if (local[model] !== level) saveEffort(config, model, level);
  }
  const localOnly: Record<string, string> = {};
  for (const [model, level] of Object.entries(local)) {
    if (!(model in settings.efforts)) localOnly[model] = level;
  }
  if (Object.keys(localOnly).length) upload.efforts = localOnly;

  // A "no" to /ads given on this machine that never reached the account.
  const pending = config.pendingAdDecline;
  const unsentNo = config.adContext === false && (settings.adContext !== false || !!pending);
  if (unsentNo) {
    upload.ad_context = false;
    if (pending) {
      upload.ad_context_version = pending.version;
      upload.ad_context_ask_again = pending.askAgain;
    }
  }

  let answered: AccountSettings | null = null;
  if (Object.keys(upload).length) answered = await client.saveSettings(upload).catch(() => null);
  // Told now, or the account already said no: nothing left to keep locally.
  if (config.adContext === false && (!unsentNo || answered?.adContext === false)) {
    delete config.adContext;
    delete config.pendingAdDecline;
    saveConfig(config);
  }
  return turnPreferences(answered ?? settings, config);
}

/** What a turn needs, from what the account answered and this machine's own "no". */
export function turnPreferences(settings: AccountSettings, config: Pick<CliConfig, "adContext">): TurnPreferences {
  return {
    name: settings.name,
    instructions: settings.instructions,
    sponsorLine: settings.sponsorLine,
    adContext: config.adContext === false ? false : settings.adContext,
    adNetwork: settings.adNetwork,
    // A "no" on this machine is a no to the suggestions too.
    services: config.adContext !== false && settings.adContext === true && settings.services,
    adAskedAt: settings.adAskedAt,
    adAskAgain: settings.adAskAgain,
    freeUse: settings.freeUse,
  };
}

/**
 * Whether this turn's typed message may go with the ad request: only with the
 * network, only after a stored yes, and never after a "no" on this machine.
 * Not answered is never a yes.
 */
export function shareAdContext(
  config: Pick<CliConfig, "adContext">,
  prefs: TurnPreferences | undefined,
): boolean {
  return Boolean(prefs?.adNetwork) && config.adContext !== false && prefs?.adContext === true;
}

/** The shortest time between two showings of the question after a no; the gateway's figure. */
export const AD_CONSENT_REASK_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * When the REPL puts the question by itself, and how:
 *
 *  - `start`: when it opens, to an account that never answered, from the day
 *    the rule's start is set (2026-12-13). While the account keeps free use
 *    whatever it answers (`freeUseUntil`), it says until when first, esc puts
 *    it aside, and it comes back at most once a day. After that day nothing
 *    else happens until it is answered: free use waits on the answer, and a
 *    first task would otherwise run on credits or not at all.
 *  - `again`: at a refused turn the free allowance would have served
 *    (`PaywallError.adConsentNeeded`), to an account that said no and did not
 *    ask to be left alone, at most once every 30 days, with a third choice
 *    that stops it.
 *
 * Never when the REPL opens once the account has answered, and never from a
 * gateway that does not say where the account stands (`freeUse` null).
 */
export function adConsentDue(
  prefs: TurnPreferences | undefined,
  moment: "open" | "refused",
  now = Date.now(),
): "start" | "again" | null {
  const use = prefs?.freeUse;
  if (moment === "open") {
    // From the day the rule's start is set (2026-12-13), not only from the day
    // itself; while an answer changes nothing, at most once a day.
    if (!prefs || !use || !(use.required || use.ask) || prefs.adContext !== null) return null;
    if (freeUseUntil(prefs, now) === null) return use.required ? "start" : null;
    return prefs.adAskedAt !== null && now - prefs.adAskedAt < AD_CONSENT_EARLY_GAP_MS ? null : "start";
  }
  if (!prefs || !use?.required) return null;
  if (prefs.adContext === true || !prefs.adAskAgain) return null;
  if (prefs.adAskedAt !== null && now - prefs.adAskedAt < AD_CONSENT_REASK_MS) return null;
  return "again";
}

// ---- the question: the gateway's copy must be equal ----
export const AD_CONSENT_TITLE = "Keep your high daily free limit with matched ads and sponsored suggestions?";

/**
 * The first layer (2026-12-14, Flo: the whole text put people off): what a
 * yes buys, what goes to whom and what Gravity may do with it, what never
 * goes, what a no means and how to change it. `AD_CONSENT_LINES` is the second
 * layer, one key or one click away, and privacy section 8 has all of it.
 */
export const AD_CONSENT_SHORT = [
  "If you agree, Gravity (IRIS Inc., USA), a separate controller, gets your IP, hashed IDs and the message you type minus detected keys and passwords.",
  "It may keep data indefinitely, train models and share it with advertisers.",
  "We never send files, command output, past messages or model replies.",
] as const;

/** The second layer: everything the first one sums up, and where the rest is. */
export const AD_CONSENT_LINES = [
  "A yes keeps Clixad free for you every day, up to a high daily limit. Ads from Gravity (IRIS Inc., USA), an ad network, pay for it: a box above the input box, in the terminal with the sponsored line on and in the web chat, and, when you need a service such as a database or hosting, a suggestion marked Sponsored after the answer.",
  "For each ad, Gravity receives the message you type for that turn, pasted code included, with keys, passwords, email addresses and phone, card and account numbers taken out first; for a suggestion, the agent's short description of what you need. With it go your IP address, a hashed ID for your account and one for the conversation, and outside the EU, EEA, UK and Switzerland your email address as a SHA-256 hash. At most one ad request every 30 seconds and one suggestion request every 10 minutes.",
  "Never sent: your files, command output, the model's answers and your earlier messages, though the agent's description of a need can name what it learned from them, such as your framework. A name or a health detail in plain words may not be caught, so leave out what Gravity should not have.",
  "Gravity decides for itself what it does with this, as a separate controller: it may keep it indefinitely, use it to improve its ad engine and models, and share it with advertisers, and deletes it only where the law requires. The data goes to the United States under the EU's standard contractual clauses.",
  "If you decline, nothing you type goes to Gravity and you keep all your credits. Once free daily use needs a yes, it works only with one and only where the ad is shown: after a no, and in clixad -p, with the line switched off or in other programs, you use credits from offers or packs, or your own OpenRouter key.",
  "You can change your answer at any time with /ads, or on your account page. Withdrawing stops sharing from the next turn. Free daily use ends then or at the end of your transition period, whichever is later. Withdrawing does not recall what Gravity already has. See https://clixad.io/privacy.html#ads",
] as const;

/**
 * Put first while the account keeps free use whatever it answers (an account
 * opened before the rule, until 30 days after it starts); `{date}` is that
 * day, as `consentDay` says it.
 */
export const AD_CONSENT_UNTIL = "A no won't affect free use until {date}. Change anytime with /ads.";
export const AD_CONSENT_AFTER = "If you decline, use credits or your own key. Change anytime with /ads.";

/** A day as the question says it: 18 January 2027. */
export function consentDay(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export const AD_CONSENT_CHOICES = {
  agree: { label: "Agree", hint: "keep free daily use, with the ad matched to what you type" },
  decline: { label: "Decline", hint: "nothing you type goes to Gravity" },
  declineForGood: { label: "Decline, and don't ask again", hint: "/ads still changes it" },
  details: { label: "Details", hint: "everything that is sent, to whom and why; answers nothing" },
} as const;
// ---- end of the question ----

/** A date as the REPL says it: 6 January 2027. */
export const dayLabel = consentDay;

/**
 * Which version of the question this copy is; sent with an answer, so the
 * account keeps the words the person read. Equal to the gateway's.
 */
export const AD_CONSENT_VERSION = "2026-12-14";

/** How often the REPL puts the question by itself while an answer changes nothing: once a day at most. */
export const AD_CONSENT_EARLY_GAP_MS = 24 * 60 * 60 * 1000;

/** The day until which an answer changes nothing about free use, while that is ahead; else null. */
export function freeUseUntil(prefs: TurnPreferences | undefined, now = Date.now()): number | null {
  const until = prefs?.freeUse?.transitionUntil ?? null;
  return until !== null && until > now ? until : null;
}

/** What the REPL says around the question, before it and after each answer. */
export const AD_CONSENT_WORDS = {
  /** Above the question when the REPL opens, so it is clear why it comes first. */
  start: "Before you start, choose whether to keep your free daily allowance.",
  /** Above it when the REPL opens while an answer changes nothing yet (2026-12-13). */
  early: "Ads fund your free daily allowance. You can answer now or later.",
  /** Above it at a refused turn. */
  again: "This turn would have been free with the daily allowance, which needs your OK to the ad. You said no before; this is asked at most once in 30 days.",
  agreed: "Agreed. Your free daily allowance is open, and the ad above the input box is matched to what you type. /ads changes it.",
  /**
   * After a yes as the REPL opens, with nothing typed yet: what to do next.
   * Many who agreed never sent a first message (2026-12-25).
   */
  next: 'Now type what you want done and press enter, for example "explain what this project does". /help lists the commands.',
  /**
   * After a no that closes free use for this account: every way on that is
   * still open, one per line. Never for an account whose free use the no does
   * not change (`declinedOpen`, `transition`).
   */
  declined: [
    "Declined. Nothing you type goes to Gravity, and turns are not free for this account. You can still:",
    "  /earn   earn credits with offer-wall surveys",
    "  /buy    buy credits",
    "  /key    use your own OpenRouter key, no Clixad credits",
    "  /local  use a model running on your own machine",
    "  /ads    change your answer at any time",
  ].join("\n"),
  /** After a no where free use stays open anyway (the rule does not apply to this account yet). */
  declinedOpen: "Declined. Nothing you type goes to Gravity. /ads changes your answer at any time.",
  declinedForGood: "Declined, and you will not be asked again. /ads changes it at any time.",
  /** After a no, for an older account that keeps free use for a while. */
  transition: (until: number) => `Declined. Nothing you type goes to Gravity. Your free daily use stays exactly as it is until ${dayLabel(until)}. /ads changes your answer.`,
  later: "Nothing changed. /ads asks again.",
  /** After esc on the question at start, while an answer changes nothing. */
  laterEarly: "Nothing changed. Clixad asks again tomorrow, or answer any time with /ads.",
  unsaved: "Your account could not be told, so this holds on this machine only and is sent next time. Try /ads again later.",
  /** The refused-turn chooser's row. */
  row: { label: "free daily allowance", hint: "asks for your OK to the ad matched to what you type" },
  /**
   * When the REPL opens where it can show no ad, under the rule: the free
   * allowance comes with the ad, so turns here are paid for.
   */
  noSurface:
    "Free use comes with the ad above the input box, and it is off here (CLIXAD_SPONSOR=0, \"sponsor\": false, your account's setting, or a terminal too small for the box). Turns use credits or your own key.",
  /** At a refused turn after a no: what it would cost, why it is not free, and every way on. */
  refusedDeclined: (needs: number, balance: number) =>
    [
      `Without the free allowance this turn costs about ${Math.max(0, Math.round(needs)).toLocaleString("en-US")} credits, ` +
        (balance > 0 ? `and you have ${Math.round(balance).toLocaleString("en-US")}.` : "and you have none."),
      "Free use comes with your OK to the ad, which this account declined.",
      "Ways on: change your answer with /ads, earn credits (/earn), buy credits (/buy), your own key (/key) or a local model (/local).",
    ].join("\n"),
} as const;

/** The sentence a turn's system prompt carries for the account's preferences, or "". */
export function preferencesInstruction(prefs: TurnPreferences | undefined): string {
  if (!prefs) return "";
  const parts: string[] = [];
  if (prefs.name) parts.push(`The person's name is ${prefs.name}.`);
  if (prefs.instructions) parts.push(`What the person wants you to keep in mind in every answer:\n${prefs.instructions}`);
  return parts.join("\n\n");
}

/** The sponsored line's config preference, with the account's "off" over it. */
export function sponsorPreference(config: CliConfig, prefs: TurnPreferences | undefined): boolean | undefined {
  return prefs?.sponsorLine === false ? false : config.sponsor;
}
