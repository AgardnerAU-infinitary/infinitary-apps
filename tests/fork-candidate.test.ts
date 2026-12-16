import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildCandidate,
  type CandidateRecord,
  fetchUpstreamMain,
  handoffReady,
  loadRegister,
  type Patch,
  parseRegister,
  passedFiles,
  type Register,
  recheckUpstream,
  removalProof,
  replayCommits,
  retrievePatchRefs,
  retrieveSource,
  runBehaviour,
  verifyCandidate,
} from "../scripts/fork/candidate.ts";
import { scratchDir } from "./helpers/scratchDirs";

// INA-124's approved plan, part 1 (the fork candidate): a candidate starts on an exact upstream commit,
// replays an approved register, is rejected when it starts from the fork's stale default branch or names an
// unapproved source, and an upstreamed patch is dropped only on proof (ancestry or equivalence).

// The slowest test here measures under a second (a scratch worktree, a few cherry-picks), so the 5 s default holds: five times the slowest, rounded up to 5 s.

const ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
let repo = "";
const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, ...ENV },
    stdio: "pipe",
  }).trim();
const commit = (file: string, text: string, message: string) => {
  writeFileSync(join(repo, file), text);
  git("add", file);
  git("commit", "-q", "-m", message);
  return git("rev-parse", "HEAD");
};
const patch = (id: string, base: string, head: string, extra: Partial<Patch> = {}): Patch => ({
  id,
  title: id,
  owner: `owner-${id}`,
  status: "candidate",
  base,
  head,
  upstreamLink: `https://example.invalid/pull/${id}`,
  dependencies: [],
  behaviourTest: { owns: `${id} behaviour`, paths: [`tests/${id}.test.ts`] },
  ...extra,
});

type World = { forkDefault: string; upstream: string; register: Register; a: Patch; b: Patch };

/** Fork default one commit in, upstream several commits ahead, two contribution branches off the fork-era base. */
function world(): World {
  git("init", "-q", "-b", "main");
  const base = commit("core.txt", "one\ntwo\nthree\n", "chore: first");
  git("update-ref", "refs/heads/fork-main", base);
  git("checkout", "-q", "-b", "contrib-a", base);
  commit("a.txt", "a1\n", "feat: a part 1");
  const aHead = commit("a.txt", "a1\na2\n", "feat: a part 2");
  git("checkout", "-q", "-b", "contrib-b", base);
  const bHead = commit("b.txt", "b1\n", "feat: b");
  git("checkout", "-q", "main");
  commit("core.txt", "one\ntwo\nthree\nfour\n", "feat: upstream four");
  const upstream = commit("other.txt", "o\n", "feat: upstream other");
  const a = patch("a", base, aHead);
  const b = patch("b", base, bHead);
  return { forkDefault: base, upstream, register: { version: 1, patches: [a, b] }, a, b };
}

