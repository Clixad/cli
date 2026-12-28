/**
 * What the REPL offers before the first message, fitted to the folder it was
 * opened in: three tasks for a project, something small to build in an empty
 * folder, and in the home folder a word about opening a project first.
 *
 * It used to be one example for every folder, "explain what this project does",
 * which is worth little to somebody who wrote the project and nothing at all in
 * a folder that holds none. Everything here is read from file names and a few
 * source files on this machine, with a bound on how much, and no program is
 * started for it (`git status` can run what a repository's own config names).
 * Nothing is sent until somebody takes a suggestion and presses enter.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { join, parse, resolve } from "node:path";

export interface FolderStart {
  kind: "project" | "empty" | "home" | "files";
  /** Said above the suggestions, where the folder itself is the news. */
  note?: string;
  /** What to offer, best first. */
  tasks: string[];
  /** Whether there are tests an agent could run. */
  tests: boolean;
  git: boolean;
}

const MAX_ENTRIES = 600;
const MAX_DEPTH = 3;
const MAX_TODO_FILES = 30;
const TODO_BYTES = 48 * 1024;

const SKIP = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "venv", "coverage", "__pycache__", "Pods"]);
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|rb|php|c|cc|cpp|h|hpp|cs|swift|scala|ex|exs|lua|dart|vue|svelte|sh)$/i;
const TEST = /(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$/i;
const GENERATED = /\.(min|d|gen|generated|config)\.[a-z]+$|(^|\/)(setup|conftest|__init__)\.py$/i;
const MANIFEST = /^(package\.json|pyproject\.toml|requirements\.txt|setup\.py|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(\.kts)?|Gemfile|composer\.json|CMakeLists\.txt|Makefile|Package\.swift|pubspec\.yaml|mix\.exs)$/;
/** A name that goes into a suggestion as it is. A repository can name a file anything, a sentence of instructions included. */
const PLAIN_NAME = /^[A-Za-z0-9_@+.\-/]{1,48}$/;

export const HOME_NOTE = "Your home folder. cd into a project first, or start something new:";
const HOME_TASK = "Make a folder called my-first-app with a small web page in it";
const EMPTY_TASKS = ["Build a snake game I can play in the browser", "Build a one-page to-do list that remembers my entries"];
const FILES_TASKS = ["Tell me what is in this folder", "Build a small web page here"];

export function readFolder(root: string, home: string = homedir()): FolderStart {
  const dir = resolve(root);
  const none = { tests: false, git: false };
  if (dir === resolve(home) || dir === parse(dir).root) return { kind: "home", note: HOME_NOTE, tasks: [HOME_TASK], ...none };
  try {
    const top = readdirSync(dir, { withFileTypes: true });
    const git = top.some((e) => e.name === ".git");
    const seen = top.filter((e) => !e.name.startsWith("."));
    if (seen.length === 0) return { kind: "empty", tasks: EMPTY_TASKS, tests: false, git };

    const sources = sourceFiles(dir, top);
    const code = sources.filter((f) => !TEST.test(f.path) && !GENERATED.test(f.path)).sort((a, b) => b.size - a.size);
    if (!git && code.length === 0 && !seen.some((e) => MANIFEST.test(e.name))) return { kind: "files", tasks: FILES_TASKS, ...none };

    const tests = sources.some((f) => TEST.test(f.path)) || hasTestScript(dir);
    const todo = firstTodo(dir, code);
    const main = code[0]?.path;
    const tasks = [
      tests ? "Run the tests and fix what fails" : undefined,
      todo ? `Do the TODO in ${todo.path}, line ${todo.line}` : undefined,
      !tests && main ? `Write the first tests for ${main}` : undefined,
      main ? `Find a bug in ${main} and fix it` : undefined,
      seen.some((e) => /^readme/i.test(e.name)) ? undefined : "Write a README for this project",
      main ? `Explain how ${main} works` : undefined,
      "Explain what this project does",
      "Suggest the most useful next change here",
    ].filter((t): t is string => t !== undefined);
    return { kind: "project", tasks: tasks.slice(0, 3), tests, git };
  } catch {
    // A folder that cannot be read still gets a REPL.
    return { kind: "files", tasks: FILES_TASKS.slice(0, 1), ...none };
  }
}

/** Source files near the top, with their size, breadth first and bounded. */
function sourceFiles(root: string, top: Dirent[]): { path: string; size: number }[] {
  const found: { path: string; size: number }[] = [];
  let level: { rel: string; entries: Dirent[] }[] = [{ rel: "", entries: top }];
  let read = 0;
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const next: typeof level = [];
    for (const { rel, entries } of level) {
      for (const e of entries) {
        if (++read > MAX_ENTRIES) return found;
        if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
        const path = rel ? `${rel}/${e.name}` : e.name;
        try {
          if (e.isDirectory()) {
            if (depth + 1 < MAX_DEPTH) next.push({ rel: path, entries: readdirSync(join(root, path), { withFileTypes: true }) });
          } else if (e.isFile() && SOURCE.test(e.name) && PLAIN_NAME.test(path)) {
            found.push({ path, size: statSync(join(root, path)).size });
          }
        } catch {
          // Gone or unreadable: not one to suggest anything about.
        }
      }
    }
    level = next;
  }
  return found;
}

function hasTestScript(root: string): boolean {
  try {
    const test = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: { test?: unknown } }).scripts?.test;
    return typeof test === "string" && !test.includes("no test specified");
  } catch {
    return false;
  }
}

function firstTodo(root: string, files: { path: string; size: number }[]): { path: string; line: number } | undefined {
  const buf = Buffer.alloc(TODO_BYTES);
  for (const { path } of files.slice(0, MAX_TODO_FILES)) {
    try {
      const fd = openSync(join(root, path), "r");
      try {
        const lines = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString("utf8").split("\n");
        const at = lines.findIndex((l) => /(?:\/\/|#|\*|--)\s*(?:TODO|FIXME)\b/.test(l));
        if (at >= 0) return { path, line: at + 1 };
      } finally {
        closeSync(fd);
      }
    } catch {
      // The next one.
    }
  }
  return undefined;
}

/** What the first turn did, as far as the next step depends on it. */
export interface FirstTurn {
  edited: boolean;
  ranTests: boolean;
}

export function firstTurnOf(calls: { name: string; args: string }[]): FirstTurn {
  return {
    edited: calls.some((c) => c.name === "write_file" || c.name === "edit_file"),
    ranTests: calls.some((c) => c.name === "run_command" && /\b(test|tests|pytest|vitest|jest|rspec)\b/.test(c.args)),
  };
}

/** One thing worth doing after the first answer, or nothing where a guess would be noise. */
export function nextStep(folder: FolderStart, turn: FirstTurn): string | undefined {
  if (turn.edited) {
    if (folder.kind === "project" && folder.tests && !turn.ranTests) return "Run the tests to check that change";
    if (folder.git && turn.ranTests) return "Commit this with a short message";
    return "Show me how to try it out";
  }
  if (folder.kind !== "project") return undefined;
  return "Suggest one small improvement here and make it";
}

/** "today", "yesterday", "3 days ago": when the last session was, in the person's own days. */
export function whenLabel(at: number, now: number = Date.now()): string {
  const day = (t: number) => {
    const d = new Date(t);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  const days = Math.max(0, day(now) - day(at));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return days < 60 ? `${days} days ago` : `${Math.round(days / 30)} months ago`;
}
