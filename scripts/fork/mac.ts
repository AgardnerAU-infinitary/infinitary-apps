/**
 * The fork's Mac release (docs/fork-rehearsal.md, "The fork's Mac release"): the universal app of the release's source plus
 * the register's Mac team patch, built for the fork's own download origin, signed with the fork's Developer ID team and
 * notarized.
 *
 *   build   builds, signs, checks, notarizes and zips Infinitary-<version>-universal.zip beside its checksum line
 *
 * It signs only inside a disposable Mac guest. Creating or deleting a keychain changes the account's keychain search list,
 * which a scratch HOME does not move, so a physical Mac is refused before any signing input is read. The signing material
 * reaches the host launcher (scripts/fork/mac-guest.ts) as environment values from `infinitary-secrets-axi inject`; this
 * process, inside the guest, receives it on standard input after printing READY, and each child gets only what it needs.
 */
import { type SpawnSyncOptions, type SpawnSyncReturns, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { userInfo } from "node:os";
import { fileURLToPath } from "node:url";

/** The certificate's own common name: Apple issued it in capitals, and the signer matches names exactly. */
const IDENTITY = "Developer ID Application: ONE IDEA LATER PTY LTD (K4WRNRMX5C)";
const INTERMEDIATE = "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer";
/** The fork's download origin: the only one a Mac build accepts. */
export const FORK_ORIGIN = "https://nuc.tail90f56f.ts.net:10000/";
const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The one grammar for this program's flags, which scripts/fork/mac-guest.ts applies to what it forwards (it is staged alone and
 * cannot import this file): `--name value` pairs, each name written with its two dashes and lower case letters, digits and dashes,
 * and no name twice, so what the launcher checked is what is read here.
 */
export const flags = (argv: string[]): Map<string, string> => {
  const map = new Map<string, string>();
  if (argv.length % 2 !== 0) throw new Error("flags are --name value pairs; one has no value");
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i] ?? "";
    if (!/^--[a-z][a-z0-9-]*$/.test(name)) throw new Error(`${name} is not a flag name`);
    if (map.has(name.slice(2))) throw new Error(`${name} is given twice`);
    map.set(name.slice(2), argv[i + 1] ?? "");
  }
  return map;
};

/** The injected values no child may inherit; a step adds back only its own. */
const SECRET_NAMES = ["FORK_P12_B64", "FORK_P12_PASSWORD", "FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"] as const;
/** The build's scratch HOME, once it exists: every build child runs with it, never with the account's own home. */
let scratchHome = "";
let useStdin = false;
/**
 * The five injected values, read once and only after the build's own preflight passed. From the guest launcher they arrive on
 * standard input as one JSON object, and only after this process has printed READY, so nothing is sent to a process that has not
 * verified its source and guest; they never sit in the guest's environment or on a command line.
 */
type Secrets = Record<(typeof SECRET_NAMES)[number], string>;
/** On a resume the submission is already made: only the notarization values are taken, never the signing certificate. */
const NOTARY_NAMES = ["FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"] as const;
const readSecrets = (names: readonly (typeof SECRET_NAMES)[number][], resume: boolean): Partial<Secrets> => {
  let source: Record<string, string | undefined> = process.env;
  if (useStdin) {
    // The handshake names the set this process will take, so the launcher sends exactly that set and nothing else.
    process.stdout.write(`READY ${resume ? "notary" : "full"}\n`);
    source = JSON.parse(readFileSync(0, "utf8")) as Record<string, string>;
    if (resume && Object.keys(source).some((n) => !(NOTARY_NAMES as readonly string[]).includes(n)))
      throw new Error("a resume takes only the notarization values; it was sent more");
  }
  const values: Partial<Secrets> = {};
  for (const name of names) {
    const value = source[name];
    if (!value) throw new Error(`missing ${name}`);
    values[name] = value;
  }
  return values;
};
/** Go makes its module cache read-only, which rmSync cannot remove; the cache lives under the scratch HOME that cleanup deletes. */
export function withModcacheRw(flags: string | undefined): string {
  return [...(flags ?? "").split(/\s+/).filter(Boolean).filter((f) => f !== "-modcacherw"), "-modcacherw"].join(" ");
}
export const cleanEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
  const env = { ...process.env };
  if (scratchHome) env.HOME = scratchHome;
  env.GOFLAGS = withModcacheRw(env.GOFLAGS);
  // Signing and notary variables of every kind stay out: the injected ones and any override the shell already carries.
  for (const name of Object.keys(env)) if ((SECRET_NAMES as readonly string[]).includes(name) || /^(CSC_|APPLE_|FORK_|NOTARY|MAC_DEVELOPER_ID)/.test(name)) delete env[name];
  return { ...env, ...extra };
};

/** The environment of every child that builds, packages or verifies the app, which includes the Go build. */
export const buildChildEnv = (goRoot: string, keychain: string, version: string): NodeJS.ProcessEnv =>
  cleanEnv({ PATH: `${join(goRoot, "bin")}:${process.env.PATH ?? ""}`, CSC_KEYCHAIN: keychain, INFINITARY_RELEASE_VERSION: version });

/**
 * A disposable guest with no keychains: the kernel reports a virtual machine, and the account's user keychain search list is
 * empty. The first alone proves virtualization, not that the guest is a fresh one.
 */