beforeEach(() => {
  repo = scratchDir("fork-candidate-test-");
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("building a candidate", () => {
  it("starts on the exact upstream commit and replays only the approved ranges, in order", () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/one",
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    expect(r.record.upstreamSha).toBe(w.upstream);
    expect(r.record.patches.map((p) => [p.id, p.commits])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
    expect(git("rev-list", "--count", `${w.upstream}..${r.record.sourceSha}`)).toBe("3");
    expect(git("show", `${r.record.sourceSha}:b.txt`)).toBe("b1");
    expect(git("show", `${r.record.sourceSha}:other.txt`)).toBe("o");
  });

  it("leaves a held patch out and omits an upstreamed one only when upstream holds it", () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    const upstream = git("rev-parse", "HEAD");
    const register: Register = {
      version: 1,
      patches: [{ ...w.a, status: "upstreamed" }, w.b, patch("d", "", "", { status: "held" })],
    };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register,
      upstream,
      name: "fleet/two",
      env: ENV,
    });
    expect(r.ok && [r.record.patches.map((p) => p.id), r.record.omitted]).toEqual([["b"], ["a"]]);
  });

  it("stops on a patch labelled upstreamed that upstream does not hold", () => {
    const w = world();
    const register: Register = { version: 1, patches: [{ ...w.a, status: "upstreamed" }, w.b] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register,
      upstream: w.upstream,
      name: "fleet/unproven",
      publish: true,
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "a", reason: "upstreamed-unproven" } });
    expect(() => git("rev-parse", "--verify", "refs/heads/fleet/unproven")).toThrow();
  });

  it("starts a new candidate only on the fetched upstream main tip", () => {
    const w = world();
    expect(() =>
      buildCandidate({
        repo,
        upstreamMain: "main",
        register: w.register,
        upstream: git("rev-parse", "main~1"),
        name: "fleet/older",
        env: ENV,
      }),
    ).toThrow(/fetched upstream main tip/);
  });

  it("stops on a blocked patch instead of building without it", () => {
    const w = world();
    const register: Register = { version: 1, patches: [w.a, { ...w.b, status: "blocked" }] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register,
      upstream: w.upstream,
      name: "fleet/blocked-patch",
      publish: true,
      env: ENV,
    });
    expect(r).toMatchObject({
      ok: false,
      blocked: { patch: "b", owner: "owner-b", reason: "blocked-in-register" },
    });
    expect(() => git("rev-parse", "--verify", "refs/heads/fleet/blocked-patch")).toThrow();
  });

  it("stops when a fork-only repair is meant for another upstream commit", () => {
    const w = world();
    const repaired = patch("b", w.b.base as string, w.b.head as string, {
      repair: { upstreamSha: w.forkDefault, from: w.b.head as string, branch: "fleet-repair/b" },
    });
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [repaired] },
      upstream: w.upstream,
      name: "fleet/stale-repair",
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "b", reason: "repair-stale" } });
  });

  it("refuses a base that is not upstream main's own history", () => {
    const w = world();
    expect(() =>
      buildCandidate({
        repo,
        upstreamMain: "main",
        register: w.register,
        upstream: w.a.head as string,
        name: "fleet/off-main",
        env: ENV,
      }),
    ).toThrow(/not on upstream main/);
  });

  it("replays the commits a partial adoption leaves, as an explicit list", () => {
    const w = world();
    const [first = "", second = ""] = git(
      "rev-list",
      "--reverse",
      `${w.a.base}..${w.a.head}`,
    ).split("\n");
    git("cherry-pick", first);
    const upstream = git("rev-parse", "HEAD");
    const residual = removalProof({ repo, patch: w.a, upstream, upstreamMain: "main" }).residual;
    const partial: Register = { version: 1, patches: [{ ...w.a, commits: residual }] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: partial,
      upstream,
      name: "fleet/partial",
      env: ENV,
    });
    expect(residual).toEqual([second]);
    expect(r.ok && r.record.patches.map((p) => p.commits)).toEqual([1]);
    expect(r.ok && git("show", `${r.record.sourceSha}:a.txt`)).toBe("a1\na2");
  });

  it("stops at a conflict, names the patch, its owner and the files, and writes no branch", () => {
    const w = world();
    git("checkout", "-q", "-b", "clash", w.forkDefault);
    const clash = commit("core.txt", "one\nTWO\nthree\n", "feat: clash");
    git("checkout", "-q", "main");
    commit("core.txt", "one\nuptwo\nthree\nfour\n", "feat: upstream edits the same line");
    const upstream = git("rev-parse", "HEAD");
    const register: Register = { version: 1, patches: [w.a, patch("clash", w.forkDefault, clash)] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register,
      upstream,
      name: "fleet/blocked",
      publish: true,
      env: ENV,
    });
    expect(r).toMatchObject({
      ok: false,
      blocked: { patch: "clash", owner: "owner-clash", reason: "conflict", files: ["core.txt"] },
    });
    expect(() => git("rev-parse", "--verify", "refs/heads/fleet/blocked")).toThrow();
    expect(git("worktree", "list").split("\n")).toHaveLength(1);
  });

  it("never reuses a branch name", () => {
    const w = world();
    buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/same",
      publish: true,
      env: ENV,
    });
    expect(() =>
      buildCandidate({
        repo,
        upstreamMain: "main",
        register: w.register,
        upstream: w.upstream,
        name: "fleet/same",
        publish: true,
        env: ENV,
      }),
    ).toThrow(/already exists/);
  });
});

