/**
 * The native fork rehearsal (docs/fork-rehearsal.md, "The native rehearsal"): the fork's staged releases as real
 * Ubuntu and Fedora packages, installed and run in disposable systemd containers under rootless podman.
 *
 *   build     builds each release from a fresh checkout of its approved source and records a receipt of that build
 *   evidence  checks that receipt, then writes each release's build-result file from the packages and prints its digest
 *   stage     keygen, then `rehearsal.ts stage` for the three releases (first, second, forward recovery)
 *   prepare   makes each distribution's offline guest image: the package's dependencies, none of Infinitary
 *   run       drives one distribution's container through the scenarios and writes what it saw as JSON
 *
 * Every container, network and file this makes starts with `inf4-`. It never lists, enters or changes a container
 * it did not make. Nothing here installs on a live computer.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, cpSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ApprovedPair,
  BUILD_EVIDENCE_FILE,
  type BuildEvidence,
  OFFICIAL_BASE,
  type SignedRecord,
  hostOf,
  installVerified,
  loadEndings,
  readRecord,
  verifyRelease,
  sha256Of,
  targetName,
  targetsOf,
  trustedTree,
} from "./rehearsal.ts";

/** The host is x64, so the native rehearsal packages and installs the x64 deb and rpm only (`--chips x64`). */
export const NATIVE_TARGETS = targetsOf(undefined, "x64");
/**
 * `INF4_REAL_ORIGIN` makes the run rehearse a real release: the guest's fork origin is that URL (its name, and its port
 * on the disposable server), and the releases are 1001 to 1003 with official-origin builds at 1000 and 1005, so the exact
 * package built for that origin is the one installed and updated.
 */
const REAL = process.env.INF4_REAL_ORIGIN ? new URL(process.env.INF4_REAL_ORIGIN) : null;
// The same origin rule staging applies, and a plain host name: the name is written into a certificate request and a hosts file.
if (REAL && (hostOf(REAL.href) === null || !/^[a-z0-9.-]+$/.test(REAL.hostname) || REAL.href !== process.env.INF4_REAL_ORIGIN)) throw new Error(`${process.env.INF4_REAL_ORIGIN} is not an https origin ending in /`);
/** The digests of the exact packages the run installs, `deb:<hex>,rpm:<hex>`, kept from the verified publisher-signed release. */
const REAL_PINS = new Map((process.env.INF4_REAL_PACKAGE_SHA256 ?? "").split(",").filter(Boolean).map((p) => p.split(":") as [string, string]));
if (REAL && !["deb", "rpm"].every((k) => /^[0-9a-f]{64}$/.test(REAL_PINS.get(k) ?? ""))) throw new Error("a real-origin run needs INF4_REAL_PACKAGE_SHA256=deb:<digest>,rpm:<digest> from the verified publisher-signed release");
export const ORIGIN_HOST = REAL?.hostname ?? "fork-origin.test";
export const ORIGIN = REAL?.href ?? `https://${ORIGIN_HOST}/`;
const ORIGIN_PORT = REAL?.port || "443";
const alpha = (n: number, real: number) => `0.8.18-alpha.${REAL ? real : n}`;
/** The official origin's name, which the guest resolves to a disposable server of its own; nothing reaches the real one. */
export const OFFICIAL_HOST = new URL(OFFICIAL_BASE).host;
/** The official-origin build of release 1's source, lower than every fork release, installed last to show it ignores the fork's. */
export const OFFICIAL_RELEASE = { id: 0, version: alpha(900, 1000), tree: "s1" } as const;
/** The official-origin build the fork build's updater is offered: higher than every fork release, so the updater would take it if it read the official origin. */
export const OFFICIAL_OFFER = { id: 4, version: alpha(905, 1005), tree: "s1" } as const;
export const OFFICIAL_RELEASES = [OFFICIAL_RELEASE, OFFICIAL_OFFER] as const;
const BUILD_RECEIPT_FILE = "build-receipt.json";
const HERE = dirname(fileURLToPath(import.meta.url));
const REHEARSAL = join(HERE, "rehearsal.ts");

/** What one scenario saw: the claim, the facts it read and whether they held. */
export type Observation = { id: string; ok: boolean; facts: Record<string, unknown> };

/** The three releases of the rehearsal: the update's two and the forward recovery, which re-stages the first one's source. */
export const RELEASES = [
  { id: 1, version: alpha(901, 1001), tree: "s1" },
  { id: 2, version: alpha(902, 1002), tree: "s2" },
  { id: 3, version: alpha(903, 1003), tree: "s1" },
] as const;

const flags = (argv: string[]): Map<string, string[]> => {
  const map = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.replace(/^--/, "") ?? "";
    map.set(key, [...(map.get(key) ?? []), argv[i + 1] ?? ""]);
  }
  return map;
};

/** The releases a build request names; a selection of no release built nothing, which must not read as a finished build. */
export function selectReleases(official: boolean, only: string | undefined) {
  return (official ? OFFICIAL_RELEASES : RELEASES).filter((r) => only === undefined || String(r.id) === only);
}

/**
 * Flips the last byte of a disposable copy in place, so a package of any size is never read whole. The file is opened without
 * following a link and judged through that descriptor, never through its path, so a path swapped after the check cannot
 * redirect the write: it must be a single-link regular file whose real path lies inside the run's own folder `root`.
 */
export function flipLastByte(file: string, root: string): void {
  const refuse = (): never => {
    throw new Error(`${file} is not a plain file of the run's disposable copy, so it is not modified`);
  };
  let fd = -1;
  try {
    fd = openSync(file, constants.O_RDWR | constants.O_NOFOLLOW);
  } catch {
    refuse();
  }
  try {
    const opened = fstatSync(fd);
    const inside = realpathSync(file);
    const base = realpathSync(root);
    if (!opened.isFile() || opened.nlink !== 1 || !inside.startsWith(`${base}${sep}`) || statSync(inside).ino !== opened.ino) refuse();
    const at = opened.size - 1;
    const one = Buffer.alloc(1);
    readSync(fd, one, 0, 1, at);
    one[0] = (one[0] ?? 0) ^ 0xff;
    writeSync(fd, one, 0, 1, at);
  } finally {
    closeSync(fd);
  }
}

/** The version and download origin a package's updater was rendered with, or null when its text names neither once. */
export function parseUpdater(text: string): { version: string; downloadBase: string } | null {
  const one = (name: string): string | null => {
    const found = [...text.matchAll(new RegExp(`^${name} = "([^"\n]*)"$`, "gm"))];
    return found.length === 1 ? (found[0]?.[1] ?? null) : null;
  };
  const version = one("VERSION");
  const downloadBase = one("DOWNLOAD_BASE");
  return version && downloadBase ? { version, downloadBase } : null;
}

const UPDATER_IN_PACKAGE = "./opt/infinitary/resources/updater/infinitary-update";

/**
 * What a built package's own updater reads, taken from the package file. A .deb is read on this computer; a .rpm is
 * unpacked by `rpm2cpio` inside the Fedora rehearsal image, which this computer lacks, with nothing but the file mounted.
 */
