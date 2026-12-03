import { describe, expect, it } from "vitest";
import { CONTRIBUTION_DIFF } from "../../../tests/helpers/contributionDiff";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { changeLinesShortWords } from "../../shared/vocabulary";
import type { ForgePull } from "../forge";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";

const URL = "https://github.com/x/y/pull/50";
const HEAD = CONTRIBUTION_DIFF.head;
const route = {
  upstream: { id: 1, fullName: "x/y", origin: "https://github.com/x/y.git" },
  fork: { id: 2, fullName: "contributor/y", origin: "https://github.com/contributor/y.git" },
  destination: "upstream" as const,
};
const reading: ForgePull = {
  number: 50,
  url: URL,
  headSha: HEAD,
  base: "main",
  state: "open",
  merged: false,
  readiness: "clean",
  diff: {
    base: CONTRIBUTION_DIFF.base,
    added: CONTRIBUTION_DIFF.added,
    deleted: CONTRIBUTION_DIFF.deleted,
    files: CONTRIBUTION_DIFF.files,
  },
};

class ContributionForge extends FakeForge {
  reading = structuredClone(reading);
  answer: (() => Promise<ForgePull>) | undefined;
  async pull(number: number): Promise<ForgePull> {
    this.calls.push(`pull ${number}`);
    return this.answer ? this.answer() : structuredClone(this.reading);
  }
}

async function world() {
  const forge = new ContributionForge();
  forge.change = { number: 50, url: URL, headSha: HEAD, branch: "fm/task-ab12cd34", base: "main" };
  const harness = setup({ forge, now: () => 1000 });
  await insertDirectPrTask(harness.tasks, harness.repos, { repoDir: undefined });
  seedDelivery(harness.tasks, "ab12cd34", {
    mode: "direct-pr",
    contribution: route,
    prNumber: 50,
    prUrl: URL,
    prBase: "main",
    headSha: HEAD,
    // The historical wrong comparison in the approved diagnosis: two upstream commits too old.
    changeLines: {
      head: HEAD,
      base: "aa091719c3b5e9cd99652ef0bd8f3bd9b8391110",
      added: 1197,
      deleted: 750,
      at: 900,
    },
  });
  const facts = new SettleFacts(
    { tasks: harness.tasks, repos: harness.repos } as CrewSupervisorOptions,
    { now: () => 1000, taskDelivery: () => "direct-pr", reviewOpen: () => false },
  );
  return { ...harness, forge, strip: () => facts.strip("ab12cd34") };
}