describe("the gate", () => {
  const built = (w: World): CandidateRecord => {
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/gate",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    return r.record;
  };
  const gate = (
    w: World,
    record: CandidateRecord,
    approvedSource = record.sourceSha,
    register = w.register,
  ) =>
    verifyCandidate({
      repo,
      upstreamMain: "main",
      record,
      register,
      approvedSource,
      forkDefault: w.forkDefault,
      env: ENV,
    });

  it("passes a candidate whose base, source and tree match the approval", () => {
    const w = world();
    expect(gate(w, built(w))).toEqual({ ok: true, failures: [] });
  });

  it("rejects a candidate built on the fork's stale default branch", () => {
    const w = world();
    const record = built(w);
    const stale = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.forkDefault,
      historical: true,
      name: "fleet/stale",
      publish: true,
      env: ENV,
    });
    if (!stale.ok) throw new Error("expected a candidate");
    const v = gate(w, stale.record);
    expect(v.ok).toBe(false);
    expect(v.failures.join("\n")).toMatch(/stale fork default/);
    expect(record.upstreamSha).not.toBe(stale.record.upstreamSha);
  });

  it("rejects a source SHA the approval does not name", () => {
    const w = world();
    const v = gate(w, built(w), w.forkDefault);
    expect(v.failures.join("\n")).toMatch(/unapproved source SHA/);
  });

  it("rejects a source with an extra commit above the approved patches", () => {
    const w = world();
    const record = built(w);
    git("checkout", "-q", "fleet/gate");
    const extra = commit("sneak.txt", "x\n", "feat: unapproved");
    const v = gate(w, { ...record, sourceSha: extra }, extra);
    expect(v.ok).toBe(false);
    expect(v.failures.join("\n")).toMatch(/register's ranges hold 3/);
  });

  it("derives the approved commit count from the register, not from the record", () => {
    const w = world();
    const record = built(w);
    git("checkout", "-q", "fleet/gate");
    const extra = commit("sneak.txt", "x\n", "feat: unapproved");
    const forged = {
      ...record,
      sourceSha: extra,
      patches: record.patches.map((p, i) => (i === 0 ? { ...p, commits: p.commits + 1 } : p)),
    };
    expect(gate(w, forged, extra).failures.join("\n")).toMatch(/register's ranges hold 3/);
  });

  it("rejects a base that is not on upstream main", () => {
    const w = world();
    const record = built(w);
    const off = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [w.b] },
      upstream: w.upstream,
      name: "fleet/x",
      env: ENV,
    });
    expect(off.ok).toBe(true);
    const v = verifyCandidate({
      repo,
      record,
      register: w.register,
      approvedSource: record.sourceSha,
      forkDefault: w.forkDefault,
      upstreamMain: "contrib-b",
      env: ENV,
    });
    expect(v.failures.join("\n")).toMatch(/not on upstream main/);
  });

  it("rejects a register edited after the candidate was built", () => {
    const w = world();
    const record = built(w);
    const v = gate(w, record, record.sourceSha, { version: 1, patches: [w.a] });
    expect(v.failures.join("\n")).toMatch(/register changed/);
  });
});

describe("rechecking upstream before promotion", () => {
  const recheck = (w: World, register = w.register, upstreamSha = w.upstream) =>
    recheckUpstream({ repo, upstreamSha, upstreamMain: "main", register });

  it("is fresh when the base is the tip", () => {
    const w = world();
    expect(recheck(w)).toEqual({ lag: 0, overlap: [], staleRepairs: [], verdict: "fresh" });
  });

  it("reports unaffected forward movement as lag without a hold", () => {
    const w = world();
    commit("unrelated.txt", "u\n", "feat: unrelated");
    expect(recheck(w)).toMatchObject({ lag: 1, overlap: [], verdict: "lagging" });
  });

  it("holds when newer commits touch a file a patch changes or one its behaviour tests name", () => {
    const w = world();
    commit("b.txt", "upstream b\n", "feat: upstream touches b");
    expect(recheck(w)).toMatchObject({ lag: 1, overlap: ["b.txt"], verdict: "hold" });
    const fresh = w;
    const register: Register = {
      version: 1,
      patches: [{ ...fresh.b, behaviourTest: { owns: "b", paths: ["other.txt"] } }],
    };
    commit("other.txt", "changed\n", "feat: upstream changes the proof's file");
    expect(recheck(fresh, register)).toMatchObject({
      overlap: ["b.txt", "other.txt"],
      verdict: "hold",
    });
  });

  it("holds a fork-only repair once its base is no longer the tip", () => {
    const w = world();
    const repaired = patch("b", w.b.base as string, w.b.head as string, {
      repair: { upstreamSha: w.upstream, from: w.b.head as string, branch: "fleet-repair/b" },
    });
    const register: Register = { version: 1, patches: [repaired] };
    expect(recheck(w, register).verdict).toBe("fresh");
    commit("unrelated.txt", "u\n", "feat: unrelated");
    expect(recheck(w, register)).toMatchObject({ staleRepairs: ["b"], verdict: "hold" });
  });

  it("refuses a pinned base that is not on upstream main", () => {
    const w = world();
    expect(() => recheck(w, w.register, w.b.head as string)).toThrow(/not on upstream main/);
  });
});

describe("removing an upstreamed patch", () => {
  it("omits a patch whose head is in upstream, by ancestry", () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    expect(
      removalProof({ repo, patch: w.a, upstream: "main", upstreamMain: "main" }),
    ).toMatchObject({
      state: "merged",
      omit: true,
      residual: [],
    });
  });

  it("omits a rewritten adoption by patch equivalence", () => {
    const w = world();
    git(
      "cherry-pick",
      "-x",
      ...git("rev-list", "--reverse", `${w.a.base}..${w.a.head}`).split("\n"),
    );
    const r = removalProof({ repo, patch: w.a, upstream: "main", upstreamMain: "main" });
    expect(r).toMatchObject({ state: "equivalent", omit: true, residual: [] });
  });

  it("keeps only the missing part when upstream took half", () => {
    const w = world();
    const [first = "", second = ""] = git(
      "rev-list",
      "--reverse",
      `${w.a.base}..${w.a.head}`,
    ).split("\n");
    git("cherry-pick", first);
    const r = removalProof({ repo, patch: w.a, upstream: "main", upstreamMain: "main" });
    expect(r).toMatchObject({ state: "partial", omit: false, residual: [second] });
  });

  it("keeps a patch upstream has none of", () => {
    const w = world();
    expect(
      removalProof({ repo, patch: w.b, upstream: "main", upstreamMain: "main" }),
    ).toMatchObject({
      state: "retain",
      omit: false,
    });
  });
});

