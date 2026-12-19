import { execFileSync, spawnSync } from "node:child_process";
import { createHash, createPrivateKey } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type ApprovedPair,
  BUILD_EVIDENCE_FILE,
  type BuildEvidence,
  checkoutsOf,
  type Endings,
  type Failure,
  fingerprint,
  generateKey,
  installArgsMatch,
  installVerified,
  LINUX_TARGETS,
  MAC_TARGET,
  malformed,
  OFFICIAL_BASE,
  type ProbeAnswer,
  type ReleaseRecord,
  readKeyFile,
  readRecord,
  releasePair,
  runUpdater,
  type SignedRecord,
  type StageInput,
  sha256Of,
  signRecord,
  stageRelease,
  standInPackage,
  type Target,
  targetName,
  targetsOf,
  trustedTree,
  verifyRelease,
} from "../scripts/fork/rehearsal.ts";
import { scratchDir } from "./helpers/scratchDirs";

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
  root = scratchDir("fork-rehearsal-");
  repo = join(root, "repo");
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  writeFileSync(
    join(repo, "scripts/linux-recipes.ts"),
    `export const PACKAGE_ENDINGS = ${JSON.stringify(ENDINGS)};\n`,
  );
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
  `infinitary-${version}-linux${ENDINGS[t.arch as "x64" | "arm64"][t.kind as "deb" | "rpm"]}`;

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

