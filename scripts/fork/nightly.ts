/**
 * The nightly fork catch-up (docs/fork-candidate.md, "Nightly catch-up"): reads upstream main once, and when it moved
 * past the last candidate's base retrieves the patches, rebuilds each stale repair onto the tip, builds a candidate
 * without publishing it, verifies it and gates every patch. It writes `summary.json` in the state folder and nothing
 * else leaves the machine: it never signs, notarizes, publishes, pushes or opens a pull request, and it never skips a
 * blocked patch. Built on candidate.ts's functions; it needs Node and git, and pnpm for the gate.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type Blocked,
  buildCandidate,
  type CandidateRecord,
  DEFAULT_COMMAND,
  fetchUpstreamMain,
  flags,
  FORK_URL,
  git,
  gitOk,
  type Patch,
  parseRegister,
  PULL,
  REPORT,
  type Register,
  type Removal,
  recheckUpstream,
  removalProof,
  replayCommits,
  replaySeries,
  resolveCommit,
  retrievePatchRefs,
  runBehaviour,
  UPSTREAM_URL,
  verifyCandidate,
  withWorktree,
} from "./candidate.ts";
import { buildRelease, requireLocalRootless } from "./native.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The registered package check; it is no vitest file, so the nightly's Fedora step owns it. */
const PACKAGE_CHECK = "scripts/check-linux-package.sh";
const NOT_RUN_CONTAINERS = "not run: needs Linux containers";
/** The fork's alpha numbers sit this far above upstream's, so a fork build outranks the official alpha it was built from. */
const FORK_ALPHA_OFFSET = 1000;

export type TestCommand = { install?: string[]; browserInstall?: string[]; run: (paths: string[]) => string[]; passed?: (dir: string) => string[] };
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

const isVitestFile = (p: string) => /\.test\.[cm]?[jt]sx?$/.test(p);
function registeredTests(paths: string[], allowPackage: boolean): { tests: string[]; error: GateResult | null } {
  const unsupported = paths.filter((p) => !isVitestFile(p) && !(allowPackage && p === PACKAGE_CHECK));
  return { tests: paths.filter(isVitestFile), error: !paths.length || unsupported.length ? { result: "fail", detail: `unsupported or empty test list: ${unsupported.join(", ")}` } : null };
}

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
function rebuildRepair(repo: string, patch: Patch, tip: string, env?: NodeJS.ProcessEnv): { ok: true; head: string } | { ok: false; reason: "conflict" | "failed"; files: string[]; detail: string } {
  const commits = replayCommits(repo, patch);
  return withWorktree(repo, tip, (dir) => {
    const result = replaySeries(dir, commits, env);
    if (!result.ok) return result;
    const head = git(dir, ["rev-parse", "HEAD"]);
    git(repo, ["update-ref", `refs/fork/rebuilt/${patch.id}/${tip}`, head]);
    return { ok: true as const, head };
  });
}

