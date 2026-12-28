/** What leaves the machine about a failure: a kind and a short code, never a message or a path. */
import { describe, expect, it } from "vitest";
import { GatewayUnreachableError } from "../src/client.ts";
import { crashOf, failureOf } from "../src/failure.ts";

describe("what a failure says", () => {
  it("names a crash by its class and the place in our own bundle, and drops everything else", () => {
    const err = new TypeError("cannot read /Users/me/secret-project/key.ts");
    err.stack = `TypeError: cannot read /Users/me/secret-project/key.ts\n    at run (/Users/me/secret-project/key.ts:1:2)\n    at App (/opt/clixad/dist/app-X1.mjs:12:34)`;
    expect(crashOf(err, "/opt/clixad/dist")).toEqual({ kind: "crash", code: "TypeError@app-X1.mjs:12:34" });
    err.stack = "TypeError: x\n    at run (/Users/me/secret-project/key.ts:1:2)";
    expect(crashOf(err, "/opt/clixad/dist")).toEqual({ kind: "crash", code: "TypeError" });
    err.name = "fix /Users/me/key.ts";
    expect(crashOf(err, "/opt/clixad/dist")).toEqual({ kind: "crash" });
  });

  it("counts a dropped connection and nothing that is an ordinary refusal", () => {
    expect(failureOf(new GatewayUnreachableError("app.clixad.io", "ECONNRESET"))).toEqual({ kind: "network", code: "ECONNRESET" });
    expect(failureOf(new Error("the prompt was refused"))).toBeUndefined();
  });
});
