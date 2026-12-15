// Intent: the fork's Mac build signs only in a disposable guest and only the approved patch head, and its team patch
// stays out of ordinary candidates (INF-25 review: shared keychain list, unbound source, ordinary builds blocked).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegister } from "../scripts/fork/candidate.ts";
import { checkSource, releaseBuildPin, requireGuest } from "../scripts/fork/mac.ts";

describe("the fork's Mac build", () => {
  it("accepts only a virtual Mac whose keychain list holds just its own empty login keychain", () => {
    const login = '    "/Users/guest/Library/Keychains/login.keychain-db"\n';
    const none = "     0 identities found\n";
    const guest = { vm: { status: 0, stdout: "1\n" }, list: login, identities: none };
    expect(() => requireGuest(() => ({ ...guest, vm: { status: 0, stdout: "0\n" } }))).toThrow(
      /disposable Mac guest/,
    );
    expect(() => requireGuest(() => ({ ...guest, vm: { status: 1, stdout: "" } }))).toThrow(
      /disposable Mac guest/,
    );
    expect(() =>
      requireGuest(() => ({
        ...guest,
        list: `${login}    "/Users/guest/Library/Keychains/work.keychain-db"\n`,
      })),
    ).toThrow(/personal keychains/);
    expect(() =>
      requireGuest(() => ({ ...guest, identities: "     1 identities found\n" })),
    ).toThrow(/personal keychains/);
    expect(() => requireGuest(() => guest)).not.toThrow();
  });

  it("accepts only a clean checkout at the pinned head whose pinned files match byte for byte and nothing else changes", () => {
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
      const pin = { base, head, files: { "a.txt": git("rev-parse", "HEAD:a.txt") } };
      expect(() => checkSource(dir, pin)).not.toThrow();
      expect(() =>
        checkSource(dir, { ...pin, files: { "b.txt": pin.files["a.txt"] as string } }),
      ).toThrow(/more than its own files: a.txt/);
      expect(() => checkSource(dir, { ...pin, files: { "a.txt": base } })).toThrow(
        /not the registered patch's copy/,
      );
      expect(() => checkSource(dir, { ...pin, head: base })).toThrow(
        /not at the approved Mac build head/,
      );
      writeFileSync(join(dir, "a.txt"), "dirty\n");
      expect(() => checkSource(dir, pin)).toThrow(/uncommitted/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pins the configured Mac build to release 1's source, a different head from the registered upstream one, with the same four files", () => {
    const pin = releaseBuildPin();
    const registered = loadRegister(join(__dirname, "../fork/mac-patch.json")).patches[0];
    expect(pin.base).toBe("28f334d06de829b0328082d76a3b75a0115624a1");
    expect(pin.head).not.toBe(registered?.head);
    expect(Object.keys(pin.files).sort()).toEqual([
      ".github/workflows/mac-installer.yml",
      "electron-builder.yml",
      "packaging/release-identity.json",
      "scripts/release-signing-team.ts",
    ]);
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
