import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Patch, Register } from "../scripts/fork/candidate.ts";
import {
  type NightlyOptions,
  newestTag,
  proposeForkVersion,
  runNightly,
  type Summary,
} from "../scripts/fork/nightly.ts";
import { scratchDir } from "./helpers/scratchDirs";

const ENV = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
};
let repo = "";
let state = "";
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

type World = { base: string; a: Patch; r: Patch; mac: Patch };

/** Upstream main at `base`; a plain contribution a, a repair r and the Mac patch, each on a branch of the same repository. */
function world(): World {
  git("init", "-q", "-b", "main");
  const base = commit("core.txt", "one\ntwo\nthree\n", "chore: first");
  git("checkout", "-q", "-b", "contrib-a", base);
  const aHead = commit("a.txt", "a1\n", "feat: a");
  git("checkout", "-q", "-b", "repair-r", base);
  const rHead = commit("core.txt", "one\nTWO\nthree\n", "fix: repair r");
  git("checkout", "-q", "-b", "mac", base);
  const mHead = commit("mac.txt", "m\n", "feat: mac team");
  git("checkout", "-q", "main");
  return {
    base,
    a: patch("a", base, aHead),
    r: patch("r", base, rHead, { repair: { upstreamSha: base, from: aHead, branch: "repair-r" } }),
    mac: patch("mac", base, mHead, { repair: { upstreamSha: base, from: mHead, branch: "mac" } }),
  };
}

const ALL = (register: Register, mac: Patch) => [
  ...register.patches.flatMap((p) => p.behaviourTest.paths),
  ...mac.behaviourTest.paths,
];

function options(
  w: World,
  register: Register,
  extra: Partial<NightlyOptions> & { passed?: (all: string[]) => string[] } = {},
): NightlyOptions {
  const regFile = join(state, "in-register.json");
  const macFile = join(state, "in-mac.json");
  writeFileSync(regFile, JSON.stringify(register));
  writeFileSync(macFile, JSON.stringify({ version: 1, patches: [w.mac] }));
  const all = ALL(register, w.mac);
  return {
    repo,
    state,
    register: regFile,
    macRegister: macFile,
    upstreamUrl: repo,
    forkUrl: repo,
    env: ENV,
    since: w.base,
    hooks: {
      tags: () => ["v0.8.1-alpha.9", "v0.8.1-alpha.10", "not-a-tag"],
      forkDefault: () => w.base,
      command: {
        run: () => ["node", "-e", "0"],
        passed: () => (extra.passed ? extra.passed(all) : all),
      },
      fedora: async () => ({ result: "pass", detail: "stub" }),
    },
    ...extra,
  };
}
const regOf = (...patches: Patch[]): Register => ({ version: 1, patches });
const summary = (): Summary =>
  JSON.parse(readFileSync(join(state, "summary.json"), "utf8")) as Summary;

beforeEach(() => {
  repo = scratchDir("fork-nightly-repo-");
  state = scratchDir("fork-nightly-state-");
});
afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
  rmSync(state, { recursive: true, force: true });
});

describe("the quiet stop", () => {
  it("ends with no candidate work while the tip equals the base the state folder last built on", async () => {
    const w = world();
    const s = await runNightly(options(w, regOf(w.a, w.r)));
    expect(s.status).toBe("quiet");
    expect(s.tip).toBe(w.base);
    expect(existsSync(join(state, "register.json"))).toBe(false);
    expect(existsSync(join(state, "last.json"))).toBe(false);
    expect(summary().status).toBe("quiet");
  });
});

