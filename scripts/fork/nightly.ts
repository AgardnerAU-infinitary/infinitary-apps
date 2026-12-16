/**
 * The nightly fork catch-up (docs/fork-candidate.md, "Nightly catch-up"): reads upstream main once, and when it moved
 * past the last candidate's base retrieves the patches, rebuilds each stale repair onto the tip, builds a candidate
 * without publishing it, verifies it and gates every patch. It writes `summary.json` in the state folder and nothing
 * else leaves the machine: it never signs, notarizes, publishes, pushes or opens a pull request, and it never skips a
 * blocked patch. Built on candidate.ts's functions; it needs Node and git, and pnpm for the gate.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type Blocked,
  buildCandidate,
  type CandidateRecord,
  fetchUpstreamMain,
  type Patch,
  parseRegister,
  passedFiles,
  REPORT,
  type Register,
  type Removal,
  recheckUpstream,
  removalProof,
  replayCommits,
  resolveCommit,
  retrievePatchRefs,
  runBehaviour,
  UPSTREAM_URL,
  verifyCandidate,
  withWorktree,
} from "./candidate.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const FORK_URL = "https://github.com/AgardnerAU-infinitary/infinitary-apps.git";
const PULL = /\/pull\/(\d+)$/;
/** The registered package check; it is no vitest file, so the nightly's Fedora step owns it. */
const PACKAGE_CHECK = "scripts/check-linux-package.sh";
const NOT_RUN_CONTAINERS = "not run: needs Linux containers";
/** The fork's alpha numbers sit this far above upstream's, so a fork build outranks the official alpha it was built from. */
const FORK_ALPHA_OFFSET = 1000;

export type TestCommand = { install?: string[]; run: (paths: string[]) => string[]; passed?: (dir: string) => string[] };
export type GateResult = { result: "pass" | "fail" | "not run"; detail: string };
export type PatchOutcome = {
  id: string;
  owner: string;
  /** The register's status before tonight's working copy changed it. */
  registered: Patch["status"];
  removal: Removal["state"] | "none";
  outcome: "replayed" | "repair-rebuilt" | "adopted" | "conflict" | "blocked" | "failed" | "held" | "not-reached";
  gate: GateResult;
};
export type Summary = {
  status: "quiet" | "ready" | "attention";
  at: string;
  tip: string;
  newestTag: string | null;
  lastBase: string | null;
  commitsSince: number | null;
  proposedForkVersion: string | null;
  recheck: { lag: number; overlap: string[]; verdict: string } | null;
  patches: PatchOutcome[];
  mac: { outcome: "none" | "current" | "rebuilt" | "conflict" | "failed"; owner: string; files: string[]; gate: GateResult; detail: string };
  fedora: GateResult;
  verify: { ok: boolean; failures: string[] } | null;
  candidate: { sourceSha: string; tree: string } | null;
  /** Pull requests whose head is no longer the one the register pins: their owners may have changed the contribution. */
  movedHeads: { patch: string; owner: string; pinned: string; now: string }[];
  stopped: { patch: string; owner: string; reason: string; files: string[]; detail: string } | null;
  /** True only when a candidate verified and every patch's gate, the Mac patch's and the Fedora check passed. */
  allPassed: boolean;
  note: string;
};

export type NightlyOptions = {
  /** The checkout whose git store the candidate is built in; its register files are the ones read unless given. */
  repo: string;
  state: string;
  register: string;
  macRegister: string;
  upstreamUrl?: string;
  forkUrl?: string;
  /** The base to measure from when the state folder holds no earlier candidate yet. */
  since?: string;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
  /** Hooks for the parts that need the network, pnpm or containers. Defaults run the real thing. */
  hooks?: {
    command?: TestCommand;
    tags?: () => string[];
    forkDefault?: () => string;
    fedora?: (o: { repo: string; record: CandidateRecord; version: string | null; state: string }) => Promise<GateResult>;
  };
};

