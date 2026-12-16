/**
 * Fork-only build wiring: builds a fleet candidate from an exact upstream commit, replays an approved
 * patch register onto it and proves the result. It touches no default branch, pushes nothing and uses
 * only git, so it runs from any checkout, however far that checkout lags upstream.
 */
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

/** `blocked` waits on its owner (a conflict against the pinned upstream) and stops every build; `held` has no published range. */
export type PatchStatus = "candidate" | "blocked" | "held" | "upstreamed";
export type Patch = {
  id: string;
  title: string;
  owner: string;
  status: PatchStatus;
  /** The contribution's own commits are `base..head`; absent while a held patch has no published range. */
  base?: string;
  head?: string;
  /** An explicit ordered replay list that replaces `base..head`, for the commits that remain after a partial adoption. */
  commits?: string[];
  /**
   * A fork-only repair of a contribution that conflicts with upstream: `base..head` is then the repaired range,
   * valid only on `upstreamSha`, and `from` names the contribution head it repairs. The contribution itself is untouched.
   */
  repair?: { upstreamSha: string; from: string; branch: string };
  /**
   * The fork's own change, which has no contribution upstream: `base..head` lives on this branch of the fork, and
   * the patch then has no `upstreamLink`. Unlike a repair it is valid on any base it replays onto without a conflict.
   */
  fork?: { branch: string };
  /** The contribution's pull request upstream; absent only on the fork's own change (`fork`). */
  upstreamLink?: string;
  dependencies: string[];
  behaviourTest: { owns: string; paths: string[] };
  note?: string;
};
export type Register = { version: 1; patches: Patch[] };

export type AppliedPatch = { id: string; base: string; head: string; commits: number };
export type CandidateRecord = {
  schema: 1;
  name: string;
  upstreamSha: string;
  /** The upstream main tip read when the record was made. The gate requires it to equal `upstreamSha` and be reachable from today's tip; the temporary historical rebuild records today's tip even when it replays an older base. */
  upstreamMainSha: string;
  sourceSha: string;
  tree: string;
  registerDigest: string;
  patches: AppliedPatch[];
  /** Patches the register marks upstreamed and the removal proof cleared on this base; a handoff needs a bound behaviour run for each. */
  omitted: string[];
};

export type Blocked = {
  patch: string;
  owner: string;
  reason: "conflict" | "failed" | "blocked-in-register" | "repair-stale" | "upstreamed-unproven" | "residual-incomplete" | "dependency-missing";
  files: string[];
  detail: string;
};
/** `steps` is the tree after each replayed commit, in order: what the candidate's own history must match. */
export type BuildResult = { ok: true; record: CandidateRecord; steps: string[] } | { ok: false; blocked: Blocked };

export const UPSTREAM_URL = "https://github.com/infinitary-labs/infinitary-apps.git";
export const UPSTREAM_MAIN_REF = "refs/fork/upstream-main";

const SHA = /^[0-9a-f]{40}$/;
/** A fork branch and the local ref named after its patch both reach git's fetch refspec, so neither may hold a path step, a glob or a refspec character. */
const FORK_BRANCH = /^fleet-fix\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PATCH_ID = /^[a-z0-9][a-z0-9-]*$/;
const ZERO = "0000000000000000000000000000000000000000";

