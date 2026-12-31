/** What a compaction keeps word for word (`kept.ts`). */
import { describe, expect, it } from "vitest";
import type { AgentClient } from "../src/agent.ts";
import type { ChatMessage } from "../src/client.ts";
import { compact, requestTokens, shouldCompact, SUMMARY_LEAD } from "../src/compact.ts";
import { KEPT_LEAD, keptDetails } from "../src/kept.ts";
import { typedText } from "../src/tui/replay.ts";

const user = (content: string): ChatMessage => ({ role: "user", content });
let n = 0;
const tool = (name: string, args: object, result = "ok"): ChatMessage[] => {
  const id = `c${n++}`;
  return [
    { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] },
    { role: "tool", tool_call_id: id, content: result },
  ] as ChatMessage[];
};
const work = [
  user("Build the importer. Never touch legacy/."),
  ...tool("write_file", { path: "src/a.ts", content: "x" }),
  ...tool("edit_file", { path: "src/b.ts" }, "error: not found"),
  ...tool("run_command", { command: "npm test" }, "exit 1"),
  ...tool("ask_user", { question: "CSV or JSON?" }, "CSV"),
  ...tool("todo_write", { todos: [] }, "[x] read\n[ ] write"),
  ...tool("edit_file", { path: "src/a.ts" }),
  user('Use "tabs",\nnot spaces.'),
];

describe("the kept details", () => {
  it("are what was typed, the answers, the files really changed, the commands and the task list", () => {
    const text = keptDetails(work, 20_000);
    expect(text.startsWith(KEPT_LEAD)).toBe(true);
    for (const part of ['- "Build the importer. Never touch legacy/."', '- "Use \\"tabs\\",\\nnot spaces."', '- "src/a.ts"', '- "npm test"', '- "CSV or JSON? CSV"', "[x] read\n[ ] write"]) expect(text).toContain(part);
    expect(text).not.toContain("src/b.ts");
    expect(text.match(/src\/a\.ts/g)).toHaveLength(1);
  });

  it("are carried through one compaction after another", () => {
    let summary = user(`${SUMMARY_LEAD}first${keptDetails(work, 20_000)}`);
    for (let i = 0; i < 5; i++) summary = user(`${SUMMARY_LEAD}again${keptDetails([summary, user(`step ${i}`)], 20_000)}`);
    const text = String(summary.content);
    for (const part of ["Never touch legacy/.", "step 0", "step 4", "src/a.ts", "npm test", "CSV or JSON? CSV", "[ ] write"]) expect(text).toContain(part);
    expect(text.match(/Never touch legacy/g)).toHaveLength(1);
    // Never shown as something the person typed.
    expect(typedText(text)).toBeUndefined();
  });

  it("stay inside their room, first message and newest first, and say what is left out", () => {
    const many = Array.from({ length: 400 }, (_, i) => user(`message ${i} ${"word ".repeat(30)}`));
    const text = keptDetails(many, 6_000);
    expect(text.length).toBeLessThanOrEqual(6_000);
    expect(text).toContain('"message 0 ');
    expect(text).toContain('"message 399 ');
    expect(text).toMatch(/\(\d+ more left out here; the summary covers them\)/);
    expect(keptDetails([user("x".repeat(50_000))], 6_000).length).toBeLessThanOrEqual(6_000);
    expect(keptDetails([], 6_000)).toBe("");
  });

  it("are in the conversation a real compaction leaves, under its budget, whatever the summary forgot", async () => {
    const client = { chatStream: async () => ({ message: { role: "assistant", content: "Some work was done." }, creditsCharged: 0, balance: 0 }) } as unknown as AgentClient;
    const long = [{ role: "system", content: "s" } as ChatMessage, ...work, ...Array.from({ length: 60 }, (_, i) => tool("read_file", { path: `f${i}` }, "line of text\n".repeat(200))).flat(), user("go on")];
    const out = (await compact(client, "m", long, 24_000))!;
    expect(shouldCompact(out.messages, 24_000)).toBe(false);
    expect(requestTokens(out.messages)).toBeLessThanOrEqual(18_000);
    const summary = String(out.messages[1]!.content);
    for (const part of ["Some work was done.", "Never touch legacy/.", "src/a.ts", "npm test"]) expect(summary).toContain(part);
  });
});
