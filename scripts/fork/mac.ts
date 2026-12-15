/**
 * The fork's Mac release (docs/fork-rehearsal.md, "The fork's Mac release"): the universal app of release 1's source plus
 * the register's Mac team patch, built for the fork's own download origin, signed with the fork's Developer ID team and
 * notarized.
 *
 *   build   builds, signs, checks, notarizes and zips Infinitary-<version>-universal.zip beside its checksum line
 *
 * It signs only inside a disposable Mac guest. Creating or deleting a keychain changes the account's keychain search list,
 * which a scratch HOME does not move, so a physical Mac is refused before any signing input is read. The signing material
 * arrives as environment values from `infinitary-secrets-axi inject`; each child gets only what it needs.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRegister } from "./candidate.ts";

/** The certificate's own common name: Apple issued it in capitals, and the signer matches names exactly. */
const IDENTITY = "Developer ID Application: ONE IDEA LATER PTY LTD (K4WRNRMX5C)";
const INTERMEDIATE = "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer";
/** Release 1's approved source and the fork's download origin: the only ones a Mac build accepts. */
const RELEASE_1_SOURCE = "28f334d06de829b0328082d76a3b75a0115624a1";
const FORK_ORIGIN = "https://nuc.tail90f56f.ts.net:10000/";
const HERE = dirname(fileURLToPath(import.meta.url));
const MAC_PATCH_FILES = ["packaging/release-identity.json", "electron-builder.yml", ".github/workflows/mac-installer.yml", "scripts/release-signing-team.ts"];

const flags = (argv: string[]): Map<string, string> => {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) map.set((argv[i] ?? "").replace(/^--/, ""), argv[i + 1] ?? "");
  return map;
};

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`missing ${name}`);
  return value;
};

/** The injected values no child may inherit; a step adds back only its own. */
const SECRET_NAMES = ["FORK_P12_B64", "FORK_P12_PASSWORD", "FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"];
const cleanEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
  const env = { ...process.env, ...extra };
  for (const name of SECRET_NAMES) delete env[name];
  return env;
};

/** A disposable guest, never the physical Mac behind it (kern.hv_vmm_present, as scripts/installer-environment.ts reads it). */
export function requireGuest(
  read: () => { status: number | null; stdout: string } = () => spawnSync("/usr/sbin/sysctl", ["-n", "kern.hv_vmm_present"], { encoding: "utf8", timeout: 10_000 }),
): void {
  const r = read();
  if (r.status !== 0 || r.stdout.trim() !== "1")
    throw new Error("signing needs a disposable Mac guest: a keychain change here would reach this account's real keychain search list");
}

/** `security -i` reads its command from standard input, so a password never sits on a command line. */
const security = (command: string): void => {
  const r = spawnSync("/usr/bin/security", ["-i"], { input: `${command}\n`, encoding: "utf8", env: cleanEnv() });
  // security -i can echo a command that holds a password, so only its first word and status are kept.
  if (r.status !== 0 || /fail|error|denied|not found/i.test(r.stdout + r.stderr)) throw new Error(`the scratch keychain step "${command.split(" ")[0]}" failed (status ${r.status})`);
};
const q = (value: string): string => JSON.stringify(value);

