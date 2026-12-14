import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ApprovedPair,
  type Endings,
  type Failure,
  fingerprint,
  generateKey,
  LINUX_TARGETS,
  malformed,
  OFFICIAL_BASE,
  type ReleaseRecord,
  type SignedRecord,
  type StageInput,
  signRecord,
  stageRelease,
  standInPackage,
  type Target,
  verifyRelease,
} from "../scripts/fork/rehearsal.ts";

// INA-124's approved plan, part 2 (the fork update rehearsal): a fork release is staged from a clean approved
// source with a signed record, and a record that names an unapproved source or base, the stale fork default,
// the official origin, a release chain that drops or reorders its last good release, or a changed package is
// rejected before it reaches the fork origin. The updater's own checks belong to upstream's tests.

const FORK_BASE = "https://fork.example.invalid/";
// Typed from docs/linux-packages.md (the package endings each release publishes), not read from the code under test.
const ENDINGS: Endings = {
  x64: { deb: "-amd64.deb", rpm: "-x86_64.rpm" },
  arm64: { deb: "-arm64.deb", rpm: "-aarch64.rpm" },
};
const ENV = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
let root = "";
let repo = "";
let keyDir = "";
let trusted = "";
const git = (...a: string[]) =>
  execFileSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env, ...ENV } }).trim();
