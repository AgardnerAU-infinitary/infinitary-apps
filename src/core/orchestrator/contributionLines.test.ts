import { assert, describe, expect, it, vi } from "vitest";
import { CONTRIBUTION_DIFF } from "../../../tests/helpers/contributionDiff";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import {
  PR as SETTLE_PR,
  TASK as SETTLE_TASK,
  settleWorld,
} from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { inLanguage } from "../../shared/i18n/current";
import { wordSaidMarks } from "../../shared/i18n/said";
import { changeLinesShortWords } from "../../shared/vocabulary";
import { type Forge, ForgeError, type ForgePull } from "../forge";
import { InboxStore } from "../storage/inboxStore";
import { type ChangeDelivery, createChangeDelivery } from "./changeDelivery";
import { CHECK_REFRESH_MS, CheckWatcher } from "./checkWatch";
import type { CrewSupervisorOptions } from "./crewSupervisorOptions";
import { SettleFacts } from "./settleCardFacts";
import type { TypedWake } from "./wakes";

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
    target: CONTRIBUTION_DIFF.target,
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

async function world(
  kind: Forge["kind"] = "github",
  options: {
    other?: { origin: string; forge: FakeForge };
    now?: () => number;
    enterpriseHost?: string;
  } = {},
) {
  const forge = new ContributionForge({ kind });
  forge.change = { number: 50, url: URL, headSha: HEAD, branch: "fm/task-ab12cd34", base: "main" };
  const harness = setup({
    forge,
    now: options.now ?? (() => 1000),
    knownHosts: () =>
      options.enterpriseHost ? [{ host: options.enterpriseHost, kind: "github" }] : [],
    forgeFor: (repo) =>
      repo?.origin === options.other?.origin && options.other ? options.other.forge : forge,
  });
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
  return {
    ...harness,
    forge,
    strip: (target?: Parameters<SettleFacts["strip"]>[2]) =>
      facts.strip("ab12cd34", "whole", target),
  };
}

