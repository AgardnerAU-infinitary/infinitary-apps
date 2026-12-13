import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCandidate,
  type CandidateRecord,
  loadRegister,
  type Patch,
  parseRegister,
  type Register,
  recheckUpstream,
  removalProof,
  verifyCandidate,
} from "../scripts/fork/candidate.ts";

// INA-124's approved plan, part 1 (the fork candidate): a candidate starts on an exact upstream commit,
// replays an approved register, is rejected when it starts from the fork's stale default branch or names an
// unapproved source, and an upstreamed patch is dropped only on proof (ancestry or equivalence).

vi.setConfig({ testTimeout: 60_000 });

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
  repo = mkdtempSync(join(tmpdir(), "fork-candidate-test-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe("building a candidate", () => {
  it("starts on the exact upstream commit and replays only the approved ranges, in order", () => {
    const w = world();
    const r = buildCandidate({
      repo,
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

  it("leaves a held, blocked or upstreamed patch out of the build", () => {
    const w = world();
    const register: Register = {
      version: 1,
      patches: [
        w.a,
        { ...w.b, status: "blocked" },
        patch("c", w.a.base as string, w.a.head as string, { status: "upstreamed" }),
        patch("d", "", "", { status: "held" }),
      ],
    };
    const r = buildCandidate({ repo, register, upstream: w.upstream, name: "fleet/two", env: ENV });
    expect(r.ok && r.record.patches.map((p) => p.id)).toEqual(["a"]);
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
      register: w.register,
      upstream: w.upstream,
      name: "fleet/same",
      publish: true,
      env: ENV,
    });
    expect(() =>
      buildCandidate({
        repo,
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
      register: w.register,
      upstream: w.forkDefault,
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
    expect(v.failures.join("\n")).toMatch(/register accounts for 3/);
  });

  it("rejects a register edited after the candidate was built", () => {
    const w = world();
    const record = built(w);
    const v = gate(w, record, record.sourceSha, { version: 1, patches: [w.a] });
    expect(v.failures.join("\n")).toMatch(/register changed/);
  });
});

describe("rechecking upstream before promotion", () => {
  it("reports no lag when upstream has not moved", () => {
    const w = world();
    expect(
      recheckUpstream({ repo, upstreamSha: w.upstream, live: w.upstream, register: w.register }),
    ).toEqual({ lag: 0, overlap: [], verdict: "fresh" });
  });

  it("reports newer commits and holds when they touch a file a patch changes", () => {
    const w = world();
    commit("unrelated.txt", "u\n", "feat: unrelated");
    expect(
      recheckUpstream({ repo, upstreamSha: w.upstream, live: "main", register: w.register }),
    ).toMatchObject({ lag: 1, overlap: [], verdict: "lagging" });
    commit("b.txt", "upstream b\n", "feat: upstream touches b");
    expect(
      recheckUpstream({ repo, upstreamSha: w.upstream, live: "main", register: w.register }),
    ).toMatchObject({ lag: 2, overlap: ["b.txt"], verdict: "hold" });
  });
});

describe("removing an upstreamed patch", () => {
  it("omits a patch whose head is in upstream, by ancestry", () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    expect(removalProof({ repo, patch: w.a, upstream: "main" })).toMatchObject({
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
    const r = removalProof({ repo, patch: w.a, upstream: "main" });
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
    const r = removalProof({ repo, patch: w.a, upstream: "main" });
    expect(r).toMatchObject({ state: "partial", omit: false, residual: [second] });
  });

  it("keeps a patch upstream has none of", () => {
    const w = world();
    expect(removalProof({ repo, patch: w.b, upstream: "main" })).toMatchObject({
      state: "retain",
      omit: false,
    });
  });
});

describe("the register", () => {
  const real = loadRegister(join(__dirname, "../fork/patch-register.json"));

  it("lists the four initial candidates in order with owners, links and behaviour tests, INA-49 held and PR 184 upstreamed", () => {
    expect(real.patches.map((p) => [p.owner, p.status])).toEqual([
      ["INA-51", "candidate"],
      ["INA-102", "blocked"],
      ["INA-110", "candidate"],
      ["INA-116", "candidate"],
      ["INA-124 removal example", "upstreamed"],
      ["INA-49", "held"],
    ]);
    for (const p of real.patches.filter((x) => x.status !== "held")) {
      expect(p.upstreamLink).toMatch(
        /^https:\/\/github\.com\/infinitary-labs\/infinitary-apps\/pull\/\d+$/,
      );
      expect(p.behaviourTest.paths.length).toBeGreaterThan(0);
    }
  });

  it("rejects a dependency listed after its dependent and a candidate without a full range", () => {
    const w = world();
    const bad = JSON.stringify({ version: 1, patches: [{ ...w.a, dependencies: ["b"] }, w.b] });
    expect(() => parseRegister(bad)).toThrow(/depends on b/);
    expect(() =>
      parseRegister(JSON.stringify({ version: 1, patches: [{ ...w.a, head: "abc" }] })),
    ).toThrow(/full base and head/);
    expect(readFileSync(join(__dirname, "../fork/patch-register.json"), "utf8")).not.toMatch(
      /ghp_|sk-/,
    );
  });
});
