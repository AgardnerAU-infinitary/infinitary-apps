import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type Failure,
  fingerprint,
  generateKey,
  linuxName,
  OFFICIAL_BASE,
  type ReleaseRecord,
  recordDigest,
  type SignedRecord,
  signRecord,
  stageRelease,
  standInPackage,
  verifyRelease,
} from "../scripts/fork/rehearsal.ts";

// INA-124's approved plan, part 2 (the fork update rehearsal): a release from the fork is staged from clean
// approved commits with a signed record, and a record that names an unapproved source, the stale fork default,
// the official origin, a lower release id or a changed package is rejected before it reaches the fork origin.

const FORK_BASE = "https://fork.example.invalid/";
const ENV = {
  GIT_AUTHOR_NAME: "T",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "T",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
let root = "";
let repo = "";
let keyDir = "";
let fingerprintOf = "";
const git = (...a: string[]) =>
  execFileSync("git", a, { cwd: repo, encoding: "utf8", env: { ...process.env, ...ENV } }).trim();
const commit = (file: string, text: string, message: string) => {
  mkdirSync(join(repo, "packaging/linux/updater"), { recursive: true });
  writeFileSync(join(repo, file), text);
  git("add", "-A");
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};

// forkDefault is the stale default branch: it shares no commit with upstream's later work.
let forkDefault = "";
let upstream = "";
let sourceOne = "";
let sourceTwo = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fork-rehearsal-"));
  repo = join(root, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  forkDefault = commit("packaging/linux/updater/infinitary-update", "old\n", "old default");
  upstream = commit("packaging/linux/updater/infinitary-update", "upstream\n", "upstream main");
  sourceOne = commit("a.txt", "one\n", "patch one");
  sourceTwo = commit("a.txt", "two\n", "patch two");
  keyDir = join(root, "key");
  fingerprintOf = generateKey(keyDir).fingerprint;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const only = <T>(list: T[]): T => {
  const item = list[0];
  if (!item) throw new Error("the record carries no artifact");
  return item;
};
const pem = (dir = keyDir) => readFileSync(join(dir, "release-key.pem"), "utf8");

function stage(
  sha: string,
  version: string,
  id: number,
  previous: SignedRecord | null,
  out = join(root, "out"),
) {
  git("checkout", "-q", "--detach", sha);
  const art = standInPackage(repo, sha, version, join(root, `pkg-${id}`));
  return stageRelease({
    repo,
    tree: repo,
    sourceSha: sha,
    upstreamSha: upstream,
    version,
    releaseId: id,
    downloadBase: FORK_BASE,
    artifacts: [
      {
        path: art,
        name: linuxName(version, "x64", "deb"),
        platform: "linux",
        arch: "x64",
        kind: "deb",
        standIn: "source-bound stand-in",
      },
    ],
    previous,
    privateKeyPem: pem(),
    out,
  });
}

const check = (signed: SignedRecord, over: Partial<Parameters<typeof verifyRelease>[0]> = {}) =>
  verifyRelease({
    signed,
    trustedKeys: [fingerprintOf],
    approvedSources: [sourceOne, sourceTwo],
    forkDefaultSha: forkDefault,
    forkBase: FORK_BASE,
    repo,
    allowStandIn: true,
    previous: null,
    ...over,
  });
const codes = (v: { failures: { code: Failure }[] }) => v.failures.map((f) => f.code);
/** Re-signs an edited record with the trusted key, so only the edited fact can fail. */
const resign = (record: ReleaseRecord, dir = keyDir) =>
  signRecord(record, createPrivateKey(pem(dir)));

describe("a staged fork release", () => {
  it("carries a chain of two releases whose second names the first as previous good", () => {
    const one = stage(sourceOne, "0.9.0-alpha.1", 1, null);
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    expect(check(one.signed, { artifactDir: one.dir })).toEqual({ ok: true, failures: [] });
    expect(check(two.signed, { artifactDir: two.dir, previous: one.signed })).toEqual({
      ok: true,
      failures: [],
    });
    expect(two.signed.record.previousGood).toEqual({
      releaseId: 1,
      version: "0.9.0-alpha.1",
      recordDigest: recordDigest(one.signed.record),
    });
    expect(
      readFileSync(join(two.dir, `${linuxName("0.9.0-alpha.2", "x64", "deb")}.sha256`), "utf8"),
    ).toBe(
      `${only(two.signed.record.artifacts).sha256}  ${linuxName("0.9.0-alpha.2", "x64", "deb")}\n`,
    );
  });

  it("refuses a checkout that is dirty, at another commit, or a release folder that exists", () => {
    git("checkout", "-q", "--detach", sourceOne);
    writeFileSync(join(repo, "stray.txt"), "x");
    expect(() => standInPackage(repo, sourceOne, "0.9.0-alpha.1", join(root, "p"))).toThrow(
      /not clean/,
    );
    rmSync(join(repo, "stray.txt"));
    expect(() => standInPackage(repo, sourceTwo, "0.9.0-alpha.1", join(root, "p"))).toThrow(
      /not the approved/,
    );
    stage(sourceOne, "0.9.0-alpha.1", 1, null);
    expect(() => stage(sourceOne, "0.9.0-alpha.1", 1, null)).toThrow(/never overwritten/);
  });

  it("refuses a source that does not descend from the pinned upstream commit", () => {
    git("checkout", "-q", "--detach", forkDefault);
    const art = standInPackage(repo, forkDefault, "0.9.0-alpha.1", join(root, "p"));
    expect(() =>
      stageRelease({
        repo,
        tree: repo,
        sourceSha: forkDefault,
        upstreamSha: upstream,
        version: "0.9.0-alpha.1",
        releaseId: 1,
        downloadBase: FORK_BASE,
        artifacts: [
          {
            path: art,
            name: linuxName("0.9.0-alpha.1", "x64", "deb"),
            platform: "linux",
            arch: "x64",
            kind: "deb",
          },
        ],
        previous: null,
        privateKeyPem: pem(),
        out: join(root, "o"),
      }),
    ).toThrow(/descend/);
  });
});

describe("a release record the fork rejects", () => {
  const first = () => stage(sourceOne, "0.9.0-alpha.1", 1, null);

  it("rejects a record changed after it was signed", () => {
    const { signed } = first();
    const edited: SignedRecord = {
      ...signed,
      record: { ...signed.record, version: "0.9.0-alpha.9" },
    };
    expect(codes(check(edited))).toContain("bad-signature");
  });

  it("rejects a record signed by a key the fork does not trust", () => {
    const { signed } = first();
    const other = join(root, "other");
    generateKey(other);
    expect(codes(check(resign(signed.record, other)))).toEqual(["untrusted-key"]);
    expect(fingerprint(resign(signed.record, other).publicKey)).not.toBe(fingerprintOf);
  });

  it("rejects an unapproved source and the stale fork default as a source or base", () => {
    const { signed } = first();
    expect(codes(check(signed, { approvedSources: [sourceTwo] }))).toEqual(["source-unapproved"]);
    expect(
      codes(
        check(resign({ ...signed.record, sourceSha: forkDefault }), {
          approvedSources: [forkDefault],
        }),
      ),
    ).toContain("source-fork-default");
    expect(codes(check(resign({ ...signed.record, upstreamSha: forkDefault })))).toContain(
      "source-fork-default",
    );
  });

  it("rejects a source that is not on the pinned upstream commit", () => {
    const { signed } = first();
    git("checkout", "-q", "--detach", forkDefault);
    const stray = commit("b.txt", "stray\n", "stray");
    expect(
      codes(check(resign({ ...signed.record, sourceSha: stray }), { approvedSources: [stray] })),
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

  it("rejects a release id that does not rise and a previous good record that is not the pinned one", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    expect(
      codes(check(resign({ ...two.signed.record, releaseId: 1 }), { previous: one.signed })),
    ).toContain("release-not-monotonic");
    expect(
      codes(
        check(two.signed, {
          previous: resign({
            ...one.signed.record,
            releaseId: 1,
            version: "0.9.0-alpha.1",
            artifacts: [{ ...only(one.signed.record.artifacts), size: 1 }],
          }),
        }),
      ),
    ).toContain("previous-mismatch");
    expect(codes(check(two.signed, { previous: undefined }))).toContain("previous-missing");
  });

  it("rejects a previous good record that fails its own check", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    const unapproved = check(two.signed, { previous: one.signed, approvedSources: [sourceTwo] });
    expect(codes(unapproved)).toContain("previous-unverified");
  });

  it("rejects a package that is missing, changed in size or content, or named for another release", () => {
    const { signed, dir } = first();
    const file = join(dir, only(signed.record.artifacts).name);
    writeFileSync(file, readFileSync(file, "utf8").replace("true", "fals"));
    expect(codes(check(signed, { artifactDir: dir }))).toEqual(["artifact-digest"]);
    rmSync(file);
    expect(codes(check(signed, { artifactDir: dir }))).toEqual(["artifact-missing"]);
    const renamed = resign({
      ...signed.record,
      artifacts: [
        { ...only(signed.record.artifacts), name: "infinitary-0.9.0-alpha.1-linux-arm64.deb" },
      ],
    });
    expect(codes(check(renamed))).toEqual(["artifact-name"]);
  });

  it("rejects a stand-in package unless the check allows it, and a release without the platform asked for", () => {
    const { signed } = first();
    expect(codes(check(signed, { allowStandIn: false }))).toEqual(["stand-in-artifact"]);
    expect(codes(check(signed, { platforms: ["linux", "mac"] }))).toEqual(["platform-missing"]);
  });

  it("rejects a version that is not an alpha one", () => {
    const { signed } = first();
    expect(codes(check(resign({ ...signed.record, version: "0.9.0" })))).toContain(
      "version-not-alpha",
    );
  });
});
