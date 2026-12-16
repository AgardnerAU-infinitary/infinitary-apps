/**
 * Fork-only release rehearsal: stages a signed release record for fork test builds, checks it, and drives the
 * package updater of an approved source against the fork's download origin. It pushes nothing, holds no
 * upstream credential and uses only Node, git and python3. The updater verifies an origin and a checksum, not
 * this record, so the supervised path is: `verify` the record and the staged file pair, then hand those exact
 * bytes to the installer (`installVerified`); the updater's own download never chooses them
 * (docs/fork-rehearsal.md).
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isAlphaVersion, isNewerVersion } from "../../src/shared/semver.ts";

/** The maintainers' own download origin. A fork release never names it. */
export const OFFICIAL_BASE = "https://downloads.getinfinitary.com/";

export type Platform = "linux" | "macos";
export type Chip = "x64" | "arm64" | "universal";
export type Kind = "deb" | "rpm" | "zip";
export type Target = { platform: Platform; arch: Chip; kind: Kind };
/** What binds a real package to its approved build: the source and base it was built on, and the evidence file's digest. */
export type Build = { sourceSha: string; upstreamSha: string; evidenceDigest: string };
export type Artifact = Target & {
  name: string;
  sha256: string;
  size: number;
  build?: Build;
  /** Set while the file only stands in for a real package; a handoff of a real release accepts none. */
  standIn?: string;
};
export type PreviousGood = { releaseId: number; version: string; recordDigest: string };
export type ReleaseRecord = {
  schema: 1;
  /** Rises with each release; never reused. */
  releaseId: number;
  version: string;
  sourceSha: string;
  upstreamSha: string;
  downloadBase: string;
  artifacts: Artifact[];
  previousGood: PreviousGood | null;
};
export type SignedRecord = { record: ReleaseRecord; publicKey: string; signature: string };
/** The candidate handoff's exact pair: the approved source and the upstream commit it is built on. */
export type ApprovedPair = { source: string; upstream: string };
/** How a release names a Linux package, read from the release's own approved checkout (scripts/linux-recipes.ts, PACKAGE_ENDINGS). */
export type Endings = Record<"x64" | "arm64", Record<"deb" | "rpm", string>>;
/**
 * What a build's evidence file lists: each artifact's digest and target, the source and base it came from, and the
 * version and download origin each Linux package's own updater carries, read from that package file.
 */
export type BuildEvidence = {
  sourceSha: string;
  upstreamSha: string;
  artifacts: (Target & { name: string; sha256: string; packaged?: { version: string; downloadBase: string } })[];
};
export const BUILD_EVIDENCE_FILE = "build-evidence.json";

/** The four Linux packages the Ubuntu and Fedora updater can pick, one per chip and kind. */
export const LINUX_TARGETS: Target[] = (["x64", "arm64"] as const).flatMap((arch) =>
  (["deb", "rpm"] as const).map((kind) => ({ platform: "linux" as const, arch, kind })),
);
/** The one archive Mac updates read: the universal ZIP, which the builds file lists under both chips. */
export const MAC_TARGET: Target = { platform: "macos", arch: "universal", kind: "zip" };