describe("a behaviour run for an omitted patch", () => {
  /** Upstream took contrib-a by merge; the candidate then carries only b. */
  const adopted = () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    const upstream = git("rev-parse", "HEAD");
    const register: Register = { version: 1, patches: [{ ...w.a, status: "upstreamed" }, w.b] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register,
      upstream,
      name: "fleet/beh",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    return { w, register, record: r.record };
  };
  const run = (x: ReturnType<typeof adopted>, patchId: string, record = x.record) =>
    runBehaviour({
      repo,
      record,
      register: x.register,
      patchId,
      approvedSource: record.sourceSha,
      forkDefault: x.w.forkDefault,
      upstreamMain: "main",
      env: ENV,
      command: { run: () => ["git", "rev-parse", "HEAD"], passed: () => ["tests/a.test.ts"] },
    });

  it("runs in a checkout of the exact candidate and says which candidate and patch it is bound to", () => {
    const x = adopted();
    const r = run(x, "a");
    expect(r).toMatchObject({
      ok: true,
      bound: { sourceSha: x.record.sourceSha, upstreamSha: x.record.upstreamSha, patch: "a" },
    });
    expect(r.output.trim()).toBe(x.record.sourceSha);
  });

  it("refuses a candidate that still carries the patch", () => {
    const x = adopted();
    const r = run(x, "b");
    expect(r).toMatchObject({ ok: false, bound: null });
    expect(r.output).toMatch(/still carries b/);
  });
});

describe("replay history", () => {
  const world2 = () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/h",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    return { w, record: r.record };
  };
  const gateFor = (w: World, record: CandidateRecord, source: string) =>
    verifyCandidate({
      repo,
      record: { ...record, sourceSha: source },
      register: w.register,
      approvedSource: source,
      forkDefault: w.forkDefault,
      upstreamMain: "main",
      env: ENV,
    });

  it("rejects the right count, subjects and final tree reached through wrong intermediate trees", () => {
    const { w, record } = world2();
    const finalTree = git("rev-parse", `${record.sourceSha}^{tree}`);
    const subjects = git(
      "log",
      "--reverse",
      "--format=%s",
      `${w.upstream}..${record.sourceSha}`,
    ).split("\n");
    git("checkout", "-q", "--detach", w.upstream);
    const squash = git("commit-tree", finalTree, "-p", w.upstream, "-m", subjects[0] ?? "");
    const second = git("commit-tree", finalTree, "-p", squash, "-m", subjects[1] ?? "");
    const third = git("commit-tree", finalTree, "-p", second, "-m", subjects[2] ?? "");
    const v = gateFor(w, record, third);
    expect(v.ok).toBe(false);
    expect(v.failures.join("\n")).toMatch(
      /commit 1 of 3 carries a tree the approved replay does not produce/,
    );
  });

  it("rejects a final commit that carries a different tree", () => {
    const { w, record } = world2();
    git("checkout", "-q", "fleet/h");
    const changed = commit("b.txt", "b1\nextra\n", "feat: b");
    git("reset", "-q", "--hard", record.sourceSha);
    const bad = git(
      "commit-tree",
      git("rev-parse", `${changed}^{tree}`),
      "-p",
      git("rev-parse", `${record.sourceSha}~1`),
      "-m",
      "feat: b",
    );
    expect(gateFor(w, record, bad).failures.join("\n")).toMatch(/commit 3 of 3 carries a tree/);
  });
});

describe("a partial adoption", () => {
  it("counts a shared prefix upstream merged as adopted and leaves the rest as the residual", () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge the first part", "contrib-a~1");
    const [, second = ""] = git("rev-list", "--reverse", `${w.a.base}..${w.a.head}`).split("\n");
    expect(
      removalProof({ repo, patch: w.a, upstream: "main", upstreamMain: "main" }),
    ).toMatchObject({ state: "partial", omit: false, residual: [second] });
  });

  it("accepts only an ordered subset of the original series as the replay list", () => {
    const w = world();
    const [first = "", second = ""] = git(
      "rev-list",
      "--reverse",
      `${w.a.base}..${w.a.head}`,
    ).split("\n");
    const other = w.b.head as string;
    expect(() => replayCommits(repo, { ...w.a, commits: [other] })).toThrow(/not in its series/);
    expect(() => replayCommits(repo, { ...w.a, commits: [second, first] })).toThrow(
      /not in its series/,
    );
    expect(replayCommits(repo, { ...w.a, commits: [second] })).toEqual([second]);
  });
});