export function requireGuest(
  read: () => { vm: { status: number | null; stdout: string }; list?: Listing } = () => ({
    vm: spawnSync("/usr/sbin/sysctl", ["-n", "kern.hv_vmm_present"], { encoding: "utf8", timeout: 10_000, env: cleanEnv() }),
  }),
  readKeychains: () => { list: Listing } = () => ({
    list: spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8", env: cleanEnv() }),
  }),
  leftover?: string,
): string {
  const r = read();
  // The guest is established before any keychain is read: on a physical Mac the account's own keychains are not looked at.
  if (r.vm.status !== 0 || r.vm.stdout.trim() !== "1")
    throw new Error("signing needs a disposable Mac guest: a keychain change here would reach this account's real keychain search list");
  const { list } = r.list ? { list: r.list } : readKeychains();
  // The consent excludes the login keychain, so the account's user search list must hold no keychain at all; provisioning
  // empties it. Nothing is read from a keychain here, and only the scratch keychain the build creates is searched for identities.
  // The one exception is the scratch keychain a previous run of this build recorded and was interrupted on: it is reclaimed under
  // the guest lease before anything else is done.
  const entries = (list.stdout ?? "").split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (list.status !== 0 || (entries.length > 0 && !(leftover && entries.every((e) => e === leftover))))
    throw new Error("the guest's keychain search list is not empty, or could not be read; signing needs a fresh disposable guest");
  return (list.stdout ?? "").trim();
}
type Listing = { status: number | null; stdout?: string };

/** `security list-keychains -s` exits 0 and stores nothing when HOME has no Library/Preferences, and codesign then finds no identity. */
export function makeScratchHome(scratch: string): string {
  const home = join(scratch, "home");
  mkdirSync(join(home, "Library", "Preferences"), { recursive: true });
  return home;
}

/**
 * Puts the scratch keychain on the guest's user search list, which codesign needs to find its identity. The list is read again here,
 * right before it is replaced, because dependency installation and the imports ran since the admission check: a failed read or any
 * entry that is not the scratch keychain refuses without rewriting the list, and an already-listed scratch keychain is left alone.
 */
export function listScratchKeychain(read: () => Listing, set: (command: string) => void, keychain: string): void {
  const list = read();
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  const entries = (list.stdout ?? "").split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
  if (list.status !== 0 || entries.some((e) => real(e) !== real(keychain)))
    throw new Error("the guest's keychain search list changed or could not be read; the scratch keychain was not listed");
  if (entries.length === 0) {
    set(`list-keychains -d user -s ${q(keychain)}`);
    const after = read();
    const kept = (after.stdout ?? "").split("\n").map((l) => l.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (after.status !== 0 || kept.length !== 1 || real(kept[0] ?? "") !== real(keychain))
      throw new Error("the scratch keychain was not stored on the guest's keychain search list");
  }
}

// The tool's whole duplicate line, with the status 1 it uses for a completed failed import; a near match or another status is a failure.
const DUPLICATE_LINE = /^(?:security: )?SecKeychainItemImport: The specified item already exists in the keychain\.\r?$/m;
const ALREADY_IN_KEYCHAIN = "the item is already in the keychain";

// Each pattern is a diagnostic the Security framework prints; a generic fragment is not matched, so one cause is never named for another.
const SECURITY_CAUSES: [RegExp, string][] = [
  [/MAC verification failed/i, "the PKCS12 integrity check failed (wrong password or damaged file)"],
  [/Unable to decode the provided data/i, "the file could not be decoded"],
  [/specified keychain is not a valid keychain file/i, "the keychain file is not valid"],
  [/keychain with the same name already exists/i, "a keychain with that name already exists"],
  [/specified item already exists in the keychain/i, ALREADY_IN_KEYCHAIN],
  [/User interaction is not allowed/i, "the keychain needed user interaction"],
  [/No such file or directory/i, "a file does not exist"],
];

/**
 * The words a failed `security -i` step reports: its first word, its status and one fixed cause from the list above. The tool's own
 * output is never copied, because it can echo the command line, which holds a password, in a form no filter can predict; only lines
 * that are not such an echo (they start with a command word or carry a -p or -P argument) are read for the cause. An import also
 * names its file; that label comes from the command this script built, never from the tool's output.
 */
export function securityFailure(command: string, status: number | null, said: string): string {
  return `${securityStep(command)} failed (status ${status}): ${securityCause(command, said)}`;
}

function securityStep(command: string): string {
  const word = command.split(" ")[0] ?? "";
  // An import names its file, which holds no secret, so the log says which of the two imports failed.
  const file = word === "import" ? (command.split(" ")[1] ?? "").replace(/^"|"$/g, "").split("/").pop() : undefined;
  return `the scratch keychain step "${file ? `${word} ${file}` : word}"`;
}

function securityCause(command: string, said: string): string {
  const word = command.split(" ")[0] ?? "";
  const lines = said.split("\n").filter((line) => !line.trimStart().startsWith(word) && !/\s-[pP]\s/.test(line));
  return SECURITY_CAUSES.find(([pattern]) => pattern.test(lines.join("\n")))?.[1] ?? "unrecognised output, discarded";
}

/**
 * The failure a `security -i` step reports, or undefined when it succeeded. The intermediate certificate import tolerates the
 * tool's own "already exists" diagnostic, because a Developer ID export commonly carries that certificate in its chain.
 */
export function securityProblem(command: string, status: number | null, said: string, tolerateExisting = false): string | undefined {
  if (status === 0 && !/fail|error|denied|not found/i.test(said)) return undefined;
  // Only a completed tool run that reported the duplicate counts; a child ended by a signal has no status and still fails.
  if (tolerateExisting && status === 1 && DUPLICATE_LINE.test(said)) return undefined;
  return securityFailure(command, status, said);
}

/** The two imports: the identity must import cleanly, while the intermediate may already be present in the identity's chain. */
export function importCertificates(step: (command: string, tolerateExisting?: boolean) => void, p12: string, intermediate: string, keychain: string, password: string): void {
  step(`import ${q(p12)} -k ${q(keychain)} -f pkcs12 -P ${q(password)} -T /usr/bin/codesign -T /usr/bin/security`);
  step(`import ${q(intermediate)} -k ${q(keychain)}`, true);
}

/** `security -i` reads its command from standard input, so a password never sits on a command line. */
const security = (command: string, tolerateExisting = false): void => {
  const r = writer("/usr/bin/security", ["-i"], { input: `${command}\n`, encoding: "utf8", env: cleanEnv() });
  const problem = securityProblem(command, r.status, `${r.stdout}${r.stderr}`, tolerateExisting);
  if (problem) throw new Error(problem);
};
const q = (value: string): string => JSON.stringify(value);

/** Every step's output goes to the build's log, which a program run by the secrets tool has no other place to show. */
let logFile = "";
const run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): void => {
  // A fresh guest has no task launcher; the host reserves the guest's whole workload, so commands there run as they are.
  const fd = openSync(logFile, "a");
  const r = writer(command, args, { cwd, env }, ["ignore", fd, fd]);
  closeSync(fd);
  if (r.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} exited ${r.status}`);
};

/** The Go build, packaging and signature check: each child sees the scratch keychain's path and nothing of the signing or notary material. */
export function buildApp(
  a: { work: string; app: string; out: string; version: string; bundleVersion: string; goRoot: string; keychain: string },
  exec: (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => void = run,
): void {
  const buildEnv = buildChildEnv(a.goRoot, a.keychain, a.version);
  exec("node", ["scripts/build-tailscale.ts"], a.work, buildEnv);
  exec("pnpm", ["build"], a.work, buildEnv);
  exec("pnpm", [
    "exec", "electron-builder", "--mac", "dir", "--universal", "--publish", "never", "-c.mac.notarize=false",
    `-c.extraMetadata.version=${a.version}`, `-c.mac.bundleShortVersion=${a.bundleVersion}`, `-c.mac.bundleVersion=${a.bundleVersion}`,
    `-c.directories.output=${join(a.out, "dist")}`,
  ], a.work, buildEnv);
  exec("scripts/verify-app.sh", [a.app, "--signed"], a.work, buildEnv);
}

/** A failed Git command is a refusal, never an empty answer: an unreadable checkout must not read as clean. */
const git = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: cleanEnv() });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed in ${cwd}`);
  return r.stdout.trim();
};

