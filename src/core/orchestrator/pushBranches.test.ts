import type { ContributionRoute } from "@shared/contributions";
import { MERGE_REVIEW_CAP } from "@shared/mergeReview";
import { expect, it } from "vitest";
import { FakeForge, insertDirectPrTask, setup } from "../../../tests/helpers/prCiHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import type { ForgePull } from "../forge";
import type { TaskDelivery } from "../storage/taskRecords";
import { openedBranchesAt } from "./pushBranches";

// Intent: the goal, a crewmate pushes to "a branch it declared by opening its
// change from it": that branch in the repository it is in, a contribution's
// fork included, and no branch it only reviewed or of the same name elsewhere
// (docs/forge.md, "Crew git through the app"). Each review here is the one
// open_change or check_change saves.

const TASK = "ab12cd34";
const BRANCH = "inf/adopted";
const HEAD = "beef0057";
const CHART = "https://github.com/octo/chart.git";
const MOVED = "https://github.com/octo/chart-next.git";
// Another host whose repository has the same owner and name.
const OTHER_HOST = "https://octo.ghe.com/octo/chart.git";
const FORK: ContributionRoute = {
  upstream: { id: 101, fullName: "octo/chart", origin: CHART },
  fork: {
    id: 102,
    fullName: "contributor/chart",
    origin: "https://github.com/contributor/chart.git",
  },
  destination: "upstream",
};

/** A task of a project at `origin`, whose host answers pull request 57 from `BRANCH`. */
async function world(origin: string, delivery: Partial<TaskDelivery> = {}) {
  const forge = new FakeForge();
  forge.change = null;
  forge.opened = {
    number: 57,
    url: "https://github.com/octo/chart/pull/57",
    headSha: HEAD,
    title: "fix(chart): keep the last row",
  };
  const { tasks, repos, service } = setup({ forge });
  await insertDirectPrTask(tasks, repos);
  const record = () => {
    const task = tasks.get(TASK);
    if (!task?.repoId) throw new Error("The fixture needs a managed project.");
    return { ...task, repoId: task.repoId };
  };
  const moveTo = (address: string) => repos.configure(record().repoId, { origin: address });
  moveTo(origin);
  seedDelivery(tasks, TASK, delivery);
  return {
    forge,
    tasks,
    service,
    record,
    moveTo,
    open: () =>
      service.publication.open(TASK, {
        title: "fix(chart): keep the last row",
        body: "Keeps the last row of a pasted table.",
        branch: BRANCH,
      }),
    /** check_change with the pull request's number, as the host names its source. */
    review: (
      source: Pick<ForgePull, "headRepo" | "headRepoId">,
      absentChecks?: { headSha: string; evidence: string; localGate: string },
    ) => {
      Object.assign(forge, {
        pull: async (number: number): Promise<ForgePull> => ({
          number,
          state: "open",
          merged: false,
          headSha: HEAD,
          base: "main",
          branch: BRANCH,
          title: "fix(chart): keep the last row",
          readiness: "clean",
          ...source,
        }),
      });
      return service.checkTool.checkForCrew(TASK, {
        pull: 57,
        ...(absentChecks ? { absentChecks } : {}),
      });
    },
    at: (repository: string) =>
      openedBranchesAt(record(), repos.list(), "github.com", `${repository}.git`),
  };
}

it.each([
  {
    name: "the project's own branch",
    delivery: {},
    source: { headRepo: "octo/chart", headRepoId: 101 },
    moves: "octo/chart",
    stays: "contributor/chart",
  },
  {
    name: "a contribution's branch, in its fork",
    delivery: { publicationOrigin: CHART, contribution: FORK },
    source: { headRepo: "contributor/chart", headRepoId: 102 },
    moves: "contributor/chart",
    stays: "octo/chart",
  },
])(
  "names an opened branch only in its own repository, and still once it is reviewed: $name",
  async ({ delivery, source, moves, stays }) => {
    const { open, review, at } = await world(CHART, delivery);
    expect(await open()).toContain("Opened pull request #57");
    expect(at(moves)).toEqual([BRANCH]);
    expect(at(stays)).toEqual([]);
    // As many as the record keeps, so the review the open saved is gone.
    for (let read = 0; read < MERGE_REVIEW_CAP; read += 1)
      expect(await review(source)).toContain("Merge review mr");
    expect(at(moves)).toEqual([BRANCH]);
    expect(at(stays)).toEqual([]);
  },
);

