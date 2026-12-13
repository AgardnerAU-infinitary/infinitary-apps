import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";
import { noSurfaceProof } from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";

fakeCrewTimersEachTest();

// INF-6536 finding 3: a takeover at the very commit an earlier task's review
// passed carries that pass and its accepted proof, so its crewmate's proof
// at that commit is neither needed nor recorded; at a new commit it records
// its own, as now. A plan recorded first, before anything carried, records
// at that commit as the takeover's first plan, so a task built on a reviewed
// commit plans before its first edit (filed from a task whose pre-edit plan
// was refused there); after a carry, a plan names the carried revision.
describe("a takeover recording proof at the reviewed commit", () => {
  const REVIEWED = "4f1c2b9e8d7a6c5b4a39281706f5e4d3c2b1a098";
  const NEXT = "9e2d1c0b8a7f6e5d4c3b2a1908f7e6d5c4b3a291";
  const PLAN = {
    validation: {
      kind: "plan" as const,
      previousRevision: 0,
      reason: "The Now panel sorts by whose turn it is.",
      scenarios: [],
    },
  };
  const runAt = (head: string) => ({
    validation: {
      kind: "run" as const,
      id: "own-run",
      head,
      scenarioRevision: 1,
      completion: "complete" as const,
      verdict: "no-surface" as const,
      reason: "The branch has no behavior to run.",
      observations: [],
      evidence: [],
    },
  });

  async function takeoverAt(head: string) {
    const crewmate = fakeCrewmate();
    const h = setup(crewmate);
    seedProject(h.db, {
      id: "now-panel",
      name: "now-panel",
      path: scratchDir("infinitary-now-panel-"),
      origin: "https://github.com/octo/now-panel.git",
      delivery: "queue-pr",
    });
    const earned = seedTask(h.tasks, {
      id: "earned01",
      title: "Sort the Now panel",
      status: "idle",
    });
    seedDelivery(h.tasks, earned.id, {
      headSha: REVIEWED,
      reviewVerdict: "pass",
      reviewSha: REVIEWED,
      liveValidation: noSurfaceProof(REVIEWED),
    });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Take over: sort the Now panel",
      intent: intentOf("Sort the Now panel by whose turn it is"),
      repoId: "now-panel",
    });
    await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
    h.tasks.graph.link(earned.id, taskId, "replaced-by", "firstmate");
    vi.mocked(h.workspace.branchHead).mockResolvedValue(head);
    const report = h.specs[0]?.onReport;
    if (!report) throw new Error("the crewmate's report is not bound");
    return { h, taskId, earned, report };
  }

  it("records nothing and says the carried proof stands", async () => {
    const { h, taskId, earned, report } = await takeoverAt(REVIEWED);
    await expect(report("Ran the checks.", undefined, runAt(REVIEWED))).rejects.toThrow(
      `Nothing was recorded: this task now carries the review ${earned.key} passed at this same commit and the proof accepted there`,
    );
    const delivery = h.tasks.get(taskId)?.delivery;
    expect(delivery?.reviewFrom).toMatchObject({ key: earned.key, proof: true });
    expect(delivery?.liveValidation?.plans.map(({ reason }) => reason)).toEqual([
      "The lifecycle fixture's branch contains no running product.",
    ]);
  });

  it("after a carry, records a plan naming the revision the refusal gives, then its own run", async () => {
    const { h, taskId, earned, report } = await takeoverAt(REVIEWED);
    const carriedRevision = noSurfaceProof(REVIEWED).scenarioRevision;
    await expect(report("Ran the checks.", undefined, runAt(REVIEWED))).rejects.toThrow(
      `deliver it as your brief says. To prove scenarios of this task's own at this commit, first record a plan with previousRevision ${carriedRevision};`,
    );
    await report("Planned the checks.", undefined, {
      validation: { ...PLAN.validation, previousRevision: carriedRevision },
    });
    const ownRun = runAt(REVIEWED);
    await report("Ran the checks.", undefined, {
      validation: { ...ownRun.validation, scenarioRevision: carriedRevision + 1 },
    });
    const delivery = h.tasks.get(taskId)?.delivery;
    expect(delivery?.reviewFrom).toMatchObject({ key: earned.key, proof: true });
    expect(delivery?.liveValidation?.scenarioRevision).toBe(carriedRevision + 1);
    expect(delivery?.liveValidation?.runs.map(({ id }) => id)).toEqual(["empty-branch", "own-run"]);
  });

  it("records the takeover's own plan at the reviewed commit and leaves the earlier proof behind", async () => {
    const { h, taskId, report } = await takeoverAt(REVIEWED);
    await report("Planned the checks.", undefined, PLAN);
    expect(
      h.tasks.get(taskId)?.delivery?.liveValidation?.plans.map(({ reason }) => reason),
    ).toEqual(["The Now panel sorts by whose turn it is."]);
    await report("Ran the checks.", undefined, runAt(REVIEWED));
    const delivery = h.tasks.get(taskId)?.delivery;
    expect(delivery?.reviewFrom).toMatchObject({ proof: false });
    expect(delivery?.liveValidation?.runs.map(({ id }) => id)).toEqual(["own-run"]);
  });

  it("records the takeover's own proof at a new commit", async () => {
    const { h, taskId, report } = await takeoverAt(NEXT);
    await report("Planned the checks.", undefined, PLAN);
    const delivery = h.tasks.get(taskId)?.delivery;
    expect(delivery?.reviewFrom).toBeUndefined();
    expect(delivery?.liveValidation?.plans.map(({ reason }) => reason)).toEqual([
      "The Now panel sorts by whose turn it is.",
    ]);
  });
});