export function git(repo: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function gitOk(repo: string, args: string[]): boolean {
  try {
    git(repo, args);
    return true;
  } catch {
    return false;
  }
}

export function parseRegister(text: string): Register {
  const raw = JSON.parse(text) as Register;
  if (raw.version !== 1 || !Array.isArray(raw.patches)) throw new Error("register: version 1 with a patches list is required");
  const seen = new Set<string>();
  for (const p of raw.patches) {
    if (!p.id || seen.has(p.id)) throw new Error(`register: patch id missing or repeated: ${p.id}`);
    if (!["candidate", "blocked", "held", "upstreamed"].includes(p.status)) throw new Error(`register: ${p.id} has an unknown status`);
    for (const k of ["owner", "title"] as const) {
      if (!p[k]) throw new Error(`register: ${p.id} needs ${k}`);
    }
    if (p.fork) {
      if (!FORK_BRANCH.test(p.fork.branch ?? "") || /\.\.|\.lock$|\.$/.test(p.fork.branch)) {
        throw new Error(`register: ${p.id} needs a fork branch named fleet-fix/<name>, with letters, digits, dots, dashes and underscores`);
      }
      if (!PATCH_ID.test(p.id)) throw new Error(`register: ${p.id} names a local ref, so its id holds only lowercase letters, digits and dashes`);
      if (p.upstreamLink || p.repair) throw new Error(`register: ${p.id} is the fork's own change, so it has no upstream link or repair`);
    } else if (!p.upstreamLink) {
      throw new Error(`register: ${p.id} needs upstreamLink`);
    }
    if (!p.behaviourTest?.owns || !Array.isArray(p.behaviourTest.paths)) throw new Error(`register: ${p.id} needs a behaviour test`);
    if (p.status !== "held" && p.status !== "blocked" && !(p.base && SHA.test(p.base) && p.head && SHA.test(p.head))) {
      throw new Error(`register: ${p.id} needs a full base and head commit`);
    }
    if (p.commits && !p.commits.every((c) => SHA.test(c))) throw new Error(`register: ${p.id} lists a commit that is not a full SHA`);
    if (p.repair && !(SHA.test(p.repair.upstreamSha) && SHA.test(p.repair.from) && p.repair.branch)) {
      throw new Error(`register: ${p.id} needs a full upstream SHA, source head and branch for its repair`);
    }
    for (const d of p.dependencies) {
      if (!seen.has(d)) throw new Error(`register: ${p.id} depends on ${d}, which must be listed before it`);
    }
    seen.add(p.id);
  }
  return raw;
}

export function loadRegister(path: string): Register {
  return parseRegister(readFileSync(path, "utf8"));
}

export function registerDigest(register: Register): string {
  return createHash("sha256").update(JSON.stringify(register)).digest("hex");
}

/** Only a candidate with a published range is built; held and upstreamed patches never enter a build. */
export function buildable(register: Register): Patch[] {
  return register.patches.filter((p) => p.status === "candidate");
}

export function resolveCommit(repo: string, ref: string): string {
  return git(repo, ["rev-parse", "--verify", `${ref}^{commit}`]);
}

/**
 * Reads upstream main from the maintainers' repository into a ref of its own and returns the tip's SHA. The caller
 * passes that one SHA through the whole operation, so the pin cannot move between the steps that use it.
 */
export function fetchUpstreamMain(repo: string, url = UPSTREAM_URL): string {
  // A ref of this invocation's own: another worktree's fetch cannot move it between the fetch and the read.
  const mine = `${UPSTREAM_MAIN_REF}-${process.pid}-${randomBytes(4).toString("hex")}`;
  git(repo, ["fetch", "--quiet", "--no-tags", url, `+refs/heads/main:${mine}`]);
  try {
    return resolveCommit(repo, mine);
  } finally {
    gitOk(repo, ["update-ref", "-d", mine]);
  }
}

/** A base, a baseline or a removal claim counts only if it is upstream main's own history. */
export function assertOnUpstreamMain(repo: string, sha: string, upstreamMain: string): string {
  const full = resolveCommit(repo, sha);
  if (!gitOk(repo, ["merge-base", "--is-ancestor", full, resolveCommit(repo, upstreamMain)])) {
    throw new Error(`${full} is not on upstream main (${upstreamMain}); a candidate starts only on the maintainers' own history`);
  }
  return full;
}

export function replaySeries(dir: string, commits: string[], env?: NodeJS.ProcessEnv, applied?: () => void): { ok: true } | { ok: false; reason: "conflict" | "failed"; files: string[]; detail: string } {
  for (const commit of commits) {
    try {
      git(dir, ["cherry-pick", commit], env);
    } catch (error) {
      const files = gitOk(dir, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"])
        ? git(dir, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean) : [];
      gitOk(dir, ["cherry-pick", "--abort"]);
      return { ok: false, reason: files.length ? "conflict" : "failed", files, detail: String((error as { stderr?: string }).stderr ?? error).slice(0, 400) };
    }
    applied?.();
  }
  return { ok: true };
}

/**
 * The commits a patch replays, oldest first: its explicit list when it has one, otherwise `base..head`.
 * An explicit list may only be an ordered subset of the original series, so a residual never smuggles in other commits.
 */
export function replayCommits(repo: string, patch: Patch): string[] {
  const series = patch.base && patch.head ? seriesOf(repo, patch) : null;
  if (!patch.commits) return series as string[];
  const listed = patch.commits.map((c) => resolveCommit(repo, c));
  if (series) {
    let at = 0;
    for (const c of listed) {
      at = series.indexOf(c, at);
      if (at < 0) throw new Error(`register: ${patch.id} lists ${c}, which is not in its series in order`);
      at += 1;
    }
  }
  return listed;
}

function seriesOf(repo: string, patch: Patch): string[] {
  const base = resolveCommit(repo, patch.base as string);
  const head = resolveCommit(repo, patch.head as string);
  // `base..head` also lists a head's whole side of two diverged lines, which would read as an approved patch.
  if (!gitOk(repo, ["merge-base", "--is-ancestor", base, head]))
    throw new Error(`register: ${patch.id}'s base is not an ancestor of its head, so its range is no patch`);
  const series = git(repo, ["rev-list", "--reverse", `${base}..${head}`]).split("\n").filter(Boolean);
  // An empty range replays nothing and would read as carried; a patch upstream holds is labelled upstreamed instead.
  if (!series.length) throw new Error(`register: ${patch.id}'s range holds no commits; label it upstreamed only when upstream holds it`);
  return series;
}

export function withWorktree<T>(repo: string, at: string, use: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "fork-candidate-"));
  git(repo, ["worktree", "add", "--detach", "--quiet", dir, at]);
  try {
    return use(dir);
  } finally {
    try {
      git(repo, ["worktree", "remove", "--force", dir]);
    } catch {
      rmSync(dir, { recursive: true, force: true });
      gitOk(repo, ["worktree", "prune"]);
    }
  }
}