export function packagedReading(file: string, kind: "deb" | "rpm"): { version: string; downloadBase: string } {
  const text =
    kind === "deb"
      ? execFileSync("sh", ["-c", `dpkg-deb --fsys-tarfile "$1" | tar -xO ${UPDATER_IN_PACKAGE}`, "sh", file], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
      : (requireLocalRootless(), execFileSync(
          "sh",
          ["-c", `podman run --rm --network none -v "$1":/p/package.rpm:ro localhost/inf4-fedora:1 rpm2cpio /p/package.rpm | cpio -i --to-stdout ${UPDATER_IN_PACKAGE} 2>/dev/null`, "sh", file],
          { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
        ));
  const read = parseUpdater(text);
  if (!read) throw new Error(`${file}'s updater names no version and origin`);
  return read;
}

/** The runtime check every podman use passes first: a local rootless podman, never a remote or root one. */
export function requireLocalRootless(): void {
  const r = podman(["info", "--format", "{{.Host.Security.Rootless}} {{.Host.ServiceIsRemote}}"]);
  if (r.code !== 0 || r.out.trim() !== "true false") throw new Error(`the rehearsal needs a local rootless podman, which answered: ${r.out.trim()}`);
}

/** The exact change a fork build makes to its approved source: the release source file with the fork origin. */
export function overlayOf(tree: string, sourceSha: string, origin: string = ORIGIN): string {
  const original = JSON.parse(execFileSync("git", ["show", `${sourceSha}:packaging/release-source.json`], { cwd: tree, encoding: "utf8" })) as Record<string, unknown>;
  return `${JSON.stringify({ ...original, downloadBase: origin }, null, 2)}\n`;
}

/** Releases 1 and 3 are the first approved pair and release 2 the second; a checkout must be exactly its slot's source. */
export function slotPair(checkout: string, treeName: string, approved: ApprovedPair[]): ApprovedPair {
  const pair = approved[treeName === "s1" ? 0 : 1];
  if (!pair) throw new Error("approved.json has no pair for this release slot");
  const head = trustedTree(checkout, approved);
  if (head !== pair.source) throw new Error(`${checkout} is at ${head}, not its release slot's approved source ${pair.source}`);
  return pair;
}

/** Why a snapshot's signed record for a release is not its slot's release (source, base, version or release id), or null. */
export function snapshotMismatch(rec: (n: 1 | 2 | 3) => SignedRecord, slots: ApprovedPair[]): string | null {
  for (const n of [1, 2, 3] as const) {
    const signed = rec(n).record;
    const slot = slots[n - 1];
    if (!signed || signed.sourceSha !== slot?.source || signed.upstreamSha !== slot?.upstream) return `staged release ${n} is not built from its slot's approved source and base`;
    if (signed.version !== RELEASES[n - 1]?.version || signed.releaseId !== RELEASES[n - 1]?.id) return `staged release ${n} is not release ${RELEASES[n - 1]?.id} at ${RELEASES[n - 1]?.version}`;
  }
  return null;
}

/** Takes the run's one copy of the staged releases, then checks that each record in that copy is its slot's release. */
export function snapshotRun(source: string, staged: string, slots: ApprovedPair[]): void {
  claim(staged);
  cpSync(source, staged, { recursive: true });
  const rec = (n: 1 | 2 | 3): SignedRecord => readRecord(join(staged, "releases", `v${RELEASES[n - 1]?.version}`, "release.json"));
  const unbound = snapshotMismatch(rec, slots);
  if (unbound) throw new Error(unbound);
}

/** What the build of one release says it built, from the build itself. `evidence` checks it again. */
export type BuildReceipt = { version: string; sourceSha: string; upstreamSha: string; overlaySha256: string; packages: Record<string, string> };

/** The receipt of a build that has just finished in `tree`, whose packages are in the fresh folder `out`. */
export function makeReceipt(tree: string, out: string, version: string, upstreamSha: string, endings: Awaited<ReturnType<typeof loadEndings>>, official = false, origin: string = ORIGIN): BuildReceipt {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: tree, encoding: "utf8" }).trim();
  const sourceSha = git("rev-parse", "HEAD");
  const overlay = readFileSync(join(tree, "packaging/release-source.json"), "utf8");
  if (official) {
    // An official-origin build changes nothing: its updater keeps the origin the approved source names.
    const changed = git("status", "--porcelain", "--untracked-files=no");
    if (changed !== "") throw new Error(`an official-origin build changed the checkout: ${changed}`);
  } else {
    const changed = git("status", "--porcelain", "--untracked-files=no");
    if (changed !== "M packaging/release-source.json") throw new Error(`the build changed more than the origin overlay: ${changed}`);
    if (overlay !== overlayOf(tree, sourceSha, origin)) throw new Error("the build's overlay is not exactly the fork origin");
  }
  const packages: Record<string, string> = {};
  for (const t of NATIVE_TARGETS) {
    const name = targetName(t, version, endings) as string;
    packages[name] = sha256Of(join(out, name));
  }
  return { version, sourceSha, upstreamSha, overlaySha256: createHash("sha256").update(overlay).digest("hex"), packages };
}

/** The build-result file a release's packages make: the source and base they came from and each package's digest and target. */
export function buildEvidence(
  dir: string,
  version: string,
  sourceSha: string,
  upstreamSha: string,
  endings: Awaited<ReturnType<typeof loadEndings>>,
): BuildEvidence {
  const artifacts = NATIVE_TARGETS.map((t) => {
    const name = targetName(t, version, endings) as string;
    const file = join(dir, name);
    return { ...t, name, sha256: sha256Of(file), packaged: packagedReading(file, t.kind as "deb" | "rpm") };
  });
  return { sourceSha, upstreamSha, artifacts };
}

/**
 * Builds one release's x64 packages from the approved source in a fresh folder `out` of `work/pkg`, and writes the
 * receipt of that build beside them. `origin` null builds with the origin the approved source names (an official-origin
 * build); otherwise it is written into the release source file. The build container reads the checkout's history through
 * one read-only object store, so a checkout whose history lives in another repository (an alternates file) is refused
 * before any container starts: repack it first with `git repack -a -d` and remove the alternates file.
 */
