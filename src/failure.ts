/**
 * What the CLI says about a failure on this side: a connection that dropped, a
 * request the network in front of the gateway refused, a crash.
 *
 * A kind and a short code, and nothing else can be in it. An error's message is
 * never read here, because it is where a path or a piece of somebody's text
 * would be. A crash names its class and the place in our own bundle
 * ("TypeError@app.mjs:12:34"); a frame outside it, which would carry a path, is
 * left out. Nothing is written to disk: a failure that could not be sent is
 * tried again while the program runs and is gone when it ends.
 */
import { EdgeBlockedError, EdgeOutageError } from "./edge.ts";
import { GatewayUnreachableError, networkCode, type GatewayClient } from "./client.ts";

export interface Failure {
  kind: "network" | "edge" | "crash";
  code?: string;
}

const CODE = /^[A-Za-z0-9_.:@-]{1,80}$/;
const coded = (kind: Failure["kind"], code: string | undefined): Failure => (code && CODE.test(code) ? { kind, code } : { kind });

/** The failure an error was, or undefined for one that is not ours to count (a refusal, a stop). */
export function failureOf(err: unknown): Failure | undefined {
  if (err instanceof GatewayUnreachableError) return coded("network", err.code);
  // The connection went while the answer was being written.
  if (err instanceof TypeError && err.message === "terminated") return coded("network", networkCode(err));
  if (err instanceof EdgeBlockedError) return { kind: "edge", code: "403" };
  if (err instanceof EdgeOutageError) return coded("edge", String(err.outage.status));
  return undefined;
}

/** A crash: the error's class and, when the first frame is in our own bundle, where. */
export function crashOf(err: unknown, bundleDir: string): Failure {
  const e = err as { name?: unknown; stack?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : typeof err;
  const frame = typeof e?.stack === "string" ? e.stack.split("\n").find((l) => l.includes(bundleDir)) : undefined;
  const at = frame?.slice(frame.indexOf(bundleDir) + bundleDir.length).match(/^[\\/]([A-Za-z0-9_.-]+\.(?:mjs|ts|tsx):\d+:\d+)\)?\s*$/)?.[1];
  return coded("crash", at ? `${name}@${at}` : name);
}

/** The failures still to send, in memory, oldest dropped first. */
export class FailureOutbox {
  private waiting: Failure[] = [];
  private sending = false;

  constructor(private readonly client: Pick<GatewayClient, "reportFailure">) {}

  add(failure: Failure | undefined): void {
    if (!failure) return;
    this.waiting = [...this.waiting, failure].slice(-5);
    void this.flush();
  }

  /** Called again after every turn that worked, which is when the network is back. */
  async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.waiting[0] && (await this.client.reportFailure?.(this.waiting[0]))) this.waiting.shift();
    } finally {
      this.sending = false;
    }
  }
}