describe("handing a candidate on", () => {
  it("needs a passing behaviour run bound to this candidate for each omitted patch", () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    const upstream = git("rev-parse", "HEAD");
    const register: Register = { version: 1, patches: [{ ...w.a, status: "upstreamed" }, w.b] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register,
      upstream,
      name: "fleet/ho",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    const base = {
      repo,
      record: r.record,
      register,
      approvedSource: r.record.sourceSha,
      forkDefault: w.forkDefault,
      upstreamMain: "main",
      env: ENV,
    };
    expect(handoffReady({ ...base, runs: [] }).failures.join("\n")).toMatch(
      /omitted patch a has no passing behaviour run/,
    );
    const run = runBehaviour({
      ...base,
      patchId: "a",
      command: { run: () => ["git", "rev-parse", "HEAD"], passed: () => ["tests/a.test.ts"] },
    });
    expect(handoffReady({ ...base, runs: [run] })).toEqual({ ok: true, failures: [] });
    const other = { ...run, bound: run.bound && { ...run.bound, sourceSha: w.forkDefault } };
    expect(handoffReady({ ...base, runs: [other] }).ok).toBe(false);
    const partial = runBehaviour({
      ...base,
      patchId: "a",
      command: { run: () => ["git", "rev-parse", "HEAD"], passed: () => [] },
    });
    expect(partial.ok).toBe(false);
    const wrongFiles = {
      ...run,
      bound: run.bound && { ...run.bound, paths: ["tests/other.test.ts"] },
    };
    expect(handoffReady({ ...base, runs: [wrongFiles] }).failures.join("\n")).toMatch(
      /every registered test file/,
    );
  });

  it("refuses a candidate once upstream main has moved past its base", () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/old",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    commit("unrelated.txt", "u\n", "feat: unrelated");
    const v = handoffReady({
      repo,
      record: r.record,
      register: w.register,
      approvedSource: r.record.sourceSha,
      forkDefault: w.forkDefault,
      upstreamMain: "main",
      runs: [],
      env: ENV,
    });
    expect(v.failures.join("\n")).toMatch(/moved 1 commit\(s\) past the candidate's base/);
  });
});

describe("reading vitest's report", () => {
  it("names the passed files relative to the checkout even when it is reached through a symbolic link", () => {
    const real = scratchDir("fork-report-");
    const link = `${real}-link`;
    try {
      mkdirSync(join(real, "tests"));
      writeFileSync(join(real, "tests/a.test.ts"), "");
      writeFileSync(join(real, "tests/b.test.ts"), "");
      symlinkSync(real, link);
      writeFileSync(join(real, "tests/c.test.ts"), "");
      writeFileSync(join(real, "tests/d.test.ts"), "");
      const results = [
        {
          name: join(real, "tests/a.test.ts"),
          status: "passed",
          assertionResults: [{ status: "passed" }, { status: "skipped" }],
        },
        {
          name: join(real, "tests/b.test.ts"),
          status: "failed",
          assertionResults: [{ status: "passed" }, { status: "failed" }],
        },
        {
          name: join(real, "tests/c.test.ts"),
          status: "passed",
          assertionResults: [{ status: "skipped" }],
        },
        {
          name: join(real, "tests/d.test.ts"),
          status: "failed",
          assertionResults: [{ status: "passed" }],
        },
      ];
      writeFileSync(join(real, ".behaviour-report.json"), JSON.stringify({ testResults: results }));
      expect(passedFiles(link)).toEqual(["tests/a.test.ts"]);
    } finally {
      rmSync(link, { force: true });
      rmSync(real, { recursive: true, force: true });
    }
  });
});

