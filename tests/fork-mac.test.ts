// Intent: the fork's Mac build signs only in a disposable guest and only the approved patch head, and its team patch
// stays out of ordinary candidates (INF-25 review: shared keychain list, unbound source, ordinary builds blocked).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegister } from "../scripts/fork/candidate.ts";
import { checkSource, requireGuest } from "../scripts/fork/mac.ts";

describe("the fork's Mac build", () => {
  it("refuses a physical Mac and accepts a guest, by the kernel's virtual-machine reading", () => {
    expect(() => requireGuest(() => ({ status: 0, stdout: "0\n" }))).toThrow(
      /disposable Mac guest/,
    );
    expect(() => requireGuest(() => ({ status: 1, stdout: "" }))).toThrow(/disposable Mac guest/);
    expect(() => requireGuest(() => ({ status: 0, stdout: "1\n" }))).not.toThrow();
  });

  it("accepts only a clean checkout at the patch head that changes only the patch's files", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-"));
    const git = (...a: string[]) =>
      execFileSync("git", a, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "t",
          GIT_AUTHOR_EMAIL: "t@t",
          GIT_COMMITTER_NAME: "t",
          GIT_COMMITTER_EMAIL: "t@t",
        },
      }).trim();
    try {
      git("init", "-q");
      writeFileSync(join(dir, "a.txt"), "1\n");
      git("add", ".");
      git("commit", "-qm", "base");
      const base = git("rev-parse", "HEAD");
      writeFileSync(join(dir, "a.txt"), "2\n");
      git("commit", "-qam", "patch");
      const head = git("rev-parse", "HEAD");
      expect(() => checkSource(dir, head, ["a.txt"], base)).not.toThrow();
      expect(() => checkSource(dir, head, ["b.txt"], base)).toThrow(
        /more than its own files: a.txt/,
      );
      expect(() => checkSource(dir, base, ["a.txt"], base)).toThrow(
        /not at the approved Mac patch head/,
      );
      writeFileSync(join(dir, "a.txt"), "dirty\n");
      expect(() => checkSource(dir, head, ["a.txt"], base)).toThrow(/uncommitted/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the Mac team patch out of the ordinary register and pins it to its exact base and fork branch", () => {
    const ordinary = loadRegister(join(__dirname, "../fork/patch-register.json"));
    expect(ordinary.patches.map((p) => p.id)).not.toContain("fork-mac-developer-id-team");
    const mac = loadRegister(join(__dirname, "../fork/mac-patch.json")).patches[0];
    expect(mac?.repair).toEqual({
      upstreamSha: mac?.base,
      from: mac?.base,
      branch: "fleet/mac-fork-team-identity-on-0ed6210d",
    });
  });
});
