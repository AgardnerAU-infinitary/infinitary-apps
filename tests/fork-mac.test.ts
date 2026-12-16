// Intent: the fork's Mac build signs only in a disposable guest and only the approved patch head, and its team patch
// stays out of ordinary candidates (INF-25 review: shared keychain list, unbound source, ordinary builds blocked).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { loadRegister } from "../scripts/fork/candidate.ts";
import {
  buildApp,
  buildChildEnv,
  checkGuestToken,
  checkNoOverlap,
  checkPair,
  checkSource,
  checkTool,
  cleanEnv,
  finishRelease,
  flags,
  importCertificates,
  listScratchKeychain,
  makeScratchHome,
  prepareGateTree,
  readJournal,
  reclaimKeychain,
  recordCompletion,
  recordedKeychain,
  recoverUnderLease,
  releaseBuildPin,
  releasePaths,
  requireGuest,
  restoreApp,
  runAndRetire,
  securityFailure,
  securityProblem,
  withModcacheRw,
} from "../scripts/fork/mac.ts";
import { prepareRecipient } from "../src/core/secrets/recipient.ts";
import { scratchDir } from "./helpers/scratchDirs";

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
    const dir = scratchDir("fork-mac-pair-");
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
    const dir = scratchDir("fork-mac-");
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
    const dir = scratchDir("fork-mac-feed-");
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
      // The feed generator loads nothing from a build copy, so it runs with no copy beside it.
      const feed = (version: string, out: string) =>
        spawnSync("node", [join(real, "scripts/fork/mac-feed.ts"), zip, version, out], {
          encoding: "utf8",
          cwd: dir,
        });
      const ok = feed("0.8.18-alpha.1001", join(dir, "feeds"));
      expect(ok.status, ok.stderr).toBe(0);
      const text = readFileSync(join(dir, "feeds/alpha-mac.yml"), "utf8");
      const staged = JSON.parse(text);
      expect(staged.version).toBe("0.8.18-alpha.1001");
      expect(staged.files[0].sha512).toBe(createHash("sha512").update(bytes).digest("base64"));
      expect(staged.files[0].size).toBe(bytes.length);
      expect(staged.files[0].url).toBe(
        "https://nuc.tail90f56f.ts.net:10000/releases/v0.8.18-alpha.1001/Infinitary-0.8.18-alpha.1001-universal.zip",
      );
      expect(staged.path).toBe(staged.files[0].url);
      // The app's own `macFeed`, run from the work copy with the fork origin compiled in, writes these same bytes.
      const reference = spawnSync(
        "node",
        [
          "--input-type=module",
          "-e",
          `const { openModuleRunner, REPO_ROOT } = await import(${JSON.stringify(pathToFileURL(join(root, "scripts/moduleRunner.ts")).href)});
const modules = await openModuleRunner();
const { macFeed } = await modules.import(REPO_ROOT + "/src/core/update/releaseFeeds.ts");
process.stdout.write(macFeed({ version: "0.8.18-alpha.1001", zip: { asset: ${JSON.stringify(basename(zip))}, size: ${bytes.length}, sha512: ${JSON.stringify(staged.sha512)} } }));
await modules.close();`,
        ],
        { encoding: "utf8" },
      );
      expect(reference.status, reference.stderr).toBe(0);
      expect(text).toBe(reference.stdout);
      const bad = feed("not-a-version", join(dir, "other"));
      expect(bad.status).not.toBe(0);
      expect(existsSync(join(dir, "other/alpha-mac.yml"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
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

  it("stops the notarizer before any Apple call when its key, archive or source is missing, with a stand-in xcrun that must never run", () => {
    const dir = scratchDir("fork-mac-notary-");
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

  it("hands the shared notarizer the one journal snapshot it admitted and never submit, whether the journal vanishes or is replaced afterwards", () => {
    const dir = scratchDir("fork-mac-vanish-");
    try {
      const real = join(__dirname, "..");
      const source = join(dir, "source");
      mkdirSync(join(source, "scripts"), { recursive: true });
      const journal = join(dir, "j.json");
      const zip = join(dir, "a.zip");
      const key = join(dir, "key.p8");
      writeFileSync(zip, "x");
      writeFileSync(key, "k");
      const log = join(dir, "xcrun.log");
      const xcrun = join(dir, "xcrun");
      writeFileSync(xcrun, `#!/bin/sh\necho "$@" >> "${log}"\nexit 1\n`, { mode: 0o755 });
      const state = {
        upload: zip,
        target: dir,
        sha256: createHash("sha256").update("x").digest("hex"),
        phase: "submitted",
        id: "12345678-1234-1234-1234-123456789abc",
      };
      const admitted = `--admitted=${state.id}:${state.sha256}`;
      const env = {
        PATH: process.env.PATH ?? "",
        APPLE_API_KEY: key,
        APPLE_API_KEY_ID: "kid",
        APPLE_API_ISSUER: "iss",
      };
      const resume = () =>
        spawnSync(
          "node",
          [
            join(real, "scripts/fork/mac-notarize.ts"),
            source,
            zip,
            dir,
            journal,
            xcrun,
            "--resume",
            admitted,
          ],
          {
            encoding: "utf8",
            env: { ...env, TEST_JOURNAL: journal },
          },
        );
      // The real shared notarizer, preceded by a line that removes the journal when it loads: after the wrapper's own check.
      const notarizer = readFileSync(join(real, "scripts/notarize.ts"), "utf8");
      writeFileSync(
        join(source, "scripts/notarize.ts"),
        `import { rmSync } from "node:fs";\nif (process.env.TEST_VANISH) rmSync(process.env.TEST_JOURNAL!, { force: true });\n${notarizer.replace(
          "export async function notarizeArtifact(",
          "async function realNotarizeArtifact(",
        )}\nexport async function notarizeArtifact(a: any, b: any) {\n  if (process.env.TEST_LOSE) rmSync(a.journal, { force: true });\n  if (process.env.TEST_REPLACE) writeFileSync(process.env.TEST_JOURNAL!, JSON.stringify({ ...JSON.parse(process.env.TEST_REPLACE), id: "99999999-9999-9999-9999-999999999999" }));\n  return realNotarizeArtifact(a, b);\n}\n`,
      );
      writeFileSync(journal, JSON.stringify(state));
      const vanished = spawnSync(
        "node",
        [
          join(real, "scripts/fork/mac-notarize.ts"),
          source,
          zip,
          dir,
          journal,
          xcrun,
          "--resume",
          admitted,
        ],
        { encoding: "utf8", env: { ...env, TEST_JOURNAL: journal, TEST_VANISH: "1" } },
      );
      expect(vanished.status).not.toBe(0);
      // The snapshot was taken before the journal went: Apple is asked about that submission and nothing is submitted.
      expect(readFileSync(log, "utf8")).toContain(state.id);
      expect(readFileSync(log, "utf8")).not.toContain("submit");
      expect(JSON.parse(readFileSync(journal, "utf8"))).toEqual(state);
      // A journal that is not the submission the build admitted, such as one replaced between its admission and this start, is
      // refused before any Apple request and is left as it is.
      rmSync(log, { force: true });
      const swapped = { ...state, id: "88888888-8888-8888-8888-888888888888" };
      writeFileSync(journal, JSON.stringify(swapped));
      const refused = spawnSync(
        "node",
        [
          join(real, "scripts/fork/mac-notarize.ts"),
          source,
          zip,
          dir,
          journal,
          xcrun,
          "--resume",
          admitted,
        ],
        { encoding: "utf8", env: { ...env, TEST_JOURNAL: journal } },
      );
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toMatch(/not the submission the build admitted/);
      expect(existsSync(log)).toBe(false);
      expect(JSON.parse(readFileSync(journal, "utf8"))).toEqual(swapped);
      // A journal rewritten with another submission ID after the snapshot never becomes the ID asked of Apple or the saved one.
      writeFileSync(journal, JSON.stringify(state));
      const replaced = spawnSync(
        "node",
        [
          join(real, "scripts/fork/mac-notarize.ts"),
          source,
          zip,
          dir,
          journal,
          xcrun,
          "--resume",
          admitted,
        ],
        {
          encoding: "utf8",
          env: { ...env, TEST_JOURNAL: journal, TEST_REPLACE: JSON.stringify(state) },
        },
      );
      expect(replaced.status).not.toBe(0);
      expect(readFileSync(log, "utf8")).toContain(state.id);
      expect(readFileSync(log, "utf8")).not.toContain("99999999");
      expect(JSON.parse(readFileSync(journal, "utf8")).id).toBe(state.id);
      // The working copy lost after the wrapper made it and before the shared notarizer reads it: the notarizer then writes a
      // state with no submission ID, the submit guard refuses, and that state never replaces the saved journal.
      writeFileSync(journal, JSON.stringify(state));
      rmSync(log, { force: true });
      const lost = spawnSync(
        "node",
        [
          join(real, "scripts/fork/mac-notarize.ts"),
          source,
          zip,
          dir,
          journal,
          xcrun,
          "--resume",
          admitted,
        ],
        { encoding: "utf8", env: { ...env, TEST_JOURNAL: journal, TEST_LOSE: "1" } },
      );
      expect(lost.status).not.toBe(0);
      expect(lost.stderr).toMatch(/never submits/);
      expect(existsSync(log)).toBe(false);
      expect(JSON.parse(readFileSync(journal, "utf8"))).toEqual(state);
      expect(existsSync(`${journal}.resume`)).toBe(false);
      // A journal that is there is resumed from its own submission: the notarizer asks Apple about it and never submits, and
      // the progress it kept is the journal afterwards.
      writeFileSync(journal, JSON.stringify(state));
      const resumed = resume();
      expect(resumed.status).not.toBe(0);
      const calls = readFileSync(log, "utf8");
      expect(calls).toContain("12345678-1234-1234-1234-123456789abc");
      expect(calls).not.toContain("submit");
      expect(JSON.parse(readFileSync(journal, "utf8")).id).toBe(state.id);
      expect(existsSync(`${journal}.resume`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hands a clean source's notarizer to xcrun with the key arguments and nothing else, using a stand-in that cannot reach Apple", () => {
    const dir = scratchDir("fork-mac-clean-");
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
        `#!/bin/sh\necho "$@" >> "${log}"\nenv | grep -c '^APPLE_' >> "${log}"\nif [ -e /dev/fd/3 ]; then echo lease >> "${log}"; else echo no-lease >> "${log}"; fi\nexit 1\n`,
        { mode: 0o755 },
      );
      const zip = join(dir, "a.zip");
      const key = join(dir, "key.p8");
      writeFileSync(zip, "x");
      writeFileSync(key, "k");
      // mac.ts starts the wrapper with the signing lease as its fourth stream; an Apple child must still hold it.
      const lease = openSync(join(dir, "lease"), "w");
      const r = spawnSync(
        "node",
        [
          join(real, "scripts/fork/mac-notarize.ts"),
          source,
          zip,
          dir,
          join(dir, "j.json"),
          xcrun,
          "--lease-fd=3",
        ],
        {
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe", lease],
          env: {
            PATH: process.env.PATH ?? "",
            APPLE_API_KEY: key,
            APPLE_API_KEY_ID: "kid",
            APPLE_API_ISSUER: "iss",
          },
        },
      );
      closeSync(lease);
      expect(r.status).not.toBe(0);
      const calls = readFileSync(log, "utf8").trim().split("\n");
      expect(calls[0]).toContain("notarytool submit");
      expect(calls[0]).toContain(`--key ${key} --key-id kid --issuer iss`);
      expect(calls[1]).toBe("0");
      expect(calls[2]).toBe("lease");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("leaves an existing app untouched when the retained journal names another archive, app, digest or submission ID, even when the archive bytes match", () => {
    const dir = scratchDir("fork-mac-restore-");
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
      // Even for the same archive, a journal other than the one admitted under the lease is not resumed.
      write({ upload: zip, target: app, sha256: digest, id, phase: "submitted" });
      expect(() =>
        restoreApp(zip, app, journal, {
          sha256: digest,
          id: "99999999-2222-3333-4444-555555555555",
        }),
      ).toThrow(/changed since it was admitted/);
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
    const dir = realpathSync(scratchDir("fork-mac-guest-"));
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
  exec) shift; I=0; [ "$1" = -i ] && { shift; I=1; }; shift
    # The receiving session only: a stand-in for a guest, or a script, that changes after the preflight.
    if [ $I = 1 ]; then
      [ -f "$TART_HOME/mutate" ] && echo changed >> "$(cat "$TART_HOME/mutate")"
      [ -f "$TART_HOME/other-home" ] && export HOME="$(cat "$TART_HOME/other-home")"
    fi
    exec "$@";;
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
const mine = process.argv.includes("--resume") ? "READY notary" : "READY full";
const other = process.argv.includes("--resume") ? "READY full" : "READY notary";
process.stdout.write(process.env.FRAMES === "wrong-first" ? other + "\\n" + mine + "\\n" : mine + "\\n" + (process.env.FRAMES === "extra" ? other + "\\n" : ""));
const input = readFileSync(0, "utf8");
if (input) writeFileSync(${JSON.stringify(got)}, JSON.stringify({ args: process.argv.slice(2), env: Object.keys(process.env).filter((n) => n.startsWith("FORK_")), input }));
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
      // The provisioned guest holds a token in its account home and runs the reviewed build script; the stand-in tart runs
      // commands here, so this folder is that account's home.
      const token = "ab".repeat(16);
      writeFileSync(join(dir, ".fork-mac-guest"), `${token}\n`);
      const scriptDigest = createHash("sha256")
        .update(readFileSync(join(tool, "scripts/fork/mac.ts")))
        .digest("hex");
      const lead = [
        `--exec=${exec}`,
        `--exec-sha256=${digest}`,
        `--tart-home=${store}`,
        `--guest-token=${token}`,
        `--script-sha256=${scriptDigest}`,
      ];
      const guestEnv = { PATH: process.env.PATH ?? "", HOME: dir };
      const launch = (extra: Record<string, string>, leading = lead) =>
        spawnSync("node", [launcher, ...leading, "vm1", tool, head, "--out", "/o"], {
          encoding: "utf8",
          env: { ...guestEnv, ...extra, ...secrets },
        });
      // mac.ts keeps the last value of a repeated flag, so a forwarded flag may not name one the launcher owns.
      for (const owned of ["--tool-head", "--guest-token", "--resume", "--secrets-stdin"]) {
        const dup = spawnSync(
          "node",
          [launcher, ...lead, "vm1", tool, head, owned, "b".repeat(40), "--out", "/o"],
          {
            encoding: "utf8",
            env: { ...guestEnv, ...secrets },
          },
        );
        expect(dup.status, owned).toBe(1);
        expect(dup.stderr, owned).toContain(
          `${owned} is set by the launcher and cannot be forwarded; no secret was sent`,
        );
        expect(existsSync(got), owned).toBe(false);
      }
      // One grammar at both ends: a name without its dashes, a value-less flag and a repeated name are refused before any guest runs.
      for (const [bad, why] of [
        [["tool-head", "b".repeat(40)], /is not a flag name/],
        [["--out", "/o", "--sneaky"], /not --name value pairs/],
        [["--out", "/o", "--out", "/p"], /is given twice/],
      ] as const) {
        const refused = spawnSync("node", [launcher, ...lead, "vm1", tool, head, ...bad], {
          encoding: "utf8",
          env: { ...guestEnv, ...secrets },
        });
        expect(refused.status, bad.join(" ")).toBe(1);
        expect(refused.stderr, bad.join(" ")).toMatch(why);
        expect(refused.stderr).toContain("no secret was sent");
        expect(existsSync(got), bad.join(" ")).toBe(false);
        expect(existsSync(join(store, "seen")), bad.join(" ")).toBe(false);
      }
      const ok = launch({});
      expect(ok.status, ok.stderr).toBe(0);
      const seen = JSON.parse(readFileSync(got, "utf8"));
      expect(seen.args).toEqual([
        "build",
        "--tool-head",
        head,
        "--guest-token",
        token,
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
        `--exec-sha256=${"0".repeat(64)}`,
        ...lead.filter((a) => !a.startsWith("--exec-sha256")),
      ]);
      expect(other.stderr).toMatch(/not the one the request names; no secret was sent/);
      const loose = join(dir, "loose");
      mkdirSync(loose, { mode: 0o777 });
      chmodSync(loose, 0o777);
      expect(
        launch({}, [`--tart-home=${loose}`, ...lead.filter((a) => !a.startsWith("--tart-home"))])
          .stderr,
      ).toMatch(/not the canonical, task-private folder/);
      expect(existsSync(join(store, "seen"))).toBe(false);
      // The guest and its entry point are checked by other programs before READY counts: a guest without the provisioned
      // token, or a build script that is not the reviewed file, is sent nothing even though its build would print READY.
      const wrongGuest = launch({}, [
        `--guest-token=${"cd".repeat(16)}`,
        ...lead.filter((a) => !a.startsWith("--guest-token")),
      ]);
      expect(wrongGuest.stderr).toMatch(
        /this is not the provisioned guest[\s\S]*no secret was sent/,
      );
      const wrongScript = launch({}, [
        `--script-sha256=${"0".repeat(64)}`,
        ...lead.filter((a) => !a.startsWith("--script-sha256")),
      ]);
      expect(wrongScript.stderr).toMatch(
        /the build script is not the reviewed file[\s\S]*no secret was sent/,
      );
      // The receiving session verifies for itself: a guest or script that changes after the preflight passed is sent nothing.
      const macSource = readFileSync(join(tool, "scripts/fork/mac.ts"), "utf8");
      writeFileSync(join(store, "mutate"), join(tool, "scripts/fork/mac.ts"));
      const mutated = launch({});
      writeFileSync(join(tool, "scripts/fork/mac.ts"), macSource);
      rmSync(join(store, "mutate"));
      expect(mutated.status).not.toBe(0);
      expect(mutated.stderr).toMatch(
        /the build script is not the reviewed file[\s\S]*never became ready; no secret was sent/,
      );
      const elsewhere = join(dir, "elsewhere");
      mkdirSync(elsewhere);
      writeFileSync(join(store, "other-home"), elsewhere);
      const moved = launch({});
      rmSync(join(store, "other-home"));
      expect(moved.status).not.toBe(0);
      expect(moved.stderr).toMatch(
        /this is not the provisioned guest[\s\S]*never became ready; no secret was sent/,
      );
      expect(existsSync(got)).toBe(false);
      // The first complete readiness line decides: a wrong set first is refused even when the right line follows in the same
      // chunk, and a right line followed by another is still sent exactly once.
      const coalesced = launch({ FRAMES: "wrong-first" });
      expect(coalesced.status).toBe(1);
      expect(coalesced.stderr).toMatch(/named a different set of values; no secret was sent/);
      expect(existsSync(got)).toBe(false);
      const extra = launch({ FRAMES: "extra" });
      expect(extra.status, extra.stderr).toBe(0);
      expect(JSON.parse(readFileSync(got, "utf8")).input).toBe(JSON.stringify(secrets));
      rmSync(got);
      expect(existsSync(got)).toBe(false);
      // One deadline covers admission: a preflight that stalls, or a READY that comes late, fails and receives no input.
      const stalled = spawnSync(
        "node",
        [launcher, ...lead, "--deadline-ms=1500", "vm1", tool, head, "--out", "/o"],
        {
          encoding: "utf8",
          env: { ...guestEnv, PREFLIGHT_STALL_MS: "20000", ...secrets },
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
          // The preflight spends most of the one deadline: a READY that fits the build's own 1500 ms is late for the admission.
          env: { ...guestEnv, PREFLIGHT_STALL_MS: "1000", READY_DELAY_MS: "800", ...secrets },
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
          env: { ...guestEnv, ...notary },
        },
      );
      expect(resumed.status, resumed.stderr).toBe(0);
      const sentOnResume = JSON.parse(readFileSync(got, "utf8"));
      expect(sentOnResume.args).toEqual([
        "build",
        "--tool-head",
        head,
        "--guest-token",
        token,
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
        env: { ...guestEnv, ...notary },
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

  it("runs the documented invocation through the real recipient: the staged launcher reaches only the bound Tart stand-in and is sent only the requested fields", async () => {
    const dir = realpathSync(scratchDir("fork-mac-staged-"));
    try {
      const launcher = join(__dirname, "../scripts/fork/mac-guest.ts");
      const store = join(dir, "store");
      mkdirSync(store);
      const exec = join(dir, "tart");
      writeFileSync(
        exec,
        `#!/bin/sh
case "$1" in
  --version) exit 0;;
  get) echo '{"Running": true}'; exit 0;;
  exec) shift; I=0; [ "$1" = -i ] && { shift; I=1; }; shift
    # The receiving session only: a stand-in for a guest, or a script, that changes after the preflight.
    if [ $I = 1 ]; then
      [ -f "$TART_HOME/mutate" ] && echo changed >> "$(cat "$TART_HOME/mutate")"
      [ -f "$TART_HOME/other-home" ] && export HOME="$(cat "$TART_HOME/other-home")"
    fi
    exec "$@";;
esac
exit 64
`,
        { mode: 0o755 },
      );
      const tool = join(dir, "tool");
      mkdirSync(join(tool, "scripts/fork"), { recursive: true });
      const got = join(dir, "got.json");
      writeFileSync(
        join(tool, "scripts/fork/mac.ts"),
        `import { readFileSync, writeFileSync } from "node:fs";
if (process.argv[2] === "preflight") process.exit(0);
process.stdout.write("READY notary\\n");
writeFileSync(${JSON.stringify(got)}, JSON.stringify({ home: process.env.TART_HOME, input: readFileSync(0, "utf8"), names: Object.keys(process.env).filter((n) => n.startsWith("FORK_")) }));
`,
      );
      const token = "ab".repeat(16);
      writeFileSync(join(dir, ".fork-mac-guest"), `${token}\n`);
      const digest = (path: string) =>
        createHash("sha256").update(readFileSync(path)).digest("hex");
      // The documented request: node, the launcher as the one file argument, and every other argument a plain value.
      const argv = [
        process.execPath,
        launcher,
        `--exec=${exec}`,
        `--exec-sha256=${digest(exec)}`,
        `--tart-home=${store}`,
        `--guest-token=${token}`,
        `--script-sha256=${digest(join(tool, "scripts/fork/mac.ts"))}`,
        "--resume=yes",
        "vm1",
        tool,
        "a".repeat(40),
        "--out",
        "/o",
      ];
      const names = ["FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"];
      const run = join(dir, "run");
      mkdirSync(run);
      const prepared = await prepareRecipient(
        { argv, cwd: dir, env: Object.fromEntries(names.map((n) => [n, `ref-${n}`])) },
        run,
        process.env.PATH ?? "",
      );
      if ("refused" in prepared) throw new Error(`the recipient refused: ${prepared.refused}`);
      // Only the launcher is a file argument; the Tart program and the store are values, so nothing else is staged.
      expect(prepared.facts.inputs.map((i) => i.path)).toEqual([launcher]);
      const values = Object.fromEntries(names.map((n) => [n, Buffer.from(`v-${n}`)]));
      const result = await prepared.launch(
        values,
        { PATH: process.env.PATH ?? "", HOME: dir },
        () => true,
      );
      expect(result, readFileSync(join(run, "out/stderr"), "utf8")).toEqual({ exitCode: 0 });
      const seen = JSON.parse(readFileSync(got, "utf8"));
      expect(seen.home).toBe(store);
      expect(seen.names).toEqual([]);
      expect(JSON.parse(seen.input)).toEqual(Object.fromEntries(names.map((n) => [n, `v-${n}`])));
      await prepared.dispose();
      // The same staged request, with the script changed or the destination moved after the preflight, is sent nothing.
      const again = async (flag: string, content: string) => {
        rmSync(got, { force: true });
        writeFileSync(join(store, flag), content);
        const folder = join(dir, `run-${flag}`);
        mkdirSync(folder);
        const p = await prepareRecipient(
          { argv, cwd: dir, env: Object.fromEntries(names.map((n) => [n, `ref-${n}`])) },
          folder,
          process.env.PATH ?? "",
        );
        if ("refused" in p) throw new Error(`the recipient refused: ${p.refused}`);
        const r = await p.launch(values, { PATH: process.env.PATH ?? "", HOME: dir }, () => true);
        rmSync(join(store, flag));
        await p.dispose();
        return r;
      };
      const macPath = join(tool, "scripts/fork/mac.ts");
      const original = readFileSync(macPath, "utf8");
      const changedScript = await again("mutate", macPath);
      writeFileSync(macPath, original);
      expect(changedScript).not.toEqual({ exitCode: 0 });
      expect(existsSync(got)).toBe(false);
      const elsewhere = join(dir, "elsewhere");
      mkdirSync(elsewhere);
      expect(await again("other-home", elsewhere)).not.toEqual({ exitCode: 0 });
      expect(existsSync(got)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "darwin")(
    "gives the guest account one signing lease that the kernel drops with its holder, across processes",
    async () => {
      // The lease is a kernel lock (O_EXLOCK, which only macOS has), so it can only be exercised there.
      const dir = scratchDir("fork-mac-lease-");
      try {
        const lease = join(dir, "lease");
        const script = join(dir, "hold.ts");
        const pidFile = join(dir, "child.pid");
        writeFileSync(
          script,
          `import { takeLease, writer } from ${JSON.stringify(join(__dirname, "../scripts/fork/mac.ts"))};
takeLease(process.argv[2]);
// A writer started the way the build starts its own (ditto, security, every run step) leaves a child that outlives the holder.
if (process.argv[3]) writer("/bin/sh", ["-c", "sleep 30 & echo $! > " + process.argv[3]], {}, ["ignore", "ignore", "ignore"]);
console.log("held");
process.stdin.resume();
`,
        );
        const holder = spawn("node", [script, lease, pidFile], {
          stdio: ["pipe", "pipe", "inherit"],
        });
        // The exact child the fixture started, stopped once and only when its pid was read as a real one.
        let child = 0;
        const stopChild = () => {
          if (child > 1) {
            try {
              process.kill(child);
            } catch {}
            child = 0;
          }
        };
        try {
          await new Promise<void>((resolve, reject) => {
            holder.stdout.on("data", (d: Buffer) => d.toString().includes("held") && resolve());
            holder.once("exit", () => reject(new Error("the first holder did not take the lease")));
          });
          // A second process, which could be a recovery or another output folder's build, is refused while it is held.
          const pid = Number(readFileSync(pidFile, "utf8").trim());
          expect(Number.isInteger(pid) && pid > 1).toBe(true);
          child = pid;
          const rival = spawnSync("node", [script, lease], { encoding: "utf8", input: "" });
          expect(rival.status).not.toBe(0);
          expect(rival.stderr).toMatch(/another signing run or recovery holds this guest/);
          // The holder is lost while its writer's child still runs: the child keeps the lease, so no recovery overlaps its writes.
          const gone = new Promise((resolve) => holder.once("exit", resolve));
          holder.kill("SIGKILL");
          await gone;
          const during = spawnSync("node", [script, lease], { encoding: "utf8", input: "" });
          expect(during.status).not.toBe(0);
          expect(during.stderr).toMatch(/another signing run or recovery holds this guest/);
          // With that one child gone the kernel has dropped the lease, so there is no stale owner to judge.
          stopChild();
          let next = spawnSync("node", [script, lease], { encoding: "utf8", input: "" });
          for (let i = 0; next.status !== 0 && i < 30; i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            next = spawnSync("node", [script, lease], { encoding: "utf8", input: "" });
          }
          expect(next.status, next.stderr).toBe(0);
          expect(next.stdout).toContain("held");
        } finally {
          holder.kill("SIGKILL");
          stopChild();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("rereads the scratch folder and the list under the lease, so a run interrupted after the preflight is reclaimed or refused", () => {
    const home = scratchDir("fork-mac-recover-");
    try {
      const calls: string[] = [];
      const check = (leftover?: string) => {
        calls.push(`check:${leftover ?? "none"}`);
        return "";
      };
      // Nothing left: one check of an empty list.
      expect(recoverUnderLease(home, check, () => calls.push("reclaim"))).toBe("");
      expect(calls).toEqual(["check:none"]);
      // The preflight saw no scratch folder; a run interrupted since left one. The lease's own read finds and reclaims it.
      const scratch = join(home, ".fork-mac-scratch");
      mkdirSync(scratch, { mode: 0o700 });
      calls.length = 0;
      recoverUnderLease(home, check, (path) => {
        calls.push(`reclaim:${path}`);
        rmSync(scratch, { recursive: true });
      });
      expect(calls).toEqual([
        `check:${join(scratch, "fork-signing.keychain-db")}`,
        `reclaim:${join(scratch, "fork-signing.keychain-db")}`,
        "check:none",
      ]);
      // A list holding a keychain that is not the scratch one stops before anything is removed.
      mkdirSync(scratch, { mode: 0o700 });
      calls.length = 0;
      expect(() =>
        recoverUnderLease(
          home,
          () => {
            throw new Error("not empty");
          },
          () => calls.push("reclaim"),
        ),
      ).toThrow(/not empty/);
      expect(calls).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps the scratch folder as the record after a failed deletion while removing every credential file, and a retry finishes", () => {
    const home = scratchDir("fork-mac-failed-delete-");
    try {
      const scratch = join(home, ".fork-mac-scratch");
      mkdirSync(join(scratch, "home"), { recursive: true, mode: 0o700 });
      const keychain = join(scratch, "fork-signing.keychain-db");
      for (const f of ["fork-signing.keychain-db", "identity.p12", "notarization.p8", "home/x"])
        writeFileSync(join(scratch, f), "k");
      const stillListed = () => {
        throw new Error("the keychain search list is not empty");
      };
      expect(() => reclaimKeychain(keychain, () => ({ status: 1 }), stillListed)).toThrow(
        /not empty/,
      );
      expect(readdirSync(scratch)).toEqual(["fork-signing.keychain-db"]);
      expect(recordedKeychain(home)).toBe(keychain);
      reclaimKeychain(
        keychain,
        () => ({ status: 0 }),
        () => "",
      );
      expect(existsSync(scratch)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("attempts every credential removal even when one fails, keeps the folder and names what is left", () => {
    const home = scratchDir("fork-mac-stuck-");
    const scratch = join(home, ".fork-mac-scratch");
    try {
      mkdirSync(join(scratch, "home"), { recursive: true, mode: 0o700 });
      for (const f of ["fork-signing.keychain-db", "identity.p12", "notarization.p8", "home/stuck"])
        writeFileSync(join(scratch, f), "k");
      // A folder that cannot be written to cannot lose its file; the files beside it still go.
      chmodSync(join(scratch, "home"), 0o500);
      expect(() =>
        reclaimKeychain(
          join(scratch, "fork-signing.keychain-db"),
          () => ({ status: 0 }),
          () => "",
        ),
      ).toThrow(/home/);
      expect(readdirSync(scratch).sort()).toEqual(["fork-signing.keychain-db", "home"]);
    } finally {
      try {
        chmodSync(join(scratch, "home"), 0o700);
      } catch {}
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("reports a failed list read together with a credential file that could not be removed, and keeps the folder", () => {
    const home = scratchDir("fork-mac-both-");
    const scratch = join(home, ".fork-mac-scratch");
    try {
      mkdirSync(join(scratch, "home"), { recursive: true, mode: 0o700 });
      for (const f of ["fork-signing.keychain-db", "notarization.p8", "home/stuck"])
        writeFileSync(join(scratch, f), "k");
      chmodSync(join(scratch, "home"), 0o500);
      let message = "";
      try {
        reclaimKeychain(
          join(scratch, "fork-signing.keychain-db"),
          () => ({ status: 0 }),
          () => {
            throw new Error("the list could not be read");
          },
        );
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/list could not be read/);
      expect(message).toMatch(/could not be removed.*home/);
      expect(readdirSync(scratch).sort()).toEqual(["fork-signing.keychain-db", "home"]);
    } finally {
      try {
        chmodSync(join(scratch, "home"), 0o700);
      } catch {}
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("keeps the submitted archive when the last log write fails, and the wrapper then resumes the same submission without a submit", () => {
    const dir = scratchDir("fork-mac-finalize-");
    try {
      const real = join(__dirname, "..");
      const source = join(dir, "source");
      mkdirSync(join(source, "scripts"), { recursive: true });
      writeFileSync(
        join(source, "scripts/notarize.ts"),
        readFileSync(join(real, "scripts/notarize.ts")),
      );
      const app = join(dir, "Infinitary.app");
      mkdirSync(app);
      const zip = join(dir, "notarize.zip");
      const journal = join(dir, "notarization.json");
      const key = join(dir, "key.p8");
      writeFileSync(key, "k");
      writeFileSync(zip, "submitted");
      const id = "11111111-2222-3333-4444-555555555555";
      const sha256 = createHash("sha256").update("submitted").digest("hex");
      writeFileSync(
        journal,
        JSON.stringify({ upload: zip, target: app, sha256, id, phase: "submitted" }),
      );
      const notes: string[] = [];
      // The production finalization with a log that is a folder: the write fails, cleanup succeeds, and the run is not complete.
      expect(() =>
        runAndRetire(
          zip,
          () => recordCompletion(dir, "{}\n"),
          () => {},
          (l) => notes.push(l),
        ),
      ).toThrow();
      expect(existsSync(zip)).toBe(true);
      expect(readJournal(zip, app, journal)).toEqual({ sha256, id });
      const xlog = join(dir, "xcrun.log");
      const xcrun = join(dir, "xcrun");
      // Apple reports the original submission Accepted; staple and validate succeed; a submit would fail the run.
      writeFileSync(
        xcrun,
        `#!/bin/sh\necho "$@" >> "${xlog}"\ncase "$1 $2" in\n"notarytool info") echo '{"id":"${id}","status":"Accepted"}';;\n"notarytool submit") exit 1;;\nesac\nexit 0\n`,
        { mode: 0o755 },
      );
      const done = spawnSync(
        "node",
        [
          join(real, "scripts/fork/mac-notarize.ts"),
          source,
          zip,
          app,
          journal,
          xcrun,
          "--resume",
          `--admitted=${id}:${sha256}`,
        ],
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
      expect(done.status, done.stderr).toBe(0);
      const asked = readFileSync(xlog, "utf8");
      expect(asked).not.toMatch(/submit/);
      expect(asked).toContain(`notarytool info ${id}`);
      expect(asked).toContain(`stapler staple ${app}`);
      expect(asked).toContain(`stapler validate ${app}`);
      const kept = JSON.parse(readFileSync(journal, "utf8"));
      expect(kept.id).toBe(id);
      expect(kept.phase).toBe("validated");
      // A completed run with a clean cleanup does retire it.
      runAndRetire(
        zip,
        () => true,
        () => {},
        () => {},
      );
      expect(existsSync(zip)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("puts the whole cleanup reason in the thrown error with the build's own failure, even when the log cannot be written", () => {
    const zip = join(tmpdir(), "fork-mac-never-made.zip");
    let message = "";
    try {
      runAndRetire(
        zip,
        () => {
          throw new Error("the build broke");
        },
        () => {
          throw new Error(
            "the list could not be read; credential files could not be removed: home",
          );
        },
        () => {
          throw new Error("log not writable");
        },
      );
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/list could not be read; credential files could not be removed: home/);
    expect(message).toMatch(/the build also failed: the build broke/);
    expect(message).toMatch(/scratch cleanup failed/);
    expect(message).not.toMatch(/archive could not be removed/);
  });

  it("names a failed archive removal as its own cause, after a successful keychain cleanup", () => {
    const dir = scratchDir("fork-mac-unlink-");
    try {
      // A non-empty folder where the archive should be cannot be removed without recursion.
      const zip = join(dir, "notarize.zip");
      mkdirSync(zip);
      writeFileSync(join(zip, "x"), "x");
      const notes: string[] = [];
      let message = "";
      try {
        runAndRetire(
          zip,
          () => true,
          () => {},
          (l) => notes.push(l),
        );
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/submitted archive could not be removed/);
      expect(message).toMatch(/scratch keychain was removed/);
      expect(message).not.toMatch(/keychain list is not empty/);
      expect(notes.join("\n")).toMatch(/keychain list is empty/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a staged feed, final archive, checksum or working journal that is a dangling link into the scratch folder", () => {
    const home = scratchDir("fork-mac-leaf-");
    try {
      const scratch = join(home, ".fork-mac-scratch");
      mkdirSync(scratch, { mode: 0o700 });
      const out = join(home, "out");
      expect(() => checkNoOverlap(home, releasePaths(out, "0.8.18-alpha.1001"))).not.toThrow();
      mkdirSync(join(out, "feeds"), { recursive: true });
      const leaves = [
        join(out, "feeds", "alpha-mac.yml"),
        join(out, "Infinitary-0.8.18-alpha.1001-universal.zip"),
        join(out, "Infinitary-0.8.18-alpha.1001-universal.zip.sha256"),
        join(out, "notarization.json.resume"),
        join(out, "notarization.json.pending"),
        join(out, "notarization.json.network.jsonl"),
        join(out, "notarization.json.resume.pending"),
        join(out, "notarization.json.resume.network.jsonl"),
      ];
      for (const leaf of leaves) {
        symlinkSync(join(scratch, "not-yet"), leaf);
        expect(() => checkNoOverlap(home, releasePaths(out, "0.8.18-alpha.1001"))).toThrow(
          /inside the guest's scratch folder/,
        );
        rmSync(leaf);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("retires the submitted archive only after cleanup succeeds, so a failed cleanup resumes the original submission", () => {
    const dir = scratchDir("fork-mac-retire-");
    try {
      const app = join(dir, "Infinitary.app");
      const zip = join(dir, "notarize.zip");
      const journal = join(dir, "notarization.json");
      writeFileSync(zip, "submitted");
      const id = "11111111-2222-3333-4444-555555555555";
      const sha256 = createHash("sha256").update("submitted").digest("hex");
      writeFileSync(
        journal,
        JSON.stringify({ upload: zip, target: app, sha256, id, phase: "submitted" }),
      );
      expect(() =>
        runAndRetire(
          zip,
          () => true,
          () => {
            throw new Error("keychain still listed");
          },
          () => {},
        ),
      ).toThrow(/still listed/);
      // The same output is admitted again with the original submission, whose archive is still there.
      expect(readJournal(zip, app, journal)).toEqual({ sha256, id });
      runAndRetire(
        zip,
        () => false,
        () => {},
        () => {},
      );
      expect(existsSync(zip)).toBe(true);
      runAndRetire(
        zip,
        () => true,
        () => {},
        () => {},
      );
      expect(existsSync(zip)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an output that would be created below a link into the scratch folder, and a saved archive or journal that resolves into it", () => {
    const home = scratchDir("fork-mac-nested-");
    try {
      const scratch = join(home, ".fork-mac-scratch");
      mkdirSync(scratch, { mode: 0o700 });
      symlinkSync(scratch, join(home, "via"));
      expect(() => checkNoOverlap(home, [join(home, "via", "new", "out")])).toThrow(
        /inside the guest's scratch folder/,
      );
      const out = join(home, "out");
      mkdirSync(out);
      writeFileSync(join(scratch, "saved.zip"), "z");
      symlinkSync(join(scratch, "saved.zip"), join(out, "notarize.zip"));
      expect(() =>
        checkNoOverlap(home, [out, join(out, "notarization.json"), join(out, "notarize.zip")]),
      ).toThrow(/notarize.zip/);
      expect(readFileSync(join(scratch, "saved.zip"), "utf8")).toBe("z");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses a run whose output, source or tool checkout sits inside the scratch folder, by a link or not, and removes nothing", () => {
    const home = scratchDir("fork-mac-overlap-");
    try {
      const scratch = join(home, ".fork-mac-scratch");
      const out = join(scratch, "out");
      mkdirSync(out, { recursive: true, mode: 0o700 });
      writeFileSync(join(out, "notarization.json"), "{}");
      writeFileSync(join(out, "notarize.zip"), "z");
      expect(() => checkNoOverlap(home, [join(home, "src"), out])).toThrow(
        /inside the guest's scratch folder/,
      );
      const link = join(home, "link");
      symlinkSync(out, link);
      expect(() => checkNoOverlap(home, [link])).toThrow(/inside the guest's scratch folder/);
      expect(() => checkNoOverlap(home, [scratch])).toThrow(/inside/);
      expect(() => checkNoOverlap(home, [join(home, "src"), join(home, "out")])).not.toThrow();
      expect(readFileSync(join(out, "notarization.json"), "utf8")).toBe("{}");
      expect(readFileSync(join(out, "notarize.zip"), "utf8")).toBe("z");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("finds the one private scratch folder a previous run left, and admits no other keychain on the list", () => {
    const home = scratchDir("fork-mac-reclaim-");
    try {
      expect(recordedKeychain(home)).toBeUndefined();
      const scratch = join(home, ".fork-mac-scratch");
      mkdirSync(scratch, { mode: 0o700 });
      const recorded = join(scratch, "fork-signing.keychain-db");
      expect(recordedKeychain(home)).toBe(recorded);
      // A folder others can read or enter is not one this build made: refused, never removed.
      chmodSync(scratch, 0o755);
      expect(() => recordedKeychain(home)).toThrow(/not a private folder/);
      rmSync(scratch, { recursive: true });
      symlinkSync(join(home, "elsewhere"), scratch);
      expect(() => recordedKeychain(home)).toThrow(/not a private folder/);
      const vm = { status: 0, stdout: "1\n" };
      const only = `    "${recorded}"\n`;
      expect(
        requireGuest(() => ({ vm, list: { status: 0, stdout: only } }), undefined, recorded),
      ).toBe(only.trim());
      const mixed = `${only}    "/Users/admin/Library/Keychains/login.keychain-db"\n`;
      expect(() =>
        requireGuest(() => ({ vm, list: { status: 0, stdout: mixed } }), undefined, recorded),
      ).toThrow(/not empty/);
      expect(() => requireGuest(() => ({ vm, list: { status: 0, stdout: only } }))).toThrow(
        /not empty/,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("admits a tool checkout only when it is clean and at the head the protected launch was given", () => {
    const dir = scratchDir("fork-mac-tool-");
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
      const plain = scratchDir("fork-mac-plain-");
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
    const home = scratchDir("fork-mac-home-");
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
  // The failure message is the only text a failed keychain step sends to the build log and the launcher's stderr.
  it("names a fixed cause for a failed keychain step and copies none of the tool's output", () => {
    const echoed = 'import t.p12 -P "p12 \\"secret\\"" -k k3y-pass-0123456789abcdef';
    const known = securityFailure(
      "import /tmp/x.p12 -P x",
      1,
      `security: SecKeychainItemImport: MAC verification failed during PKCS12 import (wrong password?)\n${echoed}`,
    );
    expect(known).toBe(
      'the scratch keychain step "import x.p12" failed (status 1): the PKCS12 integrity check failed (wrong password or damaged file)',
    );
    const unknown = securityFailure("unlock-keychain -p x k", 1, `something new\n${echoed}`);
    expect(unknown).toBe(
      'the scratch keychain step "unlock-keychain" failed (status 1): unrecognised output, discarded',
    );
    for (const [said, cause] of [
      [
        "security: The specified keychain is not a valid keychain file.",
        "the keychain file is not valid",
      ],
      [
        "security: A keychain with the same name already exists.",
        "a keychain with that name already exists",
      ],
      [
        "SecKeychainItemImport: The specified item already exists in the keychain.",
        "the item is already in the keychain",
      ],
      [
        "SecKeychainItemImport: Unable to decode the provided data.",
        "the file could not be decoded",
      ],
    ] as const)
      expect(securityFailure("import /tmp/x -k k", 1, said)).toBe(
        `the scratch keychain step "import x" failed (status 1): ${cause}`,
      );
    // Generic fragments are not diagnostics: an open failure is not reported as a missing file or a decode error.
    expect(securityFailure("import /tmp/x -k k", 1, "security: cannot open the file")).toContain(
      "unrecognised output",
    );
    // A cause word that appears only inside an echoed command line is not evidence of that cause.
    expect(
      securityFailure(
        "import /tmp/x.p12 -P x",
        1,
        'security> import t.p12 -P "MAC verification failed"',
      ),
    ).toContain("unrecognised output");
    for (const message of [known, unknown]) {
      expect(message).not.toContain("secret");
      expect(message).not.toContain("k3y-pass");
    }
  });

  // INF-25: a Developer ID export can already carry the intermediate certificate, so only that import tolerates a duplicate.
  it("tolerates an already-present certificate only where the caller says so", () => {
    const said = "SecKeychainItemImport: The specified item already exists in the keychain.";
    expect(securityProblem("import /tmp/ca.cer -k k", 1, said, true)).toBeUndefined();
    expect(securityProblem("import /tmp/id.p12 -k k", 1, said)).toBe(
      'the scratch keychain step "import id.p12" failed (status 1): the item is already in the keychain',
    );
    expect(
      securityProblem(
        "import /tmp/ca.cer -k k",
        1,
        "SecKeychainItemImport: Unable to decode the provided data.",
        true,
      ),
    ).toContain("could not be decoded");
    expect(
      securityProblem("import /tmp/ca.cer -k k", 0, "1 certificate imported.", true),
    ).toBeUndefined();
    // A near match, or any status other than the tool's 1, is a failure.
    for (const [status, text] of [
      [1, "note: the specified item already exists in the keychain, then it crashed"],
      [1, "SecKeychainItemImport: The specified item already exists in the keychain. Extra"],
      [2, said],
    ] as const)
      expect(securityProblem("import /tmp/ca.cer -k k", status, text, true)).toContain("failed");
    // A child ended by a signal has no status: it fails even when its output holds the duplicate sentence.
    expect(securityProblem("import /tmp/ca.cer -k k", null, said, true)).toContain("status null");
  });

  it("the production import calls tolerate a duplicate only on the intermediate", () => {
    const said = "SecKeychainItemImport: The specified item already exists in the keychain.";
    const run = (failing: "p12" | "cer", status: number | null) => {
      const seen: string[] = [];
      const step = (command: string, tolerate = false) => {
        seen.push(command.split(" ")[1] ?? "");
        const isFailing = command.includes(failing === "p12" ? "id.p12" : "ca.cer");
        const problem = isFailing ? securityProblem(command, status, said, tolerate) : undefined;
        if (problem) throw new Error(problem);
      };
      importCertificates(step, "/s/id.p12", "/s/ca.cer", "/s/k", "pw");
      return seen;
    };
    expect(run("cer", 1)).toHaveLength(2);
    expect(() => run("p12", 1)).toThrow("already in the keychain");
    expect(() => run("cer", null)).toThrow("status null");
  });

  // INF-25: a failed or foreign read writes nothing, so the guest's own list is never replaced.
  it("lists the scratch keychain only when the guest list is still empty or already its own", () => {
    const sets: string[] = [];
    // A real list stores what was set; `stores` false models the tool's silent success when HOME has no Library/Preferences.
    const run = (status: number | null, stdout: string, stores = true) => {
      let stored = stdout;
      return listScratchKeychain(
        () => ({ status, stdout: stored }),
        (c) => {
          sets.push(c);
          if (stores) stored = '    "/s/k.keychain-db"\n';
        },
        "/s/k.keychain-db",
      );
    };
    run(0, "");
    expect(sets).toEqual(['list-keychains -d user -s "/s/k.keychain-db"']);
    sets.length = 0;
    run(0, '    "/s/k.keychain-db"\n');
    expect(sets).toEqual([]);
    for (const [status, out] of [
      [0, '    "/Users/admin/Library/Keychains/login.keychain-db"\n'],
      [0, '    "/s/k.keychain-db"\n    "/other.keychain-db"\n'],
      [1, ""],
      [null, ""],
    ] as const) {
      expect(() => run(status, out)).toThrow("changed or could not be read");
      expect(sets).toEqual([]);
    }
    expect(() => run(0, "", false)).toThrow("was not stored on the guest's keychain search list");
  });

  it("gives the scratch HOME the Preferences folder that the keychain search list is stored in", () => {
    const scratch = scratchDir("fork-home-");
    try {
      const home = makeScratchHome(scratch);
      expect(home).toBe(join(scratch, "home"));
      expect(statSync(join(home, "Library", "Preferences")).isDirectory()).toBe(true);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("asks Go for a writable module cache, so the scratch HOME can be removed after a build", () => {
    expect(withModcacheRw(undefined)).toBe("-modcacherw");
    expect(withModcacheRw("-mod=vendor -modcacherw")).toBe("-mod=vendor -modcacherw");
  });

  it("passes the writable module cache flag to the Go-building child and keeps one copy of it", () => {
    const env = buildChildEnv("/go", "/s/k.keychain-db", "0.8.18-alpha.1001");
    expect(env.GOFLAGS?.split(" ")).toContain("-modcacherw");
    expect(env.PATH?.startsWith("/go/bin:")).toBe(true);
    const before = process.env.GOFLAGS;
    process.env.GOFLAGS = "-mod=vendor -modcacherw";
    try {
      expect(cleanEnv().GOFLAGS).toBe("-mod=vendor -modcacherw");
    } finally {
      if (before === undefined) delete process.env.GOFLAGS;
      else process.env.GOFLAGS = before;
    }
  });

  it("reclaims a read-only Go module cache left by an earlier build without touching what a link points at", () => {
    const home = scratchDir("fork-mac-modcache-");
    const scratch = join(home, ".fork-mac-scratch");
    const outside = join(home, "outside");
    try {
      const mod = join(scratch, "home", "go", "pkg", "mod", "x@v1", "sub");
      mkdirSync(mod, { recursive: true, mode: 0o700 });
      mkdirSync(outside, { mode: 0o500 });
      symlinkSync(outside, join(scratch, "home", "go", "pkg", "mod", "link"));
      writeFileSync(join(scratch, "fork-signing.keychain-db"), "k");
      writeFileSync(join(mod, "f.go"), "package x");
      chmodSync(join(mod, "f.go"), 0o444);
      chmodSync(mod, 0o555);
      chmodSync(join(scratch, "home", "go", "pkg", "mod", "x@v1"), 0o555);
      reclaimKeychain(
        join(scratch, "fork-signing.keychain-db"),
        () => ({ status: 0 }),
        () => "",
      );
      expect(existsSync(scratch)).toBe(false);
      expect(statSync(outside).mode & 0o777).toBe(0o500);
    } finally {
      for (const dir of [
        outside,
        join(scratch, "home", "go", "pkg", "mod", "x@v1"),
        join(scratch, "home", "go", "pkg", "mod", "x@v1", "sub"),
      ]) {
        try {
          chmodSync(dir, 0o700);
        } catch {}
      }
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("names the scratch home, not the keychain, when only the home folder could not be removed", () => {
    const home = scratchDir("fork-mac-homeonly-");
    const scratch = join(home, ".fork-mac-scratch");
    try {
      mkdirSync(join(scratch, "home"), { recursive: true, mode: 0o700 });
      writeFileSync(join(scratch, "fork-signing.keychain-db"), "k");
      writeFileSync(join(scratch, "home", "stuck"), "k");
      chmodSync(join(scratch, "home"), 0o500);
      let message = "";
      try {
        runAndRetire(
          join(home, "notarize.zip"),
          () => false,
          () =>
            reclaimKeychain(
              join(scratch, "fork-signing.keychain-db"),
              () => ({ status: 0 }),
              () => "",
            ),
          () => {},
        );
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/credential files could not be removed.*home/);
      expect(message).not.toMatch(/keychain could not be removed/);
      expect(message).not.toMatch(/search list is not empty/);
    } finally {
      try {
        chmodSync(join(scratch, "home"), 0o700);
      } catch {}
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("hands the Go build, packaging and signature check the scratch environment at the launch boundary", () => {
    const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    buildApp(
      {
        work: "/w",
        app: "/o/Infinitary.app",
        out: "/o",
        version: "0.8.18-alpha.1001",
        bundleVersion: "0.8.18",
        goRoot: "/go",
        keychain: "/s/k.keychain-db",
      },
      (command, args, _cwd, env) => calls.push({ command, args, env }),
    );
    expect(calls.map((c) => c.args[0])).toEqual([
      "scripts/build-tailscale.ts",
      "build",
      "exec",
      "/o/Infinitary.app",
    ]);
    for (const c of calls) {
      expect(c.env.GOFLAGS?.split(" ")).toContain("-modcacherw");
      expect(c.env.CSC_KEYCHAIN).toBe("/s/k.keychain-db");
      expect(c.env.PATH?.startsWith("/go/bin:")).toBe(true);
    }
  });

  it("does not change permissions through a link in the cache path", () => {
    const home = scratchDir("fork-mac-ancestor-");
    const scratch = join(home, ".fork-mac-scratch");
    const outside = join(home, "outside");
    const cache = join(outside, "go", "pkg", "mod", "x@v1");
    try {
      mkdirSync(scratch, { mode: 0o700 });
      mkdirSync(cache, { recursive: true });
      chmodSync(cache, 0o555);
      symlinkSync(outside, join(scratch, "home"));
      writeFileSync(join(scratch, "fork-signing.keychain-db"), "k");
      reclaimKeychain(
        join(scratch, "fork-signing.keychain-db"),
        () => ({ status: 0 }),
        () => "",
      );
      expect(existsSync(scratch)).toBe(false);
      expect(statSync(cache).mode & 0o777).toBe(0o555);
    } finally {
      try {
        chmodSync(cache, 0o700);
      } catch {}
      rmSync(home, { recursive: true, force: true });
    }
  });
});
