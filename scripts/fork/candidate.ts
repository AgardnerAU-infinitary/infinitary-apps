/**
 * Fork-only build wiring: builds a fleet candidate from an exact upstream commit, replays an approved
 * patch register onto it and proves the result. It touches no default branch, pushes nothing and uses
 * only git, so it runs from any checkout, however far that checkout lags upstream.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  upstreamLink: string;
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
  /** The tip of upstream main the base was read from; the base is reachable from it. */
  upstreamMainSha: string;
  sourceSha: string;
  tree: string;
  registerDigest: string;
  patches: AppliedPatch[];
};

export type Blocked = {
  patch: string;
  owner: string;
  reason: "conflict" | "failed" | "blocked-in-register" | "repair-stale";
  files: string[];
  detail: string;
};
export type BuildResult = { ok: true; record: CandidateRecord } | { ok: false; blocked: Blocked };

export const UPSTREAM_URL = "https://github.com/infinitary-labs/infinitary-apps.git";
export const UPSTREAM_MAIN_REF = "refs/fork/upstream-main";

const SHA = /^[0-9a-f]{40}$/;
const ZERO = "0000000000000000000000000000000000000000";

function git(repo: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitOk(repo: string, args: string[]): boolean {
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
    for (const k of ["owner", "upstreamLink", "title"] as const) {
      if (!p[k]) throw new Error(`register: ${p.id} needs ${k}`);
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

/** Reads upstream main from the maintainers' repository into a ref of its own and returns the ref. */
export function fetchUpstreamMain(repo: string, url = UPSTREAM_URL): string {
  git(repo, ["fetch", "--quiet", "--no-tags", url, `+refs/heads/main:${UPSTREAM_MAIN_REF}`]);
  return UPSTREAM_MAIN_REF;
}

/** A base, a baseline or a removal claim counts only if it is upstream main's own history. */
export function assertOnUpstreamMain(repo: string, sha: string, upstreamMain: string): string {
  const full = resolveCommit(repo, sha);
  if (!gitOk(repo, ["merge-base", "--is-ancestor", full, resolveCommit(repo, upstreamMain)])) {
    throw new Error(`${full} is not on upstream main (${upstreamMain}); a candidate starts only on the maintainers' own history`);
  }
  return full;
}

/** The commits a patch replays, oldest first: its explicit list when it has one, otherwise `base..head`. */
export function replayCommits(repo: string, patch: Patch): string[] {
  if (patch.commits) return patch.commits.map((c) => resolveCommit(repo, c));
  const base = resolveCommit(repo, patch.base as string);
  const head = resolveCommit(repo, patch.head as string);
  return git(repo, ["rev-list", "--reverse", `${base}..${head}`]).split("\n").filter(Boolean);
}

function withWorktree<T>(repo: string, at: string, use: (dir: string) => T): T {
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
 * Starts at `upstream` exactly (which must be upstream main's own history), replays each candidate's commits
 * in register order and returns the record. A patch the register marks `blocked`, a repair meant for another
 * base and a conflict each stop the build, name the patch and its owner, and write no branch: a blocked patch
 * is never skipped. With `publish` true the result is stored as the new local branch `name`; it is never pushed.
 */
export function buildCandidate(opts: {
  repo: string;
  register: Register;
  upstream: string;
  upstreamMain: string;
  name: string;
  publish?: boolean;
  env?: NodeJS.ProcessEnv;
}): BuildResult {
  const { repo, register, name } = opts;
  const upstreamSha = assertOnUpstreamMain(repo, opts.upstream, opts.upstreamMain);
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
  if (opts.publish && gitOk(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) {
    throw new Error(`branch ${name} already exists; a candidate gets a new unique name and is never rewritten`);
  }
  return withWorktree(repo, upstreamSha, (dir): BuildResult => {
    const applied: AppliedPatch[] = [];
    for (const patch of buildable(register)) {
      const commits = replayCommits(repo, patch);
      try {
        git(dir, ["cherry-pick", ...commits], opts.env);
      } catch (error) {
        const files = gitOk(dir, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"])
          ? git(dir, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean)
          : [];
        gitOk(dir, ["cherry-pick", "--abort"]);
        return stop(patch, files.length ? "conflict" : "failed", files, String((error as { stderr?: string }).stderr ?? error).slice(0, 400));
      }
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
    };
    if (opts.publish) git(repo, ["update-ref", `refs/heads/${name}`, sourceSha, ZERO]);
    return { ok: true, record };
  });
}

export type Verdict = { ok: boolean; failures: string[] };

const subjects = (repo: string, commits: string[]): string[] =>
  commits.map((c) => git(repo, ["log", "-1", "--format=%s", c]));

/**
 * The gate. `approvedSource` is the source SHA the approval named; `forkDefault` is the fork's default-branch
 * tip. What a candidate must hold is derived from the register's own ranges, never from the record being judged.
 * Every failure is reported, not just the first.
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
  if (!gitOk(repo, ["merge-base", "--is-ancestor", record.upstreamSha, record.sourceSha])) {
    failures.push(`the source does not descend from the pinned upstream commit ${record.upstreamSha}`);
  } else {
    const approved = buildable(register).flatMap((p) => replayCommits(repo, p));
    const own = git(repo, ["rev-list", "--reverse", `${record.upstreamSha}..${record.sourceSha}`]).split("\n").filter(Boolean);
    if (own.length !== approved.length) failures.push(`${own.length} commits sit above upstream, the register's ranges hold ${approved.length}`);
    else if (JSON.stringify(subjects(repo, own)) !== JSON.stringify(subjects(repo, approved))) {
      failures.push("the commits above upstream are not the register's approved commits in order");
    }
    if (own.length && git(repo, ["rev-parse", `${own[0]}^`]) !== record.upstreamSha) {
      failures.push("the first replayed commit does not sit directly on the pinned upstream commit");
    }
  }
  const expectedIds = buildable(register).map((p) => p.id);
  if (JSON.stringify(record.patches.map((p) => p.id)) !== JSON.stringify(expectedIds)) {
    failures.push(`patches ${record.patches.map((p) => p.id).join(",")} differ from the approved list ${expectedIds.join(",")}`);
  }

  if (!failures.length) {
    const rebuilt = buildCandidate({
      repo,
      register,
      upstream: record.upstreamSha,
      upstreamMain: opts.upstreamMain,
      name: record.name,
      env: opts.env,
    });
    if (!rebuilt.ok) failures.push(`rebuilding the approved list is blocked by ${rebuilt.blocked.patch}`);
    else if (rebuilt.record.tree !== record.tree || git(repo, ["rev-parse", `${record.sourceSha}^{tree}`]) !== rebuilt.record.tree) {
      failures.push("the source tree differs from the tree the approved patch list produces on that base");
    }
  }
  return { ok: failures.length === 0, failures };
}

export type Recheck = { lag: number; overlap: string[]; verdict: "fresh" | "lagging" | "hold" };

/** Reports upstream main commits newer than the pinned base; holds when they touch a file a patch changes. */
export function recheckUpstream(opts: { repo: string; upstreamSha: string; upstreamMain: string; register: Register }): Recheck {
  const { repo } = opts;
  const base = assertOnUpstreamMain(repo, opts.upstreamSha, opts.upstreamMain);
  const live = resolveCommit(repo, opts.upstreamMain);
  const lag = Number(git(repo, ["rev-list", "--count", `${base}..${live}`]));
  if (lag === 0) return { lag, overlap: [], verdict: "fresh" };
  const moved = new Set(git(repo, ["diff", "--name-only", base, live]).split("\n").filter(Boolean));
  const touched = new Set<string>();
  for (const p of buildable(opts.register)) {
    for (const c of replayCommits(repo, p)) {
      for (const f of git(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", c]).split("\n").filter(Boolean)) touched.add(f);
    }
  }
  const overlap = [...touched].filter((f) => moved.has(f)).sort();
  return { lag, overlap, verdict: overlap.length ? "hold" : "lagging" };
}

export type Removal = {
  id: string;
  state: "merged" | "equivalent" | "partial" | "retain";
  /** Our commits the pinned upstream lacks; empty when the patch is redundant. A partial patch replays these as its `commits`. */
  residual: string[];
  /** Eligible to omit: only a candidate built without the patch whose behaviour test passes (`runBehaviour`) completes the proof. */
  omit: boolean;
  behaviourPaths: string[];
};

/**
 * Ancestry first, then per-commit patch equivalence (`git cherry`): a commit counts only when upstream holds a
 * commit with the same patch. A squashed or heavily rewritten adoption has no such match and reads as retained,
 * for its owner to settle by hand; this never claims it.
 */
export function removalProof(opts: { repo: string; patch: Patch; upstream: string; upstreamMain: string }): Removal {
  const { repo, patch } = opts;
  const upstream = assertOnUpstreamMain(repo, opts.upstream, opts.upstreamMain);
  const keep = { omit: false, behaviourPaths: patch.behaviourTest.paths };
  if (!patch.base || !patch.head) return { id: patch.id, state: "retain", residual: [], ...keep };
  const head = resolveCommit(repo, patch.head);
  if (gitOk(repo, ["merge-base", "--is-ancestor", head, upstream])) {
    return { id: patch.id, state: "merged", residual: [], omit: true, behaviourPaths: patch.behaviourTest.paths };
  }
  const lines = git(repo, ["cherry", upstream, head, patch.base]).split("\n").filter(Boolean);
  const residual = lines.filter((l) => l.startsWith("+")).map((l) => l.slice(2));
  if (lines.length && !residual.length) {
    return { id: patch.id, state: "equivalent", residual: [], omit: true, behaviourPaths: patch.behaviourTest.paths };
  }
  if (residual.length && residual.length < lines.length) return { id: patch.id, state: "partial", residual, ...keep };
  return { id: patch.id, state: "retain", residual, ...keep };
}

export type BehaviourResult = {
  ok: boolean;
  /** What the run is bound to: the exact candidate, its base, the omitted patch and the command's paths. */
  bound: { sourceSha: string; upstreamSha: string; patch: string; paths: string[] } | null;
  output: string;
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
  command?: { install?: string[]; run: (paths: string[]) => string[] };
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
  const bound = { sourceSha: opts.record.sourceSha, upstreamSha: opts.record.upstreamSha, patch: patch.id, paths: patch.behaviourTest.paths };
  const command = opts.command ?? {
    install: ["pnpm", "install", "--frozen-lockfile"],
    run: (paths: string[]) => ["pnpm", "exec", "vitest", "run", ...paths],
  };
  return withWorktree(opts.repo, opts.record.sourceSha, (dir) => {
    const exec = (argv: string[]) =>
      execFileSync(argv[0] as string, argv.slice(1), { cwd: dir, encoding: "utf8", env: { ...process.env, ...opts.env }, stdio: ["ignore", "pipe", "pipe"] });
    try {
      let output = "";
      if (command.install) output += exec(command.install);
      output += exec(command.run(patch.behaviourTest.paths));
      return { ok: true, bound, output };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string };
      return { ok: false, bound, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
    }
  });
}

function flags(argv: string[]): { get(name: string): string | undefined; need(name: string): string } {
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

/** Every command reads upstream main from the maintainers' repository first; `--upstream-url` points tests elsewhere. */
function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const f = flags(rest);
  const repo = f.get("repo") ?? process.cwd();
  const register = loadRegister(f.get("register") ?? "fork/patch-register.json");
  const upstreamMain = fetchUpstreamMain(repo, f.get("upstream-url") ?? UPSTREAM_URL);
  const readRecord = () => JSON.parse(readFileSync(f.need("record"), "utf8")) as CandidateRecord;
  if (cmd === "build") {
    const r = buildCandidate({
      repo,
      register,
      upstream: f.get("upstream") ?? upstreamMain,
      upstreamMain,
      name: f.need("name"),
      publish: f.get("publish") === "true",
    });
    console.log(JSON.stringify(r, null, 2));
    const out = f.get("record");
    if (r.ok && out) writeFileSync(out, `${JSON.stringify(r.record, null, 2)}\n`);
    return r.ok ? 0 : 2;
  }
  if (cmd === "verify") {
    const v = verifyCandidate({ repo, record: readRecord(), register, approvedSource: f.need("approved"), forkDefault: f.need("fork-default"), upstreamMain });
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
    const r = runBehaviour({
      repo,
      record: readRecord(),
      register,
      patchId: f.need("patch"),
      approvedSource: f.need("approved"),
      forkDefault: f.need("fork-default"),
      upstreamMain,
    });
    console.log(JSON.stringify({ ok: r.ok, bound: r.bound }, null, 2));
    console.log(r.output);
    return r.ok ? 0 : 1;
  }
  console.error("usage: candidate.ts build|verify|recheck|removal|behaviour --repo . --register fork/patch-register.json ...");
  return 64;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