describe("approved contribution totals through checks, storage and rendered facts", () => {
  it.each(["unread current", "saved non-current"] as const)(
    "uses the registered Enterprise provider on a %s note",
    async (state) => {
      const host = "code.example.com";
      const origin = `https://${host}/x/y.git`;
      const url = `https://${host}/x/y/pull/50`;
      const fork = `https://${host}/contributor/y.git`;
      const w = await world("github", { enterpriseHost: host });
      try {
        const task = w.tasks.get("ab12cd34");
        assert.isDefined(task);
        assert.isNotNull(task.repoId);
        w.repos.configure(task.repoId, { origin: fork });
        seedDelivery(w.tasks, task.id, {
          contribution: {
            ...route,
            upstream: { ...route.upstream, origin },
            fork: { ...route.fork, origin: fork },
          },
          prUrl: url,
          publicationOrigin: origin,
        });
        if (state === "unread current") {
          const unread = w.strip();
          expect(unread).not.toContain('data-fact="lines"');
          expect(w.forge.calls).toEqual([]);
          console.log(
            "Enterprise unread note",
            JSON.stringify({ html: unread, calls: w.forge.calls }),
          );
          return;
        }
        w.forge.reading = { ...reading, url };
        assert.isNotNull(w.forge.change);
        w.forge.change = { ...w.forge.change, url };
        const original = await w.service.checks.run(task.id);
        expect(original.recorded).toBe(true);
        seedDelivery(w.tasks, task.id, {
          prNumber: 51,
          prUrl: `https://${host}/x/y/pull/51`,
          upstreamLines: undefined,
          checks: {
            headSha: HEAD,
            prNumber: 51,
            items: [],
            complete: true,
            absenceDeclared: false,
          },
          checkTarget: {
            id: "second-enterprise-request",
            kind: "github",
            host,
            owner: "x",
            name: "y",
            number: 51,
            headSha: HEAD,
            base: "main",
            branch: "fm/second-request",
            method: "squash",
            title: "A second change",
            at: 1001,
          },
        });
        const counts = changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted);
        const earlier = w.strip({ prNumber: 50, branch: task.branch ?? undefined, headSha: HEAD });
        expect(earlier).toContain(`href="${url}"`);
        expect(earlier).toContain(`${counts} · `);
        expect(earlier).toContain(`${CONTRIBUTION_DIFF.files} files`);
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual(["pull 50"]);
        console.log("Enterprise saved note", JSON.stringify({ earlier, calls: w.forge.calls }));
      } finally {
        w.db.close();
      }
    },
  );

  it("records the first checks and arms the idle watch when a contribution gets a new head", async () => {
    const w = await world();
    try {
      const next = HEAD;
      const job = "linux-checks";
      seedDelivery(w.tasks, "ab12cd34", { headSha: CONTRIBUTION_DIFF.target });
      w.forge.atHead[next] = [{ name: job, state: "pending" }];
      let first: Awaited<ReturnType<typeof w.service.checks.readWatched>> | undefined;
      const watcher = new CheckWatcher({
        tasks: w.tasks,
        inbox: new InboxStore(w.db),
        runKept: () => {},
        read: async (id) => {
          first = await w.service.checks.readWatched(id);
          return first;
        },
        steer: async () => {},
      });
      await watcher.poll(CHECK_REFRESH_MS + 1000);
      expect(first).toMatchObject({
        kind: "pending",
        head: next,
        pending: [{ name: job, state: "pending" }],
      });
      const saved = w.tasks.get("ab12cd34")?.delivery;
      expect(saved).toMatchObject({
        checks: { headSha: next, items: [{ name: job, state: "pending" }] },
        ciWatch: { head: next },
        upstreamLines: { head: next, files: CONTRIBUTION_DIFF.files },
      });
      expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual(["pull 50"]);
      console.log(
        "First contribution poll",
        JSON.stringify({
          first,
          checks: saved?.checks,
          watch: saved?.ciWatch,
          calls: w.forge.calls,
        }),
      );
    } finally {
      w.db.close();
    }
  });
  it.each([true, false])(
    "uses each request's own saved totals when returning to a non-current contribution (reading present: %s)",
    async (present) => {
      // Issue #619's per-request separation must hold even when both requests share one head.
      const w = await world();
      const clock = vi.spyOn(Date, "now");
      try {
        const repoId = w.tasks.get("ab12cd34")?.repoId;
        if (!repoId) throw new Error("The contribution fixture has no project.");
        w.repos.configure(repoId, { origin: route.fork.origin });
        assert.isDefined(reading.diff);
        seedDelivery(w.tasks, "ab12cd34", {
          checks: {
            headSha: HEAD,
            prNumber: 50,
            items: [],
            complete: true,
            absenceDeclared: false,
          },
          upstreamLines: present
            ? {
                ...reading.diff,
                source: "github",
                origin: route.upstream.origin,
                number: 50,
                head: HEAD,
                baseBranch: "main",
                at: 1000,
              }
            : undefined,
        });
        const original = w.tasks.get("ab12cd34");
        assert.isDefined(original);
        // Equal creation timestamps make the store order requests by their generated IDs.
        clock.mockReturnValueOnce(original.updatedAt + 1);
        seedDelivery(w.tasks, "ab12cd34", {
          prNumber: 51,
          prUrl: "https://github.com/x/y/pull/51",
          checks: {
            headSha: HEAD,
            prNumber: 51,
            items: [],
            complete: true,
            absenceDeclared: false,
          },
          checkTarget: {
            id: "second-request",
            kind: "github",
            host: "github.com",
            owner: "x",
            name: "y",
            number: 51,
            headSha: HEAD,
            base: "main",
            branch: "fm/second-request",
            method: "squash",
            title: "A second change",
            at: 1001,
          },
          upstreamLines: {
            source: "github",
            origin: route.upstream.origin,
            number: 51,
            head: HEAD,
            baseBranch: "main",
            target: "aa091719c3b5e9cd99652ef0bd8f3bd9b8391110",
            added: 1197,
            deleted: 750,
            files: 21,
            at: 1001,
          },
        });
        const calls = [...w.forge.calls];
        expect(w.tasks.changesFor("ab12cd34").map((change) => change.handle?.number)).toEqual([
          50, 51,
        ]);
        expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
        const earlier = w.strip({
          prNumber: 50,
          branch: original.branch ?? undefined,
          headSha: HEAD,
        });
        expect(earlier).toContain(`href="${URL}"`);
        expect(earlier).not.toContain(changeLinesShortWords(1197, 750));
        if (present) {
          expect(earlier).toContain(
            changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
          );
          expect(earlier).toContain(`${CONTRIBUTION_DIFF.files} files`);
        } else {
          expect(earlier).not.toContain('data-fact="lines"');
        }
        expect(w.strip({ prNumber: 49, headSha: HEAD })).not.toContain('data-fact="lines"');
        expect(w.strip({ prNumber: 50, headSha: CONTRIBUTION_DIFF.target })).not.toContain(
          'data-fact="lines"',
        );
        const second = w.tasks.get("ab12cd34")?.delivery?.checkTarget;
        assert.isDefined(second);
        seedDelivery(w.tasks, "ab12cd34", {
          ...original.delivery,
          checkTarget: undefined,
          mergeReviews: [second],
        });
        const later = w.strip({ prNumber: 51, branch: second.branch, headSha: HEAD });
        expect(later).toContain(changeLinesShortWords(1197, 750));
        expect(later).toContain("21 files");
        expect(later).not.toContain(
          changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
        );
        expect(w.forge.calls).toEqual(calls);
      } finally {
        clock.mockRestore();
        w.db.close();
      }
    },
  );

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
        target: CONTRIBUTION_DIFF.target,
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
      expect(w.strip()).toContain(`${CONTRIBUTION_DIFF.files} files`);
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
    { headSha: CONTRIBUTION_DIFF.target },
    { number: 51 },
    { url: "https://github.com/other/y/pull/50" },
    { base: "release" },
  ])("does not show a response for a different comparison: %j", async (other) => {
    const w = await world();
    try {
      w.forge.reading = { ...w.forge.reading, ...other };
      await w.service.checks.run("ab12cd34");
      expect(w.forge.calls).toContain("pull 50");
      expect(w.tasks.get("ab12cd34")?.delivery?.upstreamLines).toBeUndefined();
      expect(w.strip()).not.toContain('data-fact="lines"');
    } finally {
      w.db.close();
    }
  });

  it.each(
    [
      { headSha: CONTRIBUTION_DIFF.target },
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
    ].flatMap((changed) =>
      (["run", "readWatched"] as const).map((method) => ({ changed, method })),
    ),
  )(
    "rejects a late response after the current comparison changes: %j",
    async ({ changed, method }) => {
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
        const pending = w.service.checks[method]("ab12cd34");
        await atPull;
        seedDelivery(w.tasks, "ab12cd34", changed);
        const accepted = structuredClone(w.tasks.get("ab12cd34")?.delivery);
        answer?.(reading);
        await pending;
        expect(w.tasks.get("ab12cd34")?.delivery).toEqual(accepted);
        expect(w.tasks.get("ab12cd34")?.delivery?.upstreamLines).toBeUndefined();
        expect(w.strip()).not.toContain('data-fact="lines"');
      } finally {
        w.db.close();
      }
    },
  );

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
      expect(newer?.target).toBe(CONTRIBUTION_DIFF.target);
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

  it.each(["run", "readWatched"] as const)(
    "%s binds a newly discovered request and its existing totals",
    async (method) => {
      const w = await world();
      try {
        seedDelivery(w.tasks, "ab12cd34", {
          prNumber: undefined,
          prUrl: undefined,
          headSha: undefined,
          prBase: undefined,
        });
        w.forge.change = {
          number: 50,
          url: null,
          headSha: HEAD,
          branch: "fm/task-ab12cd34",
          base: "main",
        };
        await w.service.checks[method]("ab12cd34");
        expect(w.tasks.get("ab12cd34")?.delivery).toMatchObject({
          prNumber: 50,
          prUrl: URL,
          headSha: HEAD,
          upstreamLines: { files: CONTRIBUTION_DIFF.files },
        });
        expect(w.strip()).toContain(`${CONTRIBUTION_DIFF.files} files`);
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual(["pull 50"]);
        expect(
          w.tasks.timeline("ab12cd34").filter((event) => event.kind === "pr_opened"),
        ).toHaveLength(1);
        await w.service.checks[method]("ab12cd34");
        expect(
          w.tasks.timeline("ab12cd34").filter((event) => event.kind === "pr_opened"),
        ).toHaveLength(1);
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual([
          "pull 50",
          "pull 50",
        ]);
      } finally {
        w.db.close();
      }
    },
  );

  it.each(["run", "readWatched"] as const)(
    "%s binds the named merged request's new head and totals",
    async (method) => {
      const w = await world();
      try {
        seedDelivery(w.tasks, "ab12cd34", { headSha: CONTRIBUTION_DIFF.target });
        w.forge.change = null;
        w.forge.reading.merged = true;
        await w.service.checks[method]("ab12cd34");
        expect(w.tasks.get("ab12cd34")?.delivery).toMatchObject({
          headSha: HEAD,
          contributionState: { state: "merged" },
          upstreamLines: { head: HEAD, files: CONTRIBUTION_DIFF.files },
        });
        expect(w.strip()).toContain(`${CONTRIBUTION_DIFF.files} files`);
      } finally {
        w.db.close();
      }
    },
  );

  it.each(["run", "readWatched"] as const)(
    "%s never restores totals after a newer absent reading",
    async (method) => {
      const w = await world();
      try {
        let answer!: (pull: ForgePull) => void;
        let started!: () => void;
        const atPull = new Promise<void>((resolve) => {
          started = resolve;
        });
        w.forge.answer = () =>
          new Promise<ForgePull>((resolve) => {
            answer = resolve;
            started();
          });
        const pending = w.service.checks[method]("ab12cd34");
        await atPull;
        w.forge.answer = undefined;
        w.forge.reading.diff = undefined;
        await w.service.checks[method]("ab12cd34");
        const accepted = structuredClone(w.tasks.get("ab12cd34")?.delivery);
        answer(reading);
        await pending;
        expect(w.tasks.get("ab12cd34")?.delivery).toEqual(accepted);
        expect(w.strip()).not.toContain('data-fact="lines"');
      } finally {
        w.db.close();
      }
    },
  );

  // Rejected, open and failed probes must preserve cached totals and usable checks (docs/forge.md).
  it.each(
    (["run", "readWatched"] as const).flatMap((method) =>
      (
        ["open", "refused", "sign-in", "wrong repository", "wrong number", "missing link"] as const
      ).map((reply) => ({ method, reply })),
    ),
  )(
    "$method records matching totals across an overlapping $reply merge probe",
    async ({ method, reply }) => {
      const w = await world();
      try {
        seedDelivery(w.tasks, "ab12cd34", { publicationOrigin: route.upstream.origin });
        w.forge.states = ["pending"];
        const rejected =
          reply === "wrong repository" || reply === "wrong number" || reply === "missing link";
        if (!rejected) w.forge.reading.diff = undefined;
        await w.service.checks.run("ab12cd34");
        let answer!: (pull: ForgePull) => void;
        let started!: () => void;
        const atPull = new Promise<void>((resolve) => {
          started = resolve;
        });
        w.forge.answer = () =>
          new Promise<ForgePull>((resolve) => {
            answer = resolve;
            started();
          });
        const pending = w.service.checks[method]("ab12cd34");
        await atPull;
        w.forge.answer = undefined;
        const beforeProbe = structuredClone(w.tasks.get("ab12cd34")?.delivery);
        if (reply === "open") {
          const probe = await w.service.merges.pullState("ab12cd34", reading.number);
          expect(probe?.merged).toBe(false);
        } else if (reply === "refused" || reply === "sign-in") {
          w.forge.answer = async () => {
            throw new ForgeError(reply, "Current merge probe failed");
          };
          await expect(
            w.service.merges.pullState("ab12cd34", reading.number),
          ).rejects.toMatchObject({
            failure: reply,
            message: "Current merge probe failed",
          });
        } else {
          w.forge.reading = {
            ...reading,
            merged: true,
            number: reply === "wrong number" ? 51 : reading.number,
            url:
              reply === "wrong repository"
                ? "https://github.com/other/y/pull/50"
                : reply === "wrong number"
                  ? "https://github.com/x/y/pull/51"
                  : undefined,
          };
          expect(await w.service.merges.pullState("ab12cd34", reading.number)).toBeUndefined();
        }
        const afterProbe = structuredClone(w.tasks.get("ab12cd34")?.delivery);
        answer(structuredClone(reading));
        const checked = await pending;
        if (rejected) expect(afterProbe).toEqual(beforeProbe);
        const delivery = w.tasks.get("ab12cd34")?.delivery;
        expect(delivery?.upstreamLines).toMatchObject({ ...reading.diff, head: HEAD });
        expect(w.strip()).toContain(
          changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
        );
        expect(delivery?.ciWatch).toMatchObject({ head: HEAD, since: 1000 });
        if (method === "run") expect(checked).toMatchObject({ recorded: true });
        else expect(checked).toMatchObject({ kind: "pending" });
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual([
          "pull 50",
          "pull 50",
          "pull 50",
        ]);
        console.log(
          "Merge probe overlap",
          JSON.stringify({
            method,
            reply,
            checked,
            delivery,
            html: w.strip(),
            calls: w.forge.calls,
          }),
        );
      } finally {
        w.db.close();
      }
    },
  );

  // Delaying a probe's claim must retain the existing stale-reply and stale-error fence (docs/forge.md).
  it.each(["merged", "refused", "sign-in"] as const)(
    "discards an obsolete merge probe's %s reply after a newer check",
    async (reply) => {
      const w = await world();
      try {
        seedDelivery(w.tasks, "ab12cd34", { publicationOrigin: route.upstream.origin });
        await w.service.checks.run("ab12cd34");
        let answer!: (pull: ForgePull) => void;
        let reject!: (error: Error) => void;
        let started!: () => void;
        const atPull = new Promise<void>((resolve) => {
          started = resolve;
        });
        w.forge.answer = () =>
          new Promise<ForgePull>((resolve, fail) => {
            answer = resolve;
            reject = fail;
            started();
          });
        const probe = w.service.merges.pullState("ab12cd34", reading.number).then(
          (pull) => pull,
          (caught: unknown) => caught,
        );
        await atPull;
        w.forge.answer = undefined;
        await w.service.checks.run("ab12cd34");
        const accepted = structuredClone(w.tasks.get("ab12cd34")?.delivery);
        if (reply === "merged") answer({ ...reading, merged: true });
        else reject(new ForgeError(reply, "Obsolete merge probe failed"));
        const obsolete = await probe;
        expect(obsolete).toBeInstanceOf(Error);
        expect(obsolete).toMatchObject({ message: expect.stringContaining("superseded") });
        expect(w.tasks.get("ab12cd34")?.delivery).toEqual(accepted);
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual([
          "pull 50",
          "pull 50",
          "pull 50",
        ]);
      } finally {
        w.db.close();
      }
    },
  );

  // The contribution contract retains the comparison from the watch's existing merge read (docs/forge.md).
  it.each(["new head", "retarget", "missing totals"] as const)(
    "retains the automatic watcher merge reading for %s without another request",
    async (change) => {
      let service: ChangeDelivery | undefined;
      const w = settleWorld({
        repoDir: null,
        readPull: (id, number) => {
          assert.isDefined(service);
          return service.merges.pullState(id, number);
        },
      });
      try {
        const forge = new ContributionForge();
        const url = `https://github.com/x/y/pull/${SETTLE_PR}`;
        forge.reading = {
          ...reading,
          number: SETTLE_PR,
          url,
          merged: true,
          base: change === "retarget" ? "release" : "main",
          diff: change === "missing totals" ? undefined : reading.diff,
        };
        const contributionWakes: TypedWake[] = [];
        service = createChangeDelivery({
          tasks: w.tasks,
          repos: w.repos,
          forgeFor: () => forge,
          now: () => 1000,
          steer: (_id, wake) => {
            contributionWakes.push(wake);
          },
        });
        seedDelivery(w.tasks, SETTLE_TASK, {
          mode: "direct-pr",
          contribution: route,
          publicationOrigin: route.upstream.origin,
          prNumber: SETTLE_PR,
          prUrl: url,
          prBase: "main",
          contributionState: { number: SETTLE_PR, state: "open" },
          headSha: change === "new head" ? CONTRIBUTION_DIFF.target : HEAD,
          ci: "pending",
          ciWatch: {
            head: change === "new head" ? CONTRIBUTION_DIFF.target : HEAD,
            since: 1000,
            nextAt: 1000,
            tries: 0,
          },
          upstreamLines:
            change === "new head"
              ? undefined
              : {
                  ...CONTRIBUTION_DIFF,
                  source: "github",
                  number: SETTLE_PR,
                  origin: route.upstream.origin,
                  head: HEAD,
                  baseBranch: "main",
                  at: 900,
                  target: "aa091719c3b5e9cd99652ef0bd8f3bd9b8391110",
                  added: 1197,
                  deleted: 750,
                },
        });
        const facts = new SettleFacts({ tasks: w.tasks, repos: w.repos } as CrewSupervisorOptions, {
          now: () => 1000,
          taskDelivery: () => "direct-pr",
          reviewOpen: () => false,
        });
        const read = service.checks.readWatched.bind(service.checks);
        const watcher = new CheckWatcher({
          tasks: w.tasks,
          inbox: w.inbox,
          read,
          reconcileMerged: (id) => w.settle.reconcileExternalMerge(id),
          steer: async () => {},
        });
        await watcher.poll(1000);
        const delivery = w.tasks.get(SETTLE_TASK)?.delivery;
        expect(delivery?.ci).toBe("merged");
        expect(delivery?.headSha).toBe(HEAD);
        expect(delivery?.ciWatch).toBeUndefined();
        if (change === "missing totals") {
          expect(delivery?.upstreamLines).toBeUndefined();
          expect(facts.strip(SETTLE_TASK)).not.toContain('data-fact="lines"');
        } else {
          expect(delivery?.prBase).toBe(forge.reading.base);
          expect(delivery?.upstreamLines).toMatchObject({
            ...reading.diff,
            head: HEAD,
            baseBranch: forge.reading.base,
          });
          expect(facts.strip(SETTLE_TASK)).toContain(
            changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
          );
        }
        expect(forge.calls).toEqual([`pull ${SETTLE_PR}`]);
        expect(contributionWakes).toEqual([]);
        expect(w.inbox.allFor(SETTLE_TASK)).toHaveLength(1);
        expect(w.inbox.allFor(SETTLE_TASK)[0]).toMatchObject({
          facts: { kind: "external-merge", head: HEAD },
        });
        console.log(
          "Automatic contribution merge",
          JSON.stringify({ change, delivery, html: facts.strip(SETTLE_TASK), calls: forge.calls }),
        );
      } finally {
        w.db.close();
      }
    },
  );

  // A numbered request retains its identity when its maintainers retarget it (docs/forge.md).
  it.each(["run", "readWatched"] as const)(
    "%s retains a confirmed retargeted merge",
    async (method) => {
      const w = await world();
      try {
        await w.service.checks.run("ab12cd34");
        w.forge.change = null;
        w.forge.reading = { ...reading, base: "release", merged: true };
        await w.service.checks[method]("ab12cd34");
        expect(w.tasks.get("ab12cd34")?.delivery).toMatchObject({
          ci: "merged",
          prBase: "release",
          contributionState: { state: "merged" },
          upstreamLines: { ...reading.diff, head: HEAD, baseBranch: "release" },
        });
        expect(w.strip()).toContain(
          changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
        );
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual([
          "pull 50",
          "pull 50",
        ]);
      } finally {
        w.db.close();
      }
    },
  );

  // The same freshness fence governs failed responses, not only successful ones (docs/forge.md).
  it.each(["refused", "sign-in"] as const)(
    "ignores a superseded %s error but reports a current error",
    async (failure) => {
      let now = 1000;
      const w = await world("github", { now: () => now });
      try {
        w.forge.states = ["pending"];
        await w.service.checks.run("ab12cd34");
        const wakes: TypedWake[] = [];
        const watcher = new CheckWatcher({
          tasks: w.tasks,
          inbox: new InboxStore(w.db),
          read: (id) => w.service.checks.readWatched(id),
          steer: async (_id, wake) => {
            wakes.push(wake);
          },
        });
        let reject!: (reason: Error) => void;
        let started!: () => void;
        const atPull = new Promise<void>((resolve) => {
          started = resolve;
        });
        w.forge.answer = () =>
          new Promise<ForgePull>((_resolve, fail) => {
            reject = fail;
            started();
          });
        now = 61_000;
        const poll = watcher.poll(now);
        await atPull;
        w.forge.answer = undefined;
        await w.service.checks.run("ab12cd34");
        reject(new ForgeError(failure, "Obsolete read failed"));
        await poll;
        expect(wakes).toEqual([]);
        expect(w.tasks.get("ab12cd34")?.delivery?.ciWatch).toMatchObject({
          head: HEAD,
          since: 1000,
        });
        w.forge.answer = async () => {
          throw new ForgeError(failure, "Current read failed");
        };
        const current = await w.service.checks.readWatched("ab12cd34");
        expect(current).toMatchObject({
          kind: "failed",
          transient: false,
          ...(failure === "sign-in" ? { signIn: true } : {}),
        });
        w.forge.answer = undefined;
        w.forge.states = ["success"];
        now = w.tasks.get("ab12cd34")?.delivery?.ciWatch?.nextAt ?? 121_000;
        await watcher.poll(now);
        expect(wakes.map((wake) => wake.facts)).toMatchObject([
          { kind: "checks-settled", outcome: "finished", head: HEAD },
        ]);
        console.log("Superseded request error", JSON.stringify({ failure, current, wakes }));
      } finally {
        w.db.close();
      }
    },
  );

  // The tool caller follows the same failed-response fence as the watch (docs/forge.md).
  it.each(["refused", "sign-in"] as const)(
    "discards a superseded manual %s error without hiding a current failure",
    async (failure) => {
      const w = await world();
      try {
        let reject!: (reason: Error) => void;
        let started!: () => void;
        const atPull = new Promise<void>((resolve) => {
          started = resolve;
        });
        w.forge.answer = () =>
          new Promise<ForgePull>((_resolve, fail) => {
            reject = fail;
            started();
          });
        const pending = w.service.checks.run("ab12cd34");
        await atPull;
        w.forge.answer = undefined;
        await w.service.checks.run("ab12cd34");
        const accepted = structuredClone(w.tasks.get("ab12cd34")?.delivery);
        reject(new ForgeError(failure, "Obsolete read failed"));
        const obsolete = await pending;
        expect(obsolete.recorded).toBe(false);
        expect(obsolete.signIn).toBeUndefined();
        expect(obsolete.problem).toContain("superseded");
        expect(w.tasks.get("ab12cd34")?.delivery).toEqual(accepted);
        w.forge.answer = async () => {
          throw new ForgeError(failure, "Current read failed");
        };
        const current = await w.service.checks.run("ab12cd34");
        expect(current.recorded).toBe(false);
        expect(current.problem).toBe("Current read failed");
        if (failure === "sign-in") expect(current.signIn).toBeDefined();
      } finally {
        w.db.close();
      }
    },
  );

  // The matching-reading requirement in docs/forge.md also governs the named fallback's outcome.
  it.each(
    (["run", "readWatched"] as const).flatMap((method) =>
      (["wrong repository", "unavailable"] as const).map((fault) => ({ method, fault })),
    ),
  )(
    "$method rejects a named fallback that is $fault after a successful read",
    async ({ method, fault }) => {
      const w = await world();
      try {
        await w.service.checks.run("ab12cd34");
        expect(w.tasks.get("ab12cd34")?.delivery?.upstreamLines).toBeDefined();
        w.forge.change = null;
        if (fault === "unavailable")
          w.forge.answer = async () => {
            throw new Error("Pull request unavailable");
          };
        else
          w.forge.reading = {
            ...reading,
            url: "https://github.com/other/y/pull/50",
            merged: true,
            headSha: CONTRIBUTION_DIFF.target,
          };
        await w.service.checks[method]("ab12cd34");
        const delivery = w.tasks.get("ab12cd34")?.delivery;
        expect(delivery?.ci).toBe("no-pr");
        expect(delivery?.headSha).toBe(HEAD);
        expect(delivery?.contributionState?.state).toBe("open");
        expect(delivery?.upstreamLines).toBeUndefined();
        expect(w.strip()).not.toContain('data-fact="lines"');
        expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual([
          "pull 50",
          "pull 50",
        ]);
        console.log(
          "Unverified named fallback",
          JSON.stringify({ fault, method, delivery, html: w.strip() }),
        );
      } finally {
        w.db.close();
      }
    },
  );

  // The contribution contract preserves existing watches (docs/forge.md): a superseded reading is not their outcome.
  it("keeps a superseded poll's watch until its real completion", async () => {
    let now = 1000;
    const w = await world("github", { now: () => now });
    try {
      w.forge.states = ["pending"];
      await w.service.checks.run("ab12cd34");
      const wakes: TypedWake[] = [];
      const watcher = new CheckWatcher({
        tasks: w.tasks,
        inbox: new InboxStore(w.db),
        runKept: () => {},
        read: (id) => w.service.checks.readWatched(id),
        steer: async (_id, wake) => {
          wakes.push(wake);
        },
      });
      let answer!: (pull: ForgePull) => void;
      let started!: () => void;
      const atPull = new Promise<void>((resolve) => {
        started = resolve;
      });
      w.forge.answer = () =>
        new Promise<ForgePull>((resolve) => {
          answer = resolve;
          started();
        });
      now = 61_000;
      const poll = watcher.poll(now);
      await atPull;
      w.forge.answer = undefined;
      await w.service.checks.run("ab12cd34");
      answer(reading);
      await poll;
      expect(wakes).toEqual([]);
      expect(w.tasks.get("ab12cd34")?.delivery?.ciWatch).toMatchObject({ head: HEAD, since: 1000 });
      w.forge.states = ["success"];
      now = w.tasks.get("ab12cd34")?.delivery?.ciWatch?.nextAt ?? 121_000;
      await watcher.poll(now);
      expect(w.tasks.get("ab12cd34")?.delivery?.ciWatch).toBeUndefined();
      expect(wakes.map((wake) => wake.facts)).toMatchObject([
        { kind: "checks-settled", outcome: "finished", head: HEAD },
      ]);
      console.log("Surviving contribution watch", JSON.stringify(wakes));
    } finally {
      w.db.close();
    }
  });

  // The contribution contract (docs/forge.md) pins the exception to the upstream request, not the last selected provider.
  it("keeps the pinned provider when switching back from a selected GitLab request", async () => {
    const other = new ContributionForge({ kind: "gitlab" });
    const origin = "https://gitlab.com/other/y.git";
    const url = "https://gitlab.com/other/y/-/merge_requests/50";
    other.change = { number: 50, url, headSha: HEAD, branch: "fm/task-ab12cd34", base: "main" };
    other.reading = { ...reading, url, diff: undefined };
    const w = await world("github", { other: { origin, forge: other } });
    try {
      await w.service.checks.run("ab12cd34");
      const { repo } = await w.repos.setup({ kind: "init", name: "other-project" });
      w.repos.configure(repo.id, { origin });
      seedDelivery(w.tasks, "ab12cd34", {
        checkTarget: {
          id: "other-request",
          repoId: repo.id,
          at: 1000,
          kind: "gitlab",
          host: "gitlab.com",
          owner: "other",
          name: "y",
          number: 50,
          headSha: HEAD,
          base: "main",
          branch: "fm/task-ab12cd34",
          method: "squash",
          title: "A different change",
        },
      });
      await w.service.checks.readWatched("ab12cd34");
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
      seedDelivery(w.tasks, "ab12cd34", { checkTarget: undefined, prUrl: URL });
      expect(w.strip()).toContain(
        changeLinesShortWords(CONTRIBUTION_DIFF.added, CONTRIBUTION_DIFF.deleted),
      );
      expect(w.strip()).not.toContain(changeLinesShortWords(1197, 750));
      expect(other.calls.filter((call) => call.startsWith("pull "))).toEqual(["pull 50"]);
      expect(w.forge.calls.filter((call) => call.startsWith("pull "))).toEqual(["pull 50"]);
    } finally {
      w.db.close();
    }
  });

  // The visible file total follows docs/i18n.md and reuses the existing localized card fact.
  it("words the file total in the reader's French from an English host fact", async () => {
    const w = await world();
    try {
      await w.service.checks.run("ab12cd34");
      const saved = w.strip();
      assert.isDefined(saved);
      expect(saved).toContain(`${CONTRIBUTION_DIFF.files} files`);
      const french = inLanguage("fr", () => wordSaidMarks(saved));
      expect(french).toContain(`${CONTRIBUTION_DIFF.files} fichiers`);
      expect(french).not.toContain(`${CONTRIBUTION_DIFF.files} files`);
      console.log("French contribution facts", french);
    } finally {
      w.db.close();
    }
  });

  it("preserves counts for a selected request outside the pinned upstream in another managed project", async () => {
    const w = await world();
    try {
      const { repo } = await w.repos.setup({ kind: "init", name: "other-project" });
      seedDelivery(w.tasks, "ab12cd34", {
        checkTarget: {
          id: "other-request",
          repoId: repo.id,
          at: 1000,
          kind: "github",
          host: "github.com",
          owner: "other",
          name: "y",
          number: 50,
          headSha: HEAD,
          base: "main",
          branch: "fm/task-ab12cd34",
          method: "squash",
          title: "A different change",
        },
      });
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
      console.log("Preserved local facts", JSON.stringify({ html: w.strip() }));
    } finally {
      w.db.close();
    }
  });

  it("leaves another provider's figures and contribution state unchanged", async () => {
    const w = await world("gitlab");
    try {
      const url = "https://gitlab.com/x/y/-/merge_requests/50";
      seedDelivery(w.tasks, "ab12cd34", {
        prUrl: url,
        contribution: {
          ...route,
          upstream: { ...route.upstream, origin: "https://gitlab.com/x/y.git" },
          fork: { ...route.fork, origin: "https://gitlab.com/contributor/y.git" },
        },
      });
      w.forge.reading = { ...reading, url, diff: undefined };
      w.forge.change = { number: 50, url, headSha: HEAD, branch: "fm/task-ab12cd34", base: "main" };
      await w.service.checks.run("ab12cd34");
      expect(w.tasks.get("ab12cd34")?.delivery?.contributionState?.state).toBe("open");
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
      w.forge.change = null;
      w.forge.reading.merged = true;
      await w.service.checks.readWatched("ab12cd34");
      expect(w.tasks.get("ab12cd34")?.delivery?.contributionState?.state).toBe("merged");
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
      console.log(
        "Preserved provider facts",
        JSON.stringify({
          state: w.tasks.get("ab12cd34")?.delivery?.contributionState,
          html: w.strip(),
        }),
      );
    } finally {
      w.db.close();
    }
  });

  it("keeps local figures for non-contributions", async () => {
    const w = await world();
    try {
      seedDelivery(w.tasks, "ab12cd34", { contribution: undefined });
      expect(w.strip()).toContain(changeLinesShortWords(1197, 750));
      console.log("Preserved local facts", JSON.stringify({ html: w.strip() }));
    } finally {
      w.db.close();
    }
  });
});
