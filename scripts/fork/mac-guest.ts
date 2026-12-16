/**
 * The protected launch of the fork's Mac build: the one program `infinitary-secrets-axi inject` runs on the host. Secrets stages
 * this file alone, so it imports only Node modules and finds nothing beside itself; the code it drives lives in the guest.
 *
 *   mac-guest.ts --exec=<absolute tart path> --exec-sha256=<its digest> --tart-home=<absolute VM store> [--resume=yes]
 *                <guest> <tool checkout> <tool head> <mac.ts flags...>
 *
 * Secrets copies every argument that names a regular file as a non-executable input, so the Tart binary and the VM store are
 * passed as `--exec=` and `--tart-home=` values, which name no file; the request binds the binary by its digest and the store by
 * its canonical path, which the launcher checks before it runs anything. It then runs Tart with that store, checks the binary
 * answers and that the guest is a running VM in that store, and sends nothing secret until the guest's own build process says so.
 *
 * Every guest command is one session that first checks, with `cat` and `shasum`, that the account holds the provisioned
 * `--guest-token` and that the build script's digest is `--script-sha256`, both named in the request, and then replaces itself
 * with the command. The session that receives the values is the one that verified the guest it runs in and the script it
 * starts, so a guest or script that changes between the preflight and the build is refused and sent nothing.
 *
 * The tool checkout is the fork's own branch inside the guest, where scripts/fork/mac.ts and the register live. It is not the
 * `--src` checkout: that one is the pinned release source, which holds no fork scripts. Both the credential-free preflight and
 * the build run `mac.ts` with `--tool-head`, so the process that receives the values checks its own checkout is clean and at that
 * head, checks the pinned source and the guest, and only then prints READY. Only after READY do the five values go to its
 * standard input, never its environment or arguments. The handshake line names the set it takes: `READY full` for a new build and
 * `READY notary` for a `--resume=yes` one, which is sent the three notarization values and never the signing certificate or its
 * password. One deadline covers the whole admission, every Tart call included; a build that does not print its complete READY
 * line within it, or prints another set, fails the launch and receives none.
 *
 * `tart exec <name> <command...>` takes the command as the rest of its line, so no `--` separates the two.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";

const ALL = ["FORK_P12_B64", "FORK_P12_PASSWORD", "FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"];
const NOTARY = ALL.slice(2);
const argv = process.argv.slice(2);
const option = (name: string): string | undefined => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const exec = option("exec");
const execDigest = option("exec-sha256");
const tartHome = option("tart-home");
const guestToken = option("guest-token");
const scriptDigest = option("script-sha256");
const resume = option("resume") === "yes";
const deadlineMs = Number(option("deadline-ms") ?? 5 * 60_000);
const [guest, tool, head, ...flags] = argv.filter((a) => !/^--(exec|exec-sha256|tart-home|guest-token|script-sha256|resume|deadline-ms)=/.test(a));
if (!exec || !execDigest || !tartHome || !/^[0-9a-f]{32,}$/.test(guestToken ?? "") || !/^[0-9a-f]{64}$/.test(scriptDigest ?? "") || !guest || !tool || !/^[0-9a-f]{40}$/.test(head ?? "") || !(deadlineMs > 0)) {
  console.error("usage: mac-guest.ts --exec=<tart> --exec-sha256=<digest> --tart-home=<store> --guest-token=<hex> --script-sha256=<digest> [--resume=yes] <guest name> <tool checkout> <tool head> <mac.ts flags...>");
  process.exit(2);
}
const refuse = (why: string): never => {
  console.error(`${why}; no secret was sent`);
  process.exit(1);
};
// The same grammar as mac.ts's `flags`, which cannot be imported into this staged file: `--name value` pairs with a plain lower case
// name and no name twice. The launcher sets the four names below itself, so a forwarded one is refused before any guest runs.
if (flags.length % 2 !== 0) refuse("the forwarded flags are not --name value pairs");
const seenNames = new Set<string>();
for (let i = 0; i < flags.length; i += 2) {
  const name = flags[i] ?? "";
  if (!/^--[a-z][a-z0-9-]*$/.test(name)) refuse(`${name} is not a flag name`);
  if (seenNames.has(name)) refuse(`${name} is given twice`);
  if (/^--(tool-head|guest-token|resume|secrets-stdin)$/.test(name)) refuse(`${name} is set by the launcher and cannot be forwarded`);
  seenNames.add(name);
}

const deadline = Date.now() + deadlineMs;
const left = (): number => Math.max(1, deadline - Date.now());

// The reviewed Tart program and the task's own store: the digest and the canonical path are in the approved request.
let tart = "";
try {
  tart = realpathSync(exec);
  if (createHash("sha256").update(readFileSync(tart)).digest("hex") !== execDigest) refuse("the Tart program is not the one the request names");
  const store = statSync(tartHome);
  if (realpathSync(tartHome) !== tartHome || !store.isDirectory() || store.uid !== process.getuid?.() || (store.mode & 0o022) !== 0)
    refuse("the VM store is not the canonical, task-private folder the request names");
} catch {
  refuse("the Tart program or its VM store cannot be read");
}

const names = resume ? NOTARY : ALL;
const values: Record<string, string> = {};
for (const name of names) {
  const value = process.env[name];
  if (!value) refuse(`missing ${name}`);
  values[name] = value as string;
}
// Every guest process starts from an environment without the secrets.
const env: NodeJS.ProcessEnv = { ...process.env, TART_HOME: tartHome };
for (const name of ALL) delete env[name];

if (spawnSync(tart, ["--version"], { env, encoding: "utf8", timeout: left() }).status !== 0) refuse("the Tart program does not answer");
const info = spawnSync(tart, ["get", guest, "--format", "json"], { env, encoding: "utf8", timeout: left() });
let running = false;
try {
  running = (JSON.parse(info.stdout) as { Running?: boolean }).Running === true;
} catch {}
if (info.status !== 0 || !running) refuse(`the guest ${guest} is not a running VM in the store ${tartHome}`);
const script = `${tool}/scripts/fork/mac.ts`;
// Each guest command is one session that first checks, with `cat` and `shasum`, that its account holds the provisioned token and
// that the build script is the reviewed file, and only then replaces itself with the command. The session that receives the
// values is therefore the one that verified the guest it runs in and the script it starts; no earlier probe stands in for it.
const GUARD = [
  "/bin/sh",
  "-c",
  '[ "$(cat "$HOME/.fork-mac-guest" 2>/dev/null)" = "$1" ] || { echo "this is not the provisioned guest" >&2; exit 3; }; ' +
    '[ "$(shasum -a 256 "$3" | cut -d" " -f1)" = "$2" ] || { echo "the build script is not the reviewed file" >&2; exit 3; }; shift 3; exec "$@"',
  "sh",
  guestToken as string,
  scriptDigest as string,
  script,
];
const common = ["--tool-head", head as string, "--guest-token", guestToken as string, ...(resume ? ["--resume", "yes"] : []), ...flags];
const pre = spawnSync(tart, ["exec", guest, ...GUARD, "node", script, "preflight", ...common], { env, stdio: "inherit", timeout: left() });
if (pre.status !== 0) refuse("the guest preflight refused or did not finish in time");
// The deadline is checked here too, before the receiving session starts, not only when its timer fires.
if (Date.now() >= deadline) refuse("the admission deadline passed before the build started");

const build = spawn(tart, ["exec", "-i", guest, ...GUARD, "node", script, "build", ...common, "--secrets-stdin", "yes"], {
  env,
  stdio: ["pipe", "pipe", "inherit"],
});
let sent = false;
let seen = "";
const timer = setTimeout(() => {
  build.kill();
  refuse("the guest build was not ready in time");
}, left());
const ready = resume ? "READY notary" : "READY full";
build.stdout.on("data", (chunk: Buffer) => {
  const text = chunk.toString();
  process.stdout.write(text);
  seen += text;
  if (sent) return;
  // The first complete readiness line decides, and only for the set this launch may send; later lines in the same chunk, or a
  // line that arrives after the deadline, never do.
  const first = seen.split("\n").slice(0, -1).find((l) => /^READY/.test(l));
  if (first === undefined) return;
  if (first !== ready || Date.now() >= deadline) {
    build.kill();
    refuse(first !== ready ? "the guest build named a different set of values" : "the guest build was not ready in time");
  }
  sent = true;
  clearTimeout(timer);
  build.stdin.end(JSON.stringify(values));
});
build.on("close", (status) => {
  clearTimeout(timer);
  if (!sent) {
    console.error("the guest build never became ready; no secret was sent");
    process.exit(status || 1);
  }
  process.exit(status ?? 1);
});
