// Intent: the fork's Mac build signs only in a disposable guest and only the approved patch head, and its team patch
// stays out of ordinary candidates (INF-25 review: shared keychain list, unbound source, ordinary builds blocked).
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegister } from "../scripts/fork/candidate.ts";
import {
  accountHome,
  checkPair,
  checkSource,
  releaseBuildPin,
  requireGuest,
  restoreApp,
} from "../scripts/fork/mac.ts";

describe("the fork's Mac build", () => {
  it("accepts only a virtual Mac whose keychain list holds just its own login keychain, and reads no keychain on a physical one", () => {
    const home = accountHome();
    const login = `    "${home}/Library/Keychains/login.keychain-db"\n`;
    const vm = { status: 0, stdout: "1\n" };
    const ok = { list: { status: 0, stdout: login } };
    const never = () => {
      throw new Error("read a keychain");
    };
    expect(() => requireGuest(() => ({ vm: { status: 0, stdout: "0\n" } }), never)).toThrow(
      /disposable Mac guest/,
    );
    expect(() => requireGuest(() => ({ vm: { status: 1, stdout: "" } }), never)).toThrow(
      /disposable Mac guest/,
    );
    const work = `${login}    "${home}/Library/Keychains/work.keychain-db"\n`;
    expect(() => requireGuest(() => ({ vm, ...ok, list: { status: 0, stdout: work } }))).toThrow(
      /more than its own login keychain/,
    );
    expect(() =>
      requireGuest(() => ({ vm, ...ok, list: { status: 0, stdout: "" } })),
    ).not.toThrow();
    expect(() => requireGuest(() => ({ vm, ...ok, list: { status: 1, stdout: login } }))).toThrow(
      /could not be read/,
    );
    expect(requireGuest(() => ({ vm, ...ok }))).toBe(login.trim());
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
      expect(readFileSync(join(app, "marker"), "utf8")).toBe("kept");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("looks for the login keychain in the account's home, not in a scratch HOME", () => {
    const login = `    "${accountHome()}/Library/Keychains/login.keychain-db"\n`;
    const read = () => ({
      vm: { status: 0, stdout: "1\n" },
      list: { status: 0, stdout: login },
    });
    const saved = process.env.HOME;
    process.env.HOME = "/tmp/scratch-home";
    try {
      expect(requireGuest(read)).toBe(login.trim());
    } finally {
      process.env.HOME = saved;
    }
  });

  it("launches the guest build through tart's own command form, sends secrets only after READY, and sends none after a refusal", () => {
    const dir = mkdtempSync(join(tmpdir(), "fork-mac-guest-"));
    try {
      const launcher = join(__dirname, "../scripts/fork/mac-guest.ts");
      // A stand-in for tart: `exec [-i] <name> <command...>`, with the command being the rest of the line, as tart takes it.
      // A leftover "--" would be run as the command and fail, so the form is exercised, not asserted.
      const exec = join(dir, "tart");
      writeFileSync(
        exec,
        '#!/bin/sh\n[ "$1" = exec ] || exit 64\nshift\n[ "$1" = -i ] && shift\nshift\nexec "$@"\n',
        { mode: 0o755 },
      );
      // The guest's tool checkout: a clean repository whose stand-in mac.ts records what it is given.
      const tool = join(dir, "tool");
      mkdirSync(join(tool, "scripts/fork"), { recursive: true });
      const got = join(dir, "stdin.json");
      writeFileSync(
        join(tool, "scripts/fork/mac.ts"),
        `import { readFileSync, writeFileSync } from "node:fs";
const [command] = process.argv.slice(2);
if (command === "preflight") process.exit(Number(process.env.PREFLIGHT_STATUS ?? 0));
if (process.env.NEVER_READY !== "1") console.log("READY");
else process.exit(0);
writeFileSync(${JSON.stringify(got)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).filter((n) => n.startsWith("FORK_")), input: readFileSync(0, "utf8") }));
`,
      );
      const git = (...a: string[]) =>
        execFileSync("git", a, {
          cwd: tool,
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
      git("add", ".");
      git("commit", "-qm", "tool");
      const head = git("rev-parse", "HEAD");
      const secrets = {
        FORK_P12_B64: "p12",
        FORK_P12_PASSWORD: "pw",
        FORK_NOTARY_P8: "p8",
        FORK_NOTARY_KEY_ID: "kid",
        FORK_NOTARY_ISSUER: "iss",
      };
      const launch = (extra: Record<string, string>, at = head) =>
        spawnSync("node", [launcher, exec, "vm1", tool, at, "--out", "/o"], {
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "", ...extra, ...secrets },
        });
      const ok = launch({});
      expect(ok.status, ok.stderr).toBe(0);
      const seen = JSON.parse(readFileSync(got, "utf8"));
      expect(seen.args).toEqual(["build", "--out", "/o", "--secrets-stdin", "yes"]);
      expect(seen.env).toEqual([]);
      expect(JSON.parse(seen.input)).toEqual(secrets);
      rmSync(got);
      // Each refusal stops before any secret is sent.
      expect(launch({ PREFLIGHT_STATUS: "1" }).status).toBe(1);
      expect(launch({}, "0".repeat(40)).stderr).toMatch(/not at the reviewed head/);
      writeFileSync(join(tool, "scripts/fork/mac.ts"), "// changed\n");
      expect(launch({}).stderr).toMatch(/not clean/);
      git("checkout", "--", ".");
      const silent = launch({ NEVER_READY: "1" });
      expect(silent.stderr).toMatch(/never became ready; no secret was sent/);
      expect(existsSync(got)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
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