/** Every step's output goes to the build's log, which a program run by the secrets tool has no other place to show. */
let logFile = "";
const run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, load = false): void => {
  const [program, programArgs] = load
    ? ["infinitary-load-axi", ["run", "--processors", "8", "--memory-mib", "16384", "--", command, ...args]] as const
    : [command, args] as const;
  const fd = openSync(logFile, "a");
  const r = spawnSync(program, [...programArgs], { cwd, env, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  if (r.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} exited ${r.status}`);
};

const git = (cwd: string, ...args: string[]): string => spawnSync("git", args, { cwd, encoding: "utf8", env: cleanEnv() }).stdout.trim();

/**
 * The checkout is exactly the register's Mac patch head, which sits on release 1's source: clean, descended from it, and
 * changing only the files the patch is allowed to change.
 */
export function checkSource(src: string, head: string, patchFiles: readonly string[] = MAC_PATCH_FILES, base: string = RELEASE_1_SOURCE): void {
  if (git(src, "rev-parse", "HEAD") !== head) throw new Error(`${src} is not at the approved Mac patch head ${head}`);
  if (git(src, "status", "--porcelain")) throw new Error(`${src} has uncommitted changes`);
  if (spawnSync("git", ["merge-base", "--is-ancestor", base, head], { cwd: src }).status !== 0)
    throw new Error(`${head} does not descend from release 1's source ${base}`);
  const extra = git(src, "diff", "--name-only", base, head).split("\n").filter((f) => f && !patchFiles.includes(f));
  if (extra.length) throw new Error(`the Mac patch changes more than its own files: ${extra.join(", ")}`);
}

/** The one-upload notarization of the app's own `notarizeArtifact`, resumable from its journal. */
const NOTARIZE_ONCE = `import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";
import { notarizationRunner, notarizeArtifact, recordNotarizationNetwork } from "./notarize.ts";
const [upload, target, journal] = process.argv.slice(2);
const auth = ["--key", process.env.APPLE_API_KEY, "--key-id", process.env.APPLE_API_KEY_ID, "--issuer", process.env.APPLE_API_ISSUER];
const modules = await openModuleRunner();
try {
  const { hostEnv } = await modules.import(join(REPO_ROOT, "src/core/hostEnv.ts"));
  const env = hostEnv();
  await notarizeArtifact({ upload, target, journal }, {
    run: notarizationRunner(env), auth, now: Date.now, pause: (ms) => new Promise((r) => setTimeout(r, ms)),
    recordNetwork: (op, attempt, result) => recordNotarizationNetwork(journal, op, attempt, result, (c, a) => spawnSync(c, a, { env, encoding: "utf8", timeout: 10_000 })),
  });
} finally { await modules.close(); }
`;

async function build(f: Map<string, string>): Promise<void> {
  const need = (name: string): string => {
    const v = f.get(name);
    if (!v) throw new Error(`missing --${name}`);
    return v;
  };
  const src = resolve(need("src"));
  const out = resolve(need("out"));
  const version = need("version");
  const goRoot = resolve(need("go"));
  const mac = loadRegister(join(HERE, "../../fork/mac-patch.json")).patches[0];
  if (!mac?.head) throw new Error("fork/mac-patch.json names no patch head");
  if (need("origin") !== FORK_ORIGIN) throw new Error(`--origin is the fork's origin ${FORK_ORIGIN}`);
  if (!/^\d+\.\d+\.\d+-alpha\.\d+$/.test(version)) throw new Error("--version is an alpha version such as 0.8.18-alpha.1001");
  checkSource(src, mac.head);
  requireGuest();
  const bundleVersion = version.split("-")[0] as string;
  const work = join(out, "source");
  const journal = join(out, "notarization.json");
  const resuming = existsSync(journal);
  if (existsSync(out) && !resuming) throw new Error(`${out} exists; a build claims a folder of its own`);
  mkdirSync(out, { recursive: true });
  logFile = join(out, "build.log");
  appendFileSync(logFile, "");
  const scratch = join(out, "scratch");
  const app = join(out, "dist/mac-universal/Infinitary.app");
  const submit = join(out, "notarize.zip");
  const keychain = join(scratch, "fork-signing.keychain-db");
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  try {
    if (!resuming) {
      // The build runs in a disposable copy: the approved checkout is never changed.
      run("git", ["clone", "-q", "--local", src, work], out, cleanEnv());
      run("git", ["checkout", "-q", "--detach", mac.head], work, cleanEnv());
      const file = join(work, "packaging/release-source.json");
      const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      writeFileSync(file, `${JSON.stringify({ ...original, downloadBase: FORK_ORIGIN }, null, 2)}\n`);
      run("pnpm", ["install", "--frozen-lockfile"], work, cleanEnv(), true);

      const p12 = join(scratch, "identity.p12");
      writeFileSync(p12, Buffer.from(required("FORK_P12_B64").replace(/\s/g, ""), "base64"), { mode: 0o600 });
      const intermediate = join(scratch, "DeveloperIDG2CA.cer");
      run("curl", ["-fsSL", "-o", intermediate, INTERMEDIATE], scratch, cleanEnv());
      const keychainPassword = randomBytes(32).toString("hex");
      security(`create-keychain -p ${q(keychainPassword)} ${q(keychain)}`);
      security(`set-keychain-settings -lut 21600 ${q(keychain)}`);
      security(`unlock-keychain -p ${q(keychainPassword)} ${q(keychain)}`);
      security(`import ${q(p12)} -k ${q(keychain)} -f pkcs12 -P ${q(required("FORK_P12_PASSWORD"))} -T /usr/bin/codesign -T /usr/bin/security`);
      rmSync(p12);
      security(`import ${q(intermediate)} -k ${q(keychain)}`);
      security(`set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${q(keychainPassword)} ${q(keychain)}`);
      const found = spawnSync("/usr/bin/security", ["find-identity", "-p", "codesigning", keychain], { encoding: "utf8", env: cleanEnv() });
      appendFileSync(logFile, `find-identity: ${found.stdout.replace(/[0-9A-F]{40}/g, "<sha1>")}\n`);
      if (!found.stdout.includes(IDENTITY)) throw new Error("the scratch keychain does not hold the fork's Developer ID identity");
      const probe = join(scratch, "probe");
      copyFileSync("/usr/bin/true", probe);
      run("/usr/bin/codesign", ["--force", "--sign", IDENTITY, "--keychain", keychain, "--timestamp", "--options", "runtime", probe], scratch, cleanEnv());
      run("/usr/bin/codesign", ["--verify", "--strict", probe], scratch, cleanEnv());
      rmSync(probe);

      // The build sees the scratch keychain's path and nothing of the signing or notary material.
      const buildEnv = cleanEnv({ PATH: `${join(goRoot, "bin")}:${process.env.PATH ?? ""}`, CSC_KEYCHAIN: keychain, INFINITARY_RELEASE_VERSION: version });
      run("node", ["scripts/build-tailscale.ts"], work, buildEnv);
      run("pnpm", ["build"], work, buildEnv, true);
      run("pnpm", [
        "exec", "electron-builder", "--mac", "dir", "--universal", "--publish", "never", "-c.mac.notarize=false",
        `-c.extraMetadata.version=${version}`, `-c.mac.bundleShortVersion=${bundleVersion}`, `-c.mac.bundleVersion=${bundleVersion}`,
        `-c.directories.output=${join(out, "dist")}`,
      ], work, buildEnv, true);
      run("scripts/verify-app.sh", [app, "--signed"], work, buildEnv);
      // The launch and worker gates run under the project's own throwaway homes, with no signing or notary material.
      run("scripts/check-app-launch.sh", [app, version], work, cleanEnv());
      run("scripts/check-helper.sh", [app], work, cleanEnv());
      run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, submit], work, cleanEnv());
      writeFileSync(join(work, "scripts/fork-notarize-once.ts"), NOTARIZE_ONCE);
    }
    const key = join(scratch, "notarization.p8");
    writeFileSync(key, required("FORK_NOTARY_P8"), { mode: 0o600 });
    // Only the notarizer gets the key; the same journal and zip resume an interrupted submission and never upload twice.
    run("node", ["scripts/fork-notarize-once.ts", submit, app, journal], work, cleanEnv({
      APPLE_API_KEY: key, APPLE_API_KEY_ID: required("FORK_NOTARY_KEY_ID"), APPLE_API_ISSUER: required("FORK_NOTARY_ISSUER"),
    }));
    rmSync(submit, { force: true });
    run("scripts/verify-app.sh", [app, "--signed", "--gatekeeper"], work, cleanEnv());
    const zip = join(out, `Infinitary-${version}-universal.zip`);
    run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip], work, cleanEnv());
    const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
    writeFileSync(`${zip}.sha256`, `${sha}  ${zip.slice(zip.lastIndexOf("/") + 1)}\n`);
    appendFileSync(logFile, `${JSON.stringify({ zip, sha256: sha, version, origin: FORK_ORIGIN, source: mac.head })}\n`);
  } finally {
    if (existsSync(keychain)) spawnSync("/usr/bin/security", ["delete-keychain", keychain], { env: cleanEnv() });
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href) {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "build") {
    build(flags(rest)).catch((e) => {
      const message = e instanceof Error ? e.message : String(e);
      if (logFile) appendFileSync(logFile, `FAILED: ${message}\n`);
      console.error(message);
      process.exit(1);
    });
  } else {
    console.error("usage: mac.ts build --src <checkout at the Mac patch head> --out <new folder> --version <alpha version> --origin <the fork origin> --go <go root>");
    process.exit(2);
  }
}