const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ORIGIN = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?\/$/;
/** The host of an origin the URL parser accepts, or null: the pattern alone admits hosts such as 1.2.3.256. */
export function hostOf(origin: string): string | null {
  try {
    return ORIGIN.test(origin) ? new URL(origin).host : null;
  } catch {
    return null;
  }
}
/** A JSON value is a hex digest only when it is a string of the right length; nothing is coerced to one. */
const isSha = (v: unknown): v is string => typeof v === "string" && SHA.test(v);
const isSha256 = (v: unknown): v is string => typeof v === "string" && SHA256.test(v);
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The one list of supported targets and the exact file name a release gives each, or null for a target no
 * release carries: Linux deb and rpm per chip (the checkout's own endings), and the Mac universal ZIP.
 */
export function targetName(t: Target, version: string, endings: Endings): string | null {
  if (t.platform === "linux" && (t.arch === "x64" || t.arch === "arm64") && (t.kind === "deb" || t.kind === "rpm"))
    return `infinitary-${version}-linux${endings[t.arch][t.kind]}`;
  if (t.platform === "macos" && t.arch === "universal" && t.kind === "zip") return `Infinitary-${version}-universal.zip`;
  return null;
}
const supported = (t: Target): boolean =>
  targetName(t, "0.0.0-alpha.0", { x64: { deb: "", rpm: "" }, arm64: { deb: "", rpm: "" } }) !== null;

/** The private key is read only if it is itself a regular file: a link could lead the signer out of the folder the key is kept in. */
export function readKeyFile(path: string): string {
  // Opened without following a final link and without blocking on a pipe, then checked and read through the one descriptor: no path lookup separates the check from the read.
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new Error(`${path} is not a regular file: the publisher key is read only from the folder it is kept in`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${path} is not a regular file: the publisher key is read only from the folder it is kept in`);
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** The signed bytes: keys in sorted order, so the same record always signs the same way. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export const recordDigest = (record: ReleaseRecord): string =>
  createHash("sha256").update(canonical(record)).digest("hex");

export function fingerprint(publicKeyDer: string): string {
  return createHash("sha256").update(Buffer.from(publicKeyDer, "base64")).digest("hex");
}

/** Makes a key in a folder of its own; an existing key is never replaced, since a record pins its fingerprint. */
export function generateKey(dir: string): { fingerprint: string } {
  const privatePath = join(dir, "release-key.pem");
  const publicPath = join(dir, "release-key.pub");
  if (existsSync(privatePath) || existsSync(publicPath)) throw new Error(`${dir} already holds a release key`);
  mkdirSync(dir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(privatePath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600, flag: "wx" });
  const der = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  writeFileSync(publicPath, `${der}\n`, { flag: "wx" });
  return { fingerprint: fingerprint(der) };
}

export function signRecord(record: ReleaseRecord, privateKey: KeyObject): SignedRecord {
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
  const signature = sign(null, Buffer.from(canonical(record)), privateKey).toString("base64");
  return { record, publicKey, signature };
}

/** A package is read in chunks, never whole, so a native package's size is no memory limit. */
export function sha256Of(file: string): string {
  const hash = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) break;
      hash.update(chunk.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

/** The size of a regular file that is not a link, or null; a folder, a link or a missing file is no package. */
function regularSize(file: string): number | null {
  try {
    const s = lstatSync(file);
    return s.isFile() ? s.size : null;
  } catch {
    return null;
  }
}
function regularText(file: string): string | null {
  try {
    return regularSize(file) === null ? null : readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
/** The digest of a file, or null when it cannot be read. */
function sha256Safe(file: string): string | null {
  try {
    return sha256Of(file);
  } catch {
    return null;
  }
}
const textDigest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A build evidence file with every field read, or null: broken JSON, a wrong shape or an unsupported target. */
export function decodeEvidence(text: string | null): BuildEvidence | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const e = value as BuildEvidence | null;
  if (!e || typeof e !== "object" || !isSha(e.sourceSha) || !isSha(e.upstreamSha)) return null;
  if (!Array.isArray(e.artifacts)) return null;
  const ok = e.artifacts.every(
    (a) =>
      !!a &&
      typeof a === "object" &&
      supported(a) &&
      typeof a.name === "string" &&
      isSha256(a.sha256) &&
      // A Linux package's own updater reading is required; the Mac archive carries none.
      (a.platform !== "linux" || (!!a.packaged && typeof a.packaged.version === "string" && typeof a.packaged.downloadBase === "string")),
  );
  // One row for each file name: with two rows of a name, which one a gate read would decide the answer.
  return ok && new Set(e.artifacts.map((a) => a.name)).size === e.artifacts.length ? e : null;
}
/** What a listed Linux package's own updater reads when it is not the release's version and origin, or null. */
const rowMismatch = (listed: BuildEvidence["artifacts"][number] | undefined, name: string, version: string, downloadBase: string): string | null => {
  if (!listed || listed.platform !== "linux") return null;
  const read = listed.packaged;
  return read && read.version === version && read.downloadBase === downloadBase
    ? null
    : `${name}: its own updater reads ${read?.downloadBase} for ${read?.version}, not the release's origin and version`;
};
/** The one evidence row for exactly this file, digest and target: the row both the listing and the origin check read. */
const listedRow = (e: BuildEvidence, a: Target & { name: string; sha256: string }) =>
  e.artifacts.find((x) => x.name === a.name && x.sha256 === a.sha256 && x.platform === a.platform && x.arch === a.arch && x.kind === a.kind);

function git(repo: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function gitOk(repo: string, args: string[]): boolean {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
}

/** A clean checkout holds exactly the approved commit and nothing else. */
export function assertCleanTree(tree: string, sourceSha: string): void {
  const head = git(tree, ["rev-parse", "HEAD"]);
  if (head !== sourceSha) throw new Error(`the checkout is at ${head}, not the approved ${sourceSha}`);
  const dirty = git(tree, ["status", "--porcelain", "--ignored=no", "--untracked-files=all"]);
  if (dirty) throw new Error(`the checkout is not clean:\n${dirty}`);
}

/** The checkout's commit when it is clean and one of the approved sources; nothing of it is imported before this. */
export function trustedTree(tree: string, approved: ApprovedPair[]): string {
  const head = git(tree, ["rev-parse", "HEAD"]);
  if (!approved.some((p) => p.source === head)) throw new Error(`the checkout at ${head} is not an approved source`);
  assertCleanTree(tree, head);
  return head;
}

/**
 * The approved pair a release request names, and the clean checkout that holds its source: `<work>/clean/<source sha>`. The
 * pair is read from the approved list by its exact two SHAs, so a checkout is never chosen by a name that stands for a release.
 */
export function releasePair(work: string, text: string, approved: ApprovedPair[]): { tree: string; pair: ApprovedPair } {
  const [source, upstream, ...extra] = text.split(":");
  if (extra.length || !SHA.test(source ?? "") || !SHA.test(upstream ?? "")) throw new Error(`--pair is <source>:<upstream> in full SHAs, not ${text}`);
  const pair = approved.find((p) => p.source === source && p.upstream === upstream);
  if (!pair) throw new Error(`${source} on ${upstream} is not an approved source and base`);
  return { tree: join(work, "clean", pair.source), pair };
}

/** The package names the approved checkout's own release code gives; call only for a tree `trustedTree` passed. */
export async function loadEndings(tree: string): Promise<Endings> {
  const mod = (await import(pathToFileURL(join(tree, "scripts/linux-recipes.ts")).href)) as {
    PACKAGE_ENDINGS: Record<string, Record<string, string>>;
  };
  const pick = (chip: "x64" | "arm64") => ({
    deb: mod.PACKAGE_ENDINGS[chip]?.deb as string,
    rpm: mod.PACKAGE_ENDINGS[chip]?.rpm as string,
  });
  return { x64: pick("x64"), arm64: pick("arm64") };
}

export type Failure =
  | "bad-signature"
  | "untrusted-key"
  | "malformed"
  | "source-unapproved"
  | "source-fork-default"
  | "source-not-on-upstream"
  | "official-base"
  | "wrong-base"
  | "version-not-alpha"
  | "version-not-newer"
  | "release-not-monotonic"
  | "previous-missing"
  | "previous-dropped"
  | "previous-mismatch"
  | "previous-unverified"
  | "installed-unverified"
  | "installed-mismatch"
  | "install-unconfirmed"
  | "artifact-missing"
  | "artifact-digest"
  | "artifact-size"
  | "artifact-name"
  | "sidecar-mismatch"
  | "build-unbound"
  | "stand-in-artifact"
  | "target-missing";
export type Verdict = { ok: boolean; failures: { code: Failure; detail: string }[] };

const isArtifact = (a: unknown): a is Artifact => {
  const x = a as Artifact;
  return (
    !!x &&
    typeof x === "object" &&
    supported(x) &&
    typeof x.name === "string" &&
    ASSET_NAME.test(x.name) &&
    typeof x.sha256 === "string" &&
    SHA256.test(x.sha256) &&
    Number.isInteger(x.size) &&
    x.size >= 0 &&
    (x.build === undefined ||
      (typeof x.build === "object" &&
        x.build !== null &&
        isSha(x.build.sourceSha) && isSha(x.build.upstreamSha) && isSha256(x.build.evidenceDigest)))
  );
};

/** Why a record cannot be read, or null. A refusal, never a throw, so a malformed file is one more rejection. */
export function malformed(signed: unknown): string | null {
  const s = signed as SignedRecord | undefined;
  const r = s?.record;
  if (!r || typeof r !== "object" || typeof s?.publicKey !== "string" || typeof s?.signature !== "string")
    return "shape";
  if (r.schema !== 1) return "schema";
  if (!Number.isInteger(r.releaseId) || r.releaseId < 1) return "release id";
  if (typeof r.version !== "string") return "version";
  if (!isSha(r.sourceSha) || !isSha(r.upstreamSha)) return "source or upstream sha";
  if (typeof r.downloadBase !== "string" || hostOf(r.downloadBase) === null) return "download base";
  if (!Array.isArray(r.artifacts) || r.artifacts.length === 0 || !r.artifacts.every(isArtifact)) return "artifacts";
  if (new Set(r.artifacts.map((a) => a.name)).size !== r.artifacts.length) return "duplicate artifact names";
  const p = r.previousGood;
  if (
    p !== null &&
    (!p || !Number.isInteger(p.releaseId) || typeof p.version !== "string" || !isSha256(p.recordDigest))
  )
    return "previous good";
  return null;
}

/** Whether the signature matches the record, and the fingerprint of the key that signed it. */
export function checkSignature(signed: SignedRecord): { signatureOk: boolean; key: string } {
  try {
    const publicKey = createPublicKey({ key: Buffer.from(signed.publicKey, "base64"), format: "der", type: "spki" });
    return {
      key: fingerprint(signed.publicKey),
      signatureOk: verify(null, Buffer.from(canonical(signed.record)), publicKey, Buffer.from(signed.signature, "base64")),
    };
  } catch {
    return { key: "", signatureOk: false };
  }
}

export type VerifyOptions = {
  signed: SignedRecord;
  /** Fingerprints of the fork publisher's public keys. The only trust root; the official team and key are never in it. */
  trustedKeys: string[];
  /** The candidate handoff's exact approved source and upstream pairs. */
  approved: ApprovedPair[];
  /** The fork default branch's tip: never a build input. */
  forkDefaultSha: string;
  /** The fork's own HTTPS origin. */
  forkBase: string;
  /** A checkout of the source, to prove it descends from its pinned upstream commit. */
  repo: string;
  /**
   * The checkout that holds each release's source, by source SHA, for a chain whose releases live in separate clean
   * clones: a release not listed is judged in `repo`, which then has to hold its history.
   */
  repos?: Record<string, string>;
  /** The independently verified last good record, or null for the first release. */
  previous: SignedRecord | null;
  /**
   * The release now installed when it is not the last good one (a failed start): the record must still outrank
   * it, or the updater would refuse it.
   */
  installed?: SignedRecord | null;
  /** Every target the release must carry. */
  targets: Target[];
  /** This release's own package names, read from its own checkout. */
  endings: Endings;
  /** The release folder: the package files, their `.sha256` lines and the build evidence are read from it. */
  artifactDir?: string;
  allowStandIn?: boolean;
  /** Set when checking an earlier link of the chain: its own signature, key, source and origin, not the links before it. */
  linkOnly?: boolean;
};

/** The checkout map for the records that pass the malformed gate; a record that fails it names no source worth keying. */
export function checkoutsOf(entries: [SignedRecord | null | undefined, string | undefined][]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [signed, tree] of entries) if (signed && tree && !malformed(signed)) out[signed.record.sourceSha] = tree;
  return out;
}

export function verifyRelease(opts: VerifyOptions): Verdict {
  const failures: Verdict["failures"] = [];
  const fail = (code: Failure, detail: string) => failures.push({ code, detail });
  const why = malformed(opts.signed);
  if (why) {
    fail("malformed", `the record is malformed: ${why}`);
    return { ok: false, failures };
  }
  const { record } = opts.signed;

  const { signatureOk, key } = checkSignature(opts.signed);
  if (!signatureOk) fail("bad-signature", "the signature does not match the record");
  if (!opts.trustedKeys.includes(key)) fail("untrusted-key", "the record is signed by a key the fork does not trust");

  if (!opts.approved.some((p) => p.source === record.sourceSha && p.upstream === record.upstreamSha))
    fail("source-unapproved", `${record.sourceSha} on ${record.upstreamSha} is not an approved source and base`);
  if (record.sourceSha === opts.forkDefaultSha || record.upstreamSha === opts.forkDefaultSha)
    fail("source-fork-default", "the source or its upstream base is the fork's default branch tip");
  if (!gitOk(opts.repos?.[record.sourceSha] ?? opts.repo, ["merge-base", "--is-ancestor", record.upstreamSha, record.sourceSha]))
    fail("source-not-on-upstream", "the source does not descend from the pinned upstream commit");

  if (hostOf(record.downloadBase) === hostOf(OFFICIAL_BASE))
    fail("official-base", "the release names the official download origin");
  else if (record.downloadBase !== opts.forkBase)
    fail("wrong-base", `the release names ${record.downloadBase}, not the fork origin`);
  if (!isAlphaVersion(record.version)) fail("version-not-alpha", `${record.version} is not an alpha version`);

  if (!opts.linkOnly) {
    const link = record.previousGood;
    if (opts.previous === null) {
      if (link !== null || record.releaseId !== 1) fail("previous-missing", "only release 1 has no previous good release");
    } else if (malformed(opts.previous)) {
      fail("previous-unverified", `the last good record is malformed: ${malformed(opts.previous)}`);
    } else if (link === null) {
      fail("previous-dropped", "a later release must name the last good release");
    } else {
      const p = opts.previous.record;
      if (recordDigest(p) !== link.recordDigest || p.releaseId !== link.releaseId || p.version !== link.version)
        fail("previous-mismatch", "the last good record is not the one pinned");
      if (record.releaseId <= p.releaseId)
        fail("release-not-monotonic", "the release id does not rise past the last good release");
      if (!isNewerVersion(record.version, p.version))
        fail("version-not-newer", `${record.version} is not newer than ${p.version}, so the updater would refuse it`);
      const again = verifyRelease({ ...opts, signed: opts.previous, previous: null, installed: null, artifactDir: undefined, targets: [], linkOnly: true });
      if (!again.ok)
        fail("previous-unverified", `the last good record fails its own check: ${again.failures.map((f) => f.code).join(", ")}`);
    }
    if (opts.installed) {
      const bad = malformed(opts.installed);
      const own = bad
        ? null
        : verifyRelease({ ...opts, signed: opts.installed, previous: null, installed: null, artifactDir: undefined, targets: [], linkOnly: true });
      if (bad || !own?.ok) {
        fail("installed-unverified", `the installed release record fails its own check: ${bad ?? own?.failures.map((f) => f.code).join(", ")}`);
      } else {
        const now = opts.installed.record;
        if (record.releaseId <= now.releaseId) fail("release-not-monotonic", "the release id does not rise past the installed release");
        if (!isNewerVersion(record.version, now.version))
          fail("version-not-newer", `${record.version} is not newer than the installed ${now.version}, so the updater would refuse it`);
      }
    }
  }

  for (const t of opts.targets)
    if (!record.artifacts.some((a) => a.platform === t.platform && a.arch === t.arch && a.kind === t.kind))
      fail("target-missing", `no ${t.platform} ${t.arch} ${t.kind} artifact`);
  const evidenceText = opts.artifactDir ? regularText(join(opts.artifactDir, BUILD_EVIDENCE_FILE)) : null;
  const evidence = decodeEvidence(evidenceText);
  for (const a of record.artifacts) {
    if (a.standIn && !opts.allowStandIn) fail("stand-in-artifact", `${a.name} only stands in for a package`);
    if (!a.standIn) {
      if (!a.build || a.build.sourceSha !== record.sourceSha || a.build.upstreamSha !== record.upstreamSha)
        fail("build-unbound", `${a.name} names no build on the approved source and base`);
      else if (opts.artifactDir) {
        if (evidenceText === null || textDigest(evidenceText) !== a.build.evidenceDigest)
          fail("build-unbound", `${a.name}: the release holds no build evidence with the recorded digest`);
        else if (!evidence) fail("build-unbound", `${a.name}: the build evidence cannot be read`);
        else if (evidence.sourceSha !== record.sourceSha || evidence.upstreamSha !== record.upstreamSha)
          fail("build-unbound", `${a.name}: the build evidence names another source or base`);
        else {
          const row = listedRow(evidence, a);
          if (!row) fail("build-unbound", `${a.name}: the build evidence does not list this file's digest and target`);
          else {
            const mismatch = rowMismatch(row, a.name, record.version, record.downloadBase);
            if (mismatch) fail("build-unbound", `the packaged updater reads another origin or version: ${mismatch}`);
          }
        }
      }
    }
    if (!opts.linkOnly && targetName(a, record.version, opts.endings) !== a.name)
      fail("artifact-name", `${a.name} is not the name the release gives that package`);
    if (opts.artifactDir) {
      const file = join(opts.artifactDir, a.name);
      const size = regularSize(file);
      if (size === null) {
        fail("artifact-missing", `${a.name} is not a file of the release`);
        continue;
      }
      if (size !== a.size) fail("artifact-size", `${a.name} has another size than the record`);
      if (sha256Safe(file) !== a.sha256) fail("artifact-digest", `${a.name} differs from its recorded digest`);
      if (regularText(join(opts.artifactDir, `${a.name}.sha256`)) !== `${a.sha256}  ${a.name}\n`)
        fail("sidecar-mismatch", `${a.name}.sha256 is not the line the record's digest gives`);
    }
  }
  return { ok: failures.length === 0, failures };
}

export type StageInput = {
  repo: string;
  /** A clean checkout of exactly `sourceSha`. */
  tree: string;
  sourceSha: string;
  upstreamSha: string;
  approved: ApprovedPair[];
  version: string;
  releaseId: number;
  downloadBase: string;
  artifacts: (Target & { path: string; name: string; standIn?: string })[];
  /** A real build's evidence file; it lists each real artifact's digest and target and the source and base built from. */
  evidencePath?: string;
  endings: Endings;
  /** The last good release's record, verified by the caller; null for release 1. */
  previous: SignedRecord | null;
  /** The release now installed when it is not the last good one; the new release must outrank it. */
  installed?: SignedRecord | null;
  /** The digest of the build's result file, taken from the build job's own output, not from the folder that holds the file. */
  evidenceSha256?: string;
  privateKeyPem: string;
  /** Where the release folder is written: `<out>/releases/v<version>/`. */
  out: string;
};

/** Everything staging reads is checked before anything is written or any checkout code is loaded. */
export function assertStageRequest(input: Omit<StageInput, "endings" | "privateKeyPem">): void {
  if (!isAlphaVersion(input.version)) throw new Error(`${input.version} is not an alpha version`);
  if (hostOf(input.downloadBase) === null) throw new Error(`${input.downloadBase} is not an https origin ending in /`);
  if (hostOf(input.downloadBase) === hostOf(OFFICIAL_BASE))
    throw new Error("a fork release never names the official origin");
  if (!Number.isInteger(input.releaseId) || input.releaseId < 1)
    throw new Error("the release id is not a positive whole number");
  if (!input.approved.some((p) => p.source === input.sourceSha && p.upstream === input.upstreamSha))
    throw new Error(`${input.sourceSha} on ${input.upstreamSha} is not an approved source and base`);
  if (input.previous) {
    const bad = malformed(input.previous);
    if (bad) throw new Error(`the last good record is malformed: ${bad}`);
    const p = input.previous.record;
    if (input.releaseId <= p.releaseId) throw new Error("the release id does not rise past the last good release");
    if (!isNewerVersion(input.version, p.version)) throw new Error(`${input.version} is not newer than ${p.version}`);
  } else if (input.releaseId !== 1) throw new Error("only release 1 has no last good release");
  if (input.installed) {
    const bad = malformed(input.installed);
    if (bad) throw new Error(`the installed record is malformed: ${bad}`);
    const now = input.installed.record;
    if (input.releaseId <= now.releaseId || !isNewerVersion(input.version, now.version))
      throw new Error("the release does not outrank the installed release, which the updater would refuse");
  }
  assertCleanTree(input.tree, input.sourceSha);
  if (!gitOk(input.repo, ["merge-base", "--is-ancestor", input.upstreamSha, input.sourceSha]))
    throw new Error("the source does not descend from the pinned upstream commit");
}

export function stageRelease(input: StageInput): { signed: SignedRecord; dir: string } {
  assertStageRequest(input);
  if (input.artifacts.length === 0) throw new Error("a release needs an artifact");
  const names = new Set<string>();
  const evidenceText = input.evidencePath ? regularText(input.evidencePath) : null;
  const evidence = decodeEvidence(evidenceText);
  const ownKey = fingerprint(createPublicKey(createPrivateKey(input.privateKeyPem)).export({ type: "spki", format: "der" }).toString("base64"));
  for (const [label, link] of [["last good", input.previous], ["installed", input.installed ?? null]] as const) {
    if (!link) continue;
    const sig = checkSignature(link);
    if (!sig.signatureOk || sig.key !== ownKey) throw new Error(`the ${label} record is not signed by this release key`);
  }
  if (input.artifacts.some((a) => !a.standIn) && (!evidenceText || input.evidenceSha256 !== textDigest(evidenceText)))
    throw new Error("the build evidence is not the result the build pinned");
  for (const a of input.artifacts) {
    if (!ASSET_NAME.test(a.name) || a.name.endsWith(".sha256") || a.name === "release.json" || a.name === BUILD_EVIDENCE_FILE)
      throw new Error(`${a.name} is not a release file name`);
    if (names.has(a.name)) throw new Error(`${a.name} is named twice`);
    names.add(a.name);
    if (targetName(a, input.version, input.endings) !== a.name)
      throw new Error(`${a.name} is not the name that release gives that package`);
    if (regularSize(a.path) === null) throw new Error(`${a.path} is not a file`);
    if (!a.standIn) {
      // One digest and one evidence row for this file serve both the listing and the origin check.
      const row = evidence ? listedRow(evidence, { ...a, sha256: sha256Of(a.path) }) : undefined;
      if (!evidence || evidence.sourceSha !== input.sourceSha || evidence.upstreamSha !== input.upstreamSha || !row)
        throw new Error(`${a.name} has no build evidence on the approved source and base that lists its digest and target`);
      const mismatch = rowMismatch(row, a.name, input.version, input.downloadBase);
      if (mismatch) throw new Error(`the packaged updater reads another origin or version: ${mismatch}`);
    }
  }
  const parent = join(input.out, "releases");
  const dir = join(parent, `v${input.version}`);
  mkdirSync(parent, { recursive: true });
  // Not recursive: the folder is claimed by this call alone, and an existing release is never touched.
  mkdirSync(dir);
  try {
    const evidenceDigest = evidenceText ? createHash("sha256").update(evidenceText).digest("hex") : null;
    if (evidenceText) writeFileSync(join(dir, BUILD_EVIDENCE_FILE), evidenceText, { flag: "wx" });
    const artifacts: Artifact[] = input.artifacts.map((a) => {
      const staged = join(dir, a.name);
      copyFileSync(a.path, staged);
      // The digest is of the staged copy, so the record, the sidecar and the bytes served cannot differ.
      const sha256 = sha256Of(staged);
      const stagedRow = !a.standIn && evidence ? listedRow(evidence, { ...a, sha256 }) : undefined;
      if (!a.standIn && !stagedRow) throw new Error(`${a.name}: the staged copy is not the package the build result lists`);
      const stagedMismatch = stagedRow ? rowMismatch(stagedRow, a.name, input.version, input.downloadBase) : null;
      if (stagedMismatch) throw new Error(`the packaged updater reads another origin or version: ${stagedMismatch}`);
      writeFileSync(join(dir, `${a.name}.sha256`), `${sha256}  ${a.name}\n`, { flag: "wx" });
      return {
        name: a.name,
        platform: a.platform,
        arch: a.arch,
        kind: a.kind,
        sha256,
        size: regularSize(staged) as number,
        ...(a.standIn || !evidenceDigest
          ? { standIn: a.standIn }
          : { build: { sourceSha: input.sourceSha, upstreamSha: input.upstreamSha, evidenceDigest } }),
      };
    });
    const record: ReleaseRecord = {
      schema: 1,
      releaseId: input.releaseId,
      version: input.version,
      sourceSha: input.sourceSha,
      upstreamSha: input.upstreamSha,
      downloadBase: input.downloadBase,
      artifacts,
      previousGood: input.previous
        ? {
            releaseId: input.previous.record.releaseId,
            version: input.previous.record.version,
            recordDigest: recordDigest(input.previous.record),
          }
        : null,
    };
    const signed = signRecord(record, createPrivateKey(input.privateKeyPem));
    writeFileSync(join(dir, "release.json"), `${JSON.stringify(signed, null, 2)}\n`, { flag: "wx" });
    return { signed, dir };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A small file that stands in for a package where none can be built: the exact source it came from, as the
 * updater sees any package's bytes. A record that carries it says so, and verify refuses it unless allowed.
 */
export function standInPackage(tree: string, sourceSha: string, target: Target, version: string, file: string): string {
  assertCleanTree(tree, sourceSha);
  const body = {
    standIn: true,
    version,
    target: `${target.platform}-${target.arch}-${target.kind}`,
    sourceSha,
    tree: git(tree, ["rev-parse", "HEAD^{tree}"]),
    updaterSha256: createHash("sha256")
      .update(readFileSync(join(tree, "packaging/linux/updater/infinitary-update")))
      .digest("hex"),
  };
  writeFileSync(file, `${canonical(body)}\n`);
  return file;
}

/**
 * The supervised install: the release passes `verify` with its own staged file pair, the package is copied
 * into a private folder and checked against the recorded digest again, and the installer is handed that copy
 * and that digest. The updater's own download never chooses the bytes. `install` is the existing root install
 * (`rootInstallScript`); a rehearsal without root passes a recorder.
 */
export function installVerified(o: {
  /** The whole real-release check: a release folder is required, and a stand-in or a link-only check is never accepted. */
  verify: Omit<VerifyOptions, "allowStandIn" | "linkOnly" | "artifactDir"> & { artifactDir: string };
  target: Target;
  /**
   * What the target computer reports it has installed: the version, or "fresh" for no install. The installer does
   * not order versions itself, so the release record named in `verify.installed` must be that very version.
   */
  observed: { version: string } | "fresh";
  /** Returns true only when the root installer confirmed the install. */
  install: (file: string, sha256: string, kind: Kind) => boolean;
}): Verdict {
  const refuse = (code: Failure, detail: string): Verdict => ({ ok: false, failures: [{ code, detail }] });
  const verdict = verifyRelease({ ...o.verify, allowStandIn: false, linkOnly: false });
  if (!verdict.ok) return verdict;
  const same = (t: Target) => t.platform === o.target.platform && t.arch === o.target.arch && t.kind === o.target.kind;
  const named = o.verify.installed?.record.version;
  if (o.observed === "fresh" ? !!o.verify.installed : named !== o.observed.version)
    return refuse("installed-mismatch", "the installed release record is not the release the target reports");
  const art = o.verify.signed.record.artifacts.find(same);
  if (!art || !o.verify.targets.some(same)) return refuse("target-missing", `no ${o.target.arch} ${o.target.kind} artifact is required and present`);
  const scratch = mkdtempSync(join(tmpdir(), "fork-install-"));
  try {
    const copy = join(scratch, art.name);
    copyFileSync(join(o.verify.artifactDir, art.name), copy);
    if (sha256Safe(copy) !== art.sha256) return refuse("artifact-digest", `${art.name} changed after it was verified`);
    let confirmed = false;
    try {
      confirmed = o.install(copy, art.sha256, art.kind) === true;
    } catch {
      confirmed = false;
    }
    return confirmed ? verdict : refuse("install-unconfirmed", "the installer did not confirm the install");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export type UpdaterCase = {
  argv: string[];
  /** The package the release source serves, by path: it is never read into the case's JSON. */
  servedPath: string;
  sidecars: Record<string, string | number>;
  /** The one address the package is served at; any other non-checksum address answers 404. */
  packageUrl: string;
  /** The package kind and chip the harness stands in for. */
  kind: "deb" | "rpm";
  machine: "x86_64" | "aarch64";
};
export type ProbeAnswer = {
  code: number;
  out: string;
  opened: string[];
  proxies: Record<string, string>[];
  installs: { sha256: string; said: string; kind: string }[];
};

/** Each patch is a line of the project's harness: the probe stops if one is gone. */
const HARNESS_PATCHES: [string, string][] = [
  [
    'return Answer(bytes.fromhex(case["served"]))',
    'if url != case["packageUrl"]:\n                raise urllib.error.HTTPError(url, 404, "not found", {}, None)\n            return open(case["served"], "rb")',
  ],
  [
    'hashlib.sha256(package.read()).hexdigest()',
    'file_digest(package)',
  ],
  [
    'program = sys.argv[1]',
    'program = sys.argv[1]\n\n\ndef file_digest(handle):\n    digest = hashlib.sha256()\n    for chunk in iter(lambda: handle.read(1 << 20), b""):\n        digest.update(chunk)\n    return digest.hexdigest()\n',
  ],
];

/**
 * Renders the approved source's own updater with an origin and runs it through the project's harness, which
 * stands in only the network, the root install, the chip and the package kind. The harness takes a package as
 * hex in its JSON; a copy in the scratch folder reads it from the file instead, and stops if the harness no
 * longer has the line it patches.
 */
export function runUpdater(opts: {
  tree: string;
  installed: string;
  downloadBase: string;
  cases: UpdaterCase[];
}): ProbeAnswer[] {
  const scratch = mkdtempSync(join(tmpdir(), "fork-updater-"));
  try {
    const harness = readFileSync(join(opts.tree, "tests/fixtures/updater-harness.py"), "utf8");
    let text = harness;
    for (const [from, to] of HARNESS_PATCHES) {
      if (text.split(from).length !== 2) throw new Error("the harness no longer serves a package the way this rehearsal patches");
      text = text.replace(from, () => to);
    }
    const patched = join(scratch, "updater-harness.py");
    writeFileSync(patched, text);
    const render = `import { renderUpdater } from ${JSON.stringify(pathToFileURL(join(opts.tree, "packaging/linux/render-updater.mjs")).href)};
import { readFileSync, writeFileSync } from "node:fs";
const [tree, out, version, base, script] = process.argv.slice(2);
writeFileSync(out, renderUpdater(readFileSync(tree + "/packaging/linux/updater/infinitary-update", "utf8"), { version, downloadBase: base, installScript: script }));`;
    const renderer = join(scratch, "render.mjs");
    writeFileSync(renderer, render);
    const program = join(scratch, "infinitary-update");
    execFileSync(
      process.execPath,
      [renderer, opts.tree, program, opts.installed, opts.downloadBase, "#!/bin/sh\nexit 0\n"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const cases = opts.cases.map((c) => ({
      argv: ["infinitary-update", ...c.argv],
      env: {},
      machine: c.machine,
      kind: c.kind,
      served: c.servedPath,
      packageUrl: c.packageUrl,
      sidecars: c.sidecars,
    }));
    const ran = spawnSync("python3", ["-I", "-B", patched, program, scratch], {
      input: JSON.stringify(cases),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: 60_000,
    });
    if (ran.status !== 0) throw new Error(`the harness stopped: ${ran.stderr}`);
    return JSON.parse(ran.stdout) as ProbeAnswer[];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The one install the updater made handed the root installer the package's own digest as its published checksum, and the right kind. */
export function installArgsMatch(a: ProbeAnswer, sha256: string, kind: string): boolean {
  const i = a.installs[0];
  return a.installs.length === 1 && i?.sha256 === sha256 && i.said === sha256 && i.kind === kind;
}

export type ProbeResult = {
  label: string;
  target: string;
  ok: boolean;
  code: number;
  installs: number;
  opened: string[];
  expected: string;
};
/** A release as the probe takes it: its folder, its approved checkout, its record and that checkout's own package names. */
export type ReleaseSide = { dir: string; tree: string; signed: SignedRecord; endings: Endings };

/**
 * The supervised path, then the updater's own answers: both releases pass `verify` first, each with its own
 * package names, and each updater is the one of its installed release's approved checkout. The upper release
 * names `upperPrevious` as last good, which is the lower one except after a failed start. For every Linux
 * package the updater installs the newer fork package whose published checksum line it is served, refuses a
 * changed package, never reads the official origin, an official-origin updater never takes the fork's release,
 * and neither goes back nor reinstalls.
 */
export function probeUpdater(o: {
  base: string;
  lower: ReleaseSide;
  /** The record the lower release names as last good; null when it is release 1. */
  lowerPrevious: SignedRecord | null;
  upper: ReleaseSide;
  /** The upper release's last good record; the lower release's own when omitted. */
  upperPrevious?: SignedRecord;
  verify: Omit<VerifyOptions, "signed" | "previous" | "installed" | "artifactDir" | "forkBase" | "targets" | "endings">;
  targets: Target[];
}): ProbeResult[] {
  const gate = (side: ReleaseSide, previous: SignedRecord | null, installed?: SignedRecord) =>
    verifyRelease({
      ...o.verify,
      signed: side.signed,
      previous,
      installed,
      artifactDir: side.dir,
      forkBase: o.base,
      targets: o.targets,
      endings: side.endings,
      repos: { ...checkoutsOf([[o.lower.signed, o.lower.tree], [o.upper.signed, o.upper.tree]]), ...o.verify.repos },
    });
  const first = gate(o.lower, o.lowerPrevious);
  const second = gate(o.upper, o.upperPrevious ?? o.lower.signed, o.lower.signed);
  if (!first.ok || !second.ok)
    throw new Error(`a release fails its check: ${JSON.stringify([first.failures, second.failures])}`);
  for (const side of [o.lower, o.upper]) assertCleanTree(side.tree, side.signed.record.sourceSha);
  const scratch = mkdtempSync(join(tmpdir(), "fork-probe-"));
  try {
    return probeTargets(o, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function probeTargets(
  o: { base: string; lower: ReleaseSide; upper: ReleaseSide; targets: Target[] },
  scratch: string,
): ProbeResult[] {
  const results: ProbeResult[] = [];
  const lower = o.lower.signed.record;
  const upper = o.upper.signed.record;
  for (const t of o.targets.filter((x) => x.platform === "linux")) {
    const kind = t.kind as "deb" | "rpm";
    const machine = t.arch === "x64" ? "x86_64" : "aarch64";
    const art = (r: ReleaseRecord) => {
      const a = r.artifacts.find((x) => x.platform === t.platform && x.arch === t.arch && x.kind === t.kind);
      if (!a) throw new Error(`no ${t.arch} ${t.kind} artifact in release ${r.releaseId}`);
      return a;
    };
    const release = (base: string, r: ReleaseRecord) => `${base}releases/v${r.version}/${art(r).name}`;
    const stagedPath = (side: ReleaseSide) => join(side.dir, art(side.signed.record).name);
    const line = (side: ReleaseSide) => regularText(`${stagedPath(side)}.sha256`) ?? "";
    const tampered = join(scratch, `${t.arch}-${t.kind}-tampered`);
    copyFileSync(stagedPath(o.upper), tampered);
    writeFileSync(tampered, "x", { flag: "a" });
    const mk = (
      argv: string[],
      servedPath: string,
      sidecars: Record<string, string | number>,
      packageUrl: string,
    ): UpdaterCase => ({
      argv,
      servedPath,
      packageUrl,
      sidecars,
      kind,
      machine,
    });
    const up = (
      sidecars: Record<string, string | number>,
      servedPath = stagedPath(o.upper),
      packageUrl = release(o.base, upper),
    ) => mk(["alpha", upper.version], servedPath, sidecars, packageUrl);
    const forkSidecar = `${release(o.base, upper)}.sha256`;
    const fromLower = runUpdater({
      tree: o.lower.tree,
      installed: lower.version,
      downloadBase: o.base,
      cases: [
        up({ [forkSidecar]: line(o.upper) }),
        up({ [forkSidecar]: line(o.upper) }, tampered),
        up({ [`${release(OFFICIAL_BASE, upper)}.sha256`]: line(o.upper) }),
        up({ [forkSidecar]: 302 }),
        up({ [forkSidecar]: `${"0".repeat(64)}  infinitary-other.deb\n` }),
        up({ [forkSidecar]: line(o.upper) }, stagedPath(o.upper), `${o.base}releases/v${upper.version}/other-${art(upper).name}`),
      ],
    });
    const official = runUpdater({
      tree: o.lower.tree,
      installed: lower.version,
      downloadBase: OFFICIAL_BASE,
      cases: [up({ [forkSidecar]: line(o.upper) })],
    });
    const fromUpper = runUpdater({
      tree: o.upper.tree,
      installed: upper.version,
      downloadBase: o.base,
      cases: [
        mk(["alpha", lower.version], stagedPath(o.lower), { [`${release(o.base, lower)}.sha256`]: line(o.lower) }, release(o.base, lower)),
        up({ [forkSidecar]: line(o.upper) }),
      ],
    });
    const answer = (list: ProbeAnswer[], i: number): ProbeAnswer => {
      const a = list[i];
      if (!a) throw new Error(`the harness answered no case ${i}`);
      return a;
    };
    const upperSha = art(upper).sha256;
    const installOk = (a: ProbeAnswer) => installArgsMatch(a, upperSha, t.kind);
    const row = (label: string, a: ProbeAnswer, base: string, code: number, installs: number, extra = true): ProbeResult => ({
      label,
      target: `${t.arch} ${t.kind}`,
      ok: a.code === code && a.installs.length === installs && a.opened.every((u) => u.startsWith(base)) && extra,
      code: a.code,
      installs: a.installs.length,
      opened: a.opened,
      expected: `exit ${code}, ${installs} install, reads only ${base}`,
    });
    results.push(
      row("newer fork release installs the package the fork published", answer(fromLower, 0), o.base, 0, 1, installOk(answer(fromLower, 0)) && answer(fromLower, 0).opened.includes(release(o.base, upper)) && answer(fromLower, 0).opened.includes(forkSidecar)),
      row("a package that differs from its published digest is refused", answer(fromLower, 1), o.base, 65, 0),
      row("a release published only on the official origin is not read", answer(fromLower, 2), o.base, 6, 0),
      row("a redirect from the fork origin is a source that cannot be read", answer(fromLower, 3), o.base, 5, 0),
      row("a checksum line for another file is no package", answer(fromLower, 4), o.base, 6, 0),
      row("a same-origin wrong package path is no package", answer(fromLower, 5), o.base, 7, 0),
      row("an official-origin updater does not take the fork's release", answer(official, 0), OFFICIAL_BASE, 6, 0),
      row("an older release is never installed (rollback is a newer release)", answer(fromUpper, 0), o.base, 3, 0),
      row("the same release is never installed again", answer(fromUpper, 1), o.base, 3, 0),
    );
  }
  return results;
}

function flags(argv: string[]) {
  const map = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (!arg.startsWith("--")) continue;
    const name = arg.slice(2);
    map.set(name, [...(map.get(name) ?? []), argv[++i] ?? ""]);
  }
  return {
    get: (n: string) => map.get(n)?.[0],
    has: (n: string) => map.has(n),
    all: (n: string) => map.get(n) ?? [],
    need(n: string) {
      const v = map.get(n)?.[0];
      if (!v) throw new Error(`--${n} is required`);
      return v;
    },
  };
}

/** A record file, or something `verify` refuses as malformed when the file cannot be read or parsed. */
export const readRecord = (path: string): SignedRecord => {
  try {
    const value = JSON.parse(regularText(path) ?? "null") as unknown;
    return value && typeof value === "object" ? (value as SignedRecord) : ({} as SignedRecord);
  } catch {
    return {} as SignedRecord;
  }
};
const read = readRecord;
const pairs = (text: string): ApprovedPair[] =>
  text.split(",").map((p) => {
    const [source, upstream] = p.split(":");
    if (!SHA.test(source ?? "") || !SHA.test(upstream ?? "")) throw new Error(`${p} is not <source>:<upstream> in full SHAs`);
    return { source: source as string, upstream: upstream as string };
  });
/** `--require macos:universal:zip,...` adds targets beyond the Linux packages; `--chips x64` limits the Linux ones to those chips (the whole set by default). */
export const targetsOf = (extra: string | undefined, chips?: string): Target[] => [
  ...LINUX_TARGETS.filter((t) => {
    if (chips === undefined) return true;
    const named = chips.split(",");
    const unknown = named.filter((c) => !LINUX_TARGETS.some((x) => x.arch === c));
    if (unknown.length > 0) throw new Error(`--chips names ${unknown.join(",") || "nothing"}; the chips are ${[...new Set(LINUX_TARGETS.map((x) => x.arch))].join(", ")}`);
    return named.includes(t.arch);
  }),
  ...(extra
    ? extra.split(",").map((t) => {
        const [platform, arch, kind] = t.split(":");
        return { platform, arch, kind } as Target;
      })
    : []),
];

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const f = flags(rest);
  if (command === "keygen") {
    console.log(JSON.stringify(generateKey(f.need("dir"))));
    return 0;
  }
  const approved = command === "keygen" ? [] : pairs(f.need("approved"));
  if (command === "stage") {
    const tree = f.need("tree");
    const sourceSha = f.need("source");
    const version = f.need("version");
    const request = {
      repo: f.get("repo") ?? tree,
      tree,
      sourceSha,
      upstreamSha: f.need("upstream"),
      approved,
      version,
      releaseId: Number(f.need("release-id")),
      downloadBase: f.need("base"),
      artifacts: [] as StageInput["artifacts"],
      previous: f.has("previous") ? read(f.get("previous") ?? "") : null,
      installed: f.has("installed") ? read(f.get("installed") ?? "") : null,
      evidenceSha256: f.get("build-evidence-sha256"),
      out: f.need("out"),
    };
    // The whole request is checked, and the checkout proved clean and approved, before any of its code is loaded.
    assertStageRequest(request);
    const endings = await loadEndings(tree);
    const artifacts = f.all("artifact").map((spec) => {
      const [platform, arch, kind, path] = spec.split(":");
      const target = { platform, arch, kind } as Target;
      return { ...target, path: path ?? "", name: targetName(target, version, endings) ?? basename(path ?? "") };
    });
    const scratch = mkdtempSync(join(tmpdir(), "fork-standin-"));
    try {
      if (f.get("stand-in") === "linux")
        for (const t of LINUX_TARGETS) {
          const name = targetName(t, version, endings) as string;
          artifacts.push({
            ...t,
            name,
            path: standInPackage(tree, sourceSha, t, version, join(scratch, name)),
            standIn: "a source-bound stand-in, not an installable package",
          } as (typeof artifacts)[number]);
        }
      const { signed, dir } = stageRelease({
        ...request,
        artifacts,
        evidencePath: f.get("build-evidence"),
        endings,
        privateKeyPem: readKeyFile(join(f.need("key-dir"), "release-key.pem")),
      });
      console.log(JSON.stringify({ dir, releaseId: signed.record.releaseId, version, digest: recordDigest(signed.record) }));
      return 0;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  const common = {
    trustedKeys: f.all("trusted"),
    approved,
    forkDefaultSha: f.need("fork-default"),
    allowStandIn: f.get("allow-stand-in") === "true",
  };
  if (command === "verify") {
    const tree = f.need("tree");
    const head = trustedTree(tree, approved);
    const releaseDir = f.need("release");
    const signed = read(join(releaseDir, "release.json"));
    if (!malformed(signed) && signed.record.sourceSha !== head) {
      const refusal: Verdict = {
        ok: false,
        failures: [{ code: "source-unapproved", detail: `the checkout is at ${head}, not the record's source` }],
      };
      console.log(JSON.stringify(refusal, null, 2));
      return 1;
    }
    const verdict = verifyRelease({
      ...common,
      repo: tree,
      endings: await loadEndings(tree),
      signed,
      forkBase: f.need("base"),
      artifactDir: releaseDir,
      previous: f.has("previous") ? read(f.get("previous") ?? "") : null,
      installed: f.has("installed") ? read(f.get("installed") ?? "") : null,
      // A last good or installed release built in a clone of its own is judged in that clone.
      repos: checkoutsOf([
        [f.has("previous") ? read(f.get("previous") ?? "") : null, f.get("previous-tree")],
        [f.has("installed") ? read(f.get("installed") ?? "") : null, f.get("installed-tree")],
      ]),
      targets: targetsOf(f.get("require"), f.get("chips")),
    });
    console.log(JSON.stringify(verdict, null, 2));
    return verdict.ok ? 0 : 1;
  }
  if (command === "probe") {
    const side = async (dir: string, tree: string): Promise<ReleaseSide> => {
      const head = trustedTree(tree, approved);
      const signed = read(join(dir, "release.json"));
      if (!malformed(signed) && signed.record.sourceSha !== head) throw new Error(`the checkout at ${head} is not the source of the release in ${dir}`);
      return { dir, tree, signed, endings: await loadEndings(tree) };
    };
    const lower = await side(f.need("release-1"), f.need("tree-1"));
    const upper = await side(f.need("release-2"), f.need("tree-2"));
    const results = probeUpdater({
      base: f.need("base"),
      lower,
      lowerPrevious: f.has("previous-1") ? read(f.get("previous-1") ?? "") : null,
      upper,
      upperPrevious: f.has("previous-2") ? read(f.get("previous-2") ?? "") : undefined,
      verify: {
        ...common,
        repo: f.need("tree-2"),
        repos: checkoutsOf([
          [f.has("previous-1") ? read(f.get("previous-1") ?? "") : null, f.get("previous-1-tree")],
          [f.has("previous-2") ? read(f.get("previous-2") ?? "") : null, f.get("previous-2-tree")],
        ]),
      },
      targets: targetsOf(f.get("require"), f.get("chips")),
    });
    console.log(JSON.stringify(results, null, 2));
    return results.every((r) => r.ok) ? 0 : 1;
  }
  console.error("usage: rehearsal.ts keygen|stage|verify|probe ...");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    },
  );
}