/** Runs registered vitest files in a checkout whose dependencies are installed; a file counts only when it ran a case and none failed. */
function runTests(dir: string, command: TestCommand, paths: string[], env?: NodeJS.ProcessEnv): GateResult {
  const argv = command.run(paths);
  let output = "";
  rmSync(join(dir, REPORT), { force: true });
  try {
    output = execFileSync(argv[0] as string, argv.slice(1), { cwd: dir, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    const e = error as { stdout?: string; stderr?: string };
    output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
    return { result: "fail", detail: `test command failed: ${output.trim().slice(-200)}` };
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
    const e = error as { stdout?: string; stderr?: string };
    const output = [e.stdout?.trim().slice(-1000), e.stderr?.trim().slice(-1000)].filter(Boolean).join("\n");
    return `install failed: ${output || String(error)}`;
  }
}

function rootlessPodman(): boolean {
  try { requireLocalRootless(); return true; } catch { return false; }
}

/**
 * The Fedora package check on the candidate's own x64 packages: builds them with the native rehearsal's build step
 * (podman) and installs and runs the Fedora one with `scripts/check-linux-package.sh`, whose containers run under a
 * `docker` name that points at podman. Without a local rootless podman it reports `not run`, never a pass.
 */
async function defaultFedora(o: { repo: string; record: CandidateRecord; version: string | null; state: string }): Promise<GateResult> {
  if (!rootlessPodman()) return { result: "not run", detail: NOT_RUN_CONTAINERS };
  if (!o.version) return { result: "not run", detail: "not run: no proposed fork version to build the packages under" };
  const nodeDir = dirname(process.execPath);
  if (dirname(nodeDir) === "/usr") return { result: "not run", detail: "not run: Node would mount the host /usr" };
  for (const executable of ["Xvfb", "xvfb-run", "xauth"]) {
    if (spawnSync("sh", ["-c", 'command -v "$1"', "sh", executable], { stdio: "ignore" }).status !== 0) return { result: "not run", detail: `not run: ${executable} is missing` };
  }
  if (spawnSync("podman", ["image", "exists", "localhost/inf4-build:1"], { stdio: "ignore" }).status !== 0) return { result: "not run", detail: "not run: localhost/inf4-build:1 is missing" };
  try {
    const work = join(o.state, "packages");
    rmSync(work, { recursive: true, force: true });
    const tree = join(work, "tree");
    mkdirSync(tree, { recursive: true });
    git(tree, ["init", "--quiet"]);
    git(o.repo, ["update-ref", "refs/fork/nightly/candidate", o.record.sourceSha]);
    git(tree, ["fetch", "--quiet", "--no-tags", o.repo, "+refs/fork/nightly/candidate:refs/heads/candidate"]);
    git(tree, ["checkout", "--quiet", "--detach", o.record.sourceSha]);
    await buildRelease({ work, tree, version: o.version, pair: { source: o.record.sourceSha, upstream: o.record.upstreamSha }, origin: null });
    const shim = join(work, "shim");
    mkdirSync(shim, { recursive: true });
    const name = "infinitary-fork-nightly-fedora";
    writeFileSync(join(shim, "docker"), `#!/bin/bash\nargs=()\nfor arg in "$@"; do\n  if [[ "$arg" == infinitary-check-fedora ]]; then arg=${name}; fi\n  args+=("$arg")\ndone\nif [[ "\${args[0]}" == run ]]; then args=(run --userns=keep-id --user 0:0 "\${args[@]:1}"); fi\nexec podman "\${args[@]}"\n`, { mode: 0o755 });
    writeFileSync(join(shim, "sudo"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const evidence = join(work, "evidence");
    mkdirSync(evidence, { recursive: true });
    const install = installIn(tree, DEFAULT_COMMAND);
    if (install) return { result: "not run", detail: install };
    if (spawnSync("podman", ["container", "exists", name]).status === 0 && spawnSync("podman", ["rm", "-f", name], { stdio: "ignore" }).status !== 0) {
      return { result: "not run", detail: `not run: could not remove stale container ${name}` };
    }
    let result: GateResult;
    try {
      const r = spawnSync("xvfb-run", ["-a", "-s", "-screen 0 1920x1200x24 -ac", "bash", join(tree, PACKAGE_CHECK), "fedora", join(work, "pkg", o.version), evidence], {
        cwd: tree,
        encoding: "utf8",
        env: { ...process.env, PATH: `${shim}:${nodeDir}:${process.env.PATH}`, VERSION: o.version, IMAGE: "fedora:latest" },
      });
      const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
      const containerStarted = spawnSync("podman", ["container", "exists", name], { stdio: "ignore" }).status === 0;
      result = r.status === 0 ? { result: "pass", detail: "the Fedora package installed and ran its crew turn" }
        : !containerStarted || /No usable sandbox|Failed to move to new namespace/.test(output)
          ? { result: "not run", detail: `not run: Fedora container or browser sandbox unavailable: ${output.trim().slice(-300)}` }
          : { result: "fail", detail: `${PACKAGE_CHECK} fedora exited ${r.status}: ${output.trim().slice(-300)}` };
    } finally {
      if (spawnSync("podman", ["container", "exists", name]).status === 0 && spawnSync("podman", ["rm", "-f", name], { stdio: "ignore" }).status !== 0) {
        throw new Error(`could not remove container ${name}`);
      }
    }
    return result;
  } catch (error) {
    return { result: "not run", detail: `not run: package setup failed: ${String((error as Error).message).slice(0, 300)}` };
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
  const env = { ...opts.env, PLAYWRIGHT_BROWSERS_PATH: resolve(state, "browsers") };
  mkdirSync(state, { recursive: true });
  const lock = join(state, "lock");
  try {
    mkdirSync(lock);
  } catch {
    const pidFile = join(lock, "pid");
    const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : null;
    let alive = pid === null ? Date.now() - statSync(lock).mtimeMs < 60_000 : true;
    if (pid !== null && Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); } catch (error) { alive = (error as NodeJS.ErrnoException).code !== "ESRCH"; }
    }
    if (alive) throw new Error(`${lock} exists: another nightly run holds this state folder`);
    rmSync(lock, { recursive: true, force: true });
    mkdirSync(lock);
  }
  writeFileSync(join(lock, "pid"), String(process.pid));
  const base: Summary = {
    status: "attention", at: (opts.now?.() ?? new Date()).toISOString(), tip: "", newestTag: null, lastBase: null,
    commitsSince: null, proposedForkVersion: null, recheck: null, patches: [],
    mac: { outcome: "none", owner: "", files: [], gate: { result: "not run", detail: "not reached" }, detail: "" },
    fedora: { result: "not run", detail: "not reached" }, verify: null, candidate: null, movedHeads: [], stopped: null, note: "",
  };
  const finish = (s: Summary): Summary => {
    writeJson(join(state, "summary.json"), s);
    if (s.status !== "quiet") {
      mkdirSync(join(state, "summaries"), { recursive: true });
      writeJson(join(state, "summaries", `${s.at.replace(/[:.]/g, "-")}-${s.tip.slice(0, 12)}.json`), s);
    }
    return s;
  };
  try {
    return await run(opts, repo, state, base, finish, env);
  } catch (error) {
    const detail = String((error as Error).message ?? error);
    return finish({ ...base, status: "attention", stopped: { patch: "", owner: "", reason: "error", files: [], detail }, note: detail });
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

async function run(opts: NightlyOptions, repo: string, state: string, base: Summary, finish: (s: Summary) => Summary, env?: NodeJS.ProcessEnv): Promise<Summary> {
  const upstreamUrl = opts.upstreamUrl ?? UPSTREAM_URL;
  const forkUrl = opts.forkUrl ?? FORK_URL;
  const command = opts.hooks?.command ?? { ...DEFAULT_COMMAND, browserInstall: ["pnpm", "exec", "playwright", "install", "--only-shell", "chromium"] };
  const tip = fetchUpstreamMain(repo, upstreamUrl);
  base.tip = tip;
  const last = readJson<{ record: CandidateRecord }>(join(state, "last.json"));
  const lastBase = last?.record.upstreamSha ?? (opts.since ? resolveCommit(repo, opts.since) : null);
  base.lastBase = lastBase;
  base.commitsSince = lastBase && gitOk(repo, ["cat-file", "-e", `${lastBase}^{commit}`]) ? Number(git(repo, ["rev-list", "--count", `${lastBase}..${tip}`])) : null;
  if (lastBase === tip) return finish({ ...base, status: "quiet", note: "upstream main has not moved past the last candidate's base" });

  const tag = newestTag((opts.hooks?.tags ?? (() => remoteTags(upstreamUrl)))());
  base.newestTag = tag;
  base.proposedForkVersion = proposeForkVersion(tag);
  const stop = (s: Summary, patch: string, owner: string, reason: string, files: string[], detail: string): Summary =>
    finish({ ...s, status: "attention", stopped: { patch, owner, reason, files, detail }, note: `stopped: ${patch} (${reason})` });

  const register = parseRegister(readFileSync(opts.register, "utf8"));
  const macRegister = parseRegister(readFileSync(opts.macRegister, "utf8"));
  for (const p of [...register.patches, ...macRegister.patches]) {
    try {
      retrievePatchRefs({ repo, register: { version: 1, patches: [p] }, forkUrl, upstreamUrl });
    } catch (error) {
      return stop(base, p.id, p.owner, "retrieve-failed", [], (error as Error).message);
    }
  }
  if (lastBase && gitOk(repo, ["cat-file", "-e", `${lastBase}^{commit}`])) {
    try {
      const r = recheckUpstream({ repo, upstreamSha: lastBase, upstreamMain: tip, register });
      base.recheck = { lag: r.lag, overlap: r.overlap, verdict: r.verdict };
    } catch (error) {
      return stop(base, "upstream", "", "not-forward", [], (error as Error).message);
    }
  }

  for (const p of register.patches) {
    const pull = p.upstreamLink ? PULL.exec(p.upstreamLink)?.[1] : undefined;
    const pinned = p.repair?.from ?? p.head;
    if (!pull || !pinned) continue;
    const now = resolveCommit(repo, `refs/fork/contributions/${pull}`);
    if (now !== pinned) base.movedHeads.push({ patch: p.id, owner: p.owner, pinned, now });
  }

  // The removal proof reads each patch's registered range before any repair is rebuilt.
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
  base.patches = outcomeList();

  // The working register is tonight's copy: adopted patches marked upstreamed, stale repairs replayed onto the tip. The committed register is never edited.
  const working: Register = { version: 1, patches: register.patches.map((p) => ({ ...p })) };
  for (const p of working.patches) {
    const o = outcomes.get(p.id) as PatchOutcome;
    if (p.status === "candidate" && removals.get(p.id)?.omit && !p.behaviourTest.paths.includes(PACKAGE_CHECK)) {
      p.status = "upstreamed";
      o.outcome = "adopted";
    }
  }
  const rebuild = (p: Patch): { ok: true } | { ok: false; reason: "conflict" | "failed"; files: string[]; detail: string } => {
    if (!p.repair || p.repair.upstreamSha === tip) return { ok: true };
    const r = rebuildRepair(repo, p, tip, env);
    if (!r.ok) return r;
    p.base = tip;
    p.head = r.head;
    delete p.commits;
    p.repair = { ...p.repair, upstreamSha: tip };
    return { ok: true };
  };
  for (const p of working.patches.filter((x) => x.status === "candidate" && x.repair)) {
    const o = outcomes.get(p.id) as PatchOutcome;
    const stale = (p.repair as NonNullable<Patch["repair"]>).upstreamSha !== tip;
    const r = rebuild(p);
    if (!r.ok) {
      o.outcome = r.reason;
      base.patches = outcomeList();
      return stop(base, p.id, p.owner, r.reason, r.files, r.detail);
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
      base.mac = { ...base.mac, outcome: r.reason, files: r.files, detail: r.detail };
      base.patches = outcomeList();
      return stop(base, macPatch.id, macPatch.owner, r.reason, r.files, r.detail);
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
  const carried = working.patches.filter((p) => p.status === "candidate");
  for (const p of carried) if ((outcomes.get(p.id) as PatchOutcome).outcome === "not-reached") (outcomes.get(p.id) as PatchOutcome).outcome = "replayed";
  for (const id of record.omitted) (outcomes.get(id) as PatchOutcome).outcome = "adopted";
  const forkDefault = (opts.hooks?.forkDefault ?? (() => fetchForkDefault(repo, forkUrl)))();
  const verdict = verifyCandidate({ repo, record, register: working, approvedSource: record.sourceSha, forkDefault, upstreamMain: tip, env });
  base.verify = verdict;

  const gates = new Map<string, GateResult[]>();
  let setupFailure = "";
  const add = (id: string, g: GateResult) => {
    const parts = [...(gates.get(id) ?? []), g];
    gates.set(id, parts);
    const outcome = outcomes.get(id);
    if (outcome) outcome.gate = gateOf(parts);
  };
  if (verdict.ok) {
    withWorktree(repo, record.sourceSha, (dir) => {
      const failed = installIn(dir, command, env);
      if (failed) {
        setupFailure = failed;
        return;
      }
      if (command.browserInstall) {
        const browserFailure = installIn(dir, { ...command, install: command.browserInstall }, env);
        if (browserFailure) {
          setupFailure = `browser ${browserFailure}`;
          return;
        }
      }
      for (const p of carried) {
        const { tests, error } = registeredTests(p.behaviourTest.paths, true);
        if (error) add(p.id, error);
        if (tests.length) add(p.id, runTests(dir, command, tests, env));
      }
    });
    for (const p of working.patches.filter((x) => record.omitted.includes(x.id))) {
      if (setupFailure) break;
      const { error } = registeredTests(p.behaviourTest.paths, false);
      if (error) {
        add(p.id, error);
        continue;
      }
      const r = runBehaviour({ repo, record, register: working, patchId: p.id, approvedSource: record.sourceSha, forkDefault, upstreamMain: tip, command, env });
      if (r.setupFailed) {
        setupFailure = `install failed: ${r.output.trim().slice(-1000)}`;
        break;
      }
      add(p.id, r.ok ? { result: "pass", detail: "upstream's own code passes the patch's tests without it" } : { result: "fail", detail: r.output.trim().slice(-300) });
    }
    if (macHead && !setupFailure) {
      withWorktree(repo, macHead, (dir) => {
        const failed = installIn(dir, command, env);
        const { tests, error } = registeredTests((macPatch as Patch).behaviourTest.paths, false);
        if (failed) setupFailure = failed;
        else base.mac.gate = error ?? runTests(dir, command, tests, env);
      });
    }
    const wantsPackage = carried.filter((p) => p.behaviourTest.paths.includes(PACKAGE_CHECK));
    if (wantsPackage.length && !setupFailure) {
      base.fedora = await (opts.hooks?.fedora ?? defaultFedora)({ repo, record, version: base.proposedForkVersion, state });
      for (const p of wantsPackage) add(p.id, base.fedora);
    } else if (!wantsPackage.length) {
      base.fedora = { result: "not run", detail: "no registered patch asks for the package check" };
    }
  }
  for (const p of register.patches) {
    const o = outcomes.get(p.id) as PatchOutcome;
    if (!gates.has(p.id) && o.outcome !== "held") o.gate = { result: "not run", detail: setupFailure || (verdict.ok ? "no gate registered" : "the candidate failed verify") };
  }
  base.patches = outcomeList();
  const gated = base.patches.filter((o) => o.outcome !== "held");
  base.status = verdict.ok && !setupFailure && gated.every((o) => o.gate.result === "pass") && (!macPatch || base.mac.gate.result === "pass") ? "ready" : "attention";
  const failedPatch = gated.find((o) => o.gate.result === "fail");
  if (!failedPatch && macPatch && base.mac.gate.result === "fail") {
    base.stopped = { patch: macPatch.id, owner: macPatch.owner, reason: "gate-failed", files: [], detail: base.mac.gate.detail };
  } else if (failedPatch) base.stopped = { patch: failedPatch.id, owner: failedPatch.owner, reason: "gate-failed", files: [], detail: failedPatch.gate.detail };
  else if (setupFailure) base.stopped = { patch: "", owner: "", reason: "setup-failed", files: [], detail: setupFailure };
  else if (!verdict.ok) base.stopped = { patch: "candidate", owner: "", reason: "verify-failed", files: [], detail: verdict.failures.join("; ") };
  base.note = setupFailure || (base.status === "ready" ? "every patch replayed and passed its gate" : "something did not pass; see the patches and the stop");
  const finished = finish(base);
  if (verdict.ok && !setupFailure) writeJson(join(state, "last.json"), { record });
  return finished;
}

function stopBuild(base: Summary, blocked: Blocked, outcomes: Map<string, PatchOutcome>, list: () => PatchOutcome[], finish: (s: Summary) => Summary): Summary {
  if (blocked.reason === "conflict" || blocked.reason === "failed") {
    for (const item of outcomes.values()) {
      if (item.id === blocked.patch) break;
      if (item.registered === "candidate" && item.outcome === "not-reached") item.outcome = "replayed";
    }
  }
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

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