/**
 * A disposable clone of the approved source at the pinned head with its own dependencies installed, which runs the final signature
 * gate on a resume: the gate loads electron-builder from beside its script, and the saved build copy that had them is not checked.
 */
export function prepareGateTree(src: string, head: string, dest: string, step: (command: string, args: string[], cwd: string) => void): string {
  step("git", ["clone", "-q", "--local", src, dest], dirname(dest));
  step("git", ["checkout", "-q", "--detach", head], dest);
  step("pnpm", ["install", "--frozen-lockfile"], dest);
  return dest;
}

export type ReleaseBuildPin = { release: number; registeredBranch: string; base: string; head: string; registeredHead: string; files: Record<string, string> };

/** Every Mac release's pin (fork/mac-patch.json): that release's source plus the registered patch's files, byte for byte. */
export function releaseBuildPins(): ReleaseBuildPin[] {
  const raw = JSON.parse(readFileSync(join(HERE, "../../fork/mac-patch.json"), "utf8")) as { releaseBuilds?: { pins?: ReleaseBuildPin[] } };
  const pins = raw.releaseBuilds?.pins;
  if (!Array.isArray(pins) || !pins.length) throw new Error("fork/mac-patch.json has no releaseBuilds pins");
  for (const p of pins)
    if (!p.head || !p.registeredHead || !p.base || !p.files || !p.registeredBranch || !Number.isInteger(p.release)) throw new Error(`fork/mac-patch.json has an incomplete pin for release ${p.release}`);
  return pins;
}

/** The pin whose build head is this checkout's head; a checkout nobody pinned is refused before any credential is read. */
export function releaseBuildPin(head: string, pins: ReleaseBuildPin[] = releaseBuildPins()): ReleaseBuildPin {
  const pin = pins.find((p) => p.head === head);
  if (!pin) throw new Error(`fork/mac-patch.json pins no Mac release at ${head}; add this release's pin before building it`);
  return pin;
}

/**
 * The checkout is exactly the pinned head on the release's source: clean, descended from it, changing only the pinned files, each
 * byte for byte as pinned. The registered head is on upstream and is how a clean checkout retrieves the patch; this is the
 * release-based copy of it that is built.
 */
