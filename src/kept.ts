/**
 * What a compaction keeps word for word (2026-12-31).
 *
 * A summary is written by a model and can leave out the one detail that
 * mattered: an instruction given an hour ago, a file already changed, a choice
 * the user made. So those are taken from the conversation itself and carried
 * beside the summary: what the user typed, their answers to questions, the
 * files changed, the last commands and the task list. The next compaction
 * reads them back and carries them on, so they outlive any number of
 * summaries.
 *
 * The room is bounded, since every step resends it. The first message (what
 * the session is about) and the newest ones stay; what does not fit is said.
 */
import { messageText, type ChatMessage } from "./client.ts";
import { typedText } from "./tui/replay.ts";

/** How the kept part opens, after the summary. */
export const KEPT_LEAD = "\n\nKept word for word from the earlier conversation.\n";
const TYPED = "What the user wrote, oldest first:";
const ANSWERS = "Questions the user answered:";
const FILES = "Files changed:";
const COMMANDS = "Last commands run:";
const TODOS = "The task list as it last stood:";

/** The longest one typed message is carried, in characters, and the longest the newest one is: usually the task at hand. */
export const KEPT_MESSAGE_CHARS = 2_000;
export const KEPT_LAST_CHARS = 6_000;
const KEPT_FILES = 60;
const KEPT_COMMANDS = 12;

interface Kept {
  typed: string[];
  answers: string[];
  files: string[];
  commands: string[];
  todos: string;
}

const line = (text: string) => `- ${JSON.stringify(text)}`;
const cap = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit)}… [${(text.length - limit).toLocaleString("en-US")} more characters]` : text;
const push = (list: string[], value: string) => {
  const at = list.indexOf(value);
  if (at >= 0) list.splice(at, 1);
  list.push(value);
};

/** The summary's text without the kept part. */
export function withoutKept(text: string): string {
  const at = text.indexOf(KEPT_LEAD);
  return at < 0 ? text : text.slice(0, at);
}

/** The kept part of an earlier summary, read back. */
function readBack(text: string, into: Kept): void {
  const at = text.indexOf(KEPT_LEAD);
  if (at < 0) return;
  let list: string[] | undefined;
  const rest = text.slice(at + KEPT_LEAD.length).split("\n");
  for (const [i, row] of rest.entries()) {
    if (row === TODOS) {
      into.todos = rest.slice(i + 1).join("\n").trim();
      return;
    }
    const heading = { [TYPED]: into.typed, [ANSWERS]: into.answers, [FILES]: into.files, [COMMANDS]: into.commands }[row];
    if (heading) {
      list = heading;
      continue;
    }
    if (!list || !row.startsWith("- ")) continue;
    try {
      const value: unknown = JSON.parse(row.slice(2));
      if (typeof value === "string") list.push(value);
    } catch {
      // The line that says how many were left out, or one a model rewrote.
    }
  }
}

function collect(messages: readonly ChatMessage[]): Kept {
  const kept: Kept = { typed: [], answers: [], files: [], commands: [], todos: "" };
  const results = new Map<string, string>();
  for (const m of messages) if (m.role === "tool" && m.tool_call_id) results.set(m.tool_call_id, messageText(m));
  for (const m of messages) {
    if (m.role === "user") {
      const text = messageText(m);
      readBack(text, kept);
      const typed = typedText(text);
      if (typed) kept.typed.push(cap(typed, KEPT_LAST_CHARS));
      continue;
    }
    for (const call of m.tool_calls ?? []) {
      const result = results.get(call.id);
      if (result === undefined || result.startsWith("error: ")) continue;
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        continue;
      }
      const name = call.function.name;
      if ((name === "write_file" || name === "edit_file") && typeof args.path === "string") push(kept.files, args.path);
      else if (name === "run_command" && typeof args.command === "string") push(kept.commands, cap(args.command, 200));
      else if (name === "ask_user" && typeof args.question === "string") kept.answers.push(cap(`${args.question} ${result}`, 600));
      else if (name === "todo_write") kept.todos = cap(result, 2_000);
    }
  }
  return kept;
}

/** The lines of `values` that fit `chars`: the first one, then from the newest back. Left-out ones are counted in a line. */
function fitting(values: readonly string[], chars: number): string[] {
  const lines = values.map(line);
  let left = chars;
  const take = new Set<number>();
  const order = [0, ...lines.map((_, i) => i).reverse()];
  for (const i of order) {
    if (take.has(i) || lines[i] === undefined) continue;
    if (lines[i]!.length + 1 > left) {
      if (i === 0) continue;
      break;
    }
    take.add(i);
    left -= lines[i]!.length + 1;
  }
  const out: string[] = [];
  let skipped = 0;
  for (const [i, l] of lines.entries()) {
    if (take.has(i)) {
      if (skipped) out.push(`(${skipped} more left out here; the summary covers them)`);
      skipped = 0;
      out.push(l);
    } else skipped++;
  }
  if (skipped) out.push(`(${skipped} more left out here; the summary covers them)`);
  return out;
}

/**
 * The kept part for `messages`, in at most `chars` characters; empty when
 * there is nothing to keep. What the user typed gets what the rest leaves.
 */
export function keptDetails(messages: readonly ChatMessage[], chars: number): string {
  const kept = collect(messages);
  const rest: string[] = [];
  let left = chars - KEPT_LEAD.length;
  const add = (heading: string, lines: string[]) => {
    const text = [heading, ...lines].join("\n");
    if (!lines.length || text.length + 1 > left) return;
    rest.push(text);
    left -= text.length + 1;
  };
  // At most half the room for the lists, so there is always some for the user's words.
  const half = Math.floor(left / 2);
  add(FILES, fitting(kept.files.slice(-KEPT_FILES), Math.floor(half / 3)));
  add(ANSWERS, fitting(kept.answers, Math.floor(half / 4)));
  add(COMMANDS, fitting(kept.commands.slice(-KEPT_COMMANDS), Math.floor(half / 6)));
  const todos = kept.todos && kept.todos.length < half / 4 ? [kept.todos] : [];
  const typedRoom = left - (todos.length ? TODOS.length + kept.todos.length + 2 : 0) - TYPED.length - 2;
  const words = kept.typed.map((t, i) => cap(t, i === kept.typed.length - 1 ? Math.min(KEPT_LAST_CHARS, Math.max(0, Math.floor(typedRoom / 2))) : KEPT_MESSAGE_CHARS));
  const typed = words.length ? fitting(words, typedRoom - 80) : [];
  const parts = [...(typed.length ? [[TYPED, ...typed].join("\n")] : []), ...rest, ...(todos.length ? [[TODOS, ...todos].join("\n")] : [])];
  return parts.length ? KEPT_LEAD + parts.join("\n") : "";
}