const commit = (file: string, text: string, message: string) => {
  mkdirSync(join(repo, "packaging/linux/updater"), { recursive: true });
  writeFileSync(join(repo, file), text);
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

// forkDefault is the stale default branch: upstream's later work sits above it.
let forkDefault = "";
let upstream = "";
let sourceOne = "";
let sourceTwo = "";
let approved: ApprovedPair[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fork-rehearsal-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  forkDefault = commit("packaging/linux/updater/infinitary-update", "old\n", "old default");
  upstream = commit("packaging/linux/updater/infinitary-update", "upstream\n", "upstream main");
  sourceOne = commit("a.txt", "one\n", "patch one");
  sourceTwo = commit("a.txt", "two\n", "patch two");
  approved = [
    { source: sourceOne, upstream },
    { source: sourceTwo, upstream },
  ];
  keyDir = join(root, "key");
  trusted = generateKey(keyDir).fingerprint;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const only = <T>(list: T[]): T => {
  const item = list[0];
  if (!item) throw new Error("the list is empty");
  return item;
};
const pem = (dir = keyDir) => readFileSync(join(dir, "release-key.pem"), "utf8");
const nameOf = (t: Target, version: string) =>
  `infinitary-${version}-linux${ENDINGS[t.arch][t.kind as "deb" | "rpm"]}`;

function input(
  sha: string,
  version: string,
  id: number,
  previous: SignedRecord | null,
  over: Partial<StageInput> = {},
): StageInput {
  git("checkout", "-q", "--detach", sha);
  const artifacts = LINUX_TARGETS.map((t) => {
    const name = nameOf(t, version);
    return {
      ...t,
      name,
      path: standInPackage(repo, sha, t, version, join(root, `${id}-${name}`)),
      standIn: "stand-in",
    };
  });
  return {
    repo,
    tree: repo,
    sourceSha: sha,
    upstreamSha: upstream,
    approved,
    version,
    releaseId: id,
    downloadBase: FORK_BASE,
    artifacts,
    endings: ENDINGS,
    previous,
    privateKeyPem: pem(),
    out: join(root, "out"),
    ...over,
  };
}
const stage = (sha: string, version: string, id: number, previous: SignedRecord | null) =>
  stageRelease(input(sha, version, id, previous));

const check = (signed: SignedRecord, over: Partial<Parameters<typeof verifyRelease>[0]> = {}) =>
  verifyRelease({
    signed,
    trustedKeys: [trusted],
    approved,
    forkDefaultSha: forkDefault,
    forkBase: FORK_BASE,
    repo,
    previous: null,
    targets: LINUX_TARGETS,
    endings: ENDINGS,
    allowStandIn: true,
    ...over,
  });
const codes = (v: { failures: { code: Failure }[] }) => v.failures.map((f) => f.code);
/** Re-signs an edited record with the trusted key, so only the edited fact can fail. */
const resign = (record: ReleaseRecord, dir = keyDir) =>
  signRecord(record, createPrivateKey(pem(dir)));
const first = () => stage(sourceOne, "0.9.0-alpha.1", 1, null);

describe("a staged fork release", () => {
  it("carries a chain of two releases whose second names the first as previous good", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    expect(check(one.signed, { artifactDir: one.dir })).toEqual({ ok: true, failures: [] });
    expect(check(two.signed, { artifactDir: two.dir, previous: one.signed })).toEqual({
      ok: true,
      failures: [],
    });
    const name = nameOf(only(LINUX_TARGETS), "0.9.0-alpha.2");
    const staged = readFileSync(join(two.dir, name));
    expect(readFileSync(join(two.dir, `${name}.sha256`), "utf8")).toBe(
      `${createHash("sha256").update(staged).digest("hex")}  ${name}\n`,
    );
    expect(two.signed.record.previousGood?.releaseId).toBe(1);
  });

  it("refuses a checkout that is dirty or at another commit, and a release folder that exists", () => {
    git("checkout", "-q", "--detach", sourceOne);
    writeFileSync(join(repo, "stray.txt"), "x");
    expect(() =>
      standInPackage(repo, sourceOne, only(LINUX_TARGETS), "0.9.0-alpha.1", join(root, "p")),
    ).toThrow(/not clean/);
    rmSync(join(repo, "stray.txt"));
    expect(() =>
      standInPackage(repo, sourceTwo, only(LINUX_TARGETS), "0.9.0-alpha.1", join(root, "p")),
    ).toThrow(/not the approved/);
    first();
    expect(() => first()).toThrow(/never overwritten/);
  });

  it("refuses a source that is approved only on another base, or does not descend from its upstream", () => {
    expect(() =>
      stageRelease(
        input(sourceOne, "0.9.0-alpha.1", 1, null, {
          approved: [{ source: sourceOne, upstream: forkDefault }],
        }),
      ),
    ).toThrow(/not an approved source and base/);
    git("checkout", "-q", "--detach", forkDefault);
    const stray = commit("b.txt", "stray\n", "stray");
    expect(() =>
      stageRelease(
        input(stray, "0.9.0-alpha.1", 1, null, { approved: [{ source: stray, upstream }] }),
      ),
    ).toThrow(/descend/);
  });

  it("refuses unchecked inputs before it writes anything", () => {
    const outDir = join(root, "out");
    const base = (over: Partial<StageInput>) => () =>
      stageRelease(input(sourceOne, "0.9.0-alpha.1", 1, null, over));
    expect(() => stageRelease(input(sourceOne, "../../etc", 1, null))).toThrow(
      /not an alpha version/,
    );
    expect(base({ downloadBase: "http://fork.example.invalid/" })).toThrow(/https origin/);
    expect(base({ downloadBase: OFFICIAL_BASE })).toThrow(/official origin/);
    const one = input(sourceOne, "0.9.0-alpha.1", 1, null);
    const a = only(one.artifacts);
    expect(() => stageRelease({ ...one, artifacts: [a, a] })).toThrow(/named twice/);
    expect(() => stageRelease({ ...one, artifacts: [{ ...a, name: "../escape.deb" }] })).toThrow(
      /not a release file name/,
    );
    expect(() =>
      stageRelease({
        ...one,
        artifacts: [{ ...a, name: "infinitary-0.9.0-alpha.1-linux-other.deb" }],
      }),
    ).toThrow(/not the name/);
    expect(() => stageRelease({ ...one, artifacts: [{ ...a, standIn: undefined }] })).toThrow(
      /names no build/,
    );
    expect(() => stageRelease({ ...one, releaseId: 2 })).toThrow(/only release 1/);
    expect(existsSync(outDir) ? readdirSync(outDir) : []).toEqual([]);
  });

  it("refuses a later release whose id or version does not rise past the last good release", () => {
    const one = first();
    expect(() => stageRelease(input(sourceTwo, "0.9.0-alpha.2", 1, one.signed))).toThrow(
      /does not rise/,
    );
    expect(() => stageRelease(input(sourceTwo, "0.9.0-alpha.1", 2, one.signed))).toThrow(
      /not newer/,
    );
  });

  it("never replaces a release key", () => {
    expect(() => generateKey(keyDir)).toThrow(/already holds a release key/);
    expect(fingerprint(readFileSync(join(keyDir, "release-key.pub"), "utf8").trim())).toBe(trusted);
  });
});

describe("a release record the fork rejects", () => {
  it("rejects a record changed after it was signed, and one that is malformed without throwing", () => {
    const { signed } = first();
    expect(
      codes(check({ ...signed, record: { ...signed.record, version: "0.9.0-alpha.9" } })),
    ).toContain("bad-signature");
    for (const broken of [
      null,
      {},
      { record: 1 },
      { ...signed, record: { ...signed.record, downloadBase: "nope" } },
      { ...signed, record: { ...signed.record, artifacts: [] } },
    ]) {
      expect(codes(check(broken as unknown as SignedRecord))).toEqual(["malformed"]);
    }
    expect(
      malformed({
        ...signed,
        record: {
          ...signed.record,
          artifacts: [only(signed.record.artifacts), only(signed.record.artifacts)],
        },
      }),
    ).toBe("duplicate artifact names");
  });

  it("rejects a record signed by a key the fork does not trust", () => {
    const { signed } = first();
    const other = join(root, "other");
    generateKey(other);
    expect(codes(check(resign(signed.record, other)))).toEqual(["untrusted-key"]);
  });

  it("rejects a source or base that is not an approved pair, and the stale fork default", () => {
    const { signed } = first();
    expect(
      codes(check(signed, { approved: [{ source: sourceOne, upstream: forkDefault }] })),
    ).toEqual(["source-unapproved"]);
    expect(codes(check(signed, { approved: [{ source: sourceTwo, upstream }] }))).toEqual([
      "source-unapproved",
    ]);
    const onDefault = resign({ ...signed.record, sourceSha: forkDefault });
    expect(codes(check(onDefault, { approved: [{ source: forkDefault, upstream }] }))).toContain(
      "source-fork-default",
    );
    const stale = resign({ ...signed.record, upstreamSha: forkDefault });
    expect(
      codes(check(stale, { approved: [{ source: sourceOne, upstream: forkDefault }] })),
    ).toContain("source-fork-default");
  });

  it("rejects a source that is not on the pinned upstream commit", () => {
    const { signed } = first();
    git("checkout", "-q", "--detach", forkDefault);
    const stray = commit("b.txt", "stray\n", "stray");
    expect(
      codes(
        check(resign({ ...signed.record, sourceSha: stray }), {
          approved: [{ source: stray, upstream }],
        }),
      ),
    ).toEqual(["source-not-on-upstream"]);
  });

  it("rejects the official origin and any other origin than the fork's", () => {
    const { signed } = first();
    expect(
      codes(
        check(resign({ ...signed.record, downloadBase: OFFICIAL_BASE }), {
          forkBase: OFFICIAL_BASE,
        }),
      ),
    ).toContain("official-base");
    expect(
      codes(
        check(resign({ ...signed.record, downloadBase: "https://elsewhere.example.invalid/" })),
      ),
    ).toEqual(["wrong-base"]);
  });

  it("rejects a chain that drops the last good link, does not rise, or names another record", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    const dropped = resign({ ...two.signed.record, previousGood: null });
    expect(codes(check(dropped, { previous: one.signed }))).toEqual(["previous-dropped"]);
    expect(codes(check(two.signed, { previous: null }))).toEqual(["previous-missing"]);
    expect(
      codes(check(resign({ ...two.signed.record, releaseId: 1 }), { previous: one.signed })),
    ).toContain("release-not-monotonic");
    expect(
      codes(
        check(resign({ ...two.signed.record, version: "0.9.0-alpha.1" }), { previous: one.signed }),
      ),
    ).toContain("version-not-newer");
    const other = resign({
      ...one.signed.record,
      artifacts: [{ ...only(one.signed.record.artifacts), size: 1 }],
    });
    expect(codes(check(two.signed, { previous: other }))).toContain("previous-mismatch");
  });

  it("rejects a last good record that fails its own check", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    expect(
      codes(
        check(two.signed, { previous: one.signed, approved: [{ source: sourceTwo, upstream }] }),
      ),
    ).toContain("previous-unverified");
  });

  it("rejects a package that is changed in size or content, missing, wrongly named or has another published line", () => {
    const { signed, dir } = first();
    const art = only(signed.record.artifacts);
    const file = join(dir, art.name);
    const original = readFileSync(file, "utf8");
    writeFileSync(file, original.replace("true", "fals"));
    expect(codes(check(signed, { artifactDir: dir }))).toEqual(["artifact-digest"]);
    writeFileSync(file, `${original}x`);
    expect(codes(check(signed, { artifactDir: dir }))).toEqual([
      "artifact-size",
      "artifact-digest",
    ]);
    writeFileSync(file, original);
    writeFileSync(`${file}.sha256`, `${"0".repeat(64)}  ${art.name}\n`);
    expect(codes(check(signed, { artifactDir: dir }))).toEqual(["sidecar-mismatch"]);
    rmSync(file);
    expect(codes(check(signed, { artifactDir: dir }))).toContain("artifact-missing");
    const renamed = resign({
      ...signed.record,
      artifacts: [
        { ...art, name: "infinitary-0.9.0-alpha.1-linux-other.deb" },
        ...signed.record.artifacts.slice(1),
      ],
    });
    expect(codes(check(renamed))).toContain("artifact-name");
  });

  it("rejects a stand-in unless allowed, a real package with no recorded build, and a missing target", () => {
    const { signed } = first();
    expect(codes(check(signed, { allowStandIn: false }))).toEqual(
      Array(LINUX_TARGETS.length).fill("stand-in-artifact"),
    );
    const real = resign({
      ...signed.record,
      artifacts: signed.record.artifacts.map(({ standIn: _s, ...a }) => a),
    });
    expect(new Set(codes(check(real)))).toEqual(new Set(["build-unbound"]));
    expect(
      codes(
        check(signed, {
          targets: [...LINUX_TARGETS, { platform: "macos", arch: "arm64", kind: "zip" }],
        }),
      ),
    ).toEqual(["target-missing"]);
  });

  it("rejects a version that is not an alpha one", () => {
    const { signed } = first();
    expect(codes(check(resign({ ...signed.record, version: "0.9.0" })))).toContain(
      "version-not-alpha",
    );
  });
});
