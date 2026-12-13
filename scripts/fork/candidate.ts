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

/** `blocked` waits on its owner (a conflict against the pinned upstream); `held` has no published range. */
export type PatchStatus = "candidate" | "blocked" | "held" | "upstreamed";
export type Patch = {
  id: string;
  title: string;
  owner: string;
  status: PatchStatus;
  /** The contribution's own commits are `base..head`; absent while a held patch has no published range. */
  base?: string;
  head?: string;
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
  sourceSha: string;
  tree: string;
  registerDigest: string;
  patches: AppliedPatch[];
};

export type BuildResult =
  | { ok: true; record: CandidateRecord }
  | { ok: false; blocked: { patch: string; owner: string; reason: "conflict" | "failed"; files: string[]; detail: string } };

const SHA = /^[0-9a-f]{40}$/;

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
 * Starts at `upstream` exactly, replays each candidate's commits in register order and returns the
 * record. A conflict stops the build and names the patch and its owner; no branch is written then.
 * With `name` set and `publish` true, the result is stored as `refs/heads/<name>`; it is never pushed.
 */
export function buildCandidate(opts: {
  repo: string;
  register: Register;
  upstream: string;
  name: string;
  publish?: boolean;
  env?: NodeJS.ProcessEnv;
}): BuildResult {
  const { repo, register, name } = opts;
  const upstreamSha = resolveCommit(repo, opts.upstream);
  if (opts.publish && gitOk(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`])) {
    throw new Error(`branch ${name} already exists; a candidate gets a new unique name and is never rewritten`);
  }
  return withWorktree(repo, upstreamSha, (dir): BuildResult => {
    const applied: AppliedPatch[] = [];
    for (const patch of buildable(register)) {
      const base = resolveCommit(repo, patch.base as string);
      const head = resolveCommit(repo, patch.head as string);
      const commits = git(repo, ["rev-list", "--reverse", `${base}..${head}`]).split("\n").filter(Boolean);
      try {
        git(dir, ["cherry-pick", ...commits], opts.env);
      } catch (error) {
        const files = gitOk(dir, ["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"])
          ? git(dir, ["diff", "--name-only", "--diff-filter=U"]).split("\n").filter(Boolean)
          : [];
        gitOk(dir, ["cherry-pick", "--abort"]);
        const detail = String((error as { stderr?: string }).stderr ?? error).slice(0, 400);
        return { ok: false, blocked: { patch: patch.id, owner: patch.owner, reason: files.length ? "conflict" : "failed", files, detail } };
      }
      applied.push({ id: patch.id, base, head, commits: commits.length });
    }
    const sourceSha = git(dir, ["rev-parse", "HEAD"]);
    const record: CandidateRecord = {
      schema: 1,
      name,
      upstreamSha,
      sourceSha,
      tree: git(dir, ["rev-parse", "HEAD^{tree}"]),
      registerDigest: registerDigest(register),
      patches: applied,
    };
    if (opts.publish) git(repo, ["update-ref", `refs/heads/${name}`, sourceSha, "0000000000000000000000000000000000000000"]);
    return { ok: true, record };
  });
}

export type Verdict = { ok: boolean; failures: string[] };

/**
 * The gate. `approvedSource` is the source SHA the captain's approval named; `forkDefault` is the fork's
 * default-branch tip. Every failure is reported, not just the first.
 */
export function verifyCandidate(opts: {
  repo: string;
  record: CandidateRecord;
  register: Register;
  approvedSource: string;
  forkDefault: string;
  env?: NodeJS.ProcessEnv;
}): Verdict {
  const { repo, record, register } = opts;
  const failures: string[] = [];
  const forkDefault = resolveCommit(repo, opts.forkDefault);

  if (record.sourceSha !== opts.approvedSource) {
    failures.push(`unapproved source SHA: the record names ${record.sourceSha}, the approval names ${opts.approvedSource}`);
  }
  if (record.registerDigest !== registerDigest(register)) failures.push("the register changed after the candidate was built");

  const exists = gitOk(repo, ["cat-file", "-e", `${record.sourceSha}^{commit}`]);
  if (!exists) {
    failures.push(`source ${record.sourceSha} is not in this repository`);
    return { ok: false, failures };
  }
  // The fork default is an ancestor of upstream main, so a base that is reachable from it is not newer than it.
  if (record.upstreamSha === forkDefault || gitOk(repo, ["merge-base", "--is-ancestor", record.upstreamSha, forkDefault])) {
    failures.push(`stale fork default: base ${record.upstreamSha} is the fork default branch or older`);
  }
  if (!gitOk(repo, ["merge-base", "--is-ancestor", record.upstreamSha, record.sourceSha])) {
    failures.push(`the source does not descend from the pinned upstream commit ${record.upstreamSha}`);
  } else {
    const own = git(repo, ["rev-list", "--reverse", `${record.upstreamSha}..${record.sourceSha}`]).split("\n").filter(Boolean);
    const expected = record.patches.reduce((n, p) => n + p.commits, 0);
    if (own.length !== expected) failures.push(`${own.length} commits sit above upstream, the register accounts for ${expected}`);
    if (own.length && git(repo, ["rev-parse", `${own[0]}^`]) !== record.upstreamSha) {
      failures.push("the first replayed commit does not sit directly on the pinned upstream commit");
    }
  }
  const expectedIds = buildable(register).map((p) => p.id);
  if (JSON.stringify(record.patches.map((p) => p.id)) !== JSON.stringify(expectedIds)) {
    failures.push(`patches ${record.patches.map((p) => p.id).join(",")} differ from the approved list ${expectedIds.join(",")}`);
  }

  if (!failures.length) {
    const rebuilt = buildCandidate({ repo, register, upstream: record.upstreamSha, name: record.name, env: opts.env });
    if (!rebuilt.ok) failures.push(`rebuilding the approved list is blocked by ${rebuilt.blocked.patch}`);
    else if (rebuilt.record.tree !== record.tree || git(repo, ["rev-parse", `${record.sourceSha}^{tree}`]) !== rebuilt.record.tree) {
      failures.push("the source tree differs from the tree the approved patch list produces on that base");
    }
  }
  return { ok: failures.length === 0, failures };
}

export type Recheck = { lag: number; overlap: string[]; verdict: "fresh" | "lagging" | "hold" };

/** Reports upstream commits newer than the pinned base; holds when they touch a file a patch changes. */
export function recheckUpstream(opts: { repo: string; upstreamSha: string; live: string; register: Register }): Recheck {
  const { repo } = opts;
  const live = resolveCommit(repo, opts.live);
  const lag = Number(git(repo, ["rev-list", "--count", `${opts.upstreamSha}..${live}`]));
  if (lag === 0) return { lag, overlap: [], verdict: "fresh" };
  const moved = new Set(git(repo, ["diff", "--name-only", opts.upstreamSha, live]).split("\n").filter(Boolean));
  const touched = new Set<string>();
  for (const p of buildable(opts.register)) {
    for (const f of git(repo, ["diff", "--name-only", p.base as string, p.head as string]).split("\n").filter(Boolean)) touched.add(f);
  }
  const overlap = [...touched].filter((f) => moved.has(f)).sort();
  return { lag, overlap, verdict: overlap.length ? "hold" : "lagging" };
}

export type Removal = {
  id: string;
  state: "merged" | "equivalent" | "partial" | "retain";
  /** Our commits the pinned upstream lacks; empty when the patch is redundant. */
  residual: string[];
  omit: boolean;
  /** What must still pass in a candidate built without this patch before it may be omitted. */
  behaviourPaths: string[];
};

/**
 * Ancestry first, then patch equivalence (`git cherry`), which also covers a rewritten or squashed
 * adoption. Equivalence alone is a hint: a patch is omitted only when the behaviour test then passes
 * without it, so `omit` marks eligibility and the caller runs `behaviourPaths`.
 */
export function removalProof(opts: { repo: string; patch: Patch; upstream: string }): Removal {
  const { repo, patch } = opts;
  const upstream = resolveCommit(repo, opts.upstream);
  const none = { residual: [], behaviourPaths: patch.behaviourTest.paths };
  if (!patch.base || !patch.head) return { id: patch.id, state: "retain", omit: false, ...none, residual: [] };
  const head = resolveCommit(repo, patch.head);
  if (gitOk(repo, ["merge-base", "--is-ancestor", head, upstream])) return { id: patch.id, state: "merged", omit: true, ...none };
  const lines = git(repo, ["cherry", upstream, head, patch.base]).split("\n").filter(Boolean);
  const residual = lines.filter((l) => l.startsWith("+")).map((l) => l.slice(2));
  if (lines.length && !residual.length) return { id: patch.id, state: "equivalent", omit: true, ...none };
  if (residual.length && residual.length < lines.length) {
    return { id: patch.id, state: "partial", omit: false, residual, behaviourPaths: patch.behaviourTest.paths };
  }
  return { id: patch.id, state: "retain", omit: false, residual, behaviourPaths: patch.behaviourTest.paths };
}

/**
 * Runs a patch's behaviour test in a clean checkout of a candidate that does not carry that patch, so a
 * pass shows upstream's own code does the job. Installs from the frozen lockfile, as a build does.
 */
export function runBehaviour(opts: { repo: string; source: string; paths: string[]; install?: boolean }): { ok: boolean; output: string } {
  if (!opts.paths.length) return { ok: false, output: "no behaviour test is registered for this patch" };
  return withWorktree(opts.repo, resolveCommit(opts.repo, opts.source), (dir) => {
    try {
      let output = "";
      if (opts.install !== false) output += execFileSync("pnpm", ["install", "--frozen-lockfile"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      output += execFileSync("pnpm", ["exec", "vitest", "run", ...opts.paths], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      return { ok: true, output };
    } catch (error) {
      const e = error as { stdout?: string; stderr?: string };
      return { ok: false, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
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

function main(argv: string[]): number {
  const [cmd, ...rest] = argv;
  const f = flags(rest);
  const repo = f.get("repo") ?? process.cwd();
  const register = loadRegister(f.get("register") ?? "fork/patch-register.json");
  if (cmd === "build") {
    const r = buildCandidate({ repo, register, upstream: f.need("upstream"), name: f.need("name"), publish: f.get("publish") === "true" });
    console.log(JSON.stringify(r, null, 2));
    const out = f.get("record");
    if (r.ok && out) writeFileSync(out, `${JSON.stringify(r.record, null, 2)}\n`);
    return r.ok ? 0 : 2;
  }
  if (cmd === "verify") {
    const record = JSON.parse(readFileSync(f.need("record"), "utf8")) as CandidateRecord;
    const v = verifyCandidate({ repo, record, register, approvedSource: f.need("approved"), forkDefault: f.need("fork-default") });
    console.log(JSON.stringify(v, null, 2));
    return v.ok ? 0 : 1;
  }
  if (cmd === "recheck") {
    const r = recheckUpstream({ repo, upstreamSha: f.need("upstream"), live: f.need("live"), register });
    console.log(JSON.stringify(r, null, 2));
    return r.verdict === "hold" ? 3 : 0;
  }
  if (cmd === "removal") {
    const all = register.patches.map((patch) => removalProof({ repo, patch, upstream: f.need("upstream") }));
    console.log(JSON.stringify(all, null, 2));
    return 0;
  }
  if (cmd === "behaviour") {
    const r = runBehaviour({ repo, source: f.need("source"), paths: f.need("paths").split(",") });
    console.log(r.output);
    return r.ok ? 0 : 1;
  }
  console.error("usage: candidate.ts build|verify|recheck|removal|behaviour --repo . --register fork/patch-register.json ...");
  return 64;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