export async function buildRelease(o: { work: string; tree: string; version: string; pair: ApprovedPair; origin: string | null }): Promise<string> {
  requireLocalRootless();
  const guard = execFileSync("git", ["rev-parse", "--git-common-dir"], { cwd: o.tree, encoding: "utf8" }).trim();
  const objects = join(resolve(o.tree, guard), "objects");
  if (existsSync(join(objects, "info", "alternates"))) throw new Error(`${o.tree} reads its history from another repository; make it self-contained first (git repack -a -d, then remove ${join(objects, "info", "alternates")})`);
  const out = join(o.work, "pkg", o.version);
  // Creating the folder is the claim: it fails if another build or an earlier result holds it.
  mkdirSync(dirname(out), { recursive: true });
  mkdirSync(out);
  const build = join(o.work, "builds", `${o.version}-${randomBytes(3).toString("hex")}`);
  mkdirSync(dirname(build), { recursive: true });
  try {
    execFileSync("git", ["clone", "--quiet", "--shared", "--no-checkout", o.tree, build], { stdio: "pipe" });
    execFileSync("git", ["checkout", "--quiet", "--detach", o.pair.source], { cwd: build, stdio: "pipe" });
    if (o.origin) writeFileSync(join(build, "packaging/release-source.json"), overlayOf(build, o.pair.source, o.origin));
    mkdirSync(join(o.work, "cache"), { recursive: true });
    const built = spawnSync(
      "podman",
      [
        "run", "--rm", "--label", "inf4.owner=build", "-e", "CI=1",
        "-v", `${build}:/src`, "-v", `${objects}:${objects}:ro`, "-v", `${join(o.work, "cache")}:/cache`, "-v", `${out}:/out`,
        "-v", `${join(HERE, "native", "build.sh")}:/build.sh:ro`, "localhost/inf4-build:1", "bash", "/build.sh", o.version,
      ],
      { stdio: "inherit" },
    );
    if (built.status !== 0) throw new Error(`the build of ${o.version} failed`);
    const receipt = makeReceipt(build, out, o.version, o.pair.upstream, await loadEndings(o.tree), o.origin === null, o.origin ?? ORIGIN);
    writeFileSync(join(out, BUILD_RECEIPT_FILE), `${JSON.stringify(receipt, null, 2)}\n`);
    return receipt.sourceSha;
  } catch (error) {
    // A build that fails leaves no half-made result for another build to trust.
    rmSync(out, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(build, { recursive: true, force: true });
  }
}

/**
 * Checks a release's build receipt against the approved pair and the origin overlay, then writes its build-result file
 * from the packages. The digest of that file is returned, never stored beside it: the caller keeps it from this output
 * and gives it back to `stage`, so a file replaced after this point cannot vouch for itself.
 */
export async function writeEvidence(o: { dir: string; tree: string; version: string; pair: ApprovedPair; origin: string }): Promise<string> {
  const endings = await loadEndings(o.tree);
  const receipt = JSON.parse(readFileSync(join(o.dir, BUILD_RECEIPT_FILE), "utf8")) as BuildReceipt;
  const built = [
    receipt.version === o.version,
    receipt.sourceSha === o.pair.source,
    receipt.upstreamSha === o.pair.upstream,
    receipt.overlaySha256 === createHash("sha256").update(overlayOf(o.tree, o.pair.source, o.origin)).digest("hex"),
    NATIVE_TARGETS.every((t) => (targetName(t, o.version, endings) as string) in receipt.packages),
  ];
  if (built.includes(false)) throw new Error(`${o.version}: the build receipt does not bind these packages to the approved source, base and origin overlay (${built.join(",")})`);
  const e = buildEvidence(o.dir, o.version, o.pair.source, o.pair.upstream, endings);
  // The rows written are the ones the build receipt names, whatever the files held when they were checked above.
  for (const a of e.artifacts) if (receipt.packages[a.name] !== a.sha256) throw new Error(`${o.version}: ${a.name} changed after the build receipt`);
  const text = `${JSON.stringify(e, null, 2)}\n`;
  writeFileSync(join(o.dir, BUILD_EVIDENCE_FILE), text);
  return createHash("sha256").update(text).digest("hex");
}

function run(cmd: string, args: string[], input?: string): { code: number; out: string } {
  const r = spawnSync(cmd, args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}
const podman = (args: string[], input?: string) => run("podman", args, input);

/** A command inside a container, as a user, through a shell that does not read the user's startup files. */
function inside(container: string, user: string, script: string, env: Record<string, string> = {}) {
  const e = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  return podman(["exec", "-u", user, ...e, container, "bash", "-c", script]);
}

/** Creates a folder this run alone owns: it fails when the folder already exists, so no earlier run's files are ever reused. */
function claim(dir: string): void {
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, seconds: number): Promise<boolean> {
  for (let i = 0; i < seconds; i++) {
    if (check()) return true;
    await wait(1000);
  }
  return check();
}

const ORIGIN_SERVER = `
import http.server, ssl, os, sys
os.chdir("/srv/origin")
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("origin " + (fmt % args) + "\\n")
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain("/tls/server.crt", "/tls/server.key")
server = http.server.ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("ORIGIN_PORT", "443"))), Quiet)
server.socket = ctx.wrap_socket(server.socket, server_side=True)
server.serve_forever()
`;

/** A private CA and a server certificate for the fork origin's name, with the key-usage extensions that strict verifiers (Python 3.13 and later) require; the containers trust only this CA. */
function makeTls(dir: string): void {
  claim(dir);
  const ssl = (args: string[], cwd = dir) => execFileSync("openssl", args, { cwd, stdio: "pipe" });
  ssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.crt", "-days", "2", "-subj", "/CN=inf4 rehearsal CA", "-addext", "basicConstraints=critical,CA:true", "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-addext", "subjectKeyIdentifier=hash"]);
  ssl(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", `/CN=${ORIGIN_HOST}`]);
  writeFileSync(join(dir, "san.cnf"), `subjectAltName=DNS:${ORIGIN_HOST},DNS:${OFFICIAL_HOST}\nauthorityKeyIdentifier=keyid\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`);
  ssl(["x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.crt", "-days", "2", "-extfile", "san.cnf"]);
  writeFileSync(join(dir, "origin.py"), ORIGIN_SERVER);
}

type Run = { work: string; distro: "ubuntu" | "fedora"; evidence: string };

const fact = (obs: Observation[], id: string, ok: boolean, facts: Record<string, unknown>): void => {
  obs.push({ id, ok, facts });
  console.log(`${ok ? "PASS" : "FAIL"} ${id} ${JSON.stringify(facts)}`);
};

function sample(c: string): Record<string, string> {
  const r = inside(c, "worker", "bash /opt/inf4/inside.sh sample", { HOME: "/home/worker" });
  const out: Record<string, string> = { raw: r.out.trim(), code: String(r.code) };
  for (const line of r.out.split("\n")) {
    const m = /^service (\S+) active=(\S+) runs=(\S+) no-sandbox=(\S+) pid=(\d+) sandboxed=(\d+)/.exec(line);
    if (m) Object.assign(out, { label: m[1], active: m[2], runs: m[3], noSandbox: m[4], pid: m[5], sandboxed: m[6] });
    const p = /^package: (.*)$/.exec(line);
    if (p) out.package = p[1] ?? "";
    const l = /^link: (.*)$/.exec(line);
    if (l) out.link = l[1] ?? "";
    const h = /^helper: (.*)$/.exec(line);
    if (h) out.helper = h[1] ?? "";
  }
  return out;
}

async function execute(o: Run): Promise<Observation[]> {
  const obs: Observation[] = [];
  const keys = join(o.work, "keys");
  // Every container, the network and the served folder of this run carry this run's own id; the cleanup removes
  // those and nothing else, and no earlier run's release is ever served.
  const runId = randomBytes(4).toString("hex");
  // Everything the run writes lives in one folder it claims first; only a claimed folder is removed afterwards.
  const runRoot = join(o.work, "runs", `${o.distro}-${runId}`);
  const originRoot = join(runRoot, "origin");
  const officialRoot = join(runRoot, "official-origin");
  // A certificate for both origin names, made for this run and removed with it.
  const tls = join(runRoot, "tls");
  // The run reads every release from its own copy, taken once: what the gate checks, the installer installs and the
  // origin serves is that one copy, never the staged folder as it is later.
  const staged = join(runRoot, "staged");
  const c = `inf4-${o.distro}-${runId}`;
  const originName = `inf4-origin-${o.distro}-${runId}`;
  const officialOrigin = `inf4-official-${o.distro}-${runId}`;
  // The official-origin package this run offers and installs is one private copy, checked once against its build receipt.
  const officialCopy = join(runRoot, "official-package");
  const tamperedDir = join(runRoot, "tampered");
  const network = `inf4-net-${runId}`;
  const readyImage = `localhost/inf4-${o.distro}-ready:1`;
  const owner = ["--label", `inf4.owner=${runId}`];
  const approved = JSON.parse(readFileSync(join(o.work, "approved.json"), "utf8")) as ApprovedPair[];
  const trusted = JSON.parse(readFileSync(join(keys, "fingerprint.json"), "utf8")).fingerprint as string;
  const forkDefault = readFileSync(join(o.work, "fork-default.txt"), "utf8").trim();
  const rec = (n: 1 | 2 | 3): SignedRecord => readRecord(join(staged, "releases", `v${RELEASES[n - 1]?.version}`, "release.json"));
  const dirOf = (n: 1 | 2 | 3) => join(staged, "releases", `v${RELEASES[n - 1]?.version}`);
  const treeOf = (n: 1 | 2 | 3) => join(o.work, "clean", RELEASES[n - 1]?.tree ?? "");
  const kindOf: "deb" | "rpm" = o.distro === "ubuntu" ? "deb" : "rpm";
  const target = { platform: "linux" as const, arch: "x64" as const, kind: kindOf };
  const endingsByRelease: Record<number, Awaited<ReturnType<typeof loadEndings>>> = {};
  let networkMade = false;
  let runRootClaimed = false;
  let runtimeChecked = false;
  console.log(`run ${runId}`);
  try {
  // The snapshot is taken first, under the cleanup below, and each of its records must be its slot's release before
  // any checkout's code is loaded or any container is made.
  claim(runRoot);
  runRootClaimed = true;
  const slots = [1, 2, 3].map((n) => slotPair(treeOf(n as 1 | 2 | 3), RELEASES[n - 1]?.tree ?? "", approved));
  snapshotRun(join(o.work, "staged"), staged, slots);
  requireLocalRootless();
  runtimeChecked = true;
  for (const n of [1, 2, 3] as const) endingsByRelease[n] = await loadEndings(treeOf(n));
  // Each official-origin build is the one `build --official true` made of release 1's source, and its own updater says so.
  // One private copy of each package is checked against its build receipt (source, base, the approved release-source file
  // digest and the package digest) and is the copy that is installed or served: the build folder is not read again.
  const approvedSourceFile = createHash("sha256")
    .update(execFileSync("git", ["show", `${slots[0]?.source}:packaging/release-source.json`], { cwd: treeOf(1), encoding: "utf8" }))
    .digest("hex");
  const officialInput = (release: { version: string }, into: string) => {
    const name = targetName(target, release.version, endingsByRelease[1] as never) as string;
    const from = join(o.work, "pkg", release.version);
    claim(into);
    const receipt = JSON.parse(readFileSync(join(from, BUILD_RECEIPT_FILE), "utf8")) as BuildReceipt;
    cpSync(join(from, name), join(into, name));
    const digest = sha256Of(join(into, name));
    if (
      receipt.version !== release.version || receipt.sourceSha !== slots[0]?.source || receipt.upstreamSha !== slots[0]?.upstream ||
      receipt.overlaySha256 !== approvedSourceFile || receipt.packages[name] !== digest
    )
      throw new Error(`the official-origin package ${release.version} is not the build of release 1's approved source and base that its receipt names`);
    const read = packagedReading(join(into, name), kindOf);
    if (read.downloadBase !== OFFICIAL_BASE || read.version !== release.version) throw new Error(`the official-origin package's updater reads ${read.downloadBase} for ${read.version}`);
    writeFileSync(join(into, `${name}.sha256`), `${digest}  ${name}\n`);
    return name;
  };
  const officialName = officialInput(OFFICIAL_RELEASE, officialCopy);
  const offerCopy = join(runRoot, "official-offer");
  officialInput(OFFICIAL_OFFER, offerCopy);
  const nameOf = (n: 1 | 2 | 3) => targetName(target, RELEASES[n - 1]?.version ?? "", endingsByRelease[n] as never) as string;
  const verifyFor = (n: 1 | 2 | 3, artifactDir = dirOf(n), signed: SignedRecord = rec(n)) => ({
    signed,
    trustedKeys: [trusted],
    approved,
    forkDefaultSha: forkDefault,
    forkBase: ORIGIN,
    repo: treeOf(n),
    // Each release is a clean clone of its own source, so each is judged in its own clone.
    repos: Object.fromEntries(([1, 2, 3] as const).map((k) => [rec(k).record.sourceSha, treeOf(k)])),
    previous: n === 1 ? null : rec(1),
    installed: n === 1 ? null : rec((n - 1) as 1 | 2),
    targets: NATIVE_TARGETS,
    endings: endingsByRelease[n] as never,
    artifactDir,
  });

  // The run id names everything this run makes. The cleanup below finds it by that label, so a container that was
  // created but never started is removed too, and `podman rm -f $(podman ps -aq --filter label=inf4.owner=<run id>)` removes exactly this run's.
  // Every guest-facing server is on an internal network: no route leaves this computer, so a name that did not
  // resolve to its own disposable server could reach nothing, and the check below proves the route is closed.
  if (podman(["image", "exists", readyImage]).code !== 0) throw new Error(`${readyImage} is missing: run \`prepare --distro ${o.distro}\` first`);
  claim(originRoot);
  claim(officialRoot);
  makeTls(tls);
  writeFileSync(join(originRoot, "whoami"), "fork-origin\n");
  writeFileSync(join(officialRoot, "whoami"), "official-origin\n");
  const net = podman(["network", "create", "--internal", ...owner, network]);
  if (net.code !== 0) throw new Error(`the network did not start: ${net.out}`);
  networkMade = true;
  const started = podman([
    "run", "-d", ...owner, "--name", originName, "--network", network, "--network-alias", ORIGIN_HOST, "-e", `ORIGIN_PORT=${ORIGIN_PORT}`,
    "-v", `${tls}:/tls:ro`, "-v", `${originRoot}:/srv/origin:ro`, "localhost/inf4-ubuntu:1", "python3", "/tls/origin.py",
  ]);
  if (started.code !== 0) throw new Error(`the origin did not start: ${started.out}`);
  const officialStart = podman([
    "run", "-d", ...owner, "--name", officialOrigin, "--network", network, "--network-alias", OFFICIAL_HOST,
    "-v", `${tls}:/tls:ro`, "-v", `${officialRoot}:/srv/origin:ro`, "localhost/inf4-ubuntu:1", "python3", "/tls/origin.py",
  ]);
  if (officialStart.code !== 0) throw new Error(`the official-name origin did not start: ${officialStart.out}`);
  const up = podman([
    "run", "-d", ...owner, "--name", c, "--systemd=always", "--network", network, "--security-opt", "label=disable",
    "-v", `${tls}/ca.crt:/ca/ca.crt:ro`, "-v", `${join(o.work, "node")}:/opt/node:ro`,
    "-v", `${join(o.work, "src", "r1")}:/opt/home-src:O`, "-v", `${join(HERE, "native")}:/opt/inf4:ro`,
    readyImage,
  ]);
  if (up.code !== 0) throw new Error(`the container did not start: ${up.out}`);
  const pidOne = podman(["exec", c, "cat", "/proc/1/comm"]);
  if (pidOne.code !== 0 || pidOne.out.trim() !== "systemd") throw new Error(`the guest's first process is ${pidOne.out.trim() || "unreadable"}, not systemd: rebuild the ready image with \`prepare\``);
  // The start time of the guest's first process: a new value shows a real reboot of the guest.
  const initId = () => {
    const r = inside(c, "root", "awk '{ print $22 }' /proc/1/stat");
    return r.code === 0 && /^\d+$/.test(r.out.trim()) ? r.out.trim() : "";
  };
  const label = "com.getinfinitary.infinitary.work.service";
  const reachedCount = () => {
    const text = inside(c, "root", "cat /run/inf4/home.json").out;
    try {
      return (JSON.parse(text).reached as unknown[]).length;
    } catch {
      return 0;
    }
  };
  // One reader of the installed program's version line; the program's own exit status is kept, not the pipe's.
  const versionLine = () => inside(c, "worker", 'o=$(/opt/infinitary/infinitary work version 2>&1) || exit 1; printf "%s\\n" "$o" | head -n 1', { HOME: "/home/worker" });
  const installedVersion = () => versionLine().out.trim();
  const asWorker = (script: string) => inside(c, "worker", script, userEnv());
  // The package manager's version of release n (a .deb keeps the plain version, a .rpm adds its release number).
  const expectedPackage = (n: 1 | 2 | 3) => `${RELEASES[n - 1]?.version.replace("-alpha.", "~alpha.")}${kindOf === "rpm" ? "-1" : ""}`;
  const isInstalled = (n: 1 | 2 | 3, r: Record<string, string>) =>
    r.package === expectedPackage(n) && installedVersion().includes(RELEASES[n - 1]?.version ?? "?");
  // The command on the person's path leads into the package, as the package's install script registers it.
  // It leads into the package and runs: it must answer with the installed release.
  const commandLinked = (r: Record<string, string>, n: 1 | 2 | 3) =>
    /^\/opt\/infinitary\/.*infinitary$/.test(r.link ?? "") &&
    inside(c, "worker", "infinitary work version 2>&1 | head -n 1", { HOME: "/home/worker" }).out.includes(RELEASES[n - 1]?.version ?? "?");
  // A start that failed for real, as systemd reports it: the program could not be executed (status 203), not merely "not active".
  const failedStart = () => {
    const out = asWorker(`systemctl --user show -p ActiveState -p ExecMainStatus -p Result ${label}`).out;
    const read = (key: string) => new RegExp(`^${key}=(.*)$`, "m").exec(out)?.[1] ?? "";
    return { active: read("ActiveState"), exec: read("ExecMainStatus"), result: read("Result") };
  };
  // The release is checked as the whole real-release gate does, against the version the guest reports, and a refusal
  // stops the run before anything is published.
  const gateFor = (n: 2 | 3) => {
    const reported = /Infinitary (\S+)/.exec(installedVersion())?.[1];
    const options = verifyFor(n);
    if (!reported || reported !== options.installed?.record.version) throw new Error(`the guest reports ${reported}, not the release the gate was told is installed`);
    const verdict = verifyRelease({ ...options, allowStandIn: false, linkOnly: false });
    if (!verdict.ok) throw new Error(`the gate refused release ${n}: ${verdict.failures.map((f) => f.code).join(",")}`);
  };
  // The unit's own journal records the failure. Its restart policy retries the start, so systemd shows it as
  // activating (auto-restart) between tries and never rests in `failed`; the policy is the package's and is left as it is.
  // A fault's lines are those after a cursor taken, successfully, just before it; a failed reading is never "no lines".
  const journalCursor = (): string => {
    const r = inside(c, "root", "journalctl --no-pager -n 0 --show-cursor");
    const m = /-- cursor: (\S+)/.exec(r.out);
    if (r.code !== 0 || !m) throw new Error(`the journal's cursor could not be read: ${r.out.trim()}`);
    return m[1] as string;
  };
  const journalAfter = (cursor: string): string[] | null => {
    const r = inside(c, "root", `journalctl --no-pager -o cat --after-cursor=${shellQuote(cursor)}`);
    return r.code === 0 ? r.out.split("\n").filter((l) => l.includes(`${label}: Failed with result 'exit-code'`)) : null;
  };
  // The first reading in which a start has failed for real and the journal holds a line it did not hold before the fault;
  // that reading, and not a later one, is what is kept.
  const awaitFailedStart = async (cursor: string) => {
    let seen: { sample: ReturnType<typeof failedStart>; journal: string[] } | null = null;
    await until(() => {
      const f = failedStart();
      const lines = journalAfter(cursor);
      if (f.active !== "active" && f.exec === "203" && f.result === "exit-code" && lines && lines.length > 0) seen = { sample: f, journal: lines };
      return seen !== null;
    }, 60);
    return seen as { sample: ReturnType<typeof failedStart>; journal: string[] } | null;
  };
  // Sessions of the worker that are not system ones: a failed query reads "query-failed", which no pass accepts.
  const userSessions = () =>
    inside(
      c,
      "root",
      "q=$(loginctl list-sessions --no-legend 2>&1) || { echo query-failed; exit 0; }; n=0; for id in $(echo \"$q\" | awk '{ print $1 }'); do k=$(loginctl show-session $id -p Class --value 2>&1) || { echo query-failed; exit 0; }; [ \"$k\" = user ] && n=$((n+1)); done; echo $n",
    ).out.trim();

    const boot = inside(c, "root", "bash /opt/inf4/inside.sh boot");
    const trust =
      o.distro === "ubuntu"
        ? "cp /ca/ca.crt /usr/local/share/ca-certificates/inf4.crt && update-ca-certificates >/dev/null"
        : "cp /ca/ca.crt /etc/pki/ca-trust/source/anchors/inf4.crt && update-ca-trust";
    const trusted0 = inside(c, "root", trust);
    fact(obs, "container-ready", /systemd: (running|degraded)/.test(boot.out) && trusted0.code === 0, {
      boot: boot.out.trim(),
      os: inside(c, "root", ". /etc/os-release; echo $PRETTY_NAME").out.trim(),
    });

    // The stand-in home is a system unit, so it is up at every boot before anyone logs in.
    const homeUnit = [
      "[Unit]", "Description=Stand-in home of the native fork rehearsal", "After=network.target",
      "[Service]", "WorkingDirectory=/opt/home-src", "Environment=PATH=/opt/node/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      "ExecStart=/opt/node/bin/node node_modules/@playwright/test/cli.js test --config playwright.wsl.config.ts --timeout 21600000 tests/wsl/inf4-home.spec.ts",
      "ExecStartPre=/bin/cp /opt/inf4/home.spec.ts /opt/home-src/tests/wsl/inf4-home.spec.ts", "Restart=on-failure", "[Install]", "WantedBy=multi-user.target", "",
    ].join("\n");
    writeFileSync(join(runRoot, "inf4-home.service"), homeUnit);
    podman(["cp", join(runRoot, "inf4-home.service"), `${c}:/etc/systemd/system/inf4-home.service`]);
    inside(c, "root", "mkdir -p /run/inf4 && systemctl daemon-reload && systemctl enable --now inf4-home.service");
    const homeUp = await until(() => inside(c, "root", "test -f /run/inf4/home-ready").code === 0, 240);
    fact(obs, "home-ready", homeUp, { unit: inside(c, "root", "systemctl is-active inf4-home.service").out.trim() });

    // Before either updater runs: each origin name reaches its own disposable server, and the guest is attached to
    // this run's internal network alone with no default route. Nothing outside is contacted to prove it.
    const internalRead = podman(["network", "inspect", "--format", "{{.Internal}}", network]);
    const attachedRead = podman(["inspect", "--format", "{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}", c]);
    const internal = internalRead.out.trim();
    const attached = attachedRead.out.trim();
    const route4 = inside(c, "root", "ip -4 route show default");
    const route6 = inside(c, "root", "ip -6 route show default");
    const defaultRoutes = [route4, route6].reduce((n, r) => n + r.out.split("\n").filter((l) => l.startsWith("default")).length, 0);
    const isolated = internalRead.code === 0 && attachedRead.code === 0 && internal === "true" && attached === network && route4.code === 0 && route6.code === 0 && defaultRoutes === 0;
    // No name is looked up or contacted until the isolation is proved.
    if (!isolated) {
      fact(obs, "origins-local-only", false, { internalNetwork: internal, attachedTo: attached, defaultRoutes, ipv4Read: route4.code, ipv6Read: route6.code });
      throw new Error("the guest is not isolated on the run's internal network; no name is contacted");
    }
    const whoami = (host: string, port = "") => podman(["exec", c, "curl", "-sS", "--noproxy", "*", "-m", "15", `https://${host}${port}/whoami`]);
    const forkWho = whoami(ORIGIN_HOST, ORIGIN_PORT === "443" ? "" : `:${ORIGIN_PORT}`);
    const officialWho = whoami(OFFICIAL_HOST);
    const reached = forkWho.code === 0 && forkWho.out.trim() === "fork-origin" && officialWho.code === 0 && officialWho.out.trim() === "official-origin";
    fact(obs, "origins-local-only", isolated && reached, {
      forkName: forkWho.out.trim(), officialName: officialWho.out.trim(), internalNetwork: internal, attachedTo: attached, defaultRoutes,
    });
    if (!reached) throw new Error("the origins are not local-only; no updater is run");

    // The first release goes through the verified path: the gate, then the real root installer under sudo.
    const installScript = (await import(join(treeOf(1), "src/core/update/rootInstall.ts"))).rootInstallScript({ work: true }) as string;
    const installRun = (n: 1 | 2 | 3, observed: { version: string } | "fresh") => {
      const seen: { code?: number; out?: string; sha?: string } = {};
      const verdict = installVerified({
        verify: verifyFor(n),
        target,
        observed,
        install: (file, sha, kind) => {
          seen.sha = sha;
          // A real-origin run installs the package the publisher signed, not any package that matches the disposable record.
          if (REAL && n === 1 && REAL_PINS.get(kind) !== sha) return false;
          inside(c, "root", "mkdir -p /var/tmp/inf4-pkg && chmod 755 /var/tmp/inf4-pkg");
          podman(["cp", file, `${c}:/var/tmp/inf4-pkg/pkg.${kind}`]);
          inside(c, "root", `chmod 644 /var/tmp/inf4-pkg/pkg.${kind}`);
          const r = inside(c, "worker", `sudo sh -c ${shellQuote(installScript)} sh /var/tmp/inf4-pkg/pkg.${kind} ${sha} ${kind}`);
          seen.code = r.code;
          seen.out = r.out.slice(-2000);
          return r.code === 0;
        },
      });
      return { verdict, seen };
    };
    trustedTree(treeOf(1), approved);
    const absentBefore =
      inside(c, "root", 'if command -v dpkg-query >/dev/null; then ! dpkg-query -W infinitary 2>/dev/null; else ! rpm -q infinitary >/dev/null 2>&1; fi && test ! -e /opt/infinitary').code === 0;
    const lingerBefore = inside(c, "root", "loginctl show-user worker -p Linger --value 2>&1").out.trim();
    // A guest that is not fresh never reaches the installer.
    if (!absentBefore) throw new Error("the guest already has an infinitary install; the first install needs a fresh one");
    const first = installRun(1, "fresh");
    const afterInstall = sample(c);
    const packageType = inside(c, "root", "cat /opt/infinitary/resources/package-type").out.trim();
    fact(obs, "install-first", first.verdict.ok && first.seen.code === 0 && (!REAL || first.seen.sha === REAL_PINS.get(kindOf)) && isInstalled(1, afterInstall) && commandLinked(afterInstall, 1) && packageType === kindOf, {
      absentBefore, package: afterInstall.package, link: afterInstall.link,
      verdict: first.verdict.ok,
      installerExit: first.seen.code,
      installedSha256: first.seen.sha,
      pinnedSha256: REAL ? REAL_PINS.get(kindOf) : null,
      tail: first.seen.out?.split("\n").slice(-4),
      version: installedVersion(),
      packageType,
    });
    const linger = inside(c, "root", "loginctl show-user worker -p Linger --value").out.trim();
    fact(obs, "linger-from-install", lingerBefore !== "yes" && linger === "yes", { lingerBefore, linger });

    // The origin and version the installed updater reads are the release's own, read from the guest's package.
    const updaterText = inside(c, "root", "cat /opt/infinitary/resources/updater/infinitary-update").out;
    const read = parseUpdater(updaterText);
    fact(obs, "installed-updater-origin", read?.downloadBase === ORIGIN && read?.version === RELEASES[0].version, { read });

    // A package that fails a check never reaches the installer.
    const tampered = tamperedDir;
    claim(tampered);
    cpSync(dirOf(2), tampered, { recursive: true });
    const victim = join(tampered, nameOf(2));
    flipLastByte(victim, runRoot);
    let reachedInstaller = false;
    const refused = installVerified({
      verify: verifyFor(2, tampered),
      target,
      observed: { version: RELEASES[0].version },
      install: () => {
        reachedInstaller = true;
        return true;
      },
    });
    fact(obs, "tampered-never-installs", !refused.ok && !reachedInstaller, { failures: refused.ok ? [] : refused.failures.map((f) => f.code) });

    // The package's own program joins the stand-in home; the user's service must then run with the sandbox on.
    inside(c, "worker", "bash /opt/inf4/inside.sh join", { HOME: "/home/worker" });
    const joinedAt = await until(() => reachedCount() > 0, 180);
    let s = sample(c);
    // The app's own classification of the joined work, written by `work join --background`.
    const background = inside(c, "worker", "cat /home/worker/background.txt", { HOME: "/home/worker" }).out.trim();
    fact(obs, "service-up", joinedAt && background === "running" && s.active === "active" && s.runs === "package" && s.noSandbox === "no" && Number(s.sandboxed) > 0, {
      reached: reachedCount(), background, ...pick(s),
    });

    // The sandbox reading above can fail: with the flag put on one more process of the worker the same reading must say
    // so, while the installed service stays sandboxed, and it must read clean again once that process ends. The flag is
    // spelled in two parts so the control's own command line never carries it.
    const serviceBefore = sample(c);
    const control = inside(c, "worker", 'F=--no-; F="${F}sandbox"; nohup bash -c \'exec -a "/opt/infinitary/infinitary $0" sleep 120\' "$F" >/dev/null 2>&1 & echo $!', { HOME: "/home/worker" });
    const controlPid = control.out.trim();
    const launched = control.code === 0 && /^[1-9]\d*$/.test(controlPid);
    // The probe must be seen before the reading counts, and it is ended by its own process number, never a group.
    const probeSeen = launched && (await until(() => sample(c).noSandbox === "yes", 20));
    const flagged = sample(c);
    const ended = launched && inside(c, "worker", `kill ${controlPid}`).code === 0;
    const cleared = ended && (await until(() => sample(c).noSandbox === "no", 20));
    const serviceAfter = sample(c);
    fact(obs, "sandbox-detector-control", launched && probeSeen && flagged.noSandbox === "yes" && flagged.runs === "package" && Number(flagged.sandboxed) > 0 && ended && cleared && serviceAfter.pid === serviceBefore.pid && serviceAfter.active === "active" && serviceAfter.noSandbox === "no", {
      launched, probeSeen, flagged: pick(flagged), ended, clearedAfterEnd: cleared, sameService: serviceAfter.pid === serviceBefore.pid,
    });

    // Cold start: the container's systemd boots again and nobody logs in. The service must start on its own and
    // connect to the home, which is also started at boot, with no session of the worker's ever opened.
    const before = sample(c);
    const reachedBefore = reachedCount();
    const initStartBefore = initId();
    const restart1 = podman(["restart", "-t", "30", c]);
    const back = inside(c, "root", "bash /opt/inf4/inside.sh boot");
    const connected = await until(() => sample(c).active === "active" && reachedCount() > 0, 180);
    s = sample(c);
    const sessions = userSessions();
    const initStart = initId();
    fact(obs, "boot-without-login", restart1.code === 0 && initStartBefore !== "" && initStart !== "" && connected && sessions === "0" && initStart !== initStartBefore && s.runs === "package" && s.pid !== before.pid && Number(s.sandboxed) > 0 && /user manager: active/.test(back.out) && /linger: yes/.test(back.out), {
      reachedBeforeBoot: reachedBefore, reachedAfterBoot: reachedCount(), sessions, pidBefore: before.pid, initStart, initStartBefore, boot: back.out.trim(), ...pick(s),
    });

    // Without linger the same restart brings up no user manager and no service, so the boot start above is linger's doing.
    // The service is stopped first: a process killed with the container leaves Chromium's single-instance lock behind,
    // and in the next boot a low process number can match it, so the app then believes it is already running.
    asWorker(`systemctl --user stop ${label}`);
    inside(c, "root", "loginctl disable-linger worker");
    const initBeforeOff = initId();
    const restart2 = podman(["restart", "-t", "30", c]);
    await wait(25000);
    // Every linger-off reading is taken here, before linger is turned back on.
    const lingerOff = inside(c, "root", "bash /opt/inf4/inside.sh boot");
    const lingerOffSample = sample(c);
    const lingerOffSessions = userSessions();
    // A failed query is not an absence: the user manager must read "inactive" with a successful query, and the
    // package's program must be confirmed not running (pgrep exits 1 for no match, 2 or more for a failure).
    const managerOff = inside(c, "root", "systemctl show -p ActiveState --value user@1000.service");
    const programOff = inside(c, "root", "pgrep -u worker -f /opt/infinitary/infinitary");
    const initAfterOff = initId();
    inside(c, "root", "loginctl enable-linger worker");
    const lingerBack = await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0 && reachedCount() > 0, 180);
    // The same checked readings as the first boot. The app writes its startup classification once, when the work joins
    // (`background`, read above with linger on); it has no way to be asked again, so the linger-off boot is judged by
    // what it observes (no user manager, no service, no session) and the setup-time classification is reported beside it.
    const lingerOffProbed = lingerOffSample.code === "0" && lingerOffSample.active === "none" && lingerOff.code === 0 && managerOff.code === 0 && managerOff.out.trim() === "inactive" && programOff.code === 1;
    fact(obs, "boot-needs-linger", restart2.code === 0 && initBeforeOff !== "" && initAfterOff !== "" && lingerOffProbed && initAfterOff !== initBeforeOff && /user manager: inactive/.test(lingerOff.out) && lingerOffSessions === "0" && lingerBack, {
      restarted: initAfterOff !== initBeforeOff, lingerOff: lingerOff.out.trim(), sessionsWithoutLinger: lingerOffSessions, serviceWithoutLinger: lingerOffSample.active, probeExit: lingerOffSample.code, managerState: managerOff.out.trim(), programProbeExit: programOff.code, restartExit: restart2.code, serviceAfterLinger: sample(c).active,
      setupTimeClassification: background,
    });

    // A sandboxed restart: the user's own systemd restarts the service, which comes back with the sandbox enforced.
    const beforeRestart = sample(c);
    const restart = asWorker(`systemctl --user restart ${label}`);
    await until(() => sample(c).active === "active" && sample(c).pid !== beforeRestart.pid && Number(sample(c).sandboxed) > 0, 90);
    s = sample(c);
    fact(
      obs,
      "sandboxed-restart",
      restart.code === 0 && beforeRestart.runs === "package" && s.runs === "package" && beforeRestart.noSandbox === "no" && Number(beforeRestart.sandboxed) > 0 && s.active === "active" && s.pid !== beforeRestart.pid && s.noSandbox === "no" && Number(s.sandboxed) > 0,
      {
        pidBefore: beforeRestart.pid, sandboxedBefore: beforeRestart.sandboxed, ...pick(s),
      },
    );

    // A failed start and its recovery in place: the program cannot run, then it can.
    const journaledBefore = journalCursor();
    inside(c, "root", "chmod 000 /opt/infinitary/infinitary");
    asWorker(`systemctl --user restart ${label}`);
    const failedStartSeen = await awaitFailedStart(journaledBefore);
    const failedFor = failedStartSeen !== null;
    inside(c, "root", "chmod 755 /opt/infinitary/infinitary");
    asWorker(`systemctl --user reset-failed ${label}; systemctl --user restart ${label}`);
    const recovered = await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0, 120);
    s = sample(c);
    fact(obs, "failed-start-recovers", failedFor && recovered && s.runs === "package" && s.noSandbox === "no" && isInstalled(1, s), {
      fault: "chmod 000 on the packaged executable", duringFault: failedStartSeen?.sample, newJournalLines: failedStartSeen?.journal, afterRecovery: s.active, ...pick(s),
    });

    // The update: nothing newer is published, then release 2 is, after its gate.
    const updater = "/opt/infinitary/resources/updater/infinitary-update";
    const publish = (n: 1 | 2 | 3, mutate?: (file: string) => void) => {
      const version = RELEASES[n - 1]?.version ?? "";
      const to = join(originRoot, "releases", `v${version}`);
      // The release is copied to a private folder and checked there, by its own record and files, and that same folder
      // is moved into the served tree: the served bytes are the checked bytes. Only the negative controls alter a
      // checked copy, and they say so by passing `mutate`.
      const candidate = join(runRoot, "candidates", version);
      rmSync(candidate, { recursive: true, force: true });
      mkdirSync(dirname(candidate), { recursive: true });
      try {
        cpSync(dirOf(n), candidate, { recursive: true });
        const served = verifyRelease({ ...verifyFor(n, candidate, readRecord(join(candidate, "release.json"))), allowStandIn: false, linkOnly: false });
        if (!served.ok) throw new Error(`the copy to publish for release ${n} fails the gate: ${served.failures.map((f) => f.code).join(",")}`);
        mutate?.(join(candidate, nameOf(n)));
        rmSync(to, { recursive: true, force: true });
        mkdirSync(dirname(to), { recursive: true });
        renameSync(candidate, to);
      } finally {
        rmSync(candidate, { recursive: true, force: true });
      }
    };
    const update = (version: string | 1 | 2 | 3) => inside(c, "root", `${updater} alpha ${typeof version === "number" ? RELEASES[version - 1]?.version : version}`);
    const none = update(2);
    fact(obs, "update-unpublished-refused", none.code === 6 && isInstalled(1, sample(c)), { exit: none.code, said: none.out.trim().split("\n").pop() });

    // The official-origin release (its real package and checksum line) is on the official origin only. The fork build's
    // updater is asked for it: it reads its own origin, finds nothing there (a local 404) and never calls the official one.
    // The evidence is the requests each origin logged during the one updater call: the asked origin answered the exact
    // checksum request with a 404 and the other origin was not asked at all. A log that cannot be read is no evidence.
    const requestLines = (name: string) => {
      const logs = podman(["logs", name]);
      if (logs.code !== 0) throw new Error(`the log of ${name} could not be read: ${logs.out.trim()}`);
      return logs.out.split("\n").filter((l) => /"(GET|HEAD|POST|PUT) \//.test(l));
    };
    const window = (name: string, from: number) => requestLines(name).slice(from);
    const askedSidecar404 = (lines: string[], version: string, sidecar: string) =>
      lines.filter((l) => l.includes(`"GET /releases/v${version}/${sidecar} `) && /" 404 /.test(l)).length === 1 && !lines.some((l) => /" 200 /.test(l));
    const offerVersion = OFFICIAL_OFFER.version;
    const officialDir = join(officialRoot, "releases", `v${offerVersion}`);
    mkdirSync(dirname(officialDir), { recursive: true });
    cpSync(offerCopy, officialDir, { recursive: true });
    const readUpdater = () => parseUpdater(inside(c, "root", "cat /opt/infinitary/resources/updater/infinitary-update").out);
    // One reading of what is installed; any failed part makes the whole reading null, which no check accepts.
    const identity = () => {
      const read = sample(c);
      const updater = readUpdater();
      const versionRead = versionLine();
      const version = versionRead.out.trim();
      // Exact readings only: the package manager's version string, the program's own "Infinitary <version>" line and
      // both fields of the installed updater.
      const exact = read.code === "0" && /^[0-9][\w.~+-]*$/.test(read.package ?? "") && versionRead.code === 0 && /^Infinitary \S+/.test(version) && !!updater?.downloadBase && !!updater?.version;
      return exact && updater ? { package: read.package as string, version, updater } : null;
    };
    const identityBefore = identity();
    const offerSidecar = `${targetName(target, offerVersion, endingsByRelease[1] as never) as string}.sha256`;
    const forkMark = requestLines(originName).length;
    const officialMark = requestLines(officialOrigin).length;
    const offOrigin = update(offerVersion);
    const forkWindow = window(originName, forkMark);
    const officialWindow = window(officialOrigin, officialMark);
    const identityAfter = identity();
    fact(
      obs,
      "fork-updater-ignores-official-only-release",
      offOrigin.code === 6 && isInstalled(1, sample(c)) && identityBefore !== null && JSON.stringify(identityBefore) === JSON.stringify(identityAfter) && identityAfter?.updater?.downloadBase === ORIGIN &&
        askedSidecar404(forkWindow, offerVersion, offerSidecar) && officialWindow.length === 0,
      { offered: offerVersion, exit: offOrigin.code, sidecar: offerSidecar, forkRequests: forkWindow, officialRequests: officialWindow, identityBefore, identityAfter },
    );
    rmSync(officialDir, { recursive: true, force: true });

    // The release is published only after the gate has accepted it; a refusal stops the run here.
    gateFor(2);
    publish(2);
    const took2 = update(2);
    const afterUpdate = sample(c);
    fact(obs, "update-to-second", took2.code === 0 && took2.out.includes(`installed=${RELEASES[1]?.version}`) && isInstalled(2, afterUpdate), {
      gate: true, exit: took2.code, said: took2.out.trim().split("\n").slice(-2), package: afterUpdate.package, link: afterUpdate.link,
    });
    fact(obs, "command-after-update", commandLinked(afterUpdate, 2), { package: afterUpdate.package, link: afterUpdate.link || "(none)" });
    asWorker(`systemctl --user restart ${label}`);
    await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0, 90);
    s = sample(c);
    fact(obs, "second-runs", s.active === "active" && s.runs === "package" && s.noSandbox === "no" && Number(s.sandboxed) > 0 && isInstalled(2, s), {
      version: installedVersion(), ...pick(s),
    });
    const same = update(2);
    publish(1);
    const older = update(1);
    fact(obs, "never-goes-back", same.code === 3 && older.code === 3 && isInstalled(2, sample(c)), { sameExit: same.code, olderExit: older.code });

    // A published package that differs from its checksum stops the updater with the installed release unchanged.
    publish(3, (file) => flipLastByte(file, runRoot));
    const changed = update(3);
    fact(obs, "changed-package-refused", changed.code === 65 && isInstalled(2, sample(c)), { exit: changed.code, version: installedVersion() });

    // Release 2 will not start; the forward recovery release (release 1's source, a higher version) replaces it.
    // Checked while the guest can still report its release, and published only after the fault is in place.
    gateFor(3);
    const journaledBeforeRollback = journalCursor();
    inside(c, "root", "chmod 000 /opt/infinitary/infinitary");
    asWorker(`systemctl --user restart ${label}`);
    const brokenSeen = await awaitFailedStart(journaledBeforeRollback);
    const brokenFor = brokenSeen !== null;
    publish(3);
    const took3 = update(3);
    asWorker(`systemctl --user reset-failed ${label}; systemctl --user restart ${label}`);
    await until(() => sample(c).active === "active" && Number(sample(c).sandboxed) > 0, 120);
    s = sample(c);
    fact(obs, "command-after-rollback", commandLinked(s, 3), { package: s.package, link: s.link || "(none)" });
    fact(
      obs,
      "rollback-as-forward-release",
      brokenFor && took3.code === 0 && s.active === "active" && s.runs === "package" && Number(s.sandboxed) > 0 && isInstalled(3, s),
      { gate: true, brokenFor, fault: "chmod 000 on the packaged executable", whileBroken: brokenSeen?.sample, newJournalLines: brokenSeen?.journal, exit: took3.code, version: installedVersion(), ...pick(s) },
    );

    // The official-origin build replaces the fork's by a package-manager downgrade, which is checked by the package
    // manager's own version and the installed updater's own identity before and after the refusal. It is then asked for
    // the fork's newest release, which only the fork origin holds: it reads the official name only and takes nothing.
    inside(c, "root", "mkdir -p /var/tmp/inf4-pkg && chmod 755 /var/tmp/inf4-pkg");
    podman(["cp", join(officialCopy, officialName), `${c}:/var/tmp/inf4-pkg/official.${kindOf}`]);
    inside(c, "root", `chmod 644 /var/tmp/inf4-pkg/official.${kindOf}`);
    const downgrade = inside(c, "root", kindOf === "deb" ? "apt-get install -y --allow-downgrades /var/tmp/inf4-pkg/official.deb" : "rpm -U --oldpackage /var/tmp/inf4-pkg/official.rpm");
    const officialPackage = `${OFFICIAL_RELEASE.version.replace("-alpha.", "~alpha.")}${kindOf === "rpm" ? "-1" : ""}`;
    const officialIs = () => sample(c).package === officialPackage && installedVersion().includes(OFFICIAL_RELEASE.version) && readUpdater()?.downloadBase === OFFICIAL_BASE && readUpdater()?.version === OFFICIAL_RELEASE.version;
    const officialInstalled = downgrade.code === 0 && officialIs();
    const officialBefore = identity();
    const forkRelease = RELEASES[2].version;
    const forkSidecar = `${nameOf(3)}.sha256`;
    const forkMark2 = requestLines(originName).length;
    const officialMark2 = requestLines(officialOrigin).length;
    const crossed = update(forkRelease);
    const forkWindow2 = window(originName, forkMark2);
    const officialWindow2 = window(officialOrigin, officialMark2);
    const officialAfter = identity();
    fact(
      obs,
      "official-updater-ignores-fork-release",
      officialInstalled && crossed.code === 6 && officialIs() && officialBefore !== null && JSON.stringify(officialBefore) === JSON.stringify(officialAfter) &&
        askedSidecar404(officialWindow2, forkRelease, forkSidecar) && forkWindow2.length === 0,
      {
        downgradeExit: downgrade.code, identityBefore: officialBefore, identityAfter: officialAfter, exit: crossed.code, version: installedVersion(),
        sidecar: forkSidecar, officialRequests: officialWindow2, forkRequests: forkWindow2,
      },
    );
  } finally {
    // Only what carries this run's id is removed, whether or not it started. Nothing touches Podman unless the
    // runtime check passed, and only a folder this run claimed is removed. A listing, copy or removal that fails is
    // reported, also when the run itself threw.
    const removals: string[] = [];
    const notes: string[] = [];
    if (runtimeChecked) {
      try {
        const mine = podman(["inspect", "--format", '{{index .Config.Labels "inf4.owner"}}', c]);
        if (mine.code === 0 && mine.out.trim() === runId) {
          writeFileSync(join(o.evidence, `container-${o.distro}.log`), podman(["logs", c]).out.slice(-200000));
          const j = inside(c, "root", "set -o pipefail; journalctl --no-pager -o short-iso 2>&1 | tail -n 30000 > /var/tmp/journal.txt");
          const k = podman(["cp", `${c}:/var/tmp/journal.txt`, join(o.evidence, `journal-${o.distro}.txt`)]);
          if (j.code !== 0 || k.code !== 0) removals.push(`journal copy: ${j.out.trim()} ${k.out.trim()}`);
        }
      } catch (error) {
        removals.push(`journal copy: ${String(error)}`);
      }
      const owned = podman(["ps", "-aq", "--filter", `label=inf4.owner=${runId}`]);
      if (owned.code !== 0) removals.push(`listing containers: ${owned.out.trim()}`);
      else
        for (const id of owned.out.split(/\s+/).filter(Boolean)) {
          const r = podman(["rm", "-f", id]);
          // Podman can report a failed teardown of the container's network namespace after it has removed the container.
          // A container still in storage (or a failed existence probe) is a leftover; a confirmed-absent one keeps the
          // error as a diagnostic only, which is no proof that nothing leaked from the teardown.
          if (r.code !== 0) {
            if (podman(["container", "exists", id]).code === 1) notes.push(`container ${id} is gone, but podman reported: ${r.out.trim()}`);
            else removals.push(`container ${id}: ${r.out.trim()}`);
          }
        }
      // The network is removed when this run made it, or when its own label says it is this run's.
      const mark = podman(["network", "inspect", "--format", '{{index .Labels "inf4.owner"}}', network]);
      if (networkMade || (mark.code === 0 && mark.out.trim() === runId)) {
        const r = podman(["network", "rm", network]);
        if (r.code !== 0) removals.push(`network ${network}: ${r.out.trim()}`);
      }
    }
    if (runRootClaimed) {
      try {
        rmSync(runRoot, { recursive: true, force: true });
      } catch (error) {
        removals.push(`${runRoot}: ${String(error)}`);
      }
    }
    if (notes.length > 0) {
      mkdirSync(o.evidence, { recursive: true });
      writeFileSync(join(o.evidence, `cleanup-notes-${o.distro}-${runId}.json`), `${JSON.stringify(notes, null, 2)}\n`);
      fact(obs, "cleanup-diagnostics", true, { notes });
    }
    if (removals.length > 0) {
      console.error(`cleanup of run ${runId} left: ${removals.join("; ")}`);
      mkdirSync(o.evidence, { recursive: true });
      writeFileSync(join(o.evidence, `cleanup-${o.distro}-${runId}.json`), `${JSON.stringify(removals, null, 2)}\n`);
      fact(obs, "cleanup", false, { removals });
    }
  }
  return obs;
}

const userEnv = () => ({ XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", HOME: "/home/worker" });
const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const pick = (s: Record<string, string>) => ({ active: s.active, runs: s.runs, noSandbox: s.noSandbox, sandboxed: s.sandboxed, pid: s.pid, package: s.package, link: s.link, helper: s.helper });

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const f = flags(rest);
  const work = resolve(f.get("work")?.[0] ?? "");
  if (command === "build") {
    // Builds each release from a fresh checkout of its approved source into a fresh folder, then records what that
    // build is. The packages in `pkg/` are those this command made and nothing else.
    const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
    // A flag that is present with no value names no release; it must not read as an absent flag, which builds them all.
    const only = f.has("release") ? (f.get("release")?.[0] ?? "") : undefined;
    const official = f.get("official")?.[0] === "true";
    const chosen = selectReleases(official, only);
    if (!chosen.length) {
      console.error(`no ${official ? "official-origin" : "fork"} release has the id ${only}`);
      return 2;
    }
    for (const r of chosen) {
      const clean = join(work, "clean", r.tree);
      const pair = slotPair(clean, r.tree, approved);
      console.log(r.version, await buildRelease({ work, tree: clean, version: r.version, pair, origin: official ? null : ORIGIN }));
    }
    return 0;
  }
  if (command === "evidence") {
    const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
    for (const r of RELEASES) {
      const tree = join(work, "clean", r.tree);
      const pair = slotPair(tree, r.tree, approved);
      const dir = join(work, "pkg", r.version);
      // The rehearsal's own pin is read back from beside the file: a disposable run needs no independent copy.
      const digest = await writeEvidence({ dir, tree, version: r.version, pair, origin: ORIGIN });
      writeFileSync(join(dir, "build-evidence.sha256"), `${digest}\n`);
      console.log(r.version, digest);
    }
    return 0;
  }
  if (command === "stage") {
    const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
    const keys = join(work, "keys");
    const out = join(work, "staged");
    // This attempt claims its two folders exclusively, before anything is written; any failure removes only what it claimed,
    // so a corrected retry starts clean and a folder that was already there is never touched.
    const claimed: string[] = [];
    const claim = (dir: string): void => {
      mkdirSync(dir);
      claimed.push(dir);
    };
    try {
      claim(keys);
      claim(out);
      const made = execFileSync("node", [REHEARSAL, "keygen", "--dir", keys], { encoding: "utf8" });
      writeFileSync(join(keys, "fingerprint.json"), made);
      const approvedArg = approved.map((p) => `${p.source}:${p.upstream}`).join(",");
      for (const r of RELEASES) {
        const tree = join(work, "clean", r.tree);
        const pair = slotPair(tree, r.tree, approved);
        const source = pair.source;
        const dir = join(work, "pkg", r.version);
        const endings = await loadEndings(tree);
        const args = [
          REHEARSAL, "stage", "--tree", tree, "--source", source, "--upstream", pair.upstream, "--approved", approvedArg,
          "--version", r.version, "--release-id", String(r.id), "--base", ORIGIN, "--key-dir", keys, "--out", out,
          "--build-evidence", join(dir, BUILD_EVIDENCE_FILE),
          "--build-evidence-sha256", readFileSync(join(dir, "build-evidence.sha256"), "utf8").trim(),
        ];
        for (const t of NATIVE_TARGETS) args.push("--artifact", `${t.platform}:${t.arch}:${t.kind}:${join(dir, targetName(t, r.version, endings) as string)}`);
        if (r.id >= 2) args.push("--previous", join(out, "releases", `v${RELEASES[0].version}`, "release.json"));
        if (r.id === 3) args.push("--installed", join(out, "releases", `v${RELEASES[1].version}`, "release.json"));
        const done = spawnSync("node", args, { encoding: "utf8" });
        console.log(r.version, done.status, (done.stdout + done.stderr).trim().slice(-300));
        if (done.status !== 0) throw new Error(`staging ${r.version} failed`);
      }
    } catch (error) {
      for (const dir of claimed) rmSync(dir, { recursive: true, force: true });
      throw error;
    }
    return 0;
  }
  if (command === "prepare") {
    // Makes the offline guest image of one distribution: the base image plus the packages the Infinitary package depends
    // on (read from release 1's package) and the stand-in home's tools, and nothing of Infinitary itself. The rehearsal run
    // has no route out, so it installs from what this image holds.
    requireLocalRootless();
    const distro = (f.get("distro")?.[0] ?? "ubuntu") as "ubuntu" | "fedora";
    const approved = JSON.parse(readFileSync(join(work, "approved.json"), "utf8")) as ApprovedPair[];
    const tree = join(work, "clean", RELEASES[0].tree);
    slotPair(tree, RELEASES[0].tree, approved);
    const kind = distro === "ubuntu" ? "deb" : "rpm";
    const name = targetName({ platform: "linux", arch: "x64", kind }, RELEASES[0].version, (await loadEndings(tree)) as never) as string;
    const id = randomBytes(4).toString("hex");
    const prep = `inf4-prep-${distro}-${id}`;
    // The dependencies are installed, and the package with all of its own dependencies and weak dependencies is
    // downloaded into the package manager's cache without being installed, so the offline run needs no network.
    const install =
      distro === "ubuntu"
        ? "apt-get update -q && apt-get install -y --no-install-recommends git xvfb && cp /p/package.deb /tmp/package.deb && apt-get install -y --download-only /tmp/package.deb && ! dpkg-query -W infinitary 2>/dev/null"
        : "dnf -y install --setopt=keepcache=1 git xorg-x11-server-Xvfb && cp /p/package.rpm /tmp/package.rpm && dnf -y install --downloadonly --setopt=keepcache=1 /tmp/package.rpm && printf 'keepcache=1\\nskip_if_unavailable=True\\nmetadata_expire=never\\n' >> /etc/dnf/dnf.conf && ! rpm -q infinitary >/dev/null";
    let code = 1;
    try {
      const up = podman(["run", "-d", "--label", `inf4.owner=${id}`, "--name", prep, "-v", `${join(work, "pkg", RELEASES[0].version, name)}:/p/package.${kind}:ro`, `localhost/inf4-${distro}:1`, "sleep", "3600"]);
      if (up.code !== 0) throw new Error(`the prepare container did not start: ${up.out}`);
      const done = podman(["exec", prep, "bash", "-c", install]);
      console.log(done.out.slice(-600));
      if (done.code !== 0) throw new Error("the guest's dependencies did not install");
      // The prepare container ran `sleep`, which a plain commit would keep as the image's command: the guest must boot systemd.
      const commit = podman(["commit", "--quiet", "--change", 'CMD ["/sbin/init"]', "--change", "STOPSIGNAL SIGRTMIN+3", prep, `localhost/inf4-${distro}-ready:1`]);
      if (commit.code !== 0) throw new Error(`commit failed: ${commit.out}`);
      const cmd = podman(["image", "inspect", "--format", "{{json .Config.Cmd}}", `localhost/inf4-${distro}-ready:1`]);
      if (cmd.code !== 0 || cmd.out.trim() !== '["/sbin/init"]') throw new Error(`the ready image's command is ${cmd.out.trim()}, not /sbin/init`);
      code = 0;
    } finally {
      const owned = podman(["ps", "-aq", "--filter", `label=inf4.owner=${id}`]);
      if (owned.code !== 0) {
        console.error(`listing the prepare containers failed: ${owned.out.trim()}`);
        code = 1;
      } else
        for (const cid of owned.out.split(/\s+/).filter(Boolean)) {
          const r = podman(["rm", "-f", cid]);
          if (r.code !== 0) {
            console.error(`removing ${cid} failed: ${r.out.trim()}`);
            code = 1;
          }
        }
    }
    return code;
  }
  if (command === "run") {
    const distro = (f.get("distro")?.[0] ?? "ubuntu") as "ubuntu" | "fedora";
    const evidence = resolve(f.get("evidence")?.[0] ?? join(work, "evidence"));
    mkdirSync(evidence, { recursive: true });
    const obs = await execute({ work, distro, evidence });
    writeFileSync(join(evidence, `native-${distro}.json`), `${JSON.stringify(obs, null, 2)}\n`);
    return obs.every((o) => o.ok) ? 0 : 1;
  }
  console.error("usage: native.ts build|evidence|stage|prepare|run --work <folder> [--distro ubuntu|fedora] [--evidence <folder>]");
  return 2;
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.stack : String(error));
      process.exitCode = 1;
    },
  );
}
