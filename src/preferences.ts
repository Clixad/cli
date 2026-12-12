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
  const unsentNo = config.adContext === false && settings.adContext !== false;
  if (unsentNo) upload.ad_context = false;

  let answered: AccountSettings | null = null;
  if (Object.keys(upload).length) answered = await client.saveSettings(upload).catch(() => null);
  // Told now, or the account already said no: nothing left to keep locally.
  if (config.adContext === false && (settings.adContext === false || (unsentNo && answered))) {
    delete config.adContext;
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
 *  - `start`: when it opens, to an account the rule applies to that never
 *    answered. Nothing else happens until it is answered: free use waits on
 *    the answer, and a first task would otherwise run on credits or not at all.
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
  if (!prefs?.freeUse?.required) return null;
  if (moment === "open") return prefs.adContext === null ? "start" : null;
  if (prefs.adContext === true || !prefs.adAskAgain) return null;
  if (prefs.adAskedAt !== null && now - prefs.adAskedAt < AD_CONSENT_REASK_MS) return null;
  return "again";
}

// ---- the question: the gateway's copy must be equal ----
export const AD_CONSENT_TITLE = "Free daily allowance: agree to an ad matched to what you type?";

export const AD_CONSENT_LINES = [
  "Clixad's free daily allowance is paid for by ads from Gravity (IRIS Inc., USA), an ad network: a box above the input box and, when you need a service such as a database or hosting, a suggestion marked Sponsored after the answer.",
  "So it comes with that ad: in the terminal with the sponsored line on, and in the web chat. clixad -p, the line switched off and other programs use credits or your own key.",
  "If you agree, Gravity receives with each ad request (at most one every 30 seconds) the message you type for that turn, including any code or text you paste into it, and with a request for a suggestion (at most one every 10 minutes) the agent's short description of the service you need; with both, a hashed ID for your account and one for the conversation, and, outside the EU, EEA, UK and Switzerland, your email address as a SHA-256 hash.",
  "Keys, passwords, email addresses, phone, card and account numbers and similar details are taken out of the message first. A name or a health detail written in ordinary words may not be caught, so do not type what Gravity should not have.",
  "Files, command output, the model's answers and your earlier messages are never sent, though the agent's description of a need can name what it learned from them, such as your framework. The agent never sees which service is suggested.",
  "Gravity decides for itself what it does with this, as a separate controller, not on our behalf. Its terms give it a licence without end: it may keep what it receives, use it to improve its ad engine and models, and pass it on to advertisers; it deletes it only where the law requires. Your rights under data protection law stay.",
  "The data goes to the United States, under the European Commission's standard contractual clauses.",
  "If you decline, you have no free daily allowance and nothing you type goes to Gravity. You keep all your credits and can carry on with credits from offers or packs, or with your own OpenRouter key.",
  "You can change your answer at any time: /ads in the terminal, or on your account page. Withdrawing ends the free allowance from the next turn; it does not recall what Gravity already has. Details: clixad.io/privacy.html#ads",
] as const;

export const AD_CONSENT_CHOICES = {
  agree: { label: "Agree", hint: "free daily allowance, with the ad matched to what you type" },
  decline: { label: "Decline", hint: "credits or your own key; nothing you type goes to Gravity" },
  declineForGood: { label: "Decline, and don't ask again", hint: "/ads still changes it" },
} as const;
// ---- end of the question ----

/** A date as the REPL says it: 6 January 2027. */
export function dayLabel(ms: number): string {
  return new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

/** What the REPL says around the question, before it and after each answer. */
export const AD_CONSENT_WORDS = {
  /** Above the question when the REPL opens, so it is clear why it comes first. */
  start: "Before you start: one question about the free daily allowance. Nothing is selected; choose with the arrow keys or 1 and 2.",
  /** Above it at a refused turn. */
  again: "This turn would have been free with the daily allowance, which needs your OK to the ad. You said no before; this is asked at most once in 30 days.",
  agreed: "Agreed. Your free daily allowance is open, and the ad above the input box is matched to what you type. /ads changes it.",
  declined: "Declined. Nothing you type goes to Gravity. Carry on with credits (/earn, /buy) or your own key (/key). /ads changes it.",
  declinedForGood: "Declined, and you will not be asked again. /ads changes it at any time.",
  /** After a no, for an older account that keeps free use for a while. */
  transition: (until: number) => `Your free daily allowance stays open until ${dayLabel(until)} anyway, as we promised 30 days' notice.`,
  later: "Nothing changed. /ads asks again.",
  unsaved: "Your account could not be told, so this holds on this machine only and is sent next time. Try /ads again later.",
  /** The refused-turn chooser's row. */
  row: { label: "free daily allowance", hint: "asks for your OK to the ad matched to what you type" },
  /**
   * When the REPL opens where it can show no ad, under the rule: the free
   * allowance comes with the ad, so turns here are paid for.
   */
  noSurface:
    "Free use comes with the ad above the input box, and it is off here (CLIXAD_SPONSOR=0, \"sponsor\": false, your account's setting, or a terminal too small for the box). Turns use credits or your own key.",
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