describe("reading the fetched tip", () => {
  it("returns the fetched SHA and leaves a shared ref another worktree set untouched", () => {
    const w = world();
    const checkout = scratchDir("fork-fetch-");
    const inCheckout = (...args: string[]) =>
      execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
    try {
      inCheckout("init", "-q");
      inCheckout("fetch", "-q", "--no-tags", repo, w.forkDefault);
      inCheckout("update-ref", "refs/fork/upstream-main", w.forkDefault);
      expect(fetchUpstreamMain(checkout, repo)).toBe(w.upstream);
      expect(inCheckout("rev-parse", "refs/fork/upstream-main")).toBe(w.forkDefault);
      expect(inCheckout("for-each-ref", "--format=%(refname)", "refs/fork")).toBe(
        "refs/fork/upstream-main",
      );
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  });
});

describe("a candidate's inputs", () => {
  it("refuses a candidate whose base is not an ancestor of its head", () => {
    const w = world();
    // Two contribution branches off one base: b's head is no ancestor of a's, so `b..a` would replay a's whole side.
    const diverged = patch("d", w.b.head as string, w.a.head as string);
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [diverged] },
      upstream: w.upstream,
      name: "fleet/diverged",
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "d", reason: "residual-incomplete" } });
  });

  it("names the patch and its owner when an upstreamed patch's range is no patch", () => {
    const w = world();
    const diverged = {
      ...patch("d", w.b.head as string, w.a.head as string),
      status: "upstreamed" as const,
    };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [diverged] },
      upstream: w.upstream,
      name: "fleet/diverged-upstreamed",
      env: ENV,
    });
    expect(r).toMatchObject({
      ok: false,
      blocked: { patch: "d", owner: diverged.owner, reason: "residual-incomplete" },
    });
  });

  it("refuses a candidate whose range holds no commits", () => {
    const w = world();
    const empty = patch("e", w.upstream, w.upstream);
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [empty] },
      upstream: w.upstream,
      name: "fleet/empty",
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "e", reason: "residual-incomplete" } });
  });

  it("runs retrieve-source from a checkout with no register", () => {
    const w = world();
    const clean = scratchDir("fork-noreg-");
    try {
      execFileSync("git", ["init", "-q", clean], { stdio: "pipe" });
      const out = execFileSync(
        "node",
        [
          join(process.cwd(), "scripts/fork/candidate.ts"),
          "retrieve-source",
          "--repo",
          clean,
          "--fork-url",
          repo,
          "--ref",
          "refs/heads/contrib-a",
          "--approved",
          w.a.head as string,
        ],
        { cwd: clean, encoding: "utf8" },
      );
      expect(out.trim()).toBe(w.a.head);
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("refuses a dependent patch whose prerequisite is held or neither replayed nor proved upstream", () => {
    const w = world();
    const held = patch("a", "", "", { status: "held" });
    const dependent = { ...w.b, dependencies: ["a"] };
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [held, dependent] },
      upstream: w.upstream,
      name: "fleet/dep",
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "b", reason: "dependency-missing" } });
  });

  it("refuses an explicit commits list that leaves out a commit upstream lacks", () => {
    const w = world();
    const [, second = ""] = git("rev-list", "--reverse", `${w.a.base}..${w.a.head}`).split("\n");
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [{ ...w.a, commits: [second] }] },
      upstream: w.upstream,
      name: "fleet/res",
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "a", reason: "residual-incomplete" } });
    const none = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [{ ...w.a, commits: [] }] },
      upstream: w.upstream,
      name: "fleet/res2",
      env: ENV,
    });
    expect(none).toMatchObject({ ok: false, blocked: { reason: "residual-incomplete" } });
  });

  it("refuses a record whose tree or patch ranges do not match the rebuilt candidate", () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/rec",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    const gate = (record: CandidateRecord) =>
      verifyCandidate({
        repo,
        record,
        register: w.register,
        approvedSource: record.sourceSha,
        forkDefault: w.forkDefault,
        upstreamMain: "main",
        env: ENV,
      });
    expect(gate(r.record).ok).toBe(true);
    expect(gate({ ...r.record, tree: w.forkDefault }).failures.join("\n")).toMatch(/record's tree/);
    expect(
      gate({
        ...r.record,
        patches: r.record.patches.map((p) => ({ ...p, commits: p.commits + 1 })),
      }).failures.join("\n"),
    ).toMatch(/ranges and commit counts/);
  });

  it("refuses a replayed commit that carries a second parent", () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/par",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    const forged = git(
      "commit-tree",
      `${r.record.sourceSha}^{tree}`,
      "-p",
      `${r.record.sourceSha}~1`,
      "-p",
      w.forkDefault,
      "-m",
      "feat: b",
    );
    const record = { ...r.record, sourceSha: forged };
    const v = verifyCandidate({
      repo,
      record,
      register: w.register,
      approvedSource: forged,
      forkDefault: w.forkDefault,
      upstreamMain: "main",
      env: ENV,
    });
    expect(v.failures.join("\n")).toMatch(/directly on the one before it, alone/);
  });

  it("refuses an empty commits list once upstream holds the whole series", () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    const upstream = git("rev-parse", "HEAD");
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: { version: 1, patches: [{ ...w.a, commits: [] }, w.b] },
      upstream,
      name: "fleet/zero",
      env: ENV,
    });
    expect(r).toMatchObject({ ok: false, blocked: { patch: "a", reason: "residual-incomplete" } });
    expect(r.ok === false && r.blocked.detail).toMatch(/label the patch upstreamed/);
  });

  it("refuses a record whose upstream tip is not the base the candidate was built on", () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/pin",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    const record = { ...r.record, upstreamMainSha: git("rev-parse", "main~1") };
    const v = verifyCandidate({
      repo,
      record,
      register: w.register,
      approvedSource: record.sourceSha,
      forkDefault: w.forkDefault,
      upstreamMain: "main",
      env: ENV,
    });
    expect(v.failures.join("\n")).toMatch(/not the base the candidate was built on/);
  });

  it("keeps no pin when the branch names another commit, and takes only a full branch ref", () => {
    const w = world();
    const clean = scratchDir("fork-src-");
    try {
      execFileSync("git", ["init", "-q", clean], { stdio: "pipe" });
      const fetch = (ref: string) =>
        retrieveSource({ repo: clean, forkUrl: repo, ref, approvedSource: w.upstream });
      expect(() => fetch("refs/heads/contrib-a")).toThrow(/not the approved source/);
      expect(() =>
        execFileSync("git", ["rev-parse", "--verify", `refs/fork/sources/${w.upstream}`], {
          cwd: clean,
          stdio: "pipe",
        }),
      ).toThrow();
      expect(() => fetch("contrib-a")).toThrow(/not a full branch ref/);
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });

  it("fetches the approved source from a branch of its own and refuses another SHA or a default branch", () => {
    const w = world();
    const r = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/src",
      publish: true,
      env: ENV,
    });
    if (!r.ok) throw new Error("expected a candidate");
    const clean = scratchDir("fork-src-");
    try {
      execFileSync("git", ["init", "-q", clean], { stdio: "pipe" });
      const fetch = (ref: string, approved: string) =>
        retrieveSource({ repo: clean, forkUrl: repo, ref, approvedSource: approved });
      expect(fetch("refs/heads/fleet/src", r.record.sourceSha)).toBe(r.record.sourceSha);
      expect(() => fetch("refs/heads/fleet/src", w.upstream)).toThrow(/not the approved source/);
      expect(() => fetch("refs/heads/main", r.record.sourceSha)).toThrow(/default branch/);
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });
});

