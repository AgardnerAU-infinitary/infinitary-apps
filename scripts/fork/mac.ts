/**
 * The fork's Mac release (docs/fork-rehearsal.md, "The fork's Mac release"): the universal app of an approved
 * source, built for the fork's own download origin, signed with the fork's Developer ID team and notarized.
 *
 *   build   builds, signs, checks, notarizes and zips Infinitary-<version>-universal.zip beside its checksum line
 *
 * The signing material arrives only as environment values from `infinitary-secrets-axi inject` and goes into a
 * scratch keychain inside a scratch folder. The user's keychains and keychain search list are never read or written:
 * every signing call names the scratch keychain itself.
 */
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** The certificate's own common name: Apple issued it in capitals, and the signer matches names exactly. */
const IDENTITY = "Developer ID Application: ONE IDEA LATER PTY LTD (K4WRNRMX5C)";
const INTERMEDIATE = "https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer";
const TEAM_ID = "K4WRNRMX5C";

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

/** `security -i` reads its command from standard input, so a password never sits on a command line. */
const security = (command: string): void => {
  const r = spawnSync("/usr/bin/security", ["-i"], { input: `${command}\n`, encoding: "utf8" });
  // security -i can echo a command that holds a password, so only its first word and status are kept.
  if (r.status !== 0 || /fail|error|denied|not found/i.test(r.stdout + r.stderr)) throw new Error(`the scratch keychain step "${command.split(" ")[0]}" failed (status ${r.status})`);
};

/** Every step's output goes to the build's log, which a program run by the secrets tool has no other place to show. */
let logFile = "";
const logFd = (): number => openSync(logFile, "a");
const q = (value: string): string => JSON.stringify(value);

/** Heavy steps wait in this computer's line (`infinitary-load-axi`) with their declared processors and memory. */
const heavy = (command: string, args: string[]): [string, string[]] =>
  ["infinitary-load-axi", ["run", "--processors", "8", "--memory-mib", "16384", "--", command, ...args]];