describe("approved contribution totals through checks, storage and rendered facts", () => {
  it("reuses initial and watched pull readings, not the divergent local comparison or another request", async () => {
    const w = await world();
    try {
      expect(w.strip()).not.toContain('data-fact="lines"');
      expect((await w.service.checks.run("ab12cd34")).text).toContain(HEAD);
      expect(w.tasks.get("ab12cd34")?.delivery?.upstreamLines).toMatchObject({
        ...reading.diff,
        number: 50,
        head: HEAD,
        baseBranch: "main",
        origin: route.upstream.origin,
      });
      expect(w.tasks.changeFor("ab12cd34")?.versions.at(-1)?.checks?.upstreamLines).toMatchObject({
        files: CONTRIBUTION_DIFF.files,
        base: CONTRIBUTION_DIFF.base,
        head: HEAD,
      });
      console.log(
        "Contribution product facts",
        JSON.stringify({
          upstream: w.tasks.get("ab12cd34")?.delivery?.upstreamLines,
          persisted: w.tasks.changeFor("ab12cd34")?.versions.at(-1)?.checks?.upstreamLines,
          html: w.strip(),
        }),
      );
      const calls = [...w.forge.calls];
      expect(w.strip()).toContain(
        changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
      );
      expect(w.strip()).not.toContain(changeLinesShortWords(1197, 750));
      expect(w.forge.calls).toEqual(calls);
      expect(calls.filter((call) => call.startsWith("pull "))).toEqual(["pull 50"]);
      await w.service.checks.readWatched("ab12cd34");
      expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual([
        "pull 50",
        "pull 50",
      ]);
      w.forge.reading.diff = undefined;
      await w.service.checks.readWatched("ab12cd34");
      const afterMissing = [...w.forge.calls];
      expect(w.strip()).not.toContain('data-fact="lines"');
      expect(w.forge.calls).toEqual(afterMissing);
      console.log(
        "Missing contribution totals",
        JSON.stringify({ html: w.strip(), calls: w.forge.calls }),
      );
    } finally {
      w.db.close();
    }
  });

  it.each([
    { headSha: CONTRIBUTION_DIFF.base },
    { number: 51 },
    { url: "https://github.com/other/y/pull/50" },
    { base: "release" },
  ])("does not show a response for a different comparison: %j", async (other) => {
    const w = await world();
    try {
      w.forge.reading = { ...w.forge.reading, ...other };
      await w.service.checks.run("ab12cd34");
      expect(w.forge.calls).toContain("pull 50");
      expect(w.strip()).not.toContain('data-fact="lines"');
    } finally {
      w.db.close();
    }
  });

  it.each([
    { headSha: CONTRIBUTION_DIFF.base },
    { prBase: "release" },
    { prNumber: 51, prUrl: "https://github.com/x/y/pull/51" },
    {
      contribution: {
        ...route,
        upstream: {
          ...route.upstream,
          fullName: "other/y",
          origin: "https://github.com/other/y.git",
        },
      },
    },
  ])("rejects a late response after the current comparison changes: %j", async (changed) => {
    const w = await world();
    try {
      let answer: ((pull: ForgePull) => void) | undefined;
      let started: (() => void) | undefined;
      const atPull = new Promise<void>((resolve) => {
        started = resolve;
      });
      w.forge.answer = () =>
        new Promise<ForgePull>((resolve) => {
          answer = resolve;
          started?.();
        });
      const pending = w.service.checks.run("ab12cd34");
      await atPull;
      seedDelivery(w.tasks, "ab12cd34", changed);
      answer?.(reading);
      await pending;
      expect(w.tasks.get("ab12cd34")?.delivery?.upstreamLines).toBeUndefined();
      expect(w.strip()).not.toContain('data-fact="lines"');
    } finally {
      w.db.close();
    }
  });

  it("does not replace a newer completed comparison with a late missing reading", async () => {
    const w = await world();
    try {
      let answer: ((pull: ForgePull) => void) | undefined;
      let started: (() => void) | undefined;
      const atPull = new Promise<void>((resolve) => {
        started = resolve;
      });
      w.forge.answer = () =>
        new Promise<ForgePull>((resolve) => {
          answer = resolve;
          started?.();
        });
      const pending = w.service.checks.run("ab12cd34");
      await atPull;
      w.forge.answer = undefined;
      await w.service.checks.run("ab12cd34");
      const newer = w.tasks.get("ab12cd34")?.delivery?.upstreamLines;
      expect(newer?.base).toBe(CONTRIBUTION_DIFF.base);
      answer?.({ ...reading, diff: undefined });
      await pending;
      expect(w.tasks.get("ab12cd34")?.delivery?.upstreamLines).toEqual(newer);
      expect(w.strip()).toContain(
        changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
      );
    } finally {
      w.db.close();
    }
  });

  it("leaves another provider's contribution figures unchanged", async () => {
    const w = await world();
    try {
      seedDelivery(w.tasks, "ab12cd34", {
        contribution: {
          ...route,
          upstream: { ...route.upstream, origin: "https://gitlab.com/x/y.git" },
        },
      });
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
    } finally {
      w.db.close();
    }
  });

  it("keeps local figures for non-contributions", async () => {
    const w = await world();
    try {
      seedDelivery(w.tasks, "ab12cd34", { contribution: undefined });
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
    } finally {
      w.db.close();
    }
  });
});