describe("a clean checkout", () => {
  it("retrieves the pull head from upstream and the repair-only commit from the fork, from separate remotes", () => {
    const w = world();
    git("update-ref", "refs/pull/7/head", w.b.head as string);
    const fork = scratchDir("fork-remote-");
    const clean = scratchDir("fork-clean-");
    const pullOnly = scratchDir("fork-pull-");
    try {
      execFileSync("git", ["clone", "-q", repo, fork], { stdio: "pipe" });
      const sh = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: fork,
          encoding: "utf8",
          env: { ...process.env, ...ENV },
        }).trim();
      sh("checkout", "-q", "-b", "fleet-repair/b", w.upstream);
      writeFileSync(join(fork, "repair.txt"), "repaired\n");
      sh("add", "repair.txt");
      sh("commit", "-q", "-m", "fix: repair b");
      const repair = sh("rev-parse", "HEAD");
      const register: Register = {
        version: 1,
        patches: [
          {
            ...w.b,
            base: w.upstream,
            head: repair,
            upstreamLink: "https://github.com/infinitary-labs/infinitary-apps/pull/7",
            repair: { upstreamSha: w.upstream, from: w.b.head as string, branch: "fleet-repair/b" },
          },
        ],
      };
      execFileSync("git", ["init", "-q", clean], { stdio: "pipe" });
      execFileSync("git", ["init", "-q", pullOnly], { stdio: "pipe" });
      execFileSync(
        "git",
        ["fetch", "-q", "--no-tags", repo, "+refs/pull/7/head:refs/fork/contributions/7"],
        { cwd: pullOnly, stdio: "pipe" },
      );
      expect(() => replayCommits(pullOnly, register.patches[0] as Patch)).toThrow();
      const refs = retrievePatchRefs({ repo: clean, register, forkUrl: fork, upstreamUrl: repo });
      expect(refs).toEqual(["refs/fork/contributions/7", "refs/fork/repairs/b"]);
      const at = (ref: string) =>
        execFileSync("git", ["rev-parse", ref], { cwd: clean, encoding: "utf8" }).trim();
      expect([at("refs/fork/contributions/7"), at("refs/fork/repairs/b")]).toEqual([
        w.b.head,
        repair,
      ]);
      expect(replayCommits(clean, register.patches[0] as Patch)).toEqual([repair]);
    } finally {
      rmSync(pullOnly, { recursive: true, force: true });
      rmSync(clean, { recursive: true, force: true });
      rmSync(fork, { recursive: true, force: true });
    }
  });
  // The Fedora command fix carried in the register: the fork's own change has no contribution upstream, so a clean
  // checkout gets it from the fork branch that holds it.
  it("retrieves the fork's own change from its fork branch, with no pull request upstream", () => {
    const w = world();
    const fork = scratchDir("fork-remote-");
    const clean = scratchDir("fork-clean-");
    try {
      execFileSync("git", ["clone", "-q", repo, fork], { stdio: "pipe" });
      const sh = (...args: string[]) =>
        execFileSync("git", args, {
          cwd: fork,
          encoding: "utf8",
          env: { ...process.env, ...ENV },
        }).trim();
      sh("checkout", "-q", "-b", "fleet-fix/own", w.upstream);
      writeFileSync(join(fork, "own.txt"), "own\n");
      sh("add", "own.txt");
      sh("commit", "-q", "-m", "fix: the fork's own");
      const own = sh("rev-parse", "HEAD");
      const { upstreamLink: _, ...rest } = patch("own", w.upstream, own);
      const register = parseRegister(
        JSON.stringify({ version: 1, patches: [{ ...rest, fork: { branch: "fleet-fix/own" } }] }),
      );
      execFileSync("git", ["init", "-q", clean], { stdio: "pipe" });
      const refs = retrievePatchRefs({ repo: clean, register, forkUrl: fork, upstreamUrl: repo });
      expect(refs).toEqual(["refs/fork/own/own"]);
      expect(replayCommits(clean, register.patches[0] as Patch)).toEqual([own]);
      const pinned = register.patches[0] as Patch;
      // Both stale pins are already in the clean checkout under refs of their own, so only the ancestry guard can
      // refuse them, not a missing object.
      sh("checkout", "-q", "-b", "other", w.upstream);
      writeFileSync(join(fork, "other.txt"), "other\n");
      sh("add", "other.txt");
      sh("commit", "-q", "-m", "fix: not on the fork branch");
      const other = sh("rev-parse", "HEAD");
      execFileSync(
        "git",
        [
          "fetch",
          "-q",
          "--no-tags",
          fork,
          "+refs/heads/other:refs/test/other",
          `+${w.b.head}:refs/test/side`,
        ],
        { cwd: clean, stdio: "pipe" },
      );
      const elsewhere = { ...register, patches: [{ ...pinned, head: other }] };
      expect(() =>
        retrievePatchRefs({ repo: clean, register: elsewhere, forkUrl: fork, upstreamUrl: repo }),
      ).toThrow(/does not hold its pinned head/);
      const sideBase = { ...register, patches: [{ ...pinned, base: w.b.head as string }] };
      expect(() =>
        retrievePatchRefs({ repo: clean, register: sideBase, forkUrl: fork, upstreamUrl: repo }),
      ).toThrow(/is not an ancestor of its head/);
    } finally {
      rmSync(clean, { recursive: true, force: true });
      rmSync(fork, { recursive: true, force: true });
    }
  });
});

