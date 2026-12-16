import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { admitSource, releaseBuildPin } from "../scripts/fork/mac.ts";
import { scratchDir } from "./helpers/scratchDirs";

describe("the fork Mac build's per-release source pin", () => {
  // INF-42's plan, part 3: a second fork release is built from its own pinned source, not release 1's.
  it("admits the source of a release other than release 1 by its own pin, and refuses a source no pin names", () => {
    const dir = scratchDir("fork-mac-pin-");
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    };
    const git = (...a: string[]) =>
      execFileSync("git", a, { cwd: dir, encoding: "utf8", env }).trim();
    const commit = (text: string, message: string) => {
      writeFileSync(join(dir, "a.txt"), text);
      git("add", ".");
      git("commit", "-qm", message);
      return git("rev-parse", "HEAD");
    };
    const release = (n: number, base: string, registeredHead: string, head: string) => ({
      release: n,
      registeredBranch: `fleet/mac-on-${n}`,
      base,
      head,
      registeredHead,
      files: { "a.txt": git("rev-parse", `${head}:a.txt`) },
    });
    try {
      git("init", "-q", "-b", "main");
      const source1 = commit("source 1\n", "release 1");
      const patched1 = commit("patched\n", "patch on release 1");
      git("checkout", "-q", "--orphan", "upstream");
      commit("upstream 2\n", "upstream moved");
      const registered2 = commit("patched\n", "patch on the new upstream");
      git("checkout", "-q", "main");
      const source2 = commit("source 2\n", "release 2");
      const patched2 = commit("patched\n", "patch on release 2");
      const pins = [
        release(1, source1, registered2, patched1),
        release(2, source2, registered2, patched2),
      ];
      git("checkout", "-q", "--detach", patched2);
      expect(admitSource(dir, pins).release).toBe(2);
      git("checkout", "-q", "--detach", patched1);
      expect(admitSource(dir, pins).release).toBe(1);
      git("checkout", "-q", "--detach", patched2);
      expect(() => admitSource(dir, pins.slice(0, 1))).toThrow(/pins no Mac release at/);
      git("checkout", "-q", "--detach", source2);
      expect(() => admitSource(dir, pins)).toThrow(/pins no Mac release at/);
      expect(() => releaseBuildPin(patched2, [])).toThrow(/pins no Mac release/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