export function checkSource(src: string, pin: Pick<ReleaseBuildPin, "base" | "head" | "files">): void {
  if (git(src, "rev-parse", "HEAD") !== pin.head) throw new Error(`${src} is not at the approved Mac build head ${pin.head}`);
  if (git(src, "status", "--porcelain")) throw new Error(`${src} has uncommitted changes`);
  if (spawnSync("git", ["merge-base", "--is-ancestor", pin.base, pin.head], { cwd: src, env: cleanEnv() }).status !== 0)
    throw new Error(`${pin.head} does not descend from the release's source ${pin.base}`);
  const extra = git(src, "diff", "--name-only", pin.base, pin.head).split("\n").filter((f) => f && !(f in pin.files));
  if (extra.length) throw new Error(`the Mac patch changes more than its own files: ${extra.join(", ")}`);
  for (const [file, blob] of Object.entries(pin.files))
    if (git(src, "rev-parse", `${pin.head}:${file}`) !== blob) throw new Error(`${file} is not the registered patch's copy`);
}

/**
 * The registered patch head (on upstream) and the build head (on the release's source) carry the same pinned files byte for byte, and the build
 * head descends from the release's source: the one relationship that makes the built copy the approved patch.
 */
export function checkPair(repo: string, registeredHead: string, pin: Pick<ReleaseBuildPin, "base" | "head" | "files">): void {
  if (spawnSync("git", ["merge-base", "--is-ancestor", pin.base, pin.head], { cwd: repo, env: cleanEnv() }).status !== 0)
    throw new Error(`${pin.head} does not descend from the release's source ${pin.base}`);
  for (const [file, blob] of Object.entries(pin.files))
    if (git(repo, "rev-parse", `${registeredHead}:${file}`) !== blob) throw new Error(`${file} differs between the registered patch and the build head`);
}

/**
 * The fork's own scripts, which run with the credentials, are the reviewed ones: this checkout is clean and at the head the
 * protected launch was given. Every process that receives secrets runs it itself, so no earlier check on another connection
 * stands in for it.
 */
export function checkTool(root: string, head: string): void {
  if (git(root, "rev-parse", "HEAD") !== head) throw new Error(`the tool checkout ${root} is not at the reviewed head ${head}`);
  if (git(root, "status", "--porcelain")) throw new Error(`the tool checkout ${root} is not clean`);
}

/** The guest is the provisioned one: its account home holds the token the protected launch was given, and a different guest does not. */
export function checkGuestToken(home: string, token: string): void {
  let held = "";
  try {
    held = readFileSync(join(home, ".fork-mac-guest"), "utf8").trim();
  } catch {}
  if (!/^[0-9a-f]{32,}$/.test(token) || held !== token) throw new Error("this is not the provisioned guest the protected launch named");
}

/**
 * The source gate of the preflight: the checkout's own head selects its release's pin, and the checkout must then be that pin's
 * clean build head, hold its registered patch head, and carry the same pinned files as it byte for byte. Reads no secret.
 */
export function admitSource(src: string, pins: ReleaseBuildPin[] = releaseBuildPins()): ReleaseBuildPin {
  const pin = releaseBuildPin(git(src, "rev-parse", "HEAD"), pins);
  checkSource(src, pin);
  // The registered head is on upstream: the checkout must hold it, so the two copies are compared rather than assumed equal.
  if (spawnSync("git", ["cat-file", "-e", `${pin.registeredHead}^{commit}`], { cwd: src, env: cleanEnv() }).status !== 0)
    throw new Error(`${src} lacks the registered patch head ${pin.registeredHead}; fetch ${pin.registeredBranch} into it`);
  checkPair(src, pin.registeredHead, pin);
  return pin;
}

/**
 * Everything that must hold before a credential is read: the request, the pinned source and its registered pair, and the
 * disposable guest. It reads no secret, so `preflight` can run on the guest before any injection; `build` runs it again.
 */
function preflight(f: Map<string, string>): { src: string; out: string; version: string; goRoot: string; pin: ReleaseBuildPin; originalList: string; leftover?: string } {
  const need = (name: string): string => {
    const v = f.get(name);
    if (!v) throw new Error(`missing --${name}`);
    return v;
  };
  const src = resolve(need("src"));
  const out = resolve(need("out"));
  const version = need("version");
  const goRoot = resolve(need("go"));
  if (need("origin") !== FORK_ORIGIN) throw new Error(`--origin is the fork's origin ${FORK_ORIGIN}`);
  if (!/^\d+\.\d+\.\d+-alpha\.\d+$/.test(version)) throw new Error("--version is an alpha version such as 0.8.18-alpha.1001");
  const pin = admitSource(src);
  checkTool(resolve(HERE, "../.."), need("tool-head"));
  checkNoOverlap(GUEST_HOME(), [src, out, goRoot, resolve(HERE, "../..")]);
  checkGuestToken(userInfo().homedir, need("guest-token"));
  const leftover = recordedKeychain();
  return { src, out, version, goRoot, pin, originalList: requireGuest(undefined, undefined, leftover), ...(leftover ? { leftover } : {}) };
}

/**
 * The shipped app is a fresh extraction of the submitted archive. The retained submission journal is the source of truth: its
 * upload path, target, digest and submission ID must be this archive and this app before anything is replaced, so wrong bytes, or an archive
 * from another attempt, leave the existing app untouched and make no Apple request.
 */
export function readJournal(submit: string, app: string, journal: string): { sha256: string; id: string } {
  return parseJournal(readFileSync(journal, "utf8"), submit, app);
}

