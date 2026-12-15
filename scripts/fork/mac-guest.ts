/**
 * The protected launch of the fork's Mac build: the one program `infinitary-secrets-axi inject` runs on the host. Secrets stages
 * this file alone, so it imports only Node modules and finds nothing beside itself; the code it drives lives in the guest.
 *
 *   mac-guest.ts --exec=<absolute tart path> --tart-home=<absolute VM store> <guest> <tool checkout> <tool head> <mac.ts flags...>
 *
 * Secrets copies every argument that names a regular file as a non-executable input, so the Tart binary and the VM store are
 * passed as `--exec=` and `--tart-home=` values, which name no file. The launcher runs Tart with that store, checks the binary
 * answers and that the guest is a running VM in that store, and sends nothing secret until the guest's own build process says so.
 *
 * The tool checkout is the fork's own branch inside the guest, where scripts/fork/mac.ts and the register live. It is not the
 * `--src` checkout: that one is the pinned release source, which holds no fork scripts. Both the credential-free preflight and
 * the build run `mac.ts` with `--tool-head`, so the process that receives the values checks its own checkout is clean and at that
 * head, checks the pinned source and the guest, and only then prints READY. Only after READY do the five values go to its
 * standard input, never its environment or arguments. A build that never prints READY, or not within the deadline, fails the launch.
 *
 * `tart exec <name> <command...>` takes the command as the rest of its line, so no `--` separates the two.
 */
import { spawn, spawnSync } from "node:child_process";

const READY_DEADLINE_MS = 5 * 60_000;
const SECRET_NAMES = ["FORK_P12_B64", "FORK_P12_PASSWORD", "FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"];
const argv = process.argv.slice(2);
const option = (name: string): string | undefined => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const exec = option("exec");
const tartHome = option("tart-home");
const [guest, tool, head, ...flags] = argv.filter((a) => !/^--(exec|tart-home)=/.test(a));
if (!exec || !tartHome || !guest || !tool || !/^[0-9a-f]{40}$/.test(head ?? "")) {
  console.error("usage: mac-guest.ts --exec=<tart> --tart-home=<store> <guest name> <tool checkout> <tool head> <mac.ts flags...>");
  process.exit(2);
}
const values: Record<string, string> = {};
for (const name of SECRET_NAMES) {
  const value = process.env[name];
  if (!value) {
    console.error(`missing ${name}`);
    process.exit(1);
  }
  values[name] = value;
}
// Every guest process starts from an environment without the secrets.
const env: NodeJS.ProcessEnv = { ...process.env, TART_HOME: tartHome };
for (const name of SECRET_NAMES) delete env[name];
const refuse = (why: string): never => {
  console.error(`${why}; no secret was sent`);
  process.exit(1);
};

if (spawnSync(exec, ["--version"], { env, encoding: "utf8" }).status !== 0) refuse("the Tart program does not answer");
const info = spawnSync(exec, ["get", guest, "--format", "json"], { env, encoding: "utf8" });
let running = false;
try {
  running = (JSON.parse(info.stdout) as { Running?: boolean }).Running === true;
} catch {}
if (info.status !== 0 || !running) refuse(`the guest ${guest} is not a running VM in the store ${tartHome}`);
const script = `${tool}/scripts/fork/mac.ts`;
const common = ["--tool-head", head as string, ...flags];
const pre = spawnSync(exec, ["exec", guest, "node", script, "preflight", ...common], { env, stdio: "inherit" });
if (pre.status !== 0) refuse("the guest preflight refused");

const build = spawn(exec, ["exec", "-i", guest, "node", script, "build", ...common, "--secrets-stdin", "yes"], {
  env,
  stdio: ["pipe", "pipe", "inherit"],
});
let sent = false;
let seen = "";
const timer = setTimeout(() => {
  if (sent) return;
  console.error("the guest build was not ready in time; no secret was sent");
  build.kill();
}, READY_DEADLINE_MS);
build.stdout.on("data", (chunk: Buffer) => {
  const text = chunk.toString();
  process.stdout.write(text);
  seen += text;
  if (!sent && /^READY$/m.test(seen)) {
    sent = true;
    clearTimeout(timer);
    build.stdin.end(JSON.stringify(values));
  }
});
build.on("close", (status) => {
  clearTimeout(timer);
  if (!sent) {
    console.error("the guest build never became ready; no secret was sent");
    process.exit(status || 1);
  }
  process.exit(status ?? 1);
});
