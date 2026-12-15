/**
 * The protected launch of the fork's Mac build: the one program `infinitary-secrets-axi inject` runs on the host. Secrets stages
 * this file alone, so it imports only Node modules and finds nothing beside itself; the code it drives lives in the guest.
 *
 *   mac-guest.ts <exec program> <guest name> <tool checkout> <tool head> <mac.ts flags...>
 *
 * The tool checkout is the fork's own branch inside the guest, where scripts/fork/mac.ts and the register live. It is not the
 * `--src` checkout: that one is the pinned release source, which holds no fork scripts. The launcher sends nothing secret until
 * three things hold in the guest: the tool checkout is clean and at the reviewed head, `mac.ts preflight` passes, and the build
 * process, which repeats those checks itself, prints READY. Only then do the five values go to that process's standard input,
 * never its environment or arguments.
 *
 * `tart exec <name> <command...>` takes the command as the rest of its line, so no `--` separates the two.
 */
import { spawn, spawnSync } from "node:child_process";

const SECRET_NAMES = ["FORK_P12_B64", "FORK_P12_PASSWORD", "FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"];
const [exec, guest, tool, head, ...flags] = process.argv.slice(2);
if (!exec || !guest || !tool || !/^[0-9a-f]{40}$/.test(head ?? "")) {
  console.error("usage: mac-guest.ts <exec program> <guest name> <tool checkout> <tool head> <mac.ts flags...>");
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
const env = { ...process.env };
for (const name of SECRET_NAMES) delete env[name];
const inGuest = (...command: string[]) => spawnSync(exec, ["exec", guest, ...command], { env, encoding: "utf8" });
const refuse = (why: string): never => {
  console.error(`${why}; no secret was sent`);
  process.exit(1);
};

const at = inGuest("git", "-C", tool, "rev-parse", "HEAD");
if (at.status !== 0 || at.stdout.trim() !== head) refuse(`the guest's tool checkout is not at the reviewed head ${head}`);
const dirty = inGuest("git", "-C", tool, "status", "--porcelain");
if (dirty.status !== 0 || dirty.stdout.trim()) refuse("the guest's tool checkout is not clean");
const script = `${tool}/scripts/fork/mac.ts`;
const pre = spawnSync(exec, ["exec", guest, "node", script, "preflight", ...flags], { env, stdio: "inherit" });
if (pre.status !== 0) refuse("the guest preflight refused");

const build = spawn(exec, ["exec", "-i", guest, "node", script, "build", ...flags, "--secrets-stdin", "yes"], {
  env,
  stdio: ["pipe", "pipe", "inherit"],
});
let sent = false;
let seen = "";
build.stdout.on("data", (chunk: Buffer) => {
  const text = chunk.toString();
  process.stdout.write(text);
  seen += text;
  if (!sent && /^READY$/m.test(seen)) {
    sent = true;
    build.stdin.end(JSON.stringify(values));
  }
});
build.on("close", (status) => {
  if (!sent) console.error("the guest build never became ready; no secret was sent");
  process.exit(status ?? 1);
});
