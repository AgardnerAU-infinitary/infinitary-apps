/**
 * Fork-only release rehearsal: stages a signed release record for fork test builds and checks it, and drives
 * the package updater of an approved source against the fork's own download origin. It pushes nothing, holds no
 * upstream credential and uses only Node, git and python3. The record is checked before anything is published
 * to the fork origin; the updater itself stays exactly as upstream wrote it (docs/fork-rehearsal.md).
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
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

/** The maintainers' own download origin. A fork release never names it. */
export const OFFICIAL_BASE = "https://downloads.getinfinitary.com/";

export type Artifact = {
  name: string;
  platform: "linux" | "mac";
  arch: "x64" | "arm64";
  kind: "deb" | "rpm" | "zip";
  sha256: string;
  size: number;
  /** Set while the file only stands in for a real package; a handoff of a real release accepts none. */
  standIn?: string;
};
export type PreviousGood = { releaseId: number; version: string; recordDigest: string };
export type ReleaseRecord = {
  schema: 1;
  /** Rises by at least one with each release; never reused. */
  releaseId: number;
  version: string;
  sourceSha: string;
  upstreamSha: string;
  downloadBase: string;
  artifacts: Artifact[];
  previousGood: PreviousGood | null;
};
export type SignedRecord = { record: ReleaseRecord; publicKey: string; signature: string };

const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const ALPHA = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)-alpha\.(0|[1-9]\d*)$/;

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