/** Real-looking packages and the build evidence for them, as a build step writes it beside the packages. */
function realInput(sha: string, version: string, id: number, previous: SignedRecord | null) {
  const base = input(sha, version, id, previous);
  const artifacts = base.artifacts.map(({ standIn: _s, ...a }) => {
    writeFileSync(a.path, `package bytes of ${a.name}\n`);
    return a;
  });
  const evidence: BuildEvidence = {
    sourceSha: sha,
    upstreamSha: upstream,
    artifacts: artifacts.map((a) => ({
      platform: a.platform,
      arch: a.arch,
      kind: a.kind,
      name: a.name,
      sha256: createHash("sha256").update(readFileSync(a.path)).digest("hex"),
      packaged: { version, downloadBase: FORK_BASE },
    })),
  };
  const evidencePath = join(root, `${id}-evidence.json`);
  writeFileSync(evidencePath, JSON.stringify(evidence));
  const evidenceSha256 = () =>
    createHash("sha256").update(readFileSync(evidencePath)).digest("hex");
  return { ...base, artifacts, evidencePath, evidence, evidenceSha256: evidenceSha256() };
}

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
    const kept = first();
    expect(() => first()).toThrow(/EEXIST/);
    expect(existsSync(join(kept.dir, "release.json"))).toBe(true);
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
      /not the result the build pinned/,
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

  it("stages a real package only with build evidence on the approved source, base and digest", () => {
    const ok = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
    const wrongSource = { ...ok.evidence, sourceSha: sourceTwo };
    const pin = (e: unknown) => {
      writeFileSync(ok.evidencePath, JSON.stringify(e));
      return createHash("sha256").update(JSON.stringify(e)).digest("hex");
    };
    expect(() => stageRelease({ ...ok, evidenceSha256: pin(wrongSource) })).toThrow(
      /no build evidence/,
    );
    const short = { ...ok.evidence, artifacts: ok.evidence.artifacts.slice(1) };
    expect(() => stageRelease({ ...ok, evidenceSha256: pin(short) })).toThrow(/no build evidence/);
    pin(ok.evidence);
    expect(() => stageRelease({ ...ok, evidenceSha256: "0".repeat(64) })).toThrow(
      /not the result the build pinned/,
    );
    expect(() => stageRelease({ ...ok, evidenceSha256: undefined })).toThrow(
      /not the result the build pinned/,
    );
    const { signed, dir } = stageRelease({ ...ok, evidenceSha256: pin(ok.evidence) });
    expect(readFileSync(join(dir, BUILD_EVIDENCE_FILE), "utf8")).toBe(JSON.stringify(ok.evidence));
    expect(check(signed, { artifactDir: dir, allowStandIn: false })).toEqual({
      ok: true,
      failures: [],
    });
    writeFileSync(
      join(dir, BUILD_EVIDENCE_FILE),
      JSON.stringify({ ...ok.evidence, sourceSha: sourceTwo }),
    );
    expect(codes(check(signed, { artifactDir: dir, allowStandIn: false }))).toContain(
      "build-unbound",
    );
    rmSync(join(dir, BUILD_EVIDENCE_FILE));
    expect(codes(check(signed, { artifactDir: dir, allowStandIn: false }))).toContain(
      "build-unbound",
    );
  });

  it("binds the origin and version the packaged updater reads to the record, at staging and at verify", () => {
    // INF-13's finding: both approved sources default to the official origin, so a digest alone proves nothing about it.
    const ok = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
    const pinned = (e: unknown) => {
      writeFileSync(ok.evidencePath, JSON.stringify(e));
      return createHash("sha256").update(JSON.stringify(e)).digest("hex");
    };
    // Each package's own reading is checked: one wrong package among two correct ones is refused.
    const withOne = (index: number, packaged: { version: string; downloadBase: string }) => ({
      ...ok.evidence,
      artifacts: ok.evidence.artifacts.map((a, i) => (i === index ? { ...a, packaged } : a)),
    });
    for (const packaged of [
      { version: "0.9.0-alpha.1", downloadBase: OFFICIAL_BASE },
      { version: "0.9.0-alpha.2", downloadBase: FORK_BASE },
    ])
      for (const index of [0, ok.evidence.artifacts.length - 1])
        expect(() =>
          stageRelease({ ...ok, evidenceSha256: pinned(withOne(index, packaged)) }),
        ).toThrow(/packaged updater reads/);
    const { signed, dir } = stageRelease({ ...ok, evidenceSha256: pinned(ok.evidence) });
    // A release whose own evidence says the packages read the official origin, re-pinned so only that fact fails.
    const text = JSON.stringify(
      withOne(ok.evidence.artifacts.length - 1, {
        version: "0.9.0-alpha.1",
        downloadBase: OFFICIAL_BASE,
      }),
    );
    writeFileSync(join(dir, BUILD_EVIDENCE_FILE), text);
    const digest = createHash("sha256").update(text).digest("hex");
    const repinned = resign({
      ...signed.record,
      artifacts: signed.record.artifacts.map((a) => ({
        ...a,
        build: a.build && { ...a.build, evidenceDigest: digest },
      })),
    });
    const verdict = check(repinned, { artifactDir: dir, allowStandIn: false });
    expect(codes(verdict)).toContain("build-unbound");
    expect(verdict.failures.some((f) => /packaged updater reads/.test(f.detail))).toBe(true);
  });

  it("refuses build evidence that lists one file name twice, so no gate reads an ambiguous row", () => {
    // INF-13's finding: the digest row and the origin row of a package must be the same row.
    const ok = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
    const twice = {
      ...ok.evidence,
      artifacts: [
        ...ok.evidence.artifacts,
        {
          ...ok.evidence.artifacts[0],
          packaged: { version: "0.9.0-alpha.1", downloadBase: OFFICIAL_BASE },
        },
      ],
    };
    writeFileSync(ok.evidencePath, JSON.stringify(twice));
    const pinned = createHash("sha256").update(JSON.stringify(twice)).digest("hex");
    expect(() => stageRelease({ ...ok, evidenceSha256: pinned })).toThrow(/build evidence/);
  });

  it("limits the Linux targets to the chips named, and requires every chip by default", () => {
    // INF-13's finding: an x64 host can build and install only x64 packages, so a native x64 release must be checkable.
    expect(targetsOf(undefined).map((t) => `${t.arch}-${t.kind}`)).toEqual([
      "x64-deb",
      "x64-rpm",
      "arm64-deb",
      "arm64-rpm",
    ]);
    expect(targetsOf(undefined, "x64").map((t) => `${t.arch}-${t.kind}`)).toEqual([
      "x64-deb",
      "x64-rpm",
    ]);
    const x64Only = stageRelease({
      ...input(sourceOne, "0.9.0-alpha.1", 1, null),
      artifacts: input(sourceOne, "0.9.0-alpha.1", 1, null).artifacts.filter(
        (a) => a.arch === "x64",
      ),
    });
    expect(check(x64Only.signed, { targets: targetsOf(undefined, "x64") }).ok).toBe(true);
    expect(codes(check(x64Only.signed))).toEqual(["target-missing", "target-missing"]);
    // A mistyped chip would select no package at all and let a gate pass with nothing to check.
    for (const chips of ["x86", "", "x64,arm"])
      expect(() => targetsOf(undefined, chips)).toThrow(/--chips names/);
  });

  it("lets a recovery release name the last good release while it outranks the failed installed one", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    const recovery = stageRelease(
      input(sourceOne, "0.9.0-alpha.3", 3, one.signed, { installed: two.signed }),
    );
    expect(recovery.signed.record.previousGood?.releaseId).toBe(1);
    const opts = {
      artifactDir: recovery.dir,
      previous: one.signed,
      installed: two.signed,
    };
    expect(check(recovery.signed, opts).ok).toBe(true);
    expect(
      codes(
        check(recovery.signed, {
          ...opts,
          installed: resign({ ...two.signed.record, releaseId: 3 }),
        }),
      ),
    ).toContain("release-not-monotonic");
    expect(
      codes(
        check(recovery.signed, {
          ...opts,
          installed: resign({ ...two.signed.record, version: "0.9.0-alpha.3" }),
        }),
      ),
    ).toContain("version-not-newer");
    expect(() =>
      stageRelease(input(sourceOne, "0.9.0-alpha.2", 3, one.signed, { installed: two.signed })),
    ).toThrow(/does not outrank/);
  });

  it("checks the checkout is clean and approved before any of its code is imported", () => {
    git("checkout", "-q", "--detach", sourceOne);
    expect(trustedTree(repo, approved)).toBe(sourceOne);
    writeFileSync(join(repo, "stray.txt"), "x");
    expect(() => trustedTree(repo, approved)).toThrow(/not clean/);
    rmSync(join(repo, "stray.txt"));
    expect(() => trustedTree(repo, [{ source: sourceTwo, upstream }])).toThrow(
      /not an approved source/,
    );
  });

  it("never replaces a release key", () => {
    expect(() => generateKey(keyDir)).toThrow(/already holds a release key/);
    expect(fingerprint(readFileSync(join(keyDir, "release-key.pub"), "utf8").trim())).toBe(trusted);
  });
});

