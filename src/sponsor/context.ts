/**
 * The message a turn may pass on to the ad network, made safe first.
 *
 * Where the account has agreed (`/ads`), the ad in the top bar is matched to
 * the last message the person typed: only that message, never a file, a
 * command's output, an answer or an earlier message. Before it leaves this
 * machine it goes through `redactAdContext`, which takes out what the ad
 * network's terms let us take out and nothing else: keys, tokens, passwords
 * and other secrets, email addresses, handles, phone, card, account and other
 * long numbers, IP addresses, and the user name in a home folder. Code, paths,
 * file names, links and the rest of the text stay. Nothing that still reads as
 * words means nothing is sent.
 *
 * The gateway applies the same rule again before anything goes further, and
 * never trusts a client to have done it; the text below is the gateway's,
 * character for character, so both ends agree on what a message becomes.
 */

// ---- redaction: the same text as the gateway's ----

/**
 * The most of a message that is sent. Not a cleaning rule: a bound on one
 * request, far above any message typed by hand. A message pasted longer than
 * this is cut at a word.
 */
export const AD_CONTEXT_MAX_INPUT_CHARS = 20_000;

/**
 * Names that mean the next word is a secret whatever it looks like. For the
 * others (`token is`, `auth is`) only a value that looks like one goes, so
 * "the token is invalid" keeps its last word.
 */
const ALWAYS_SECRET = /^(?:pass(?:word|wd|phrase)?|passwort|kennwort|pwd|pin|otp)$/i;
const SECRET_NAME =
  /\b(pass(?:word|wd|phrase)?|passwort|kennwort|pwd|pin|otp|secret|token|key|api[-_ ]?key|apikey|access[-_ ]?key|secret[-_ ]?key|private[-_ ]?key|client[-_ ]?secret|auth(?:orization)?|credentials?|session(?:[-_ ]?id)?|cookie)(\s*(?:=|:|=>)\s*|\s+(?:is|ist|was|lautet|are|sind)\s+)("[^"]*"|'[^']*'|\S+)/gi;

/** The words in a setting's name that say its value is a secret. */
const SECRET_WORD =
  "(?:api[_-]?key|key|token|secret|passw(?:or)?d|pwd|pass|credentials?|auth|cookie|session(?:[_-]?id)?|dsn|database[_-]url|conn(?:ection)?[_-]?str(?:ing)?)";

/** Names of several parts that are secret settings on their own. */
const SECRET_COMPOUND =
  "(?:api[_-]key|database[_-]url|client[_-]secret|access[_-]token|refresh[_-]token|session[_-]id|conn(?:ection)?[_-]str(?:ing)?)";

/** A setting whose name of several parts ends in such a word: `OPENAI_API_KEY=`, `db.password:`, `PG_CONN_STRING=`. */
const SECRET_SETTING = new RegExp(
  `\\b((?:[A-Za-z0-9]+[_.-])*${SECRET_COMPOUND}|(?:[A-Za-z0-9]+[_.-])+${SECRET_WORD})(\\s*[=:]\\s*)("[^"]*"|'[^']*'|\\S+)`,
  "gi",
);

/** What a removal is replaced with; never counted as words to match on. */
const PLACEHOLDER = /\[(?:private key|email|token|key|secret|handle|ip|number)\]/g;

/** Query parameters that carry a credential, whatever link they are in. */
const SECRET_PARAM =
  /([?&](?:access_token|refresh_token|id_token|token|api[-_]?key|apikey|key|secret|client_secret|password|passwd|pwd|auth|sig|signature|code|session|sessionid)=)[^&#\s]*/gi;

/**
 * The typed message with personal data and credentials taken out, or null
 * when nothing that reads as words is left. Only what Gravity's terms let a
 * publisher take out goes (personal information, credentials and secrets,
 * sensitive personal information); code, paths, file names, links and the
 * rest of the text stay. Pure and deterministic: the same input gives the
 * same output here and in the CLI's copy.
 */
export function redactAdContext(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let text = raw
    .replace(/\r\n?/g, "\n")
    // Escape sequences, then every other control character but the newline and the tab.
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, " ")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g, " ")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, " ")
    // Bidirectional overrides and invisible characters.
    .replace(/[‪-‮⁦-⁩‎‏؜​-‍⁠﻿­]/g, "");

  text = text
    // Private keys and certificates, whole.
    .replace(/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, "[private key]")
    // The user and password a link can carry, and credentials in its query.
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1")
    .replace(SECRET_PARAM, "$1[secret]")
    // Email addresses.
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "[email]")
    // Tokens by their shape.
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [token]")
    .replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, "[token]")
    .replace(/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{12,}/g, "[key]")
    .replace(/\b(?:gh[pousr]_|github_pat_|glpat-|npm_|xox[abposr]-|adg_|advt_|hf_|AIza)[A-Za-z0-9_-]{8,}/g, "[key]")
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{12,}\b/g, "[key]")
    // A setting whose name says it is a secret: the name stays, the value goes.
    .replace(SECRET_SETTING, (_m, name: string, sep: string) => `${name}${sep}[secret]`)
    // A secret given by name in a sentence: the name stays, the value goes.
    .replace(SECRET_NAME, (m, name: string, sep: string, value: string) => {
      if (value === "[secret]" || /^Bearer$/i.test(value)) return m;
      // Only sentence punctuation is kept after it: "!" or ")" may be part of a password.
      const bare = value.replace(/[.,;]+$/, "");
      const given = /[=:]/.test(sep) || ALWAYS_SECRET.test(name) || /^["']|[\d\W_]/.test(bare);
      return given ? `${name}${sep}[secret]${value.slice(bare.length)}` : m;
    })
    // The user's own name in a home folder: `/Users/jane/app` becomes `~/app`.
    .replace(/(?<![\w.~-])(?:\/Users|\/home)\/[^/\s]+/g, "~")
    .replace(/\b[A-Za-z]:\\(?:Users|Documents and Settings)\\[^\\\s]+/gi, "~")
    // Handles, which name a person: `@jane`. A mention of a path (`@src/app.ts`, `@types/node`) stays.
    .replace(/(^|[\s(])@[A-Za-z0-9_-]+(?![\w/-]|\.\w)/g, "$1@[handle]")
    // Network addresses.
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]")
    .replace(/\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b/gi, "[ip]")
    // Account numbers (IBAN), then any run of seven or more digits: card,
    // phone, tax and customer numbers, whatever separates the digits.
    .replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g, "[number]")
    // A date is not a number about anybody, and stays.
    .replace(/(?<![\w.:-])(?!\d{4}-\d{2}-\d{2}(?!\d))\+?\d(?:[ \-./()]{0,2}\d){6,}(?![\w:-])/g, "[number]")
    // What is left that still looks like a key: a long run of letters and
    // digits with both in it, and no word in it.
    .replace(/(?<![\w-])(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[A-Za-z])[A-Za-z0-9_+/=-]{24,}(?![\w-])/g, "[key]")
    .trim();

  if (text.length > AD_CONTEXT_MAX_INPUT_CHARS) {
    const cut = text.slice(0, AD_CONTEXT_MAX_INPUT_CHARS + 1);
    const space = cut.lastIndexOf(" ");
    text = (space > AD_CONTEXT_MAX_INPUT_CHARS / 2 ? cut.slice(0, space) : cut.slice(0, AD_CONTEXT_MAX_INPUT_CHARS)).trim();
  }
  // Something to match on: four letters at least, in any script.
  return (text.replace(PLACEHOLDER, " ").match(/\p{L}/gu) ?? []).length >= 4 ? text : null;
}

// ---- end of redaction ----