it("names a branch opened at the task's own publication address after its project moves, and reads and merges its change there", async () => {
  const { forge, service, open, review, at, moveTo, record } = await world(CHART, {
    publicationOrigin: CHART,
  });
  moveTo(MOVED);
  expect(await open()).toContain("Opened pull request #57");
  expect(at("octo/chart")).toEqual([BRANCH]);
  expect(at("octo/chart-next")).toEqual([]);
  expect(await service.checkTool.checkForCrew(TASK, {})).toContain("facts: ");
  expect(record().delivery).toMatchObject({ ci: "green", headSha: HEAD });
  forge.states = [];
  expect(
    await review(
      { headRepo: "octo/chart", headRepoId: 101 },
      { headSha: HEAD, evidence: "No workflow runs on this path.", localGate: "The gate passed." },
    ),
  ).toContain("Merge review mr");
  expect(at("octo/chart")).toEqual([BRANCH]);
  expect(at("octo/chart-next")).toEqual([]);
  const reviewed = record().delivery?.checkTarget?.id ?? "";
  expect(await service.reviews.reviewGate(TASK, reviewed)).toBeUndefined();
  expect(await service.merges.merge(TASK)).toMatchObject({ ok: true });
  expect(forge.calls).toContain(`putIn ${BRANCH} ${HEAD}`);
});

it("opens, reads and names nothing at the task's own publication address while its project is at another host", async () => {
  const { forge, service, open, review, at, moveTo, record } = await world(OTHER_HOST, {
    publicationOrigin: CHART,
  });
  const source = { headRepo: "octo/chart", headRepoId: 101 };
  const refusal = "The task's saved project address no longer matches the project's host.";
  expect(await open()).toContain(refusal);
  expect(record().delivery?.mergeReviews ?? []).toEqual([]);
  // The same address with the project back on its host, here at a repository it moved to there.
  moveTo(MOVED);
  expect(await open()).toContain("Opened pull request #57");
  expect(await review(source)).toContain("Merge review mr");
  expect(at("octo/chart")).toEqual([BRANCH]);
  expect(await service.merges.pullState(TASK, 57)).toMatchObject({ number: 57 });
  moveTo(OTHER_HOST);
  const asked = [...forge.calls];
  expect(await open()).toContain(refusal);
  expect(await review(source)).toContain(refusal);
  expect(await service.checkTool.checkForCrew(TASK, {})).toContain(refusal);
  expect(await service.merges.pullState(TASK, 57)).toBeUndefined();
  expect(forge.calls).toEqual(asked);
  expect(at("octo/chart")).toEqual([]);
});

it("names no branch of a pull request only reviewed whose number the project's former address used for an opened one", async () => {
  const { open, review, at, moveTo } = await world(CHART);
  await open();
  expect(at("octo/chart")).toEqual([BRANCH]);
  moveTo(MOVED);
  expect(await review({ headRepo: "octo/chart-next", headRepoId: 201 })).toContain(
    "Merge review mr",
  );
  expect(at("octo/chart-next")).toEqual([]);
  // The project names no working branch at the address it left.
  expect(at("octo/chart")).toEqual([]);
});

it("names a branch opened before its repository was kept once open_change answers again", async () => {
  const { tasks, open, at, record } = await world(CHART);
  await open();
  const { openedFrom: _kept, ...before } = record().delivery?.checkTarget ?? {};
  seedDelivery(tasks, TASK, {
    checkTarget: before as TaskDelivery["checkTarget"],
    mergeReviews: [],
  });
  expect(at("octo/chart")).toEqual([]);
  expect(await open()).toContain("already open");
  expect(at("octo/chart")).toEqual([BRANCH]);
});