describe("the publisher key file", () => {
  it("is read when it is a regular file and refused when it is a link to a file elsewhere", () => {
    const kept = join(root, "kept");
    const elsewhere = join(root, "elsewhere.pem");
    mkdirSync(kept);
    writeFileSync(elsewhere, "pem-text");
    writeFileSync(join(kept, "plain.pem"), "pem-text");
    symlinkSync(elsewhere, join(kept, "linked.pem"));
    expect(readKeyFile(join(kept, "plain.pem"))).toBe("pem-text");
    expect(() => readKeyFile(join(kept, "linked.pem"))).toThrow(/not a regular file/);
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

  // Intent: a last good release built in a clone of its own is judged in that clone, not in the release under test's checkout.
  it("judges a last good release in the checkout that holds its source", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    const upstreamOnly = scratchDir("fork-rehearsal-upstream-");
    execFileSync("git", ["init", "-q"], { cwd: upstreamOnly });
    execFileSync("git", ["fetch", "-q", repo, upstream], { cwd: upstreamOnly });
    expect(
      codes(check(two.signed, { previous: one.signed, repos: { [sourceOne]: upstreamOnly } })),
    ).toContain("previous-unverified");
    expect(
      codes(check(two.signed, { previous: one.signed, repos: { [sourceOne]: repo } })),
    ).toEqual([]);
  });

  // Intent: the checkout map is built from records that pass the malformed gate, so a broken record keys nothing.
  it("keys a checkout only by a well-formed record's source", () => {
    const one = first();
    expect(
      checkoutsOf([
        [one.signed, "/clone-1"],
        [null, "/x"],
        [{} as SignedRecord, "/y"],
        [one.signed, undefined],
      ]),
    ).toEqual({
      [sourceOne]: "/clone-1",
    });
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

  it("refuses a malformed last good record and unreadable release files without throwing", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    expect(codes(check(two.signed, { previous: {} as SignedRecord }))).toEqual([
      "previous-unverified",
    ]);
    const art = only(one.signed.record.artifacts);
    rmSync(join(one.dir, art.name));
    mkdirSync(join(one.dir, art.name));
    rmSync(join(one.dir, `${art.name}.sha256`));
    expect(codes(check(one.signed, { artifactDir: one.dir }))).toContain("artifact-missing");
  });

  it("verifies each release with the package names of its own checkout", () => {
    const one = first();
    const other: Endings = { ...ENDINGS, x64: { deb: "-x64.deb", rpm: "-x86_64.rpm" } };
    expect(codes(check(one.signed, { endings: other }))).toEqual(["artifact-name"]);
  });

  it("names exactly the Linux packages and the Mac universal archive, and no other target", () => {
    expect(targetName(MAC_TARGET, "0.9.0-alpha.1", ENDINGS)).toBe(
      "Infinitary-0.9.0-alpha.1-universal.zip",
    );
    expect(
      targetName({ platform: "macos", arch: "arm64", kind: "zip" }, "0.9.0-alpha.1", ENDINGS),
    ).toBeNull();
    expect(
      targetName({ platform: "linux", arch: "universal", kind: "zip" }, "0.9.0-alpha.1", ENDINGS),
    ).toBeNull();
    expect(
      targetName({ platform: "linux", arch: "x64", kind: "zip" }, "0.9.0-alpha.1", ENDINGS),
    ).toBeNull();
  });

  it("does not let a Mac archive of another version or target satisfy the required Mac archive", () => {
    const base = input(sourceOne, "0.9.0-alpha.1", 1, null);
    const mac = (name: string, over: Partial<Target> = {}) => {
      const path = join(root, name);
      writeFileSync(path, "mac stand-in\n");
      return { ...MAC_TARGET, ...over, name, path, standIn: "stand-in" };
    };
    const good = stageRelease({
      ...base,
      artifacts: [...base.artifacts, mac("Infinitary-0.9.0-alpha.1-universal.zip")],
    });
    expect(
      check(good.signed, { artifactDir: good.dir, targets: [...LINUX_TARGETS, MAC_TARGET] }).ok,
    ).toBe(true);
    expect(() =>
      stageRelease({
        ...base,
        artifacts: [...base.artifacts, mac("Infinitary-0.9.0-alpha.2-universal.zip")],
      }),
    ).toThrow(/not the name/);
    expect(() =>
      stageRelease({
        ...base,
        artifacts: [
          ...base.artifacts,
          mac("Infinitary-0.9.0-alpha.1-universal.zip", { arch: "arm64" }),
        ],
      }),
    ).toThrow(/not the name/);
  });

  it("hashes a package larger than a read chunk without holding it whole", () => {
    const big = join(root, "big.bin");
    const chunk = Buffer.alloc(1024 * 1024, 7);
    writeFileSync(big, Buffer.concat([chunk, chunk, Buffer.from("tail")]));
    expect(sha256Of(big)).toBe(
      createHash("sha256").update(chunk).update(chunk).update("tail").digest("hex"),
    );
  });

  it("stops when the project's harness no longer serves a package the way the probe patches it", () => {
    mkdirSync(join(root, "tree/tests/fixtures"), { recursive: true });
    // Only the first of the harness lines the probe patches is present.
    writeFileSync(
      join(root, "tree/tests/fixtures/updater-harness.py"),
      'program = sys.argv[1]\nreturn Answer(bytes.fromhex(case["served"]))\n',
    );
    expect(() =>
      runUpdater({
        tree: join(root, "tree"),
        installed: "0.9.0-alpha.1",
        downloadBase: FORK_BASE,
        cases: [],
      }),
    ).toThrow(/no longer serves/);
  });

  it("hands the installer the verified bytes and digest, and fails closed on anything else", () => {
    const real = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
    const { signed, dir } = stageRelease(real);
    const art = only(signed.record.artifacts.filter((a) => a.arch === "x64" && a.kind === "deb"));
    const seen: { file: string; sha256: string; kind: string; bytes: string }[] = [];
    const install = (file: string, sha256: string, kind: string) => {
      seen.push({ file, sha256, kind, bytes: readFileSync(file, "utf8") });
      return true;
    };
    const verify = {
      signed,
      trustedKeys: [trusted],
      approved,
      forkDefaultSha: forkDefault,
      forkBase: FORK_BASE,
      repo,
      previous: null,
      targets: LINUX_TARGETS,
      endings: ENDINGS,
      artifactDir: dir,
    };
    expect(installVerified({ verify, target: art, observed: "fresh", install }).ok).toBe(true);
    const got = only(seen);
    expect(got.sha256).toBe(art.sha256);
    expect(got.kind).toBe("deb");
    expect(got.bytes).toBe(readFileSync(join(dir, art.name), "utf8"));
    expect(got.file).not.toBe(join(dir, art.name));
    // The installer must confirm: no confirmation, or a throw, is no install.
    expect(
      codes(installVerified({ verify, target: art, observed: "fresh", install: () => false })),
    ).toEqual(["install-unconfirmed"]);
    expect(
      codes(
        installVerified({
          verify,
          target: art,
          observed: "fresh",
          install: () => {
            throw new Error("root refused");
          },
        }),
      ),
    ).toEqual(["install-unconfirmed"]);
    // A target the release does not require is not installed, and a stand-in release never is.
    expect(
      codes(
        installVerified({
          verify: { ...verify, targets: [] },
          target: art,
          observed: "fresh",
          install,
        }),
      ),
    ).toEqual(["target-missing"]);
    const standIn = stage(sourceTwo, "0.9.0-alpha.2", 1, null);
    const standInArt = only(standIn.signed.record.artifacts);
    const before = seen.length;
    expect(
      codes(
        installVerified({
          verify: { ...verify, signed: standIn.signed, artifactDir: standIn.dir },
          target: standInArt,
          observed: "fresh",
          install,
        }),
      ),
    ).toContain("stand-in-artifact");
    writeFileSync(join(dir, art.name), "changed\n");
    expect(installVerified({ verify, target: art, observed: "fresh", install }).ok).toBe(false);
    expect(seen).toHaveLength(before);
  });

  it("refuses a malformed, foreign or unverifiable installed record instead of dropping the recovery floor", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    const recovery = stageRelease(
      input(sourceOne, "0.9.0-alpha.3", 3, one.signed, { installed: two.signed }),
    );
    const opts = { artifactDir: recovery.dir, previous: one.signed };
    expect(codes(check(recovery.signed, { ...opts, installed: {} as SignedRecord }))).toEqual([
      "installed-unverified",
    ]);
    const other = join(root, "other");
    generateKey(other);
    const foreign = resign(two.signed.record, other);
    expect(codes(check(recovery.signed, { ...opts, installed: foreign }))).toEqual([
      "installed-unverified",
    ]);
    expect(() =>
      stageRelease(
        input(sourceOne, "0.9.0-alpha.3", 3, one.signed, { installed: {} as SignedRecord }),
      ),
    ).toThrow(/installed record is malformed/);
    expect(() =>
      stageRelease(input(sourceOne, "0.9.0-alpha.3", 3, one.signed, { installed: foreign })),
    ).toThrow(/not signed by this release key/);
  });

  it("refuses unreadable or malformed evidence, and a record with a null build, without throwing", () => {
    const { signed, dir } = stageRelease(
      (() => {
        const r = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
        return r;
      })(),
    );
    const real = { artifactDir: dir, allowStandIn: false };
    writeFileSync(join(dir, BUILD_EVIDENCE_FILE), "{not json");
    expect(codes(check(signed, real))).toContain("build-unbound");
    const nulled = {
      ...signed,
      record: {
        ...signed.record,
        artifacts: signed.record.artifacts.map((a) => ({ ...a, build: null })),
      },
    };
    expect(codes(check(nulled as unknown as SignedRecord, real))).toEqual(["malformed"]);
    const art = only(signed.record.artifacts);
    rmSync(join(dir, art.name));
    symlinkSync(join(root, "nowhere"), join(dir, art.name));
    expect(codes(check(signed, real))).toContain("artifact-missing");
  });

  it("checks the last good record without the package names of the release under test", () => {
    const alt: Endings = { ...ENDINGS, x64: { deb: "-x64.deb", rpm: "-x64.rpm" } };
    const one = first();
    const base = input(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    const renamed = base.artifacts.map((a) => {
      const name = `infinitary-0.9.0-alpha.2-linux${alt[a.arch as "x64" | "arm64"][a.kind as "deb" | "rpm"]}`;
      return { ...a, name };
    });
    const two = stageRelease({ ...base, artifacts: renamed, endings: alt });
    expect(check(two.signed, { previous: one.signed, endings: alt, artifactDir: two.dir })).toEqual(
      {
        ok: true,
        failures: [],
      },
    );
  });

  it("installs over the release the target reports, and only over a fresh target when none is installed", () => {
    const one = stageRelease(realInput(sourceOne, "0.9.0-alpha.1", 1, null));
    const two = stageRelease(realInput(sourceTwo, "0.9.0-alpha.2", 2, one.signed));
    const art = only(
      two.signed.record.artifacts.filter((a) => a.arch === "x64" && a.kind === "deb"),
    );
    const verify = {
      signed: two.signed,
      trustedKeys: [trusted],
      approved,
      forkDefaultSha: forkDefault,
      forkBase: FORK_BASE,
      repo,
      previous: one.signed,
      targets: LINUX_TARGETS,
      endings: ENDINGS,
      artifactDir: two.dir,
    };
    const calls: string[] = [];
    const install = (file: string) => {
      calls.push(file);
      return true;
    };
    const run = (over: object, observed: { version: string } | "fresh") =>
      installVerified({ verify: { ...verify, ...over }, target: art, observed, install });
    expect(run({ installed: one.signed }, { version: "0.9.0-alpha.1" }).ok).toBe(true);
    // The target reports another version than the record names, or a record is omitted: no install.
    expect(codes(run({ installed: one.signed }, { version: "0.9.0-alpha.5" }))).toEqual([
      "installed-mismatch",
    ]);
    expect(codes(run({}, { version: "0.9.0-alpha.1" }))).toEqual(["installed-mismatch"]);
    expect(codes(run({ installed: one.signed }, "fresh"))).toEqual(["installed-mismatch"]);
    expect(calls).toHaveLength(1);
  });

  it("refuses a parser-invalid origin and matching-digest malformed evidence without throwing", () => {
    const one = first();
    const bad = resign({ ...one.signed.record, downloadBase: "https://1.2.3.256/" });
    expect(codes(check(bad))).toEqual(["malformed"]);
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    expect(codes(check(two.signed, { previous: bad }))).toEqual(["previous-unverified"]);
    expect(codes(check(two.signed, { previous: one.signed, installed: bad }))).toEqual([
      "installed-unverified",
    ]);
    expect(() =>
      stageRelease(
        input(sourceOne, "0.9.0-alpha.9", 1, null, { downloadBase: "https://1.2.3.256/" }),
      ),
    ).toThrow(/https origin/);

    const real = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
    const { signed, dir } = stageRelease({ ...real, out: join(root, "out3") });
    const text = '{"bad":1}';
    writeFileSync(join(dir, BUILD_EVIDENCE_FILE), text);
    const digest = createHash("sha256").update(text).digest("hex");
    const pinned = resign({
      ...signed.record,
      artifacts: signed.record.artifacts.map((a) => ({
        ...a,
        build: a.build && { ...a.build, evidenceDigest: digest },
      })),
    });
    const verdict = check(pinned, { artifactDir: dir, allowStandIn: false });
    expect(verdict.failures.map((f) => f.detail).every((d) => /cannot be read/.test(d))).toBe(true);
    expect(codes(verdict)).toContain("build-unbound");
  });

  it("refuses a digest wrapped in an array or object instead of coercing it to a string", () => {
    const real = realInput(sourceOne, "0.9.0-alpha.1", 1, null);
    const { signed, dir } = stageRelease({ ...real, out: join(root, "out-wrapped") });
    const wrap = (v: string) => [v] as unknown as string;
    const art = only(signed.record.artifacts);
    const unsigned = (record: object) => ({ ...signed, record }) as unknown as SignedRecord;
    for (const record of [
      { ...signed.record, sourceSha: wrap(sourceOne) },
      { ...signed.record, upstreamSha: wrap(upstream) },
      {
        ...signed.record,
        artifacts: [{ ...art, build: { ...art.build, sourceSha: wrap(sourceOne) } }],
      },
      {
        ...signed.record,
        artifacts: [{ ...art, build: { ...art.build, evidenceDigest: wrap(art.sha256) } }],
      },
      {
        ...signed.record,
        previousGood: { releaseId: 1, version: "0.9.0-alpha.0", recordDigest: wrap(art.sha256) },
      },
    ])
      expect(codes(check(unsigned(record)))).toEqual(["malformed"]);
    // The same through the build evidence file the release carries.
    const evidence: BuildEvidence = JSON.parse(
      readFileSync(join(dir, BUILD_EVIDENCE_FILE), "utf8"),
    );
    for (const bad of [
      { ...evidence, sourceSha: wrap(sourceOne) },
      { ...evidence, artifacts: [{ ...only(evidence.artifacts), sha256: wrap(art.sha256) }] },
    ]) {
      const text = JSON.stringify(bad);
      writeFileSync(join(dir, BUILD_EVIDENCE_FILE), text);
      const digest = createHash("sha256").update(text).digest("hex");
      const pinned = resign({
        ...signed.record,
        artifacts: signed.record.artifacts.map((a) => ({
          ...a,
          build: a.build && { ...a.build, evidenceDigest: digest },
        })),
      });
      const verdict = check(pinned, { artifactDir: dir, allowStandIn: false });
      expect(codes(verdict)).toContain("build-unbound");
      expect(verdict.failures.some((f) => /cannot be read/.test(f.detail))).toBe(true);
    }
  });

  it("reads an absent, unreadable or null record as a refusal, never as an omitted one", () => {
    const one = first();
    const file = join(root, "installed.json");
    expect(readRecord(join(root, "missing.json"))).toEqual({});
    writeFileSync(file, "null");
    expect(readRecord(file)).toEqual({});
    writeFileSync(file, "[1");
    expect(readRecord(file)).toEqual({});
    writeFileSync(file, JSON.stringify(one.signed));
    expect(readRecord(file)).toEqual(one.signed);
  });

  it("refuses through the command line a supplied checkpoint or installed record that cannot be read", () => {
    const one = first();
    const two = stage(sourceTwo, "0.9.0-alpha.2", 2, one.signed);
    git("checkout", "-q", "--detach", sourceTwo);
    const cli = (args: string[]) =>
      spawnSync(
        process.execPath,
        [join(import.meta.dirname, "../scripts/fork/rehearsal.ts"), ...args],
        { encoding: "utf8" },
      );
    const common = [
      "--approved",
      approved.map((p) => `${p.source}:${p.upstream}`).join(","),
      "--tree",
      repo,
      "--trusted",
      trusted,
      "--fork-default",
      forkDefault,
      "--base",
      FORK_BASE,
      "--allow-stand-in",
      "true",
    ];
    const prev = join(root, "one.json");
    writeFileSync(prev, JSON.stringify(one.signed));
    const release = ["verify", "--release", two.dir, "--previous", prev];
    expect(cli([...release, ...common]).status).toBe(0);
    for (const [name, text] of [
      ["null.json", "null"],
      ["broken.json", "{"],
    ] as const) {
      const bad = join(root, name);
      writeFileSync(bad, text);
      const withInstalled = cli([...release, "--installed", bad, ...common]);
      expect(withInstalled.status).toBe(1);
      expect(withInstalled.stdout).toContain("installed-unverified");
      const withPrevious = cli(["verify", "--release", two.dir, "--previous", bad, ...common]);
      expect(withPrevious.status).toBe(1);
      expect(withPrevious.stdout).toContain("previous-unverified");
    }
    const gone = cli([
      "verify",
      "--release",
      two.dir,
      "--previous",
      prev,
      "--installed",
      join(root, "gone.json"),
      ...common,
    ]);
    expect(gone.status).toBe(1);
    expect(gone.stdout).toContain("installed-unverified");
  });

  it("accepts a probe install only when the root installer got the package digest and kind", () => {
    const sha = "a".repeat(64);
    const ran = (over: Partial<ProbeAnswer["installs"][number]>): ProbeAnswer => ({
      code: 0,
      out: "",
      opened: [],
      proxies: [],
      installs: [{ sha256: sha, said: sha, kind: "deb", ...over }],
    });
    expect(installArgsMatch(ran({}), sha, "deb")).toBe(true);
    expect(installArgsMatch(ran({ said: "b".repeat(64) }), sha, "deb")).toBe(false);
    expect(installArgsMatch(ran({ kind: "rpm" }), sha, "deb")).toBe(false);
    expect(installArgsMatch(ran({ sha256: "b".repeat(64) }), sha, "deb")).toBe(false);
    expect(installArgsMatch({ ...ran({}), installs: [] }, sha, "deb")).toBe(false);
  });

  it("rejects a version that is not an alpha one", () => {
    const { signed } = first();
    expect(codes(check(resign({ ...signed.record, version: "0.9.0" })))).toContain(
      "version-not-alpha",
    );
  });
});

// INF-42's plan, part 3: the real release names its source by the approved pair, never by a tree name.
describe("a real release names its approved pair", () => {
  const a = "a".repeat(40);
  const b = "b".repeat(40);
  const c = "c".repeat(40);
  const approved: ApprovedPair[] = [
    { source: a, upstream: b },
    { source: c, upstream: b },
  ];
  it("finds the clean checkout of exactly that source", () => {
    expect(releasePair("/work", `${c}:${b}`, approved)).toEqual({
      tree: `/work/clean/${c}`,
      pair: { source: c, upstream: b },
    });
  });
  it("refuses a tree name, a short sha, a pair that is not approved and a source on another base", () => {
    for (const text of [
      "s1",
      `${a}`,
      `${a.slice(1)}:${b}`,
      `${a}:${c}`,
      `${b}:${b}`,
      `${a}:${b}:${c}`,
    ])
      expect(() => releasePair("/work", text, approved)).toThrow(/--pair is|not an approved/);
  });
});