/** The same checks on journal text already read: the notarizer validates the exact snapshot it then uses. */
export function parseJournal(text: string, submit: string, app: string): { sha256: string; id: string } {
  const state: unknown = JSON.parse(text);
  const { upload, target, sha256, id } = (state && typeof state === "object" ? state : {}) as Record<string, unknown>;
  if (upload !== submit || target !== app) throw new Error("the saved notarization journal is for another archive or app");
  // The same typed check as the shared notarizer's: a string in the form of a submission ID, never a coerced value.
  if (typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))
    throw new Error("the saved notarization journal has no valid submission ID, so the submission is uncertain and is not resumed");
  if (typeof sha256 !== "string" || createHash("sha256").update(readFileSync(submit)).digest("hex") !== sha256)
    throw new Error("the saved submission archive is not the one the journal recorded");
  return { sha256, id };
}

export function restoreApp(submit: string, app: string, journal: string, admitted?: { sha256: string; id: string }): void {
  const held = readJournal(submit, app, journal);
  // The journal is the one admitted under the lease: a replacement since then, even for the same archive, is refused.
  if (admitted && (held.id !== admitted.id || held.sha256 !== admitted.sha256)) throw new Error("the saved notarization journal changed since it was admitted");
  const incoming = `${app}.incoming`;
  rmSync(incoming, { recursive: true, force: true });
  mkdirSync(incoming, { recursive: true });
  const r = writer("/usr/bin/ditto", ["-x", "-k", submit, incoming], { env: cleanEnv() });
  if (r.status !== 0 || !existsSync(join(incoming, basename(app)))) throw new Error("the submission archive did not extract");
  rmSync(app, { recursive: true, force: true });
  renameSync(join(incoming, basename(app)), app);
  rmSync(incoming, { recursive: true, force: true });
}

const GUEST_HOME = (): string => userInfo().homedir;
const LEASE = ".fork-mac-signing.lease";
/** The guest's one private scratch folder: every credential file, the scratch HOME and the scratch keychain live here and nowhere else. */
const SCRATCH = ".fork-mac-scratch";
const KEYCHAIN = "fork-signing.keychain-db";
let heldLease = -1;

/**
 * The standard streams of a child that outlives nothing: the lease descriptor rides along as its fourth stream, so the kernel keeps
 * the lease while any child of a lost holder still runs, and recovery waits for those writers to stop.
 */
export function leaseStdio<T>(streams: T[]): (T | number)[] {
  return heldLease >= 0 ? [...streams, heldLease] : streams;
}

/** Every child that writes (files, the keychain list, the app) is started through here, so a lost holder's writers keep the lease. */
export function writer(command: string, args: string[], options: SpawnSyncOptions = {}, streams: unknown[] = ["pipe", "pipe", "pipe"]): SpawnSyncReturns<string> {
  return spawnSync(command, args, { ...options, stdio: leaseStdio(streams) as SpawnSyncOptions["stdio"] }) as SpawnSyncReturns<string>;
}

/**
 * The guest account's one signing lease: a kernel lock on a file in its home, taken without waiting. The kernel drops it when its
 * last holder dies, children included, so an interrupted run leaves nothing to judge, and two runs, or a run and a recovery, never
 * touch the account's keychain list or an output folder together, whatever folder each names. (O_EXLOCK is the flag
 * scripts/local-codesign.mjs uses.)
 */
export function takeLease(path = join(GUEST_HOME(), LEASE)): () => void {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_CREAT | constants.O_NONBLOCK | 0x20, 0o600);
    heldLease = fd;
    return () => {
      heldLease = -1;
      closeSync(fd);
    };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EAGAIN" || code === "EWOULDBLOCK") throw new Error("another signing run or recovery holds this guest");
    throw e;
  }
}

/**
 * The scratch keychain of a run that did not clean up. The scratch folder is the single place the build puts credentials, so its
 * presence is the whole record; it must be a plain private folder of this account, or it is not one this build made.
 */
export function recordedKeychain(home = GUEST_HOME()): string | undefined {
  const dir = join(home, SCRATCH);
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(dir);
  } catch {
    return undefined;
  }
  if (!st.isDirectory() || st.uid !== userInfo().uid || (st.mode & 0o077) !== 0)
    throw new Error("the guest's scratch folder is not a private folder this build made");
  return join(dir, KEYCHAIN);
}

/**
 * A Go module cache from an earlier build is read-only for its owner; make only that tree writable. Every component from the scratch
 * folder down must be a real folder, so a link in the path (or inside the cache) is never followed and nothing outside is touched.
 */
export function makeModcacheWritable(scratch: string): void {
  let path = scratch;
  for (const part of ["home", "go", "pkg", "mod"]) {
    path = join(path, part);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(path);
    } catch {
      return;
    }
    if (!st.isDirectory() || st.isSymbolicLink()) return;
  }
  const walk = (at: string): void => {
    const st = lstatSync(at);
    if (!st.isDirectory() || st.isSymbolicLink()) return;
    chmodSync(at, st.mode | 0o700);
    for (const name of readdirSync(at)) walk(join(at, name));
  };
  walk(path);
}

/**
 * Every file in the scratch folder but the keychain: each is removed on its own, so one that cannot be removed never keeps the others
 * on disk. It returns the names left, which are surfaced and keep the folder as the record.
 */