describe("a night after upstream moved", () => {
  it("rebuilds the stale repairs onto the tip, gates every patch, and the next run with no move is quiet", async () => {
    const w = world();
    const tip = commit("u.txt", "u\n", "feat: upstream moved");
    const s = await runNightly(options(w, regOf(w.a, w.r)));
    expect(s.status).toBe("ready");
    expect(s.tip).toBe(tip);
    expect(s.commitsSince).toBe(1);
    expect(s.newestTag).toBe("v0.8.1-alpha.10");
    expect(s.proposedForkVersion).toBe("0.8.1-alpha.1010");
    expect(s.patches.map((p) => [p.id, p.owner, p.outcome, p.gate.result])).toEqual([
      ["a", "owner-a", "replayed", "pass"],
      ["r", "owner-r", "repair-rebuilt", "pass"],
    ]);
    expect(s.mac).toMatchObject({ outcome: "rebuilt", owner: "owner-mac" });
    expect(s.mac.gate.result).toBe("pass");
    expect(s.verify).toEqual({ ok: true, failures: [] });
    const working = JSON.parse(readFileSync(join(state, "register.json"), "utf8")) as Register;
    const r = working.patches.find((p) => p.id === "r") as Patch;
    expect(r.base).toBe(tip);
    expect(r.repair?.upstreamSha).toBe(tip);
    expect(git("show", `${s.candidate?.sourceSha}:core.txt`)).toBe("one\nTWO\nthree");
    expect(git("rev-list", "--count", `${tip}..${s.candidate?.sourceSha}`)).toBe("2");
    // The committed inputs and the fork's branches stay as they were: nothing was pushed or published.
    expect(git("branch", "--list", "nightly-*")).toBe("");
    expect(readFileSync(join(state, "in-register.json"), "utf8")).toContain(w.base);

    const again = await runNightly(options(w, regOf(w.a, w.r), { since: undefined }));
    expect(again.status).toBe("quiet");
  });

  it("stops on a repair that conflicts with the new tip, naming the patch, its owner and the files, and builds nothing", async () => {
    const w = world();
    commit("core.txt", "one\nDEUX\nthree\n", "feat: upstream edits the same line");
    const s = await runNightly(options(w, regOf(w.a, w.r)));
    expect(s.status).toBe("attention");
    expect(s.stopped).toMatchObject({
      patch: "r",
      owner: "owner-r",
      reason: "conflict",
      files: ["core.txt"],
    });
    expect(s.patches.find((p) => p.id === "r")?.outcome).toBe("conflict");
    expect(s.candidate).toBeNull();
    expect(existsSync(join(state, "last.json"))).toBe(false);
  });

  it("stops when the Mac patch conflicts, naming it", async () => {
    const w = world();
    commit("mac.txt", "theirs\n", "feat: upstream adds mac.txt");
    const s = await runNightly(options(w, regOf(w.a)));
    expect(s.stopped).toMatchObject({ patch: "mac", owner: "owner-mac", reason: "conflict" });
    expect(s.mac.outcome).toBe("conflict");
  });

  it("drops a patch upstream adopted only after its behaviour passes without it, and fails the night when it does not", async () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    const s = await runNightly(options(w, regOf(w.a, w.r)));
    expect(s.status).toBe("ready");
    expect(s.patches.find((p) => p.id === "a")).toMatchObject({
      outcome: "adopted",
      removal: "merged",
      gate: { result: "pass" },
    });

    rmSync(join(state, "last.json"));
    const failed = await runNightly(
      options(w, regOf(w.a, w.r), { passed: (all) => all.filter((p) => p !== "tests/a.test.ts") }),
    );
    expect(failed.status).toBe("attention");
    expect(failed.stopped).toMatchObject({ patch: "a", owner: "owner-a", reason: "gate-failed" });
  });

  it("never skips a blocked patch: the build stops and names it with its owner", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const s = await runNightly(
      options(w, regOf(w.a, patch("b", w.base, w.a.head as string, { status: "blocked" }))),
    );
    expect(s.status).toBe("attention");
    expect(s.stopped).toMatchObject({
      patch: "b",
      owner: "owner-b",
      reason: "blocked-in-register",
    });
    expect(s.patches.find((p) => p.id === "b")?.outcome).toBe("blocked");
    expect(s.candidate).toBeNull();
  });

  it("names the patch and its owner when a registered test file does not pass on the candidate", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const s = await runNightly(
      options(w, regOf(w.a, w.r), { passed: (all) => all.filter((p) => p !== "tests/r.test.ts") }),
    );
    expect(s.status).toBe("attention");
    expect(s.stopped).toMatchObject({ patch: "r", owner: "owner-r", reason: "gate-failed" });
    expect(s.patches.find((p) => p.id === "a")?.gate.result).toBe("pass");
  });

  it("names the Mac patch and its owner when its test files do not pass on the tip with it", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const s = await runNightly(
      options(w, regOf(w.a), { passed: (all) => all.filter((p) => p !== "tests/mac.test.ts") }),
    );
    expect(s.status).toBe("attention");
    expect(s.stopped).toMatchObject({ patch: "mac", owner: "owner-mac", reason: "gate-failed" });
  });

  it("does not call the night passed while the Fedora package check did not run", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    git("checkout", "-q", "-b", "fork-f", w.base);
    const fHead = commit("f.txt", "f\n", "fix: fedora");
    git("checkout", "-q", "main");
    const fedora = patch("f", w.base, fHead, {
      behaviourTest: { owns: "fedora", paths: ["scripts/check-linux-package.sh"] },
    });
    const o = options(w, regOf(w.a, fedora));
    const s = await runNightly({
      ...o,
      hooks: {
        ...o.hooks,
        fedora: async () => ({ result: "not run", detail: "not run: needs Linux containers" }),
      },
    });
    expect(s.patches.find((p) => p.id === "f")?.gate.result).toBe("not run");
    expect(s.status).toBe("attention");
  });

  it("fails the gate when the test command exits unsuccessfully even if a report says it passed", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const o = options(w, regOf(w.a));
    const s = await runNightly({
      ...o,
      hooks: {
        ...o.hooks,
        command: {
          run: () => ["node", "-e", "process.exit(1)"],
          passed: () => ALL(regOf(w.a), w.mac),
        },
      },
    });
    expect(s.stopped).toMatchObject({ patch: "a", owner: "owner-a", reason: "gate-failed" });
  });

  it("fails a registered test kind that no gate can execute", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const a = { ...w.a, behaviourTest: { owns: "a behaviour", paths: ["tests/a.sh"] } };
    const s = await runNightly(options(w, regOf(a)));
    expect(s.stopped).toMatchObject({ patch: "a", owner: "owner-a", reason: "gate-failed" });
  });

  it("records an attention summary when fetching upstream fails", async () => {
    const w = world();
    const s = await runNightly(options(w, regOf(w.a), { upstreamUrl: join(state, "missing") }));
    expect(s.status).toBe("attention");
    expect(summary().stopped?.reason).toBe("error");
  });

  it("reports a missing browser install as setup and retries the same upstream tip", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const o = options(w, regOf(w.a));
    const s = await runNightly({
      ...o,
      hooks: {
        ...o.hooks,
        command: {
          run: () => ["node", "-e", "0"],
          browserInstall: ["node", "-e", "process.exit(1)"],
        },
      },
    });
    expect(s.stopped).toMatchObject({ patch: "", owner: "", reason: "setup-failed" });
    expect(s.patches.find((p) => p.id === "a")?.gate.detail).toContain("browser install failed");
    expect(existsSync(join(state, "last.json"))).toBe(false);
    expect((await runNightly(o)).status).toBe("ready");
  });

  it("reports an install failure as setup, not as a patch failure", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const o = options(w, regOf(w.a));
    const s = await runNightly({
      ...o,
      hooks: {
        ...o.hooks,
        command: {
          install: [
            "node",
            "-e",
            "console.log('ENOSPC: no space left on device /var/tmp/' + 'pnpm-store/package/node_modules/'.repeat(16)); console.error('installation stopped'); process.exit(1)",
          ],
          run: () => ["node", "-e", "0"],
        },
      },
    });
    expect(s.stopped).toMatchObject({ patch: "", owner: "", reason: "setup-failed" });
    expect(s.patches.find((p) => p.id === "a")?.gate.detail).toContain(
      "ENOSPC: no space left on device",
    );
    expect(s.stopped?.detail).toContain("installation stopped");
    expect(existsSync(join(state, "last.json"))).toBe(false);
  });

  it("recovers a lock whose owner process no longer exists", async () => {
    const w = world();
    mkdirSync(join(state, "lock"));
    writeFileSync(join(state, "lock", "pid"), "2147483647");
    const s = await runNightly(options(w, regOf(w.a)));
    expect(s.status).toBe("quiet");
    expect(existsSync(join(state, "lock"))).toBe(false);
  });

  it("names the patch and owner when its pinned branch cannot be retrieved", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const bad = { ...w.r, repair: { ...w.r.repair!, branch: "missing-branch" } };
    const s = await runNightly(options(w, regOf(w.a, bad)));
    expect(s.stopped).toMatchObject({ patch: "r", owner: "owner-r", reason: "retrieve-failed" });
  });

  it("shows clean replays before the patch that conflicts", async () => {
    const w = world();
    git("checkout", "-q", "-b", "contrib-b", w.base);
    const head = commit("a.txt", "different\n", "feat: conflicting contribution");
    git("checkout", "-q", "main");
    commit("u.txt", "u\n", "feat: upstream moved");
    const b = patch("b", w.base, head);
    const s = await runNightly(options(w, regOf(w.a, b)));
    expect(s.stopped).toMatchObject({ patch: "b", owner: "owner-b", reason: "conflict" });
    expect(s.patches.find((p) => p.id === "a")?.outcome).toBe("replayed");
  });

  it("keeps an adopted package-check patch in the build and names it when replay stops", async () => {
    const w = world();
    git("merge", "-q", "--no-ff", "-m", "merge a", "contrib-a");
    const a = {
      ...w.a,
      behaviourTest: { owns: "package", paths: ["scripts/check-linux-package.sh"] },
    };
    const s = await runNightly(options(w, regOf(a)));
    expect(s.stopped).toMatchObject({ patch: "a", owner: "owner-a", reason: "failed" });
    expect(s.patches.find((p) => p.id === "a")?.outcome).toBe("failed");
  });

  it("retains a failed patch gate when a later Mac setup fails", async () => {
    const w = world();
    commit("u.txt", "u\n", "feat: upstream moved");
    const o = options(w, regOf(w.a));
    const counter = join(state, "installs");
    const install = `const f=require('fs'),p=${JSON.stringify(counter)};if(f.existsSync(p))process.exit(1);f.writeFileSync(p,'1')`;
    const s = await runNightly({
      ...o,
      hooks: {
        ...o.hooks,
        command: {
          install: ["node", "-e", install],
          run: () => ["node", "-e", "0"],
          passed: () => [],
        },
      },
    });
    expect(s.patches.find((p) => p.id === "a")?.gate.result).toBe("fail");
    expect(s.stopped).toMatchObject({ patch: "a", owner: "owner-a", reason: "gate-failed" });
    expect(s.note).toContain("install failed");
    expect(existsSync(join(state, "last.json"))).toBe(false);
  });

  it("preserves known tip and candidate details when a later operation throws", async () => {
    const w = world();
    const tip = commit("u.txt", "u\n", "feat: upstream moved");
    const o = options(w, regOf(w.a));
    const s = await runNightly({
      ...o,
      hooks: {
        ...o.hooks,
        forkDefault: () => {
          throw new Error("fork fetch failed");
        },
      },
    });
    expect(s.tip).toBe(tip);
    expect(s.newestTag).toBe("v0.8.1-alpha.10");
    expect(s.candidate?.sourceSha).toBeTruthy();
    expect(s.patches.find((p) => p.id === "a")?.outcome).toBe("replayed");
    expect(summary().tip).toBe(tip);
    expect(existsSync(join(state, "summaries"))).toBe(true);
  });

  it("refuses a second run while the state folder is locked", async () => {
    const w = world();
    writeFileSync(join(state, "x"), "");
    execFileSync("mkdir", [join(state, "lock")]);
    await expect(runNightly(options(w, regOf(w.a)))).rejects.toThrow(/another nightly run/);
  });
});

describe("naming the upstream version", () => {
  it("picks the newest tag by number and proposes the fork's alpha above it", () => {
    expect(newestTag(["v0.8.20-alpha.9", "v0.8.20-alpha.207", "v0.8.19", "junk"])).toBe(
      "v0.8.20-alpha.207",
    );
    expect(newestTag(["v0.8.20-alpha.9", "v0.8.20"])).toBe("v0.8.20");
    expect(proposeForkVersion("v0.8.20-alpha.207")).toBe("0.8.20-alpha.1207");
    expect(proposeForkVersion("v0.8.20")).toBeNull();
  });
});
