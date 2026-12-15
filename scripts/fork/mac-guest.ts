/**
 * The protected launch of the fork's Mac build: the one program `infinitary-secrets-axi inject` runs on the host. Secrets stages
 * this file alone, so it imports only Node modules and finds nothing beside itself; the checkout it drives lives in the guest.
 *
 *   mac-guest.ts <exec program> <guest name> <guest checkout> <mac.ts flags...>
 *
 * It runs the credential-free `preflight` inside the guest first and stops there on any refusal, so no secret leaves the host
 * for a wrong checkout or an unsafe guest. Only then does it start `build` in the same guest and pass the five values on that
 * process's standard input, never its environment or arguments. The guest checkout's own mac.ts does every check.
 */
import { spawnSync } from "node:child_process";

const SECRET_NAMES = ["FORK_P12_B64", "FORK_P12_PASSWORD", "FORK_NOTARY_P8", "FORK_NOTARY_KEY_ID", "FORK_NOTARY_ISSUER"];
const [exec, guest, checkout, ...flags] = process.argv.slice(2);
if (!exec || !guest || !checkout) {
  console.error("usage: mac-guest.ts <exec program> <guest name> <guest checkout> <mac.ts flags...>");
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
// The guest process is started from an environment without the secrets; they travel on standard input alone.
const env = { ...process.env };
for (const name of SECRET_NAMES) delete env[name];
const script = `${checkout}/scripts/fork/mac.ts`;
const pre = spawnSync(exec, ["exec", guest, "--", "node", script, "preflight", ...flags], { env, stdio: "inherit" });
if (pre.status !== 0) {
  console.error("the guest preflight refused; no secret was sent");
  process.exit(pre.status ?? 1);
}
const build = spawnSync(exec, ["exec", "-i", guest, "--", "node", script, "build", ...flags, "--secrets-stdin", "yes"], {
  env,
  input: JSON.stringify(values),
  stdio: ["pipe", "inherit", "inherit"],
});
process.exit(build.status ?? 1);