function clearCredentials(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n !== KEYCHAIN);
  } catch {
    return existsSync(dir) ? ["(unreadable scratch folder)"] : [];
  }
  const left: string[] = [];
  try {
    makeModcacheWritable(dir);
  } catch {}
  for (const name of names) {
    try {
      rmSync(join(dir, name), { recursive: true, force: true });
    } catch {
      left.push(name);
    }
  }
  return left;
}

/**
 * Under the lease: delete the scratch keychain, remove the credential files, and only then, once the guest's list is read back empty,
 * remove the scratch folder. A failed deletion or list read keeps the folder, which is the ownership record, for the next run.
 */
export function reclaimKeychain(
  path: string,
  del: (path: string) => unknown = (p) => writer("/usr/bin/security", ["delete-keychain", p], { env: cleanEnv() }, ["ignore", "ignore", "ignore"]),
  check: () => unknown = () => requireGuest(),
): void {
  const dir = dirname(path);
  const failures: string[] = [];
  // The credential files are removed whatever the deletion or the list read did, and every failure is reported, none hides another.
  try {
    del(path);
    check();
  } catch (e) {
    failures.push(`the scratch keychain could not be removed or the guest's keychain list is not empty: ${e instanceof Error ? e.message : String(e)}`);
  }
  const left = clearCredentials(dir);
  if (left.length) failures.push(`credential files could not be removed from the scratch folder: ${left.join(", ")}`);
  if (failures.length) throw new Error(failures.join("; "));
  rmSync(dir, { recursive: true, force: true });
}

/** Every path a build reads or writes under its output, including the wrapper's working journal and the staged feed and archive. */
export function releasePaths(out: string, version: string): string[] {
  const journal = join(out, "notarization.json");
  const zip = join(out, `Infinitary-${version}-universal.zip`);
  return [
    out, join(out, "source"), journal, `${journal}.resume`, join(out, "request.json"),
    // The shared notarizer's own writes: the pending file it renames over the journal and its network record, for both journals.
    `${journal}.pending`, `${journal}.network.jsonl`, `${journal}.resume.pending`, `${journal}.resume.network.jsonl`, join(out, "notarize.zip"),
    join(out, "dist/mac-universal/Infinitary.app"), join(out, "dist"), join(out, "feeds"), join(out, "feeds", "alpha-mac.yml"),
    zip, `${zip}.sha256`, join(out, "build.log"),
  ];
}

/** The scratch folder is removed with the whole of recovery, so nothing the run reads or writes may sit inside it, by any link. */
export function checkNoOverlap(home: string, paths: string[]): void {
  // A path that does not exist yet is resolved through its nearest existing ancestor, so a link above it is followed too.
  // A link is followed even where its target is missing: a dangling link at the leaf or above it still points somewhere.
  const real = (p: string, depth = 0): string => {
    let rest = "";
    let at = resolve(p);
    for (;;) {
      try {
        return join(realpathSync(at), rest);
      } catch {
        try {
          if (lstatSync(at).isSymbolicLink() && depth < 40) return real(join(resolve(dirname(at), readlinkSync(at)), rest), depth + 1);
        } catch {}
        const up = dirname(at);
        if (up === at) return resolve(p);
        rest = join(basename(at), rest);
        at = up;
      }
    }
  };
  const scratch = join(real(home), SCRATCH);
  for (const p of paths) {
    const r = real(p);
    if (r === scratch || r.startsWith(scratch + sep)) throw new Error(`${p} is inside the guest's scratch folder, which recovery removes`);
  }
}

/**
 * Run under the lease, after the preflight: read the scratch folder and the search list afresh, reclaim what an interrupted run
 * left, and return the guest's original (empty) list. A run interrupted between the preflight and the lease is found here, and a
 * list holding anything but that run's scratch keychain refuses before anything is removed.
 */
export function recoverUnderLease(
  home = GUEST_HOME(),
  check: (leftover?: string) => string = (leftover) => requireGuest(undefined, undefined, leftover),
  reclaim: (path: string) => void = reclaimKeychain,
): string {
  const leftover = recordedKeychain(home);
  if (!leftover) return check();
  check(leftover);
  reclaim(leftover);
  return check();
}

/** The run is complete only once its last required record is written: a failed write leaves the run unfinished and its archive kept. */
export function recordCompletion(logFile: string, line: string): boolean {
  appendFileSync(logFile, line);
  return true;
}

const text = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * Runs the build body, then cleanup, then retires the submitted archive only if the body returned true and cleanup succeeded:
 * the archive is what a retry staples, so a failed cleanup leaves the same output able to resume with its original submission.
 * A cleanup failure carries its whole reason, and the body's failure beside it, into the thrown error: a log that cannot be written never hides it.
 */
export function runAndRetire(submit: string, body: () => boolean, cleanup: () => void, log: (line: string) => void): void {
  const note = (line: string): void => {
    try {
      log(line);
    } catch {}
  };
  let completed = false;
  let failure: unknown;
  let failed = false;
  try {
    completed = body();
  } catch (e) {
    failed = true;
    failure = e;
  }
  const also = failed ? `; the build also failed: ${text(failure)}` : "";
  // The keychain cleanup and the archive's removal are separate steps with their own causes and their own recovery.
  try {
    cleanup();
  } catch (e) {
    note(`cleanup failed: ${text(e)}`);
    throw new Error(`scratch cleanup failed; the next run reclaims it (${text(e)})${also}`);
  }
  note("scratch keychain and credentials removed; the guest's keychain list is empty");
  try {
    if (completed) rmSync(submit, { force: true });
  } catch (e) {
    note(`archive removal failed: ${text(e)}`);
    throw new Error(`the scratch keychain was removed, but the submitted archive could not be removed (${text(e)})${also}`);
  }
  if (failed) throw failure;
}