const run = (command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, load = false): void => {
  const [program, programArgs] = load ? heavy(command, args) : [command, args];
  const fd = logFd();
  const r = spawnSync(program, programArgs, { cwd, env, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  if (r.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(" ")} exited ${r.status}`);
};

/** The origin overlay a fork build makes: the release source file with the fork's origin, and nothing else. */
const overlay = (src: string, origin: string): void => {
  const file = join(src, "packaging/release-source.json");
  const original = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, `${JSON.stringify({ ...original, downloadBase: origin }, null, 2)}\n`);
};

async function build(f: Map<string, string>): Promise<void> {
  const need = (name: string): string => {
    const v = f.get(name);
    if (!v) throw new Error(`missing --${name}`);
    return v;
  };
  const src = resolve(need("src"));
  const out = resolve(need("out"));
  const version = need("version");
  const origin = need("origin");
  const goRoot = resolve(need("go"));
  if (!/^\d+\.\d+\.\d+-alpha\.\d+$/.test(version)) throw new Error("--version is an alpha version such as 0.8.18-alpha.1001");
  if (!/^https:\/\/.+\/$/.test(origin)) throw new Error("--origin is an https address ending in a slash");
  const bundleVersion = version.split("-")[0] as string;
  const scratch = join(out, "scratch");
  if (existsSync(out)) throw new Error(`${out} exists; a build claims a folder of its own`);
  logFile = `${out}.log`;
  writeFileSync(logFile, "");
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  const keychain = join(scratch, "fork-signing.keychain-db");
  const p12 = join(scratch, "identity.p12");
  const key = join(scratch, "notarization.p8");
  try {
    writeFileSync(p12, Buffer.from(required("FORK_P12_B64").replace(/\s/g, ""), "base64"), { mode: 0o600 });
    writeFileSync(key, required("FORK_NOTARY_P8"), { mode: 0o600 });
    const keychainPassword = randomBytes(32).toString("hex");
    security(`create-keychain -p ${q(keychainPassword)} ${q(keychain)}`);
    security(`set-keychain-settings -lut 21600 ${q(keychain)}`);
    security(`unlock-keychain -p ${q(keychainPassword)} ${q(keychain)}`);
    security(`import ${q(p12)} -k ${q(keychain)} -f pkcs12 -P ${q(required("FORK_P12_PASSWORD"))} -T /usr/bin/codesign -T /usr/bin/security`);
    security(`set-key-partition-list -S apple-tool:,apple:,codesign: -s -k ${q(keychainPassword)} ${q(keychain)}`);
    rmSync(p12);
    // The scratch keychain is the only one the signer reads, so it carries the intermediate that links the identity to Apple's root.
    const intermediate = join(scratch, "DeveloperIDG2CA.cer");
    run("curl", ["-fsSL", "-o", intermediate, INTERMEDIATE], scratch, process.env);
    security(`import ${q(intermediate)} -k ${q(keychain)}`);
    const found = spawnSync("/usr/bin/security", ["find-identity", "-p", "codesigning", keychain], { encoding: "utf8" });
    appendFileSync(logFile, `find-identity: ${found.stdout.replace(/[0-9A-F]{40}/g, "<sha1>")}\n`);
    if (!found.stdout.includes(IDENTITY)) throw new Error("the scratch keychain does not hold the fork's Developer ID identity");
    // A throwaway executable proves the private key signs before the long build starts.
    const probe = join(scratch, "probe");
    copyFileSync("/usr/bin/true", probe);
    run("/usr/bin/codesign", ["--force", "--sign", IDENTITY, "--keychain", keychain, "--timestamp", "--options", "runtime", probe], scratch, process.env);
    run("/usr/bin/codesign", ["--verify", "--strict", probe], scratch, process.env);
    rmSync(probe);

    overlay(src, origin);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${join(goRoot, "bin")}:${process.env.PATH ?? ""}`,
      CSC_KEYCHAIN: keychain,
      INFINITARY_RELEASE_VERSION: version,
      APPLE_API_KEY: key,
      APPLE_API_KEY_ID: required("FORK_NOTARY_KEY_ID"),
      APPLE_API_ISSUER: required("FORK_NOTARY_ISSUER"),
    };
    delete env.FORK_P12_B64;
    delete env.FORK_P12_PASSWORD;
    delete env.FORK_NOTARY_P8;
    run("node", ["scripts/build-tailscale.ts"], src, env);
    run("pnpm", ["build"], src, env, true);
    run("pnpm", [
      "exec", "electron-builder", "--mac", "dir", "--universal", "--publish", "never", "-c.mac.notarize=false",
      `-c.extraMetadata.version=${version}`, `-c.mac.bundleShortVersion=${bundleVersion}`, `-c.mac.bundleVersion=${bundleVersion}`,
      `-c.directories.output=${join(out, "dist")}`,
    ], src, env, true);
    const app = join(out, "dist/mac-universal/Infinitary.app");
    run("scripts/verify-app.sh", [app, "--signed"], src, env);
    run("scripts/check-app-launch.sh", [app, version], src, env);
    run("scripts/check-helper.sh", [app], src, env);
    const submit = join(out, "notarize.zip");
    run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, submit], src, env);
    run("node", ["scripts/notarize.ts", submit, app, join(out, "notarization.json")], src, env);
    rmSync(submit);
    run("scripts/verify-app.sh", [app, "--signed", "--gatekeeper"], src, env);
    const zip = join(out, `Infinitary-${version}-universal.zip`);
    run("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, zip], src, env);
    const sha = createHash("sha256").update(readFileSync(zip)).digest("hex");
    writeFileSync(`${zip}.sha256`, `${sha}  ${zip.slice(zip.lastIndexOf("/") + 1)}\n`);
    appendFileSync(logFile, `${JSON.stringify({ zip, sha256: sha, version, origin, teamId: TEAM_ID })}\n`);
  } finally {
    if (existsSync(keychain)) spawnSync("/usr/bin/security", ["delete-keychain", keychain]);
    rmSync(scratch, { recursive: true, force: true });
    try { chmodSync(out, 0o755); } catch { /* the folder may not exist when the flags were refused */ }
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === "build") {
  build(flags(rest)).catch((e) => {
    const message = e instanceof Error ? e.message : String(e);
    if (logFile) appendFileSync(logFile, `FAILED: ${message}\n`);
    console.error(message);
    process.exit(1);
  });
} else {
  console.error("usage: mac.ts build --src <checkout> --out <new folder> --version <alpha version> --origin <https origin/> --go <go root>");
  process.exit(2);
}