function git(repo: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function gitOk(repo: string, args: string[]): boolean {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
}

export const DEFAULT_COMMAND: TestCommand = {
  install: ["pnpm", "install", "--frozen-lockfile"],
  run: (files) => ["pnpm", "exec", "vitest", "run", "--reporter=json", `--outputFile=${REPORT}`, ...files],
  passed: (dir) => passedFiles(dir),
};

const isVitestFile = (p: string) => /\.test\.[cm]?[jt]sx?$/.test(p);

/** `v0.8.20-alpha.207` becomes the fork's `0.8.20-alpha.1207`; a tag that is no alpha proposes nothing. */
export function proposeForkVersion(tag: string | null): string | null {
  const m = /^v?(\d+\.\d+\.\d+)-alpha\.(\d+)$/.exec(tag ?? "");
  return m ? `${m[1]}-alpha.${Number(m[2]) + FORK_ALPHA_OFFSET}` : null;
}

/** The newest `vX.Y.Z[-alpha.N]` tag by version; a stable tag outranks the alphas of its own version. */
export function newestTag(tags: string[]): string | null {
  const parsed = tags
    .map((t) => ({ t, m: /^v(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/.exec(t) }))
    .filter((x): x is { t: string; m: RegExpExecArray } => x.m !== null)
    .map((x) => ({ t: x.t, key: [Number(x.m[1]), Number(x.m[2]), Number(x.m[3]), x.m[4] === undefined ? Number.MAX_SAFE_INTEGER : Number(x.m[4])] }));
  parsed.sort((a, b) => {
    for (let i = 0; i < 4; i++) if (a.key[i] !== b.key[i]) return (b.key[i] as number) - (a.key[i] as number);
    return 0;
  });
  return parsed[0]?.t ?? null;
}

function remoteTags(url: string): string[] {
  const out = execFileSync("git", ["ls-remote", "--tags", "--refs", url, "v*"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.split("\n").map((l) => l.split("\t")[1]?.replace("refs/tags/", "") ?? "").filter(Boolean);
}

function fetchForkDefault(repo: string, forkUrl: string): string {
  const mine = `refs/fork/nightly-default-${process.pid}`;
  git(repo, ["fetch", "--quiet", "--no-tags", forkUrl, `+refs/heads/main:${mine}`]);
  try {
    return resolveCommit(repo, mine);
  } finally {
    gitOk(repo, ["update-ref", "-d", mine]);
  }
}

/** Replays a stale repair's range onto the tip in a scratch worktree and keeps the result under a ref of its own. */
function rebuildRepair(repo: string, patch: Patch, tip: string, env?: NodeJS.ProcessEnv): { ok: true; head: string } | { ok: false; files: string[]; detail: string } {
  const commits = replayCommits(repo, patch);
  return withWorktree(repo, tip, (dir) => {
    for (const c of commits) {
      try {
        git(dir, ["cherry-pick", c], env);
      } catch (error) {
        const files = gitOk(dir, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]) ? git(dir, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean) : [];
        gitOk(dir, ["cherry-pick", "--abort"]);
        return { ok: false as const, files, detail: String((error as { stderr?: string }).stderr ?? error).slice(0, 400) };
      }
    }
    const head = git(dir, ["rev-parse", "HEAD"]);
    git(repo, ["update-ref", `refs/fork/rebuilt/${patch.id}/${tip}`, head]);
    return { ok: true as const, head };
  });
}

/** Runs registered vitest files in a checkout whose dependencies are installed; a file counts only when it ran a case and none failed. */
function runTests(dir: string, command: TestCommand, paths: string[], env?: NodeJS.ProcessEnv): GateResult {
  if (!paths.length) return { result: "pass", detail: "no vitest files registered" };
  const argv = command.run(paths);
  let output = "";
  try {
    output = execFileSync(argv[0] as string, argv.slice(1), { cwd: dir, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
  }
  let passed: string[] = [];
  try {
    passed = command.passed?.(dir) ?? [];
  } catch {
    passed = [];
  }
  const missing = paths.filter((p) => !passed.includes(p));
  return missing.length ? { result: "fail", detail: `not passed: ${missing.join(", ")}${output ? ` (${output.trim().slice(-200)})` : ""}` } : { result: "pass", detail: `${paths.length} test file(s) passed` };
}

function installIn(dir: string, command: TestCommand, env?: NodeJS.ProcessEnv): string | null {
  if (!command.install) return null;
  try {
    execFileSync(command.install[0] as string, command.install.slice(1), { cwd: dir, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    return null;
  } catch (error) {
    return `install failed: ${String((error as { stderr?: string }).stderr ?? error).slice(-200)}`;
  }
}

function rootlessPodman(): boolean {
  const r = spawnSync("podman", ["info", "--format", "{{.Host.Security.Rootless}} {{.Host.ServiceIsRemote}}"], { encoding: "utf8" });
  return r.status === 0 && r.stdout.trim() === "true false";
}

/**
 * The Fedora package check on the candidate's own x64 packages: builds them with the native rehearsal's build step
 * (podman) and installs and runs the Fedora one with `scripts/check-linux-package.sh`, whose containers run under a
 * `docker` name that points at podman. Without a local rootless podman it reports `not run`, never a pass.
 */
async function defaultFedora(o: { repo: string; record: CandidateRecord; version: string | null; state: string }): Promise<GateResult> {
  if (!rootlessPodman()) return { result: "not run", detail: NOT_RUN_CONTAINERS };
  if (!o.version) return { result: "fail", detail: "no proposed fork version to build the packages under" };
  try {
    const work = join(o.state, "packages");
    rmSync(work, { recursive: true, force: true });
    const tree = join(work, "tree");
    mkdirSync(tree, { recursive: true });
    git(tree, ["init", "--quiet"]);
    git(o.repo, ["update-ref", "refs/fork/nightly/candidate", o.record.sourceSha]);
    git(tree, ["fetch", "--quiet", "--no-tags", o.repo, "+refs/fork/nightly/candidate:refs/heads/candidate"]);
    git(tree, ["checkout", "--quiet", "--detach", o.record.sourceSha]);
    const native = await import("./native.ts");
    await native.buildRelease({ work, tree, version: o.version, pair: { source: o.record.sourceSha, upstream: o.record.upstreamSha }, origin: null });
    const shim = join(work, "shim");
    mkdirSync(shim, { recursive: true });
    writeFileSync(join(shim, "docker"), '#!/bin/sh\nexec podman "$@"\n', { mode: 0o755 });
    const evidence = join(work, "evidence");
    mkdirSync(evidence, { recursive: true });
    const r = spawnSync("bash", [join(o.repo, PACKAGE_CHECK), "fedora", join(work, "pkg", o.version), evidence], {
      cwd: o.repo,
      encoding: "utf8",
      env: { ...process.env, PATH: `${shim}:${process.env.PATH}`, VERSION: o.version, IMAGE: process.env.FEDORA_IMAGE ?? "fedora:latest" },
    });
    return r.status === 0 ? { result: "pass", detail: "the Fedora package installed and ran its crew turn" } : { result: "fail", detail: `${PACKAGE_CHECK} fedora exited ${r.status}: ${(r.stdout + r.stderr).trim().slice(-300)}` };
  } catch (error) {
    return { result: "fail", detail: String((error as Error).message).slice(0, 300) };
  }
}

const gateOf = (parts: GateResult[]): GateResult => {
  const failed = parts.find((p) => p.result === "fail");
  if (failed) return failed;
  const skipped = parts.find((p) => p.result === "not run");
  return skipped ?? { result: "pass", detail: parts.map((p) => p.detail).join("; ") };
};

function readJson<T>(path: string): T | null {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : null;
}
function writeJson(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

export async function runNightly(opts: NightlyOptions): Promise<Summary> {
  const { repo, state } = opts;
  const env = opts.env;
  mkdirSync(state, { recursive: true });
  const lock = join(state, "lock");
  try {
    mkdirSync(lock);
  } catch {
    throw new Error(`${lock} exists: another nightly run holds this state folder (remove it only if no run is active)`);
  }
  try {
    return await run(opts, repo, state, env);
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

async function run(opts: NightlyOptions, repo: string, state: string, env?: NodeJS.ProcessEnv): Promise<Summary> {
  const upstreamUrl = opts.upstreamUrl ?? UPSTREAM_URL;
  const forkUrl = opts.forkUrl ?? FORK_URL;
  const command = opts.hooks?.command ?? DEFAULT_COMMAND;
  const tip = fetchUpstreamMain(repo, upstreamUrl);
  const last = readJson<{ record: CandidateRecord }>(join(state, "last.json"));
  const lastBase = last?.record.upstreamSha ?? (opts.since ? resolveCommit(repo, opts.since) : null);
  const base: Summary = {
    status: "attention",
    at: (opts.now?.() ?? new Date()).toISOString(),
    tip,
    newestTag: null,
    lastBase,
    commitsSince: lastBase && gitOk(repo, ["cat-file", "-e", `${lastBase}^{commit}`]) ? Number(git(repo, ["rev-list", "--count", `${lastBase}..${tip}`])) : null,
    proposedForkVersion: null,
    recheck: null,
    patches: [],
    mac: { outcome: "none", owner: "", files: [], gate: { result: "not run", detail: "not reached" }, detail: "" },
    fedora: { result: "not run", detail: "not reached" },
    verify: null,
    candidate: null,
    movedHeads: [],
    stopped: null,
    allPassed: false,
    note: "",
  };
  const finish = (s: Summary): Summary => {
    writeJson(join(state, "summary.json"), s);
    // A quiet night overwrites summary.json, so the night that raised a card keeps its own copy.
    if (s.status !== "quiet") {
      mkdirSync(join(state, "summaries"), { recursive: true });
      writeJson(join(state, "summaries", `${s.at.replace(/[:.]/g, "-")}-${s.tip.slice(0, 12)}.json`), s);
    }
    return s;
  };
  if (lastBase === tip) return finish({ ...base, status: "quiet", allPassed: false, note: "upstream main has not moved past the last candidate's base" });

  const tag = newestTag((opts.hooks?.tags ?? (() => remoteTags(upstreamUrl)))());
  base.newestTag = tag;
  base.proposedForkVersion = proposeForkVersion(tag);
  const stop = (s: Summary, patch: string, owner: string, reason: string, files: string[], detail: string): Summary =>
    finish({ ...s, status: "attention", stopped: { patch, owner, reason, files, detail }, note: `stopped: ${patch} (${reason})` });

  const register = parseRegister(readFileSync(opts.register, "utf8"));
  const macRegister = parseRegister(readFileSync(opts.macRegister, "utf8"));
  if (lastBase && gitOk(repo, ["cat-file", "-e", `${lastBase}^{commit}`])) {
    try {
      const r = recheckUpstream({ repo, upstreamSha: lastBase, upstreamMain: tip, register });
      base.recheck = { lag: r.lag, overlap: r.overlap, verdict: r.verdict };
    } catch (error) {
      return stop(base, "upstream", "", "not-forward", [], (error as Error).message);
    }
  }

  try {
    retrievePatchRefs({ repo, register, forkUrl, upstreamUrl });
    retrievePatchRefs({ repo, register: macRegister, forkUrl, upstreamUrl });
  } catch (error) {
    return stop(base, "retrieve", "", "retrieve-failed", [], (error as Error).message);
  }

  for (const p of register.patches) {
    const pull = p.upstreamLink ? PULL.exec(p.upstreamLink)?.[1] : undefined;
    const pinned = p.repair?.from ?? p.head;
    if (!pull || !pinned) continue;
    const now = resolveCommit(repo, `refs/fork/contributions/${pull}`);
    if (now !== pinned) base.movedHeads.push({ patch: p.id, owner: p.owner, pinned, now });
  }

  // The removal proof reads each patch's original range, so it runs before any repair is rebuilt.
  const removals = new Map<string, Removal>();
  for (const p of register.patches) removals.set(p.id, removalProof({ repo, patch: p, upstream: tip, upstreamMain: tip }));
  const outcomes = new Map<string, PatchOutcome>();
  for (const p of register.patches) {
    const removal = removals.get(p.id)?.state;
    outcomes.set(p.id, {
      id: p.id,
      owner: p.owner,
      registered: p.status,
      removal: p.base && p.head ? (removal ?? "none") : "none",
      outcome: p.status === "held" ? "held" : "not-reached",
      gate: { result: "not run", detail: "not reached" },
    });
  }
  const outcomeList = () => register.patches.map((p) => outcomes.get(p.id) as PatchOutcome);

  // The working register is tonight's copy: adopted patches marked upstreamed, stale repairs replayed onto the tip. The committed register is never edited.
  const working: Register = { version: 1, patches: register.patches.map((p) => ({ ...p })) };
  for (const p of working.patches) {
    const o = outcomes.get(p.id) as PatchOutcome;
    if (p.status === "candidate" && removals.get(p.id)?.omit) {
      p.status = "upstreamed";
      o.outcome = "adopted";
    }
  }
  const rebuild = (p: Patch): { ok: true } | { ok: false; files: string[]; detail: string } => {
    if (!p.repair || p.repair.upstreamSha === tip) return { ok: true };
    const r = rebuildRepair(repo, p, tip, env);
    if (!r.ok) return r;
    p.base = tip;
    p.head = r.head;
    p.repair = { ...p.repair, upstreamSha: tip };
    return { ok: true };
  };
  for (const p of working.patches.filter((x) => x.status === "candidate" && x.repair)) {
    const o = outcomes.get(p.id) as PatchOutcome;
    const stale = (p.repair as NonNullable<Patch["repair"]>).upstreamSha !== tip;
    const r = rebuild(p);
    if (!r.ok) {
      o.outcome = "conflict";
      base.patches = outcomeList();
      return stop(base, p.id, p.owner, "conflict", r.files, r.detail);
    }
    o.outcome = stale ? "repair-rebuilt" : "replayed";
  }
  writeJson(join(state, "register.json"), working);

  const macWorking: Register = { ...macRegister, patches: macRegister.patches.map((p) => ({ ...p })) };
  const macPatch = macWorking.patches.find((p) => p.status === "candidate");
  let macHead: string | null = null;
  if (macPatch) {
    base.mac.owner = macPatch.owner;
    const stale = !!macPatch.repair && macPatch.repair.upstreamSha !== tip;
    const r = rebuild(macPatch);
    if (!r.ok) {
      base.mac = { ...base.mac, outcome: "conflict", files: r.files, detail: r.detail };
      base.patches = outcomeList();
      return stop(base, macPatch.id, macPatch.owner, "conflict", r.files, r.detail);
    }
    base.mac.outcome = stale ? "rebuilt" : "current";
    macHead = macPatch.head ?? null;
    writeJson(join(state, "mac-patch.json"), macWorking);
  }

  const built = buildCandidate({ repo, register: working, upstream: tip, upstreamMain: tip, name: `nightly-${tip.slice(0, 12)}`, env });
  if (!built.ok) {
    return stopBuild(base, built.blocked, outcomes, outcomeList, finish);
  }
  const record = built.record;
  base.candidate = { sourceSha: record.sourceSha, tree: record.tree };
  const forkDefault = (opts.hooks?.forkDefault ?? (() => fetchForkDefault(repo, forkUrl)))();
  const verdict = verifyCandidate({ repo, record, register: working, approvedSource: record.sourceSha, forkDefault, upstreamMain: tip, env });
  base.verify = verdict;
  writeJson(join(state, "candidate.json"), record);
  // From here a candidate exists, so an unmoved tip means tomorrow has nothing new to build.
  writeJson(join(state, "last.json"), { record });

  const carried = working.patches.filter((p) => p.status === "candidate");
  for (const p of carried) if ((outcomes.get(p.id) as PatchOutcome).outcome === "not-reached") (outcomes.get(p.id) as PatchOutcome).outcome = "replayed";
  for (const id of record.omitted) (outcomes.get(id) as PatchOutcome).outcome = "adopted";

  const gates = new Map<string, GateResult[]>();
  const add = (id: string, g: GateResult) => gates.set(id, [...(gates.get(id) ?? []), g]);
  if (verdict.ok) {
    withWorktree(repo, record.sourceSha, (dir) => {
      const failed = installIn(dir, command, env);
      for (const p of carried) {
        const tests = p.behaviourTest.paths.filter(isVitestFile);
        add(p.id, failed ? { result: "fail", detail: failed } : runTests(dir, command, tests, env));
      }
    });
    for (const p of working.patches.filter((x) => record.omitted.includes(x.id))) {
      const r = runBehaviour({ repo, record, register: working, patchId: p.id, approvedSource: record.sourceSha, forkDefault, upstreamMain: tip, command, env });
      add(p.id, r.ok ? { result: "pass", detail: "upstream's own code passes the patch's tests without it" } : { result: "fail", detail: r.output.trim().slice(-300) });
    }
    if (macHead) {
      withWorktree(repo, macHead, (dir) => {
        const failed = installIn(dir, command, env);
        base.mac.gate = failed ? { result: "fail", detail: failed } : runTests(dir, command, (macPatch as Patch).behaviourTest.paths.filter(isVitestFile), env);
      });
    }
    const wantsPackage = carried.filter((p) => p.behaviourTest.paths.includes(PACKAGE_CHECK));
    if (wantsPackage.length) {
      base.fedora = await (opts.hooks?.fedora ?? defaultFedora)({ repo, record, version: base.proposedForkVersion, state });
      for (const p of wantsPackage) add(p.id, base.fedora);
    } else {
      base.fedora = { result: "not run", detail: "no registered patch asks for the package check" };
    }
  }
  for (const p of register.patches) {
    const o = outcomes.get(p.id) as PatchOutcome;
    const g = gates.get(p.id);
    if (g) o.gate = gateOf(g);
    else if (o.outcome !== "held") o.gate = { result: "not run", detail: verdict.ok ? "no gate registered" : "the candidate failed verify" };
  }
  base.patches = outcomeList();
  const gated = base.patches.filter((o) => o.outcome !== "held");
  const fedoraOk = base.fedora.result === "pass" || base.fedora.detail.startsWith("no registered patch");
  base.allPassed = verdict.ok && gated.every((o) => o.gate.result === "pass") && (!macPatch || base.mac.gate.result === "pass") && fedoraOk;
  base.status = base.allPassed ? "ready" : "attention";
  const failedPatch = gated.find((o) => o.gate.result === "fail");
  if (!failedPatch && macPatch && base.mac.gate.result === "fail") {
    base.stopped = { patch: macPatch.id, owner: macPatch.owner, reason: "gate-failed", files: [], detail: base.mac.gate.detail };
  } else if (failedPatch) base.stopped = { patch: failedPatch.id, owner: failedPatch.owner, reason: "gate-failed", files: [], detail: failedPatch.gate.detail };
  else if (!verdict.ok) base.stopped = { patch: "candidate", owner: "", reason: "verify-failed", files: [], detail: verdict.failures.join("; ") };
  base.note = base.allPassed ? "every patch replayed and passed its gate" : "something did not pass; see the patches and the stop";
  return finish(base);
}

function stopBuild(base: Summary, blocked: Blocked, outcomes: Map<string, PatchOutcome>, list: () => PatchOutcome[], finish: (s: Summary) => Summary): Summary {
  const o = outcomes.get(blocked.patch);
  if (o) o.outcome = blocked.reason === "conflict" ? "conflict" : blocked.reason === "blocked-in-register" ? "blocked" : "failed";
  return finish({
    ...base,
    status: "attention",
    patches: list(),
    stopped: { patch: blocked.patch, owner: blocked.owner, reason: blocked.reason, files: blocked.files, detail: blocked.detail },
    note: `the build stopped on ${blocked.patch} (${blocked.reason}); nothing is skipped`,
  });
}

function flags(argv: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i + 1 < argv.length; i += 2) out.set((argv[i] as string).replace(/^--/, ""), argv[i + 1] as string);
  return out;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const f = flags(rest);
  if (cmd !== "run" || !f.get("state")) {
    console.error("usage: nightly.ts run --state <folder> [--repo .] [--register fork/patch-register.json] [--mac-register fork/mac-patch.json] [--since <sha>] [--fork-url <url>] [--upstream-url <url>]");
    return 64;
  }
  const fork = join(HERE, "..", "..", "fork");
  const summary = await runNightly({
    repo: resolve(f.get("repo") ?? process.cwd()),
    state: resolve(f.get("state") as string),
    register: f.get("register") ?? join(fork, "patch-register.json"),
    macRegister: f.get("mac-register") ?? join(fork, "mac-patch.json"),
    since: f.get("since"),
    forkUrl: f.get("fork-url"),
    upstreamUrl: f.get("upstream-url"),
  });
  console.log(JSON.stringify({ status: summary.status, tip: summary.tip, note: summary.note, summary: join(resolve(f.get("state") as string), "summary.json") }, null, 2));
  return summary.status === "attention" ? 2 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