async function build(f: Map<string, string>): Promise<void> {
  const pre = preflight(f);
  const { src, out, version, goRoot, pin } = pre;
  const bundleVersion = version.split("-")[0] as string;
  const work = join(out, "source");
  const journal = join(out, "notarization.json");
  const request = join(out, "request.json");
  const asked = JSON.stringify({ version, origin: FORK_ORIGIN, head: pin.head });
  // A resume is asked for, never inferred: it cannot fall back to a new submission, and a new build never reuses a folder.
  const resuming = f.get("resume") === "yes";
  const app = join(out, "dist/mac-universal/Infinitary.app");
  const submit = join(out, "notarize.zip");
  const admit = (): { sha256: string; id: string } | undefined => {
    if (resuming) {
      if (!existsSync(journal) || !existsSync(request) || readFileSync(request, "utf8") !== asked)
        throw new Error(`${out} holds no saved notarization for this request; a resume never starts a new submission`);
      // Admitted before any secret is asked for: a malformed journal or another attempt's archive ends here.
      return readJournal(submit, app, journal);
    }
    if (existsSync(out)) throw new Error(`${out} exists; a new build claims a folder of its own, and a saved notarization is resumed with --resume yes`);
    return undefined;
  };
  admit();
  const release = takeLease();
  try {
    // Checked again under the lease: another writer may have finished between the first check and it.
    const admitted = admit();
    // The release paths are resolved again under the lease, before anything is reclaimed: a saved archive or journal that resolves
    // into the scratch folder would be erased with it.
    checkNoOverlap(GUEST_HOME(), releasePaths(out, version));
    // The scratch folder and the search list are read again under the lease: a run interrupted since the preflight is found here.
    recoverUnderLease();
    await buildLocked({ src, out, version, goRoot, pin, admitted, bundleVersion, work, journal, request, asked, resuming, app, submit });
  } finally {
    release();
  }
}

type Admitted = {
  src: string; out: string; version: string; goRoot: string; pin: ReleaseBuildPin; admitted?: { sha256: string; id: string }; bundleVersion: string;
  work: string; journal: string; request: string; asked: string; resuming: boolean; app: string; submit: string;
};

/**
 * Everything after the archive is submitted: notarize, run the final gate, make the shipped archive and stage its feed. A resume
 * is admitted on the output folder's saved request, journal and archive, and needs the approved source, but not the saved build copy
 * `work`, which may be gone or changed: from the notarizer on it runs in a fresh pinned clone. A new build runs in its own copy.
 */
export function finishRelease(o: {
  resuming: boolean; src: string; head: string; work: string; scratch: string; out: string; version: string; app: string; submit: string;
  journal: string; admitted?: { sha256: string; id: string }; notary: { p8: string; keyId: string; issuer: string };
  step: (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) => void; restore: () => void;
}): { zip: string; sha: string } {
  const tree = o.resuming ? prepareGateTree(o.src, o.head, join(o.scratch, "gate"), (command, args, cwd) => o.step(command, args, cwd, cleanEnv())) : o.work;
  const key = join(o.scratch, "notarization.p8");
  writeFileSync(key, o.notary.p8, { mode: 0o600 });
  // Only the notarizer gets the key; the same journal and zip resume an interrupted submission and never upload twice.
  // The app that is stapled and shipped is always a fresh extraction of the archive the journal is bound to, so a retry after
  // stapling or a failed feed step starts from the submitted bytes and never needs another submission.
  // The first run has no journal yet; the notarizer writes it at the upload, and every later run restores from it.
  if (o.resuming) o.restore();
  o.step(
    "node",
    [join(HERE, "mac-notarize.ts"), o.src, o.submit, o.app, o.journal, ...(o.resuming && o.admitted ? ["--resume", `--admitted=${o.admitted.id}:${o.admitted.sha256}`] : []), ...(heldLease >= 0 ? ["--lease-fd=3"] : [])],
    tree,
    cleanEnv({ APPLE_API_KEY: key, APPLE_API_KEY_ID: o.notary.keyId, APPLE_API_ISSUER: o.notary.issuer }),
  );
  o.step("scripts/verify-app.sh", [o.app, "--signed", "--gatekeeper"], tree, cleanEnv());
  const zip = join(o.out, `Infinitary-${o.version}-universal.zip`);
  o.step("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", o.app, zip], tree, cleanEnv());
  o.step("node", [join(HERE, "mac-feed.ts"), zip, o.version, join(o.out, "feeds")], tree, cleanEnv());
  const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
  writeFileSync(`${zip}.sha256`, `${sha}  ${zip.slice(zip.lastIndexOf("/") + 1)}\n`);
  return { zip, sha };
}