/**
 * Starts at `upstream` exactly and replays each candidate's commits one at a time, in register order, keeping the
 * tree after each. A new candidate starts on the fetched upstream main tip itself (`historical` false); verifying an
 * earlier candidate rebuilds on its own recorded base (`historical` true), which must still be upstream main's history.
 * A blocked patch, a repair meant for another base, a patch labelled upstreamed that upstream does not hold and a
 * conflict each stop the build, name the patch and its owner, and write no branch: nothing is skipped. With `publish`
 * true the result is stored as the new local branch `name`; it is never pushed.
 */
export function buildCandidate(opts: {
  repo: string;
  register: Register;
  upstream: string;
  upstreamMain: string;
  name: string;
  historical?: boolean;
  publish?: boolean;
  env?: NodeJS.ProcessEnv;
}): BuildResult {
  const { repo, register, name } = opts;
  const upstreamSha = assertOnUpstreamMain(repo, opts.upstream, opts.upstreamMain);
  if (!opts.historical && upstreamSha !== resolveCommit(repo, opts.upstreamMain)) {
    throw new Error(`a new candidate starts on the fetched upstream main tip, not on ${upstreamSha}`);
  }
  const stop = (patch: Patch, reason: Blocked["reason"], files: string[], detail: string): BuildResult => ({
    ok: false,
    blocked: { patch: patch.id, owner: patch.owner, reason, files, detail },
  });
  const waiting = register.patches.find((p) => p.status === "blocked");
  if (waiting) return stop(waiting, "blocked-in-register", [], "its owner has not repaired it against the pinned upstream");
  for (const patch of buildable(register)) {
    if (patch.repair && patch.repair.upstreamSha !== upstreamSha) {
      return stop(patch, "repair-stale", [], `the repair applies on ${patch.repair.upstreamSha}, not ${upstreamSha}`);
    }
  }
  const omitted: string[] = [];
  for (const patch of register.patches.filter((p) => p.status === "upstreamed" && p.base && p.head)) {
    // The range is checked here too, so an upstreamed patch whose range is no patch is named with its owner like a carried one.
    try {
      seriesOf(repo, patch);
    } catch (error) {
      return stop(patch, "residual-incomplete", [], (error as Error).message);
    }
    const proof = removalProof({ repo, patch, upstream: upstreamSha, upstreamMain: opts.upstreamMain });
    if (!proof.omit) return stop(patch, "upstreamed-unproven", [], `upstream does not hold ${patch.id} (${proof.state})`);
    omitted.push(patch.id);
  }
  const carried = new Set(buildable(register).map((p) => p.id));
  for (const patch of buildable(register)) {
    if (patch.base && patch.head) {
      try {
        seriesOf(repo, patch);
      } catch (error) {
        return stop(patch, "residual-incomplete", [], (error as Error).message);
      }
    }
    const missing = patch.dependencies.filter((d) => !carried.has(d) && !omitted.includes(d));
    if (missing.length) return stop(patch, "dependency-missing", [], `${missing.join(", ")} is neither replayed nor proved upstream`);
    if (patch.commits && patch.base && patch.head) {
      const residual = removalProof({ repo, patch, upstream: upstreamSha, upstreamMain: opts.upstreamMain }).residual;
      const listed = replayCommits(repo, patch);
      if (!listed.length) return stop(patch, "residual-incomplete", [], "an empty list means upstream holds all of it; label the patch upstreamed so its proof runs");
      if (JSON.stringify(residual) !== JSON.stringify(listed)) {
        return stop(patch, "residual-incomplete", [], `its commits list is not the whole residual upstream lacks (${residual.length} missing, ${listed.length} listed)`);
      }
    }
  }
  if (opts.publish && gitOk(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) {
    throw new Error(`branch ${name} already exists; a candidate gets a new unique name and is never rewritten`);
  }
  return withWorktree(repo, upstreamSha, (dir): BuildResult => {
    const applied: AppliedPatch[] = [];
    const steps: string[] = [];
    for (const patch of buildable(register)) {
      const commits = replayCommits(repo, patch);
      const replay = replaySeries(dir, commits, opts.env, () => steps.push(git(dir, ["rev-parse", "HEAD^{tree}"])));
      if (!replay.ok) return stop(patch, replay.reason, replay.files, replay.detail);
      applied.push({ id: patch.id, base: patch.base ?? "", head: patch.head ?? "", commits: commits.length });
    }
    const sourceSha = git(dir, ["rev-parse", "HEAD"]);
    const record: CandidateRecord = {
      schema: 1,
      name,
      upstreamSha,
      upstreamMainSha: resolveCommit(repo, opts.upstreamMain),
      sourceSha,
      tree: git(dir, ["rev-parse", "HEAD^{tree}"]),
      registerDigest: registerDigest(register),
      patches: applied,
      omitted,
    };
    if (opts.publish) git(repo, ["update-ref", `refs/heads/${name}`, sourceSha, ZERO]);
    return { ok: true, record, steps };
  });
}

export type Verdict = { ok: boolean; failures: string[] };

/**
 * The gate. `approvedSource` is the source SHA the approval named; `forkDefault` is the fork's default-branch
 * tip. What a candidate must hold is derived from the register's own ranges, never from the record being judged:
 * the approved commits are replayed one at a time on the base and the candidate's own history must match, parent by
 * parent and tree by tree. Every failure is reported, not just the first.
 */
export function verifyCandidate(opts: {
  repo: string;
  record: CandidateRecord;
  register: Register;
  approvedSource: string;
  forkDefault: string;
  upstreamMain: string;
  env?: NodeJS.ProcessEnv;
}): Verdict {
  const { repo, record, register } = opts;
  const failures: string[] = [];
  const forkDefault = resolveCommit(repo, opts.forkDefault);

  if (record.sourceSha !== opts.approvedSource) {
    failures.push(`unapproved source SHA: the record names ${record.sourceSha}, the approval names ${opts.approvedSource}`);
  }
  if (record.registerDigest !== registerDigest(register)) failures.push("the register changed after the candidate was built");
  if (!gitOk(repo, ["cat-file", "-e", `${record.sourceSha}^{commit}`]) || !gitOk(repo, ["cat-file", "-e", `${record.upstreamSha}^{commit}`])) {
    failures.push(`source ${record.sourceSha} or base ${record.upstreamSha} is not in this repository`);
    return { ok: false, failures };
  }
  try {
    assertOnUpstreamMain(repo, record.upstreamSha, opts.upstreamMain);
  } catch (error) {
    failures.push(String((error as Error).message));
  }
  // The fork default is an ancestor of upstream main, so a base reachable from it is not newer than it.
  if (record.upstreamSha === forkDefault || gitOk(repo, ["merge-base", "--is-ancestor", record.upstreamSha, forkDefault])) {
    failures.push(`stale fork default: base ${record.upstreamSha} is the fork default branch or older`);
  }
  const expectedIds = buildable(register).map((p) => p.id);
  if (JSON.stringify(record.patches.map((p) => p.id)) !== JSON.stringify(expectedIds)) {
    failures.push(`patches ${record.patches.map((p) => p.id).join(",")} differ from the approved list ${expectedIds.join(",")}`);
  }
  if (!gitOk(repo, ["merge-base", "--is-ancestor", record.upstreamSha, record.sourceSha])) {
    failures.push(`the source does not descend from the pinned upstream commit ${record.upstreamSha}`);
  }

  if (!failures.length) {
    const rebuilt = buildCandidate({
      repo,
      register,
      upstream: record.upstreamSha,
      upstreamMain: opts.upstreamMain,
      historical: true,
      name: record.name,
      env: opts.env,
    });
    if (!rebuilt.ok) return { ok: false, failures: [`rebuilding the approved list is blocked by ${rebuilt.blocked.patch} (${rebuilt.blocked.reason})`] };
    const own = git(repo, ["rev-list", "--reverse", `${record.upstreamSha}..${record.sourceSha}`]).split("\n").filter(Boolean);
    if (own.length !== rebuilt.steps.length) {
      failures.push(`${own.length} commits sit above upstream, the register's ranges hold ${rebuilt.steps.length}`);
    } else {
      let before = record.upstreamSha;
      own.forEach((commit, i) => {
        const parents = git(repo, ["rev-list", "--parents", "-n", "1", commit]).split(" ").slice(1);
        if (parents.length !== 1 || parents[0] !== before) failures.push(`commit ${i + 1} does not sit directly on the one before it, alone`);
        else if (git(repo, ["rev-parse", `${commit}^{tree}`]) !== rebuilt.steps[i]) {
          failures.push(`commit ${i + 1} of ${own.length} carries a tree the approved replay does not produce`);
        }
        before = commit;
      });
    }
    if (record.tree !== rebuilt.record.tree) {
      failures.push("the record's tree is not the tree the approved patch list produces on that base");
    }
    if (JSON.stringify(record.patches) !== JSON.stringify(rebuilt.record.patches)) {
      failures.push("the record's patch ranges and commit counts differ from the register's");
    }
    if (record.upstreamMainSha !== record.upstreamSha) failures.push("the record's upstream tip is not the base the candidate was built on");
    if (!gitOk(repo, ["merge-base", "--is-ancestor", record.upstreamMainSha, resolveCommit(repo, opts.upstreamMain)])) {
      failures.push("the record's upstream main tip is not on the fetched upstream main's history");
    }
    if (JSON.stringify(rebuilt.record.omitted) !== JSON.stringify(record.omitted)) failures.push("the omitted patches differ from what the register and upstream hold");
  }
  return { ok: failures.length === 0, failures };
}

export type Recheck = { lag: number; overlap: string[]; staleRepairs: string[]; verdict: "fresh" | "lagging" | "hold" };

/**
 * Promotion recheck against the fetched upstream main tip. The pinned base must be that history, so a non-forward
 * tip throws. It holds when a fork-only repair is for a base that is no longer the tip, or when newer commits touch
 * a file a patch changes or one its behaviour tests name; other movement is reported as lag for proof applicability.
 */
export function recheckUpstream(opts: { repo: string; upstreamSha: string; upstreamMain: string; register: Register }): Recheck {
  const { repo } = opts;
  const base = assertOnUpstreamMain(repo, opts.upstreamSha, opts.upstreamMain);
  const live = resolveCommit(repo, opts.upstreamMain);
  const lag = Number(git(repo, ["rev-list", "--count", `${base}..${live}`]));
  if (lag === 0) return { lag, overlap: [], staleRepairs: [], verdict: "fresh" };
  const staleRepairs = buildable(opts.register)
    .filter((p) => p.repair && p.repair.upstreamSha !== live)
    .map((p) => p.id);
  const moved = new Set(git(repo, ["diff", "--name-only", base, live]).split("\n").filter(Boolean));
  const touched = new Set<string>();
  for (const p of buildable(opts.register)) {
    for (const c of replayCommits(repo, p)) {
      for (const f of git(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", c]).split("\n").filter(Boolean)) touched.add(f);
    }
    for (const f of p.behaviourTest.paths) touched.add(f);
  }
  const overlap = [...touched].filter((f) => moved.has(f)).sort();
  return { lag, overlap, staleRepairs, verdict: overlap.length || staleRepairs.length ? "hold" : "lagging" };
}

export type Removal = {
  id: string;
  state: "merged" | "equivalent" | "partial" | "retain";
  /** Our commits the pinned upstream lacks, in series order; empty when the patch is redundant. A partial patch replays these as its `commits`. */
  residual: string[];
  /** Eligible to omit: only a candidate built without the patch whose behaviour test passes (`runBehaviour`) completes the proof. */
  omit: boolean;
  behaviourPaths: string[];
};

/**
 * Classifies the patch's original series commit by commit: a commit is adopted when it is in upstream's history
 * (merged as it was, shared prefixes included) or upstream holds a commit with the same patch (`git cherry`). A squashed
 * or heavily rewritten adoption has no such match and reads as retained, for its owner to settle by hand; this never
 * claims it.
 */
export function removalProof(opts: { repo: string; patch: Patch; upstream: string; upstreamMain: string }): Removal {
  const { repo, patch } = opts;
  const upstream = assertOnUpstreamMain(repo, opts.upstream, opts.upstreamMain);
  const paths = patch.behaviourTest.paths;
  if (!patch.base || !patch.head) return { id: patch.id, state: "retain", residual: [], omit: false, behaviourPaths: paths };
  const series = seriesOf(repo, patch);
  const same = new Set(
    git(repo, ["cherry", upstream, resolveCommit(repo, patch.head), patch.base])
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2)),
  );
  const residual = series.filter((c) => !gitOk(repo, ["merge-base", "--is-ancestor", c, upstream]) && !same.has(c));
  const merged = gitOk(repo, ["merge-base", "--is-ancestor", resolveCommit(repo, patch.head), upstream]);
  const state: Removal["state"] = merged ? "merged" : residual.length === 0 && series.length ? "equivalent" : residual.length < series.length ? "partial" : "retain";
  return { id: patch.id, state, residual, omit: state === "merged" || state === "equivalent", behaviourPaths: paths };
}

export type BehaviourResult = {
  ok: boolean;
  /** What the run is bound to: the exact candidate, its base, the omitted patch and the command's paths. */
  bound: { sourceSha: string; upstreamSha: string; patch: string; paths: string[]; passedFiles: string[] } | null;
  output: string;
  setupFailed?: boolean;
};

/** The file vitest writes its JSON report to, in the checkout it ran in. */
export const REPORT = ".behaviour-report.json";

/** The test files vitest's own report lists as passed, relative to the checkout; real paths, as a temporary folder may sit behind a symbolic link (macOS /var). */
export function passedFiles(dir: string): string[] {
  type Report = { testResults: { name: string; status: string; assertionResults?: { status: string }[] }[] };
  const report = JSON.parse(readFileSync(join(dir, REPORT), "utf8")) as Report;
  // vitest labels a file passed when no case failed, even if every case was skipped; a pass needs a case that ran and passed.
  const ran = (r: Report["testResults"][number]) => {
    const states = (r.assertionResults ?? []).map((a) => a.status);
    return r.status === "passed" && states.includes("passed") && !states.includes("failed");
  };
  return report.testResults.filter(ran).map((r) => relative(realpathSync(dir), realpathSync(r.name)));
}

export const DEFAULT_COMMAND = {
  install: ["pnpm", "install", "--frozen-lockfile"],
  run: (files: string[]) => ["pnpm", "exec", "vitest", "run", "--reporter=json", `--outputFile=${REPORT}`, ...files],
  passed: (dir: string) => passedFiles(dir),
};

/**
 * Runs an omitted patch's behaviour test in a clean checkout of a verified candidate that does not carry it, so a
 * pass shows upstream's own code does the job. It refuses a candidate that fails the gate, one that still carries
 * the patch, and a patch the removal proof does not clear. `command` defaults to the frozen install and vitest.
 */
export function runBehaviour(opts: {
  repo: string;
  record: CandidateRecord;
  register: Register;
  patchId: string;
  approvedSource: string;
  forkDefault: string;
  upstreamMain: string;
  command?: { install?: string[]; run: (paths: string[]) => string[]; passed?: (dir: string) => string[] };
  env?: NodeJS.ProcessEnv;
}): BehaviourResult {
  const refuse = (output: string): BehaviourResult => ({ ok: false, bound: null, output });
  const patch = opts.register.patches.find((p) => p.id === opts.patchId);
  if (!patch) return refuse(`${opts.patchId} is not in the register`);
  if (!patch.behaviourTest.paths.length) return refuse("no behaviour test is registered for this patch");
  const gate = verifyCandidate(opts);
  if (!gate.ok) return refuse(`the candidate fails the gate: ${gate.failures.join("; ")}`);
  if (opts.record.patches.some((p) => p.id === patch.id)) return refuse(`the candidate still carries ${patch.id}`);
  const removal = removalProof({ repo: opts.repo, patch, upstream: opts.record.upstreamSha, upstreamMain: opts.upstreamMain });
  if (!removal.omit) return refuse(`upstream does not hold ${patch.id} (${removal.state}); it stays in the build`);
  const paths = patch.behaviourTest.paths;
  const command = opts.command ?? DEFAULT_COMMAND;
  return withWorktree(opts.repo, opts.record.sourceSha, (dir) => {
    const exec = (argv: string[]) =>
      execFileSync(argv[0] as string, argv.slice(1), { cwd: dir, encoding: "utf8", env: { ...process.env, ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
    let installing = Boolean(command.install);
    try {
      let output = "";
      if (command.install) output += exec(command.install);
      installing = false;
      output += exec(command.run(paths));
      const passed = command.passed?.(dir) ?? [];
      const bound = { sourceSha: opts.record.sourceSha, upstreamSha: opts.record.upstreamSha, patch: patch.id, paths, passedFiles: passed };
      return { ok: paths.every((f) => passed.includes(f)), bound, output };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string };
      const bound = { sourceSha: opts.record.sourceSha, upstreamSha: opts.record.upstreamSha, patch: patch.id, paths, passedFiles: [] };
      return { ok: false, bound, output: `${e.stdout ?? ""}${e.stderr ?? ""}`, ...(installing ? { setupFailed: true } : {}) };
    }
  });
}

/**
 * A candidate may leave for rehearsal only when it passes the gate and every patch it omits has a passing behaviour
 * run bound to this candidate, its base and that patch. A candidate without omissions needs none.
 */
export function handoffReady(opts: {
  repo: string;
  record: CandidateRecord;
  register: Register;
  approvedSource: string;
  forkDefault: string;
  upstreamMain: string;
  runs: BehaviourResult[];
  env?: NodeJS.ProcessEnv;
}): Verdict {
  const gate = verifyCandidate(opts);
  const failures = [...gate.failures];
  if (!failures.length) {
    // Only a candidate on the tip is current: newer commits may change a proof input no overlap check names.
    const fresh = recheckUpstream({ repo: opts.repo, upstreamSha: opts.record.upstreamSha, upstreamMain: opts.upstreamMain, register: opts.register });
    if (fresh.verdict !== "fresh") failures.push(`upstream main moved ${fresh.lag} commit(s) past the candidate's base (${fresh.verdict}); rebuild on the tip`);
  }
  for (const id of opts.record.omitted) {
    const run = opts.runs.find((r) => r.bound?.patch === id);
    const b = run?.bound;
    const registered = opts.register.patches.find((p) => p.id === id)?.behaviourTest.paths ?? [];
    const exact = !!b && JSON.stringify([...b.paths].sort()) === JSON.stringify([...registered].sort()) && registered.every((f) => b.passedFiles.includes(f));
    if (!run?.ok || !b || b.sourceSha !== opts.record.sourceSha || b.upstreamSha !== opts.record.upstreamSha || !exact) {
      failures.push(`omitted patch ${id} has no passing behaviour run of every registered test file bound to this candidate`);
    }
  }
  return { ok: failures.length === 0, failures };
}

export const PULL = /\/pull\/(\d+)$/;

/**
 * What a clean checkout needs before it can build: each contribution's pull request head from the maintainers'
 * repository, and each fork-only repair's branch and the branch of each change of the fork's own from the fork,
 * then proof that every registered range resolves.
 * Returns the refs it wrote.
 */
export function retrievePatchRefs(opts: { repo: string; register: Register; forkUrl: string; upstreamUrl?: string }): string[] {
  const { repo } = opts;
  const written: string[] = [];
  for (const patch of opts.register.patches) {
    if (!patch.base || !patch.head) continue;
    const pull = patch.upstreamLink ? PULL.exec(patch.upstreamLink)?.[1] : undefined;
    if (pull) {
      git(repo, ["fetch", "--quiet", "--no-tags", opts.upstreamUrl ?? UPSTREAM_URL, `+refs/pull/${pull}/head:refs/fork/contributions/${pull}`]);
      written.push(`refs/fork/contributions/${pull}`);
    }
    if (patch.repair) {
      git(repo, ["fetch", "--quiet", "--no-tags", opts.forkUrl, `+refs/heads/${patch.repair.branch}:refs/fork/repairs/${patch.id}`]);
      written.push(`refs/fork/repairs/${patch.id}`);
    }
    if (patch.fork) {
      const local = `refs/fork/own/${patch.id}`;
      git(repo, ["check-ref-format", `refs/heads/${patch.fork.branch}`]);
      git(repo, ["check-ref-format", local]);
      git(repo, ["fetch", "--quiet", "--no-tags", opts.forkUrl, `+refs/heads/${patch.fork.branch}:${local}`]);
      written.push(local);
      // The branch may move on after the register pins it; the pinned range must still be its own history.
      if (!gitOk(repo, ["merge-base", "--is-ancestor", patch.head, local])) {
        throw new Error(`register: ${patch.id}'s fork branch ${patch.fork.branch} does not hold its pinned head ${patch.head}`);
      }
      if (!gitOk(repo, ["merge-base", "--is-ancestor", patch.base, patch.head])) {
        throw new Error(`register: ${patch.id}'s base ${patch.base} is not an ancestor of its head ${patch.head}`);
      }
    }
    replayCommits(repo, patch);
    resolveCommit(repo, patch.head);
  }
  return written;
}

/**
 * Fetches the exact source a candidate was approved as from a durable non-default ref of the fork, and refuses a ref
 * that does not name that SHA. Rehearsal tests this source itself; a fresh replay need not reproduce its SHA.
 */
export function retrieveSource(opts: { repo: string; forkUrl: string; ref: string; approvedSource: string }): string {
  if (!/^refs\/heads\/.+/.test(opts.ref)) throw new Error(`${opts.ref} is not a full branch ref (refs/heads/<branch>)`);
  if (/^refs\/heads\/(main|master)$/.test(opts.ref)) throw new Error(`${opts.ref} is a default branch; a candidate lives on a branch of its own`);
  const scratch = `refs/fork/fetching-${process.pid}-${randomBytes(4).toString("hex")}`;
  git(opts.repo, ["fetch", "--quiet", "--no-tags", opts.forkUrl, `+${opts.ref}:${scratch}`]);
  try {
    const got = resolveCommit(opts.repo, scratch);
    if (got !== opts.approvedSource) throw new Error(`${opts.ref} names ${got}, not the approved source ${opts.approvedSource}`);
    git(opts.repo, ["update-ref", `refs/fork/sources/${got}`, got]);
    return got;
  } finally {
    gitOk(opts.repo, ["update-ref", "-d", scratch]);
  }
}

export function flags(argv: string[]): { get(name: string): string | undefined; need(name: string): string } {
  const out = new Map<string, string>();
  for (let i = 0; i + 1 < argv.length; i += 2) out.set((argv[i] as string).replace(/^--/, ""), argv[i + 1] as string);
  return {
    get: (name) => out.get(name),
    need: (name) => {
      const v = out.get(name);
      if (v === undefined) throw new Error(`missing --${name}`);
      return v;
    },
  };
}

export const FORK_URL = "https://github.com/AgardnerAU-infinitary/infinitary-apps.git";

/** Every command first reads upstream main from the maintainers' repository; a new build starts on that tip alone. */
function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const f = flags(rest);
  const repo = f.get("repo") ?? process.cwd();
  if (cmd === "retrieve-source") {
    console.log(retrieveSource({ repo, forkUrl: f.get("fork-url") ?? FORK_URL, ref: f.need("ref"), approvedSource: f.need("approved") }));
    return 0;
  }
  const register = loadRegister(f.get("register") ?? "fork/patch-register.json");
  if (cmd === "retrieve") {
    console.log(JSON.stringify(retrievePatchRefs({ repo, register, forkUrl: f.get("fork-url") ?? FORK_URL }), null, 2));
    return 0;
  }
  const upstreamMain = fetchUpstreamMain(repo);
  const readRecord = () => JSON.parse(readFileSync(f.need("record"), "utf8")) as CandidateRecord;
  const gateArgs = () => ({ repo, record: readRecord(), register, approvedSource: f.need("approved"), forkDefault: f.need("fork-default"), upstreamMain });
  if (cmd === "build") {
    const r = buildCandidate({ repo, register, upstream: upstreamMain, upstreamMain, name: f.need("name"), publish: f.get("publish") === "true" });
    console.log(JSON.stringify(r.ok ? { ok: true, record: r.record } : r, null, 2));
    const out = f.get("record");
    if (r.ok && out) writeFileSync(out, `${JSON.stringify(r.record, null, 2)}\n`);
    return r.ok ? 0 : 2;
  }
  if (cmd === "verify") {
    const v = verifyCandidate(gateArgs());
    console.log(JSON.stringify(v, null, 2));
    return v.ok ? 0 : 1;
  }
  if (cmd === "recheck") {
    const r = recheckUpstream({ repo, upstreamSha: f.need("upstream"), upstreamMain, register });
    console.log(JSON.stringify(r, null, 2));
    return r.verdict === "hold" ? 3 : 0;
  }
  if (cmd === "removal") {
    const upstream = f.get("upstream") ?? upstreamMain;
    console.log(JSON.stringify(register.patches.map((patch) => removalProof({ repo, patch, upstream, upstreamMain })), null, 2));
    return 0;
  }
  if (cmd === "behaviour") {
    const r = runBehaviour({ ...gateArgs(), patchId: f.need("patch") });
    const out = f.get("out");
    if (out) writeFileSync(out, `${JSON.stringify({ ok: r.ok, bound: r.bound, output: r.output.slice(-4000) }, null, 2)}\n`);
    console.log(JSON.stringify({ ok: r.ok, bound: r.bound }, null, 2));
    console.log(r.output);
    return r.ok ? 0 : 1;
  }
  if (cmd === "handoff") {
    const runs = (f.get("runs") ?? "").split(",").filter(Boolean).map((p) => JSON.parse(readFileSync(p, "utf8")) as BehaviourResult);
    const v = handoffReady({ ...gateArgs(), runs });
    console.log(JSON.stringify(v, null, 2));
    return v.ok ? 0 : 1;
  }
  console.error("usage: candidate.ts retrieve|retrieve-source|build|verify|recheck|removal|behaviour|handoff --repo . --register fork/patch-register.json ...");
  return 64;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