describe("the register", () => {
  const real = loadRegister(join(__dirname, "../fork/patch-register.json"));

  it("loads the committed register with its invariants", () => {
    for (const p of real.patches) {
      if (p.fork) expect(p.fork.branch).toMatch(/^fleet-fix\//);
      else
        expect(p.upstreamLink).toMatch(
          /^https:\/\/github\.com\/infinitary-labs\/infinitary-apps\/pull\/\d+$|\/pulls$/,
        );
      if (p.status === "candidate") expect(p.behaviourTest.paths.length).toBeGreaterThan(0);
      if (p.status === "held") expect(p.base).toBeUndefined();
      if (p.repair) expect(p.repair.upstreamSha).toBe(p.base);
    }
  });

  it("builds a blocked patch again once its owner restores it", () => {
    const w = world();
    const blocked: Register = { version: 1, patches: [w.a, { ...w.b, status: "blocked" }] };
    expect(
      buildCandidate({
        repo,
        upstreamMain: "main",
        register: blocked,
        upstream: w.upstream,
        name: "fleet/lc1",
        env: ENV,
      }).ok,
    ).toBe(false);
    const restored = buildCandidate({
      repo,
      upstreamMain: "main",
      register: w.register,
      upstream: w.upstream,
      name: "fleet/lc2",
      env: ENV,
    });
    expect(restored.ok && restored.record.patches.map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("rejects a dependency listed after its dependent, a candidate without a full range, a mislabelled link and an unsafe fork branch", () => {
    const w = world();
    const bad = JSON.stringify({ version: 1, patches: [{ ...w.a, dependencies: ["b"] }, w.b] });
    expect(() => parseRegister(bad)).toThrow(/depends on b/);
    expect(() =>
      parseRegister(JSON.stringify({ version: 1, patches: [{ ...w.a, head: "abc" }] })),
    ).toThrow(/full base and head/);
    const { upstreamLink: _, ...own } = w.a;
    expect(() => parseRegister(JSON.stringify({ version: 1, patches: [own] }))).toThrow(
      /needs upstreamLink/,
    );
    expect(() =>
      parseRegister(
        JSON.stringify({ version: 1, patches: [{ ...w.a, fork: { branch: "fleet-fix/a" } }] }),
      ),
    ).toThrow(/no upstream link or repair/);
    for (const branch of [
      "main",
      "fleet-fix/../main",
      "fleet-fix/a:refs/heads/main",
      "fleet-fix/*",
    ]) {
      expect(() =>
        parseRegister(JSON.stringify({ version: 1, patches: [{ ...own, fork: { branch } }] })),
      ).toThrow(/fleet-fix\/<name>/);
    }
    expect(() =>
      parseRegister(
        JSON.stringify({
          version: 1,
          patches: [{ ...own, id: "a/../b", fork: { branch: "fleet-fix/a" } }],
        }),
      ),
    ).toThrow(/names a local ref/);
    expect(readFileSync(join(__dirname, "../fork/patch-register.json"), "utf8")).not.toMatch(
      /ghp_|sk-/,
    );
  });
});
