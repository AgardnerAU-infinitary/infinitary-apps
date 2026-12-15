// Intent: the fork's Mac build signs only in a disposable guest and only the approved patch head, and its team patch
// stays out of ordinary candidates (INF-25 review: shared keychain list, unbound source, ordinary builds blocked).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegister } from "../scripts/fork/candidate.ts";
import {
  checkGuestToken,
  checkPair,
  checkSource,
  checkTool,
  releaseBuildPin,
  requireGuest,
  restoreApp,
} from "../scripts/fork/mac.ts";

describe("the fork's Mac build", () => {
  it("accepts only a virtual Mac whose user keychain search list is empty, and reads no keychain on a physical one", () => {
    const vm = { status: 0, stdout: "1\n" };
    const never = () => {
      throw new Error("read a keychain");
    };
    expect(() => requireGuest(() => ({ vm: { status: 0, stdout: "0\n" } }), never)).toThrow(
      /disposable Mac guest/,
    );
    expect(() => requireGuest(() => ({ vm: { status: 1, stdout: "" } }), never)).toThrow(
      /disposable Mac guest/,
    );
    // The login keychain on the list is refused too: the consent excludes it, and provisioning empties the list.
    const login = '    "/Users/admin/Library/Keychains/login.keychain-db"\n';
    expect(() => requireGuest(() => ({ vm, list: { status: 0, stdout: login } }))).toThrow(
      /not empty/,
    );
    expect(() => requireGuest(() => ({ vm, list: { status: 1, stdout: "" } }))).toThrow(
      /not empty/,
    );
    expect(requireGuest(() => ({ vm, list: { status: 0, stdout: "" } }))).toBe("");
  });

  it("accepts a build head that descends from release 1 with the registered head's blobs and refuses a wrong pair", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-pair-"));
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
    const commit = (file: string, text: string, message: string) => {
      writeFileSync(join(dir, file), text);
      git("add", ".");
      git("commit", "-qm", message);
      return git("rev-parse", "HEAD");
    };
    try {
      git("init", "-q", "-b", "main");
      const release1 = commit("a.txt", "release 1\n", "release 1");
      git("checkout", "-q", "--orphan", "upstream");
      const upstream = commit("a.txt", "upstream\n", "upstream");
      const registered = commit("a.txt", "patched\n", "patch on upstream");
      git("checkout", "-q", "main");
      const build = commit("a.txt", "patched\n", "patch on release 1");
      const pin = {
        base: release1,
        head: build,
        files: { "a.txt": git("rev-parse", `${build}:a.txt`) },
      };
      expect(() => checkPair(dir, registered, pin)).not.toThrow();
      expect(() => checkPair(dir, upstream, pin)).toThrow(/differs between/);
      expect(() => checkPair(dir, registered, { ...pin, head: registered })).toThrow(
        /does not descend/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("pins the configured Mac build to release 1's source, a different head from the registered upstream one, with the same seven files", () => {
    const pin = releaseBuildPin();
    const registered = loadRegister(join(__dirname, "../fork/mac-patch.json")).patches[0];
    expect(pin.base).toBe("28f334d06de829b0328082d76a3b75a0115624a1");
    expect(pin.registeredHead).toBe(registered?.head);
    expect(pin.head).not.toBe(pin.registeredHead);
    expect(Object.keys(pin.files).sort()).toEqual([
      ".github/workflows/mac-installer.yml",
      "electron-builder.yml",
      "packaging/release-identity.json",
      "scripts/release-signing-team.ts",
      "tests/release-contract.test.ts",
      "tests/release-workflows-installers.test.ts",
      "tests/release-workflows-resolve.test.ts",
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

  it("stages an Alpha channel feed that names the final archive's address, size and digest, and refuses a version that is no release", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-feed-"));
    try {
      const bytes = Buffer.from("fork mac archive fixture");
      const zip = join(dir, "Infinitary-0.8.18-alpha.1001-universal.zip");
      writeFileSync(zip, bytes);
      const real = join(__dirname, "..");
      // A work copy as the build makes it: the update code with the fork origin written into the compiled release source.
      const root = join(dir, "work");
      mkdirSync(join(root, "scripts"), { recursive: true });
      mkdirSync(join(root, "src/core"), { recursive: true });
      cpSync(join(real, "scripts/moduleRunner.ts"), join(root, "scripts/moduleRunner.ts"));
      cpSync(join(real, "src/core/update"), join(root, "src/core/update"), { recursive: true });
      cpSync(join(real, "src/shared"), join(root, "src/shared"), { recursive: true });
      cpSync(join(real, "packaging"), join(root, "packaging"), { recursive: true });
      symlinkSync(join(real, "node_modules"), join(root, "node_modules"));
      const source = JSON.parse(readFileSync(join(root, "packaging/release-source.json"), "utf8"));
      writeFileSync(
        join(root, "packaging/release-source.json"),
        JSON.stringify({ ...source, downloadBase: "https://nuc.tail90f56f.ts.net:10000/" }),
      );
      const feed = (version: string, out: string) =>
        spawnSync("node", [join(real, "scripts/fork/mac-feed.ts"), root, zip, version, out], {
          encoding: "utf8",
        });
      const ok = feed("0.8.18-alpha.1001", join(dir, "feeds"));
      expect(ok.status, ok.stderr).toBe(0);
      const staged = JSON.parse(readFileSync(join(dir, "feeds/alpha-mac.yml"), "utf8"));
      expect(staged.version).toBe("0.8.18-alpha.1001");
      expect(staged.files[0].sha512).toBe(createHash("sha512").update(bytes).digest("base64"));
      expect(staged.files[0].size).toBe(bytes.length);
      expect(staged.files[0].url).toBe(
        "https://nuc.tail90f56f.ts.net:10000/releases/v0.8.18-alpha.1001/Infinitary-0.8.18-alpha.1001-universal.zip",
      );
      expect(staged.path).toBe(staged.files[0].url);
      const bad = feed("not-a-version", join(dir, "other"));
      expect(bad.status).not.toBe(0);
      expect(existsSync(join(dir, "other/alpha-mac.yml"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops the notarizer before any Apple call when its key, archive or source is missing, with a stand-in xcrun that must never run", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-notary-"));
    try {
      const root = join(__dirname, "..");
      const zip = join(dir, "a.zip");
      const key = join(dir, "key.p8");
      const called = join(dir, "xcrun.called");
      const xcrun = join(dir, "xcrun");
      writeFileSync(xcrun, `#!/bin/sh\necho called >> "${called}"\nexit 1\n`, { mode: 0o755 });
      writeFileSync(zip, "x");
      writeFileSync(key, "k");
      const run = (args: string[], env: Record<string, string>) =>
        spawnSync("node", [join(root, "scripts/fork/mac-notarize.ts"), ...args, xcrun], {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", ...env },
        });
      const auth = { APPLE_API_KEY: key, APPLE_API_KEY_ID: "id", APPLE_API_ISSUER: "iss" };
      expect(run([root, zip, dir, join(dir, "j.json")], {}).stderr).toMatch(
        /key ID and issuer are required/,
      );
      expect(run([root, join(dir, "none.zip"), dir, join(dir, "j.json")], auth).stderr).toMatch(
        /none.zip is missing/,
      );
      expect(run([join(dir, "no-source"), zip, dir, join(dir, "j.json")], auth).stderr).toMatch(
        /no-source is missing/,
      );
      // A resume cannot start a submission: a missing or id-less journal ends it before the notarizer is loaded.
      expect(run([root, zip, dir, join(dir, "gone.json"), "--resume"], auth).stderr).toMatch(
        /never starts a new submission/,
      );
      writeFileSync(join(dir, "noid.json"), JSON.stringify({ upload: zip }));
      expect(run([root, zip, dir, join(dir, "noid.json"), "--resume"], auth).stderr).toMatch(
        /never starts a new submission/,
      );
      expect(existsSync(called)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hands a clean source's notarizer to xcrun with the key arguments and nothing else, using a stand-in that cannot reach Apple", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-clean-"));
    try {
      const real = join(__dirname, "..");
      // A checkout with no installed dependencies: only the shared notarizer module is present.
      const source = join(dir, "source");
      mkdirSync(join(source, "scripts"), { recursive: true });
      cpSync(join(real, "scripts/notarize.ts"), join(source, "scripts/notarize.ts"));
      const log = join(dir, "xcrun.log");
      const xcrun = join(dir, "xcrun");
      writeFileSync(
        xcrun,
        `#!/bin/sh\necho "$@" >> "${log}"\nenv | grep -c '^APPLE_' >> "${log}"\nexit 1\n`,
        { mode: 0o755 },
      );
      const zip = join(dir, "a.zip");
      const key = join(dir, "key.p8");
      writeFileSync(zip, "x");
      writeFileSync(key, "k");
      const r = spawnSync(
        "node",
        [join(real, "scripts/fork/mac-notarize.ts"), source, zip, dir, join(dir, "j.json"), xcrun],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH ?? "",
            APPLE_API_KEY: key,
            APPLE_API_KEY_ID: "kid",
            APPLE_API_ISSUER: "iss",
          },
        },
      );
      expect(r.status).not.toBe(0);
      const calls = readFileSync(log, "utf8").trim().split("\n");
      expect(calls[0]).toContain("notarytool submit");
      expect(calls[0]).toContain(`--key ${key} --key-id kid --issuer iss`);
      expect(calls[1]).toBe("0");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves an existing app untouched when the retained journal names another archive, app, digest or submission ID, even when the archive bytes match", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-restore-"));
    try {
      const app = join(dir, "Infinitary.app");
      mkdirSync(app);
      writeFileSync(join(app, "marker"), "kept");
      const zip = join(dir, "notarize.zip");
      writeFileSync(zip, "other attempt");
      const digest = createHash("sha256").update("other attempt").digest("hex");
      writeFileSync(`${zip}.sha256`, `${digest}\n`);
      const journal = join(dir, "notarization.json");
      const write = (state: object) => writeFileSync(journal, JSON.stringify(state));
      const id = "11111111-2222-3333-4444-555555555555";
      const submitted = createHash("sha256").update("submitted").digest("hex");
      write({ upload: zip, target: app, sha256: submitted, id, phase: "submitted" });
      expect(() => restoreApp(zip, app, journal)).toThrow(/not the one the journal recorded/);
      write({
        upload: join(dir, "elsewhere.zip"),
        target: app,
        sha256: digest,
        phase: "submitted",
      });
      expect(() => restoreApp(zip, app, journal)).toThrow(/another archive or app/);
      write({
        upload: zip,
        target: join(dir, "Other.app"),
        sha256: digest,
        id,
        phase: "submitted",
      });
      expect(() => restoreApp(zip, app, journal)).toThrow(/another archive or app/);
      write({ upload: zip, target: app, sha256: digest, phase: "submitting" });
      expect(() => restoreApp(zip, app, journal)).toThrow(/no valid submission ID/);
      write({ upload: zip, target: app, sha256: digest, id: 12345678, phase: "submitted" });
      expect(() => restoreApp(zip, app, journal)).toThrow(/no valid submission ID/);
      expect(readFileSync(join(app, "marker"), "utf8")).toBe("kept");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("launches the guest build with tart's command form and its own store, sends secrets only after READY, and fails without READY", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "fork-mac-guest-")));
    try {
      const launcher = join(__dirname, "../scripts/fork/mac-guest.ts");
      const store = join(dir, "store");
      mkdirSync(store);
      // A stand-in for tart: `exec [-i] <name> <command...>` takes the command as the rest of the line, so a leftover "--"
      // would be run as the command and fail; it also records the store it was given.
      const exec = join(dir, "tart");
      writeFileSync(
        exec,
        `#!/bin/sh
echo "$1 $TART_HOME" >> "$TART_HOME/seen"
case "$1" in
  --version) echo 1; exit 0;;
  get) echo "{\\"Running\\": \${RUNNING:-true}}"; exit 0;;
  exec) shift; [ "$1" = -i ] && shift; shift; exec "$@";;
esac
exit 64
`,
        { mode: 0o755 },
      );
      const tool = join(dir, "tool");
      mkdirSync(join(tool, "scripts/fork"), { recursive: true });
      const got = join(dir, "stdin.json");
      writeFileSync(
        join(tool, "scripts/fork/mac.ts"),
        `import { readFileSync, writeFileSync } from "node:fs";
const [command] = process.argv.slice(2);
if (command === "preflight") {
  await new Promise((r) => setTimeout(r, Number(process.env.PREFLIGHT_STALL_MS ?? 0)));
  process.exit(Number(process.env.PREFLIGHT_STATUS ?? 0));
}
if (process.env.NEVER_READY === "1") process.exit(0);
await new Promise((r) => setTimeout(r, Number(process.env.READY_DELAY_MS ?? 0)));
console.log(process.argv.includes("--resume") ? "READY notary" : "READY full");
writeFileSync(${JSON.stringify(got)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).filter((n) => n.startsWith("FORK_")), input: readFileSync(0, "utf8") }));
`,
      );
      const head = "a".repeat(40);
      const secrets = {
        FORK_P12_B64: "p12",
        FORK_P12_PASSWORD: "pw",
        FORK_NOTARY_P8: "p8",
        FORK_NOTARY_KEY_ID: "kid",
        FORK_NOTARY_ISSUER: "iss",
      };
      const digest = createHash("sha256").update(readFileSync(exec)).digest("hex");
      const lead = [`--exec=${exec}`, `--exec-sha256=${digest}`, `--tart-home=${store}`];
      const launch = (extra: Record<string, string>, leading = lead) =>
        spawnSync("node", [launcher, ...leading, "vm1", tool, head, "--out", "/o"], {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", ...extra, ...secrets },
        });
      const ok = launch({});
      expect(ok.status, ok.stderr).toBe(0);
      const seen = JSON.parse(readFileSync(got, "utf8"));
      expect(seen.args).toEqual([
        "build",
        "--tool-head",
        head,
        "--out",
        "/o",
        "--secrets-stdin",
        "yes",
      ]);
      expect(seen.env).toEqual([]);
      expect(JSON.parse(seen.input)).toEqual(secrets);
      expect(readFileSync(join(store, "seen"), "utf8")).toContain(`--version ${store}`);
      rmSync(got);
      expect(launch({ PREFLIGHT_STATUS: "1" }).status).toBe(1);
      expect(launch({ RUNNING: "false" }).stderr).toMatch(/not a running VM/);
      expect(launch({}, []).status).toBe(2);
      // The request binds the Tart program by digest and the store by its canonical path: another program or store is refused
      // before anything runs, so the stand-in records no call.
      rmSync(join(store, "seen"));
      const other = launch({}, [
        `--exec=${exec}`,
        `--exec-sha256=${"0".repeat(64)}`,
        `--tart-home=${store}`,
      ]);
      expect(other.stderr).toMatch(/not the one the request names; no secret was sent/);
      const loose = join(dir, "loose");
      mkdirSync(loose, { mode: 0o777 });
      chmodSync(loose, 0o777);
      expect(
        launch({}, [`--exec=${exec}`, `--exec-sha256=${digest}`, `--tart-home=${loose}`]).stderr,
      ).toMatch(/not the canonical, task-private folder/);
      expect(existsSync(join(store, "seen"))).toBe(false);
      expect(existsSync(got)).toBe(false);
      // One deadline covers admission: a preflight that stalls, or a READY that comes late, fails and receives no input.
      const stalled = spawnSync(
        "node",
        [launcher, ...lead, "--deadline-ms=1500", "vm1", tool, head, "--out", "/o"],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", PREFLIGHT_STALL_MS: "20000", ...secrets },
          timeout: 15_000,
        },
      );
      expect(stalled.status).toBe(1);
      expect(stalled.stderr).toMatch(/did not finish in time; no secret was sent/);
      const late = spawnSync(
        "node",
        [launcher, ...lead, "--deadline-ms=1500", "vm1", tool, head, "--out", "/o"],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", READY_DELAY_MS: "4000", ...secrets },
          timeout: 15_000,
        },
      );
      expect(late.status).not.toBe(0);
      expect(late.stderr).toMatch(/not ready in time; no secret was sent/);
      expect(existsSync(got)).toBe(false);
      // A resume names its set up front, is sent only the three notarization values, and a build that asks for more is refused.
      const { FORK_P12_B64, FORK_P12_PASSWORD, ...notary } = secrets;
      const resumed = spawnSync(
        "node",
        [launcher, ...lead, "--resume=yes", "vm1", tool, head, "--out", "/o"],
        {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", ...notary },
        },
      );
      expect(resumed.status, resumed.stderr).toBe(0);
      const sentOnResume = JSON.parse(readFileSync(got, "utf8"));
      expect(sentOnResume.args).toEqual([
        "build",
        "--tool-head",
        head,
        "--resume",
        "yes",
        "--out",
        "/o",
        "--secrets-stdin",
        "yes",
      ]);
      expect(JSON.parse(sentOnResume.input)).toEqual(notary);
      rmSync(got);
      const noP12 = spawnSync("node", [launcher, ...lead, "vm1", tool, head, "--out", "/o"], {
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", ...notary },
      });
      expect(noP12.stderr).toMatch(/missing FORK_P12_B64/);
      const silent = launch({ NEVER_READY: "1" });
      expect(silent.status).not.toBe(0);
      expect(silent.stderr).toMatch(/never became ready; no secret was sent/);
      expect(existsSync(got)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("admits a tool checkout only when it is clean and at the head the protected launch was given", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-tool-"));
    try {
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
      git("init", "-q");
      writeFileSync(join(dir, "mac.ts"), "x");
      git("add", ".");
      git("commit", "-qm", "tool");
      const head = git("rev-parse", "HEAD");
      expect(() => checkTool(dir, head)).not.toThrow();
      expect(() => checkTool(dir, "0".repeat(40))).toThrow(/not at the reviewed head/);
      writeFileSync(join(dir, "mac.ts"), "changed");
      expect(() => checkTool(dir, head)).toThrow(/not clean/);
      // An unreadable checkout is a refusal, never a clean one.
      const plain = mkdtempSync(join(tmpdir(), "fork-mac-plain-"));
      try {
        expect(() => checkTool(plain, head)).toThrow(/git rev-parse failed/);
      } finally {
        rmSync(plain, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("admits only the guest whose home holds the token the protected launch was given", () => {
    const home = mkdtempSync(join(tmpdir(), "fork-mac-home-"));
    try {
      const token = "ab".repeat(16);
      expect(() => checkGuestToken(home, token)).toThrow(/not the provisioned guest/);
      writeFileSync(join(home, ".fork-mac-guest"), `${token}\n`);
      expect(() => checkGuestToken(home, token)).not.toThrow();
      expect(() => checkGuestToken(home, "cd".repeat(16))).toThrow(/not the provisioned guest/);
      expect(() => checkGuestToken(home, "")).toThrow(/not the provisioned guest/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a preflight that holds credentials, so the check the injection waits for is credential-free", () => {
    const r = spawnSync("node", [join(__dirname, "../scripts/fork/mac.ts"), "preflight"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", FORK_P12_B64: "x" },
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/without credentials/);
  });
});
