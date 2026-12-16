import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { finishRelease, flags, prepareGateTree } from "../scripts/fork/mac.ts";
import { scratchDir } from "./helpers/scratchDirs";

// The fork Mac build's flag grammar and its resume wiring, split from tests/fork-mac.test.ts to keep that file under its size line.
describe("the fork's Mac build, flags and a resume's finish", () => {
  it("reads flags in one grammar, so the receiver and the launcher agree on what a name is", () => {
    expect(Object.fromEntries(flags(["--out", "/o", "--tool-head", "abc"]))).toEqual({
      out: "/o",
      "tool-head": "abc",
    });
    expect(() => flags(["tool-head", "abc"])).toThrow(/not a flag name/);
    expect(() => flags(["--out"])).toThrow(/pairs/);
    expect(() => flags(["--out", "/o", "--out", "/p"])).toThrow(/given twice/);
  });

  it("runs the resume's final gate from a fresh pinned clone with its own dependencies, never from the saved copy", () => {
    const steps: string[] = [];
    const dest = prepareGateTree(
      "/approved/src",
      "a".repeat(40),
      "/scratch/gate",
      (command, args, cwd) => steps.push(`${cwd}: ${command} ${args.join(" ")}`),
    );
    expect(dest).toBe("/scratch/gate");
    expect(steps).toEqual([
      "/scratch: git clone -q --local /approved/src /scratch/gate",
      `/scratch/gate: git checkout -q --detach ${"a".repeat(40)}`,
      "/scratch/gate: pnpm install --frozen-lockfile",
    ]);
  });

  it("finishes a resume with no saved build copy, running every step after the restore in a fresh pinned clone", () => {
    const dir = scratchDir("fork-mac-finish-");
    const out = join(dir, "out");
    const scratch = join(dir, "scratch");
    mkdirSync(out);
    mkdirSync(scratch);
    const calls: string[] = [];
    const work = join(dir, "out/source");
    const app = join(out, "Infinitary.app");
    const finish = (resuming: boolean) =>
      finishRelease({
        resuming,
        src: "/approved/src",
        head: "a".repeat(40),
        work,
        scratch,
        out,
        version: "0.8.18-alpha.1001",
        app,
        submit: join(out, "notarize.zip"),
        journal: join(out, "notarization.json"),
        admitted: { id: "i", sha256: "s" },
        notary: { p8: "p8", keyId: "kid", issuer: "iss" },
        step: (command, args, cwd) => {
          calls.push(`${cwd.replace(dir, "")} ${command} ${args[0]?.split("/").pop()}`);
          if (command === "/usr/bin/ditto") writeFileSync(args.at(-1) as string, "archive");
        },
        restore: () => calls.push("restore"),
      });
    expect(existsSync(work)).toBe(false);
    finish(true);
    expect(calls).toEqual([
      "/scratch git clone",
      "/scratch/gate git checkout",
      "/scratch/gate pnpm install",
      "restore",
      "/scratch/gate node mac-notarize.ts",
      "/scratch/gate scripts/verify-app.sh Infinitary.app",
      "/scratch/gate /usr/bin/ditto -c",
      "/scratch/gate node mac-feed.ts",
    ]);
    calls.length = 0;
    finish(false);
    expect(calls.every((c) => c === "restore" || c.startsWith("/out/source "))).toBe(true);
    expect(calls).not.toContain("restore");
  });
});