async function buildLocked(a: Admitted): Promise<void> {
  const { src, out, version, goRoot, pin, admitted, bundleVersion, work, journal, request, asked, resuming, app, submit } = a;
  const secrets = readSecrets(resuming ? NOTARY_NAMES : SECRET_NAMES, resuming) as Secrets;
  mkdirSync(out, { recursive: true });
  if (!resuming) writeFileSync(request, asked);
  logFile = join(out, "build.log");
  appendFileSync(logFile, "");
  const scratch = join(GUEST_HOME(), SCRATCH);
  const keychain = join(scratch, KEYCHAIN);
  // Not recursive: the lease and the reclaim above leave no such folder, and an existing one is refused rather than reused.
  mkdirSync(scratch, { mode: 0o700 });
  // Every build child runs with a scratch HOME inside the scratch folder, removed with it.
  scratchHome = makeScratchHome(scratch);
  const note = (line: string): void => {
    try {
      appendFileSync(logFile, `${line}\n`);
    } catch {}
  };
  runAndRetire(submit, () => {
    if (!resuming) {
      // The build runs in a disposable copy: the approved checkout is never changed.
      run("git", ["clone", "-q", "--local", src, work], out, cleanEnv());
      run("git", ["checkout", "-q", "--detach", pin.head], work, cleanEnv());
      const file = join(work, "packaging/release-source.json");
      const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, `${JSON.stringify({ ...original, downloadBase: FORK_ORIGIN }, null, 2)}\n`);
      run("pnpm", ["install", "--frozen-lockfile"], work, cleanEnv());

      const p12 = join(scratch, "identity.p12");
      writeFileSync(p12, Buffer.from(secrets.FORK_P12_B64.replace(/\s/g, ""), "base64"), { mode: 0o600 });
      const intermediate = join(scratch, "DeveloperIDG2CA.cer");
      run("curl", ["-fsSL", "-o", intermediate, INTERMEDIATE], scratch, cleanEnv());
      const keychainPassword = randomBytes(32).toString("hex");
      security(`create-keychain -p ${q(keychainPassword)} ${q(keychain)}`);
      security(`set-keychain-settings -lut 21600 ${q(keychain)}`);
      security(`unlock-keychain -p ${q(keychainPassword)} ${q(keychain)}`);
      importCertificates(security, p12, intermediate, keychain, secrets.FORK_P12_PASSWORD);
      rmSync(p12);
      security(`set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${q(keychainPassword)} ${q(keychain)}`);
      const found = spawnSync("/usr/bin/security", ["find-identity", "-p", "codesigning", keychain], { encoding: "utf8", env: cleanEnv() });
      appendFileSync(logFile, `find-identity: ${found.stdout.replace(/[0-9A-F]{40}/g, "<sha1>")}\n`);
      if (!found.stdout.includes(IDENTITY)) throw new Error("the scratch keychain does not hold the fork's Developer ID identity");
      // codesign finds an identity only through the user search list, even with --keychain (seen on the guest's macOS: "no identity
      // found" until the keychain is listed). delete-keychain in cleanup removes this entry.
      listScratchKeychain(() => spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8", env: cleanEnv() }), security, keychain);
      const probe = join(scratch, "probe");
      copyFileSync("/usr/bin/true", probe);
      run("/usr/bin/codesign", ["--force", "--sign", IDENTITY, "--keychain", keychain, "--timestamp", "--options", "runtime", probe], scratch, cleanEnv());
      run("/usr/bin/codesign", ["--verify", "--strict", probe], scratch, cleanEnv());
      rmSync(probe);

      buildApp({ work, app, out, version, bundleVersion, goRoot, keychain });
      // The launch and worker gates run under the project's own throwaway homes, with no signing or notary material.
      run("scripts/check-app-launch.sh", [app, version], work, cleanEnv());
      run("scripts/check-helper.sh", [app], work, cleanEnv());
      run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, submit], work, cleanEnv());
    }
    const done = finishRelease({
      resuming, src, head: pin.head, work, scratch, out, version, app, submit, journal, admitted,
      notary: { p8: secrets.FORK_NOTARY_P8, keyId: secrets.FORK_NOTARY_KEY_ID, issuer: secrets.FORK_NOTARY_ISSUER },
      step: run,
      restore: () => restoreApp(submit, app, journal, admitted),
    });
    return recordCompletion(logFile, `${JSON.stringify({ zip: done.zip, sha256: done.sha, version, origin: FORK_ORIGIN, source: pin.head })}\n`);
  }, () => reclaimKeychain(keychain), note);
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "preflight") {
    try {
      // A run that holds credentials is not the credential-free check the injection waits for.
      if (Object.keys(process.env).some((n) => (SECRET_NAMES as readonly string[]).includes(n))) throw new Error("preflight runs without credentials in its environment");
      preflight(flags(rest));
      console.log("preflight passed: pinned source, registered pair and a fresh disposable guest");
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    }
  } else if (command === "build") {
    const f = flags(rest);
    useStdin = f.get("secrets-stdin") === "yes";
    build(f).catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      try {
        if (logFile) appendFileSync(logFile, `FAILED: ${message}\n`);
      } catch {}
      console.error(message);
      process.exit(1);
    });
  } else {
    console.error("usage: mac.ts preflight|build --src <checkout at the Mac patch head> --out <new folder> --version <alpha version> --origin <the fork origin> --go <go root> --tool-head <40-hex> --guest-token <hex> [--resume yes] [--secrets-stdin yes]");
    process.exit(2);
  }
}
