/**
 * The one-upload notarization of the fork's Mac build, run from the fork's own checked-in code and loading the build copy's
 * `notarizeArtifact` with its default budgets: <approved source checkout> <upload zip> <app> <journal>. The notary key, its ID and the
 * issuer arrive as APPLE_API_KEY, APPLE_API_KEY_ID and APPLE_API_ISSUER from scripts/fork/mac.ts alone. The first argument is the
 * approved, clean source checkout, never a saved build folder, so no resumed state supplies the code that holds the key.
 */
import { spawn, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseJournal } from "./mac.ts";

const args = process.argv.slice(2);
// A resume carries a submission the journal already holds; the shared notarizer starts a new one when the journal is absent.
const resume = args.includes("--resume");
// The submission mac.ts admitted under its lease, as <id>:<sha256>: the journal this wrapper reads must still be that submission.
const admittedArg = args.find((a) => a.startsWith("--admitted="))?.slice("--admitted=".length);
// Set by mac.ts only when it holds the lease: the descriptor then rides as this process's fourth stream. Probing for descriptor 3 instead
// would take whatever the runtime itself holds there, which a child cannot inherit.
const leased = args.includes("--lease-fd=3");
const [source, upload, target, journal, xcrun = "/usr/bin/xcrun"] = args.filter((a) => a !== "--resume" && a !== "--lease-fd=3" && !a.startsWith("--admitted="));
if (!source || !upload || !target || !journal) throw new Error("usage: mac-notarize.ts <source checkout> <upload.zip> <app> <journal> [xcrun]");
const [key, keyId, issuer] = [process.env.APPLE_API_KEY, process.env.APPLE_API_KEY_ID, process.env.APPLE_API_ISSUER];
if (!key || !keyId || !issuer) throw new Error("the notary key, key ID and issuer are required");
for (const path of [source, upload, target, key]) if (!existsSync(path)) throw new Error(`${path} is missing`);
// A resume admits one snapshot of the journal: it is read once, checked against this archive, app and ID form, and that same text is
// what the notarizer is given. A journal replaced afterwards, by any ID, is never the one asked of Apple.
let snapshot = "";
let admitted: { id: string; sha256: string } | undefined;
if (resume) {
  try {
    snapshot = readFileSync(journal, "utf8");
    admitted = parseJournal(snapshot, upload, target);
    if (admittedArg !== `${admitted.id}:${admitted.sha256}`) throw new Error("the journal is not the submission the build admitted");
  } catch (e) {
    throw new Error(`a resume needs the saved journal's submission; it never starts a new submission (${e instanceof Error ? e.message : String(e)})`);
  }
}
// Only the notarytool arguments carry the key; stapler and the network probes get an environment without it.
for (const name of Object.keys(process.env)) if (/^(APPLE_|CSC_|FORK_|NOTARY)/.test(name)) delete process.env[name];
// The shared notarizer imports only Node modules, so it runs from a fresh checkout with no dependencies installed.
const { notarizationRunner, notarizeArtifact, recordNotarizationNetwork } = await import(pathToFileURL(join(source, "scripts/notarize.ts")).href);
const env = { ...process.env };
// The shared notarizer submits whenever the journal path does not exist when it looks. A resume therefore runs it on a private
// copy written from the journal this wrapper admitted, and refuses any submit it still reaches. The copy is promoted to the
// journal only when it is still that same submission (its ID and archive digest); a copy lost or rewritten after it was made
// never replaces the saved journal.
const working = resume ? `${journal}.resume` : journal;
if (resume) writeFileSync(working, snapshot, { mode: 0o600 });
// mac.ts starts this wrapper with the guest's signing lease as its fourth stream. The shared runner's submit, status and staple
// children do not inherit it, so each launch below passes it on and an orphaned Apple operation keeps the lease until it ends.
const leaseFd = leased ? 3 : -1;
const withLease = <T>(streams: T[]): (T | number)[] => (leaseFd >= 0 ? [...streams, leaseFd] : streams);
const startWithLease = (command: string, args: string[], options: object) =>
  spawn(command, args, { ...options, stdio: withLease(["ignore", "pipe", "pipe"]) as never }) as never;
const submitter = notarizationRunner(env, startWithLease);
const guarded = (command: string, args: string[], onStdout?: (chunk: string) => void) => {
  if (args[0] === "notarytool" && args[1] === "submit") {
    if (resume) throw new Error("a resume never submits; the submission is the one the journal holds");
    return submitter(command, args, onStdout);
  }
  return spawnSync(command, args, { env, encoding: "utf8", timeout: 120_000, stdio: withLease(["pipe", "pipe", "pipe"]) as SpawnSyncOptions["stdio"] });
};
try {
await notarizeArtifact(
  { upload, target, journal: working },
  {
    run: guarded,
    xcrun,
    auth: ["--key", key, "--key-id", keyId, "--issuer", issuer],
    now: Date.now,
    pause: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    recordNetwork: (operation: string, attempt: number, result: unknown) =>
      recordNotarizationNetwork(working, operation, attempt, result, (command: string, args: string[]) =>
        spawnSync(command, args, { env, encoding: "utf8", timeout: 10_000, stdio: withLease(["pipe", "pipe", "pipe"]) as SpawnSyncOptions["stdio"] }),
      ),
  },
);
} finally {
  if (resume) {
    let kept = false;
    try {
      const state = JSON.parse(readFileSync(working, "utf8")) as { id?: unknown; sha256?: unknown };
      kept = state.id === admitted?.id && state.sha256 === admitted?.sha256;
    } catch {}
    if (kept) renameSync(working, journal);
    else rmSync(working, { force: true });
  }
}