export function generateKey(dir: string): { fingerprint: string } {
  mkdirSync(dir, { recursive: true });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  writeFileSync(join(dir, "release-key.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  const der = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  writeFileSync(join(dir, "release-key.pub"), `${der}\n`);
  return { fingerprint: fingerprint(der) };
}

export function signRecord(record: ReleaseRecord, privateKey: KeyObject): SignedRecord {
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" }).toString("base64");
  const signature = sign(null, Buffer.from(canonical(record)), privateKey).toString("base64");
  return { record, publicKey, signature };
}

export const sha256Of = (file: string): string => createHash("sha256").update(readFileSync(file)).digest("hex");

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

/** The name a release gives a Linux package, as scripts/linux-recipes.ts (PACKAGE_ENDINGS) names it. */
const LINUX_ENDING: Record<string, string> = {
  "x64:deb": "-amd64.deb",
  "x64:rpm": "-x86_64.rpm",
  "arm64:deb": "-arm64.deb",
  "arm64:rpm": "-aarch64.rpm",
};
export function linuxName(version: string, arch: "x64" | "arm64", kind: "deb" | "rpm"): string {
  return `infinitary-${version}-linux${LINUX_ENDING[`${arch}:${kind}`]}`;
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
  | "release-not-monotonic"
  | "previous-missing"
  | "previous-mismatch"
  | "previous-unverified"
  | "artifact-missing"
  | "artifact-digest"
  | "artifact-size"
  | "artifact-name"
  | "stand-in-artifact"
  | "platform-missing";
export type Verdict = { ok: boolean; failures: { code: Failure; detail: string }[] };

export type VerifyOptions = {
  signed: SignedRecord;
  /** Fingerprints of the fork publisher's public keys. The only trust root; the official team and key are never in it. */
  trustedKeys: string[];
  /** Source commits the first mate approved. */
  approvedSources: string[];
  /** The fork default branch's tip: never a build input. */
  forkDefaultSha: string;
  /** The fork's own HTTPS origin. */
  forkBase: string;
  /** Where the artifacts sit, by name; absent to check the record alone. */
  artifactDir?: string;
  /** A repository holding both commits, to prove the source sits on the pinned upstream commit. */
  repo?: string;
  /** The previous good release's signed record, verified by the caller's own trusted keys, absent for the first release. */
  previous?: SignedRecord | null;
  /** Platforms the release must carry an artifact for. */
  platforms?: ("linux" | "mac")[];
  allowStandIn?: boolean;
  /** Set when checking an earlier link of the chain: its own signature, key, source and origin, not the links before it. */
  linkOnly?: boolean;
};

function wellFormed(record: ReleaseRecord): string | null {
  if (record.schema !== 1) return "schema";
  if (!Number.isInteger(record.releaseId) || record.releaseId < 1) return "release id";
  if (!SHA.test(record.sourceSha) || !SHA.test(record.upstreamSha)) return "source or upstream sha";
  if (!Array.isArray(record.artifacts) || record.artifacts.length === 0) return "artifacts";
  for (const a of record.artifacts)
    if (!SHA256.test(a.sha256) || !Number.isInteger(a.size) || a.size < 0 || !a.name || a.name.includes("/"))
      return `artifact ${a.name}`;
  return null;
}

export function verifyRelease(opts: VerifyOptions): Verdict {
  const failures: Verdict["failures"] = [];
  const fail = (code: Failure, detail: string) => failures.push({ code, detail });
  const { signed } = opts;
  const record = signed?.record;
  const bad = record ? wellFormed(record) : "record";
  if (!record || bad) {
    fail("malformed", `the record is malformed: ${bad}`);
    return { ok: false, failures };
  }

  let signatureOk = false;
  try {
    const key = createPublicKey({ key: Buffer.from(signed.publicKey, "base64"), format: "der", type: "spki" });
    signatureOk = verify(null, Buffer.from(canonical(record)), key, Buffer.from(signed.signature, "base64"));
  } catch {
    signatureOk = false;
  }
  if (!signatureOk) fail("bad-signature", "the signature does not match the record");
  if (!opts.trustedKeys.includes(fingerprint(signed.publicKey)))
    fail("untrusted-key", "the record is signed by a key the fork does not trust");

  if (!opts.approvedSources.includes(record.sourceSha)) fail("source-unapproved", `${record.sourceSha} is not an approved source`);
  if (record.sourceSha === opts.forkDefaultSha || record.upstreamSha === opts.forkDefaultSha)
    fail("source-fork-default", "the source or its upstream base is the fork's default branch tip");
  if (opts.repo && !gitOk(opts.repo, ["merge-base", "--is-ancestor", record.upstreamSha, record.sourceSha]))
    fail("source-not-on-upstream", "the source does not descend from the pinned upstream commit");

  if (record.downloadBase === OFFICIAL_BASE || new URL(record.downloadBase).host === new URL(OFFICIAL_BASE).host)
    fail("official-base", "the release names the official download origin");
  else if (record.downloadBase !== opts.forkBase) fail("wrong-base", `the release names ${record.downloadBase}, not the fork origin`);
  if (!ALPHA.test(record.version)) fail("version-not-alpha", `${record.version} is not an alpha version`);

  if (opts.linkOnly) {
    // The earlier release's own record is all this link needs to be sound.
  } else if (record.previousGood === null) {
    if (record.releaseId !== 1 && opts.previous === undefined) fail("previous-missing", "a later release names no previous good release");
  } else {
    if (record.previousGood.releaseId >= record.releaseId) fail("release-not-monotonic", "the previous release id is not lower");
    if (!opts.previous) fail("previous-missing", "the previous good record was not given");
    else {
      const p = opts.previous.record;
      if (recordDigest(p) !== record.previousGood.recordDigest || p.releaseId !== record.previousGood.releaseId || p.version !== record.previousGood.version)
        fail("previous-mismatch", "the previous good record is not the one pinned");
      const again = verifyRelease({ ...opts, signed: opts.previous, previous: undefined, artifactDir: undefined, platforms: undefined, linkOnly: true });
      if (!again.ok) fail("previous-unverified", `the previous record fails its own check: ${again.failures.map((f) => f.code).join(", ")}`);
    }
  }
  if (!opts.linkOnly && opts.previous && record.previousGood && opts.previous.record.releaseId >= record.releaseId)
    fail("release-not-monotonic", "the release id does not rise past the previous good release");

  for (const platform of opts.platforms ?? [])
    if (!record.artifacts.some((a) => a.platform === platform)) fail("platform-missing", `no ${platform} artifact`);
  for (const a of record.artifacts) {
    if (a.standIn && !opts.allowStandIn) fail("stand-in-artifact", `${a.name} only stands in for a package`);
    if (a.platform === "linux" && a.name !== linuxName(record.version, a.arch, a.kind as "deb" | "rpm"))
      fail("artifact-name", `${a.name} is not the name the release gives that package`);
    if (opts.artifactDir) {
      const file = join(opts.artifactDir, a.name);
      if (!existsSync(file)) fail("artifact-missing", `${a.name} is not in the release`);
      else {
        if (statSync(file).size !== a.size) fail("artifact-size", `${a.name} has another size than the record`);
        if (sha256Of(file) !== a.sha256) fail("artifact-digest", `${a.name} differs from its recorded digest`);
      }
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
  version: string;
  releaseId: number;
  downloadBase: string;
  artifacts: { path: string; name?: string; platform: "linux" | "mac"; arch: "x64" | "arm64"; kind: "deb" | "rpm" | "zip"; standIn?: string }[];
  previous: SignedRecord | null;
  privateKeyPem: string;
  /** Where the release folder is written: `<out>/releases/v<version>/`. */
  out: string;
};

/** A clean checkout holds exactly the approved commit and nothing else. */
export function assertCleanTree(tree: string, sourceSha: string): void {
  const head = git(tree, ["rev-parse", "HEAD"]);
  if (head !== sourceSha) throw new Error(`the checkout is at ${head}, not the approved ${sourceSha}`);
  const dirty = git(tree, ["status", "--porcelain", "--ignored=no", "--untracked-files=all"]);
  if (dirty) throw new Error(`the checkout is not clean:\n${dirty}`);
}

export function stageRelease(input: StageInput): { signed: SignedRecord; dir: string } {
  assertCleanTree(input.tree, input.sourceSha);
  if (!gitOk(input.repo, ["merge-base", "--is-ancestor", input.upstreamSha, input.sourceSha]))
    throw new Error("the source does not descend from the pinned upstream commit");
  const dir = join(input.out, "releases", `v${input.version}`);
  if (existsSync(dir)) throw new Error(`${dir} exists: a release is never overwritten`);
  mkdirSync(dir, { recursive: true });
  const artifacts: Artifact[] = input.artifacts.map((a) => {
    const name = a.name ?? basename(a.path);
    copyFileSync(a.path, join(dir, name));
    const sha256 = sha256Of(a.path);
    writeFileSync(join(dir, `${name}.sha256`), `${sha256}  ${name}\n`);
    return { name, platform: a.platform, arch: a.arch, kind: a.kind, sha256, size: statSync(a.path).size, ...(a.standIn ? { standIn: a.standIn } : {}) };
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
      ? { releaseId: input.previous.record.releaseId, version: input.previous.record.version, recordDigest: recordDigest(input.previous.record) }
      : null,
  };
  const signed = signRecord(record, createPrivateKey(input.privateKeyPem));
  writeFileSync(join(dir, "release.json"), `${JSON.stringify(signed, null, 2)}\n`);
  return { signed, dir };
}

/**
 * A small file that stands in for a package where none can be built: the exact source it came from, as the
 * updater sees any package's bytes. A record that carries it says so, and verify refuses it unless allowed.
 */
export function standInPackage(tree: string, sourceSha: string, version: string, file: string): string {
  assertCleanTree(tree, sourceSha);
  const body = {
    standIn: true,
    version,
    sourceSha,
    tree: git(tree, ["rev-parse", "HEAD^{tree}"]),
    updaterSha256: createHash("sha256").update(readFileSync(join(tree, "packaging/linux/updater/infinitary-update"))).digest("hex"),
  };
  writeFileSync(file, `${canonical(body)}\n`);
  return file;
}

export type UpdaterCase = { argv: string[]; served: string; sidecars: Record<string, string | number> };
export type ProbeAnswer = { code: number; out: string; opened: string[]; proxies: Record<string, string>[]; installs: { sha256: string; said: string; kind: string }[] };

/**
 * Renders the approved source's own updater with the fork origin and runs it through the project's harness,
 * which stands in only the network, the root install, the chip and the package kind.
 */
export function runUpdater(opts: { tree: string; installed: string; downloadBase: string; cases: UpdaterCase[] }): ProbeAnswer[] {
  const scratch = mkdtempSync(join(tmpdir(), "fork-updater-"));
  try {
    const render = `import { renderUpdater } from ${JSON.stringify(pathToFileURL(join(opts.tree, "packaging/linux/render-updater.mjs")).href)};
import { readFileSync, writeFileSync } from "node:fs";
const [tree, out, version, base, script] = process.argv.slice(2);
writeFileSync(out, renderUpdater(readFileSync(tree + "/packaging/linux/updater/infinitary-update", "utf8"), { version, downloadBase: base, installScript: script }));`;
    const renderer = join(scratch, "render.mjs");
    writeFileSync(renderer, render);
    const program = join(scratch, "infinitary-update");
    execFileSync(process.execPath, [renderer, opts.tree, program, opts.installed, opts.downloadBase, "#!/bin/sh\nexit 0\n"], { stdio: ["ignore", "pipe", "pipe"] });
    const cases = opts.cases.map((c) => ({ argv: ["infinitary-update", ...c.argv], env: {}, machine: "x86_64", kind: "deb", served: c.served, sidecars: c.sidecars }));
    const ran = spawnSync("python3", ["-I", "-B", join(opts.tree, "tests/fixtures/updater-harness.py"), program, scratch], {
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

export type ProbeResult = { label: string; ok: boolean; code: number; installs: number; opened: string[]; expected: string };

/**
 * The updater's own answers for a fork release: it installs the newer fork package whose digest the fork origin
 * published, refuses a changed package, never reads the official origin, and never goes back or reinstalls.
 */
export function probeUpdater(o: { tree: string; base: string; lower: ReleaseRecord; upper: ReleaseRecord; dir1: string; dir2: string }): ProbeResult[] {
  const name = (r: ReleaseRecord) => r.artifacts.find((a) => a.platform === "linux" && a.arch === "x64" && a.kind === "deb")!;
  const url = (r: ReleaseRecord) => `${o.base}releases/v${r.version}/${name(r).name}`;
  const bytes = (dir: string, r: ReleaseRecord) => readFileSync(join(dir, name(r).name));
  const sidecar = (r: ReleaseRecord) => `${name(r).sha256}  ${name(r).name}\n`;
  const officialUrl = `${OFFICIAL_BASE}releases/v${o.upper.version}/${name(o.upper).name}`;
  const hexOf = (b: Buffer) => b.toString("hex");
  const tampered = Buffer.concat([bytes(o.dir2, o.upper), Buffer.from("x")]);
  const fromLower = runUpdater({
    tree: o.tree,
    installed: o.lower.version,
    downloadBase: o.base,
    cases: [
      { argv: ["alpha", o.upper.version], served: hexOf(bytes(o.dir2, o.upper)), sidecars: { [`${url(o.upper)}.sha256`]: sidecar(o.upper) } },
      { argv: ["alpha", o.upper.version], served: hexOf(tampered), sidecars: { [`${url(o.upper)}.sha256`]: sidecar(o.upper) } },
      { argv: ["alpha", o.upper.version], served: hexOf(bytes(o.dir2, o.upper)), sidecars: { [`${officialUrl}.sha256`]: sidecar(o.upper) } },
      { argv: ["alpha", o.upper.version], served: hexOf(bytes(o.dir2, o.upper)), sidecars: { [`${url(o.upper)}.sha256`]: 302 } },
      { argv: ["alpha", o.upper.version], served: hexOf(bytes(o.dir2, o.upper)), sidecars: { [`${url(o.upper)}.sha256`]: `${"0".repeat(64)}  infinitary-other.deb\n` } },
    ],
  });
  const fromUpper = runUpdater({
    tree: o.tree,
    installed: o.upper.version,
    downloadBase: o.base,
    cases: [
      { argv: ["alpha", o.lower.version], served: hexOf(bytes(o.dir1, o.lower)), sidecars: { [`${url(o.lower)}.sha256`]: sidecar(o.lower) } },
      { argv: ["alpha", o.upper.version], served: hexOf(bytes(o.dir2, o.upper)), sidecars: { [`${url(o.upper)}.sha256`]: sidecar(o.upper) } },
    ],
  });
  const answer = (list: ProbeAnswer[], i: number): ProbeAnswer => {
    const a = list[i];
    if (!a) throw new Error(`the harness answered no case ${i}`);
    return a;
  };
  const upperSha = name(o.upper).sha256;
  const forkOnly = (a: ProbeAnswer) => a.opened.every((u) => u.startsWith(o.base));
  const row = (label: string, a: ProbeAnswer, code: number, installs: number, extra = true): ProbeResult => ({
    label,
    ok: a.code === code && a.installs.length === installs && forkOnly(a) && extra,
    code: a.code,
    installs: a.installs.length,
    opened: a.opened,
    expected: `exit ${code}, ${installs} install, reads only ${o.base}`,
  });
  return [
    row("newer fork release installs the package the fork published", answer(fromLower, 0), 0, 1, answer(fromLower, 0).installs[0]?.sha256 === upperSha),
    row("a package that differs from its published digest is refused", answer(fromLower, 1), 65, 0),
    row("a release published only on the official origin is not read", answer(fromLower, 2), 6, 0),
    row("a redirect from the fork origin is a source that cannot be read", answer(fromLower, 3), 5, 0),
    row("a checksum line for another file is no package", answer(fromLower, 4), 6, 0),
    row("an older release is never installed (rollback is a newer release)", answer(fromUpper, 0), 3, 0),
    row("the same release is never installed again", answer(fromUpper, 1), 3, 0),
  ];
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
    all: (n: string) => map.get(n) ?? [],
    need(n: string) {
      const v = map.get(n)?.[0];
      if (!v) throw new Error(`--${n} is required`);
      return v;
    },
  };
}

const read = (path: string): SignedRecord => JSON.parse(readFileSync(path, "utf8")) as SignedRecord;

function main(argv: string[]): number {
  const [command, ...rest] = argv;
  const f = flags(rest);
  if (command === "keygen") {
    console.log(JSON.stringify(generateKey(f.need("dir"))));
    return 0;
  }
  if (command === "stage") {
    const keyDir = f.need("key-dir");
    const tree = f.need("tree");
    const sourceSha = f.need("source");
    const version = f.need("version");
    const artifacts = f.all("artifact").map((spec) => {
      const [platform, arch, kind, path] = spec.split(":");
      return { platform, arch, kind, path } as StageInput["artifacts"][number];
    });
    if (f.get("stand-in") === "linux") {
      const dir = mkdtempSync(join(tmpdir(), "fork-standin-"));
      for (const kind of ["deb"] as const) {
        const name = linuxName(version, "x64", kind);
        artifacts.push({ platform: "linux", arch: "x64", kind, path: standInPackage(tree, sourceSha, version, join(dir, name)), standIn: "a source-bound stand-in, not an installable package" });
      }
    }
    const previousPath = f.get("previous");
    const { signed, dir } = stageRelease({
      repo: f.get("repo") ?? tree,
      tree,
      sourceSha,
      upstreamSha: f.need("upstream"),
      version,
      releaseId: Number(f.need("release-id")),
      downloadBase: f.need("base"),
      artifacts,
      previous: previousPath ? read(previousPath) : null,
      privateKeyPem: readFileSync(join(keyDir, "release-key.pem"), "utf8"),
      out: f.need("out"),
    });
    console.log(JSON.stringify({ dir, releaseId: signed.record.releaseId, version, digest: recordDigest(signed.record) }));
    return 0;
  }
  if (command === "verify") {
    const releaseDir = f.need("release");
    const previousPath = f.get("previous");
    const verdict = verifyRelease({
      signed: read(join(releaseDir, "release.json")),
      trustedKeys: f.all("trusted"),
      approvedSources: f.need("approved").split(","),
      forkDefaultSha: f.need("fork-default"),
      forkBase: f.need("base"),
      artifactDir: releaseDir,
      repo: f.get("repo"),
      previous: previousPath ? read(previousPath) : f.get("first") ? null : undefined,
      platforms: ["linux"],
      allowStandIn: f.get("allow-stand-in") === "true",
    });
    console.log(JSON.stringify(verdict, null, 2));
    return verdict.ok ? 0 : 1;
  }
  if (command === "probe") {
    const base = f.need("base");
    const tree = f.need("tree");
    const lower = read(join(f.need("release-1"), "release.json")).record;
    const upper = read(join(f.need("release-2"), "release.json")).record;
    const results = probeUpdater({ tree, base, lower, upper, dir1: f.need("release-1"), dir2: f.need("release-2") });
    console.log(JSON.stringify(results, null, 2));
    return results.every((r) => r.ok) ? 0 : 1;
  }
  console.error("usage: rehearsal.ts keygen|stage|verify|probe ...");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
