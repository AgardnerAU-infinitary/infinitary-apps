import { join } from "node:path";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { taskProtocolFixture } from "../../../tests/helpers/taskProtocol";
import { openDatabase } from "../storage/db";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";

/**
 * A project a person moved to Inactive, as the record keeps it
 * (docs/project-focus.md, "Inactive projects"), from the ask in
 * https://github.com/infinitary-labs/infinitary-apps/issues/3175: moving
 * either way leaves its folder, tasks and history as they are, and it
 * comes back only when a person says so.
 */
it("shows a move on the project's own line of the board, and tells an open window", async () => {
  const f = taskProtocolFixture();
  try {
    const { id: taskId } = f.tasks.create({
      id: "ferry",
      title: "Show ferry times",
      prompt: "",
      repoId: "r1",
    });
    const projectId = f.tasks.get(taskId)?.projectId as string;
    const onBoard = () => f.fresh().projects.find(({ id }) => id === projectId);
    const before = onBoard();
    expect(before).not.toHaveProperty("inactive");
    await f.settle();
    f.tasks.setProjectInactive(projectId, true);
    expect(onBoard()).toEqual({ ...before, inactive: true });
    await f.settle();
    expect(JSON.stringify(f.carried().at(-1)?.payload)).toContain('"inactive":true');
    f.tasks.setProjectInactive(projectId, false);
    expect(onBoard()).toEqual(before);
  } finally {
    f.protocol.dispose();
    f.db.close();
  }
});

it("keeps a project inactive across a restart and through new work, with its tasks and folder as they were", () => {
  const dir = scratchDir("infinitary-inactive-projects-");
  const db = openDatabase(dir);
  const path = join(dir, "harbor-times");
  seedProject(db, { id: "ferry", path, name: "harbor-times", key: "TES" });
  const tasks = new TaskService({ db, strict: true });
  const id = tasks.projects.forRepo("ferry")?.id as string;
  const kept = seedTask(tasks, {
    id: "t1",
    title: "Fix the tide table",
    repoId: "ferry",
    status: "completed",
  });
  const taskBefore = tasks.get(kept.id);
  tasks.setProjectInactive(id, true);
  expect(tasks.get(kept.id)).toEqual(taskBefore);
  db.close();

  const reopened = openDatabase(dir);
  const later = new TaskService({ db: reopened, strict: true });
  const inactive = () => later.projects.get(id)?.inactiveAt !== undefined;
  expect(inactive()).toBe(true);
  expect(later.get(kept.id)).toMatchObject({ key: "TES-1", title: "Fix the tide table" });
  expect(new RepoRegistry(reopened, dir).get("ferry")?.path).toBe(path);
  // Work that starts there is no reason to move it back: only a person does.
  const added = seedTask(later, {
    id: "t2",
    title: "Add the winter times",
    repoId: "ferry",
    status: "queued",
  });
  expect(added.key).toBe("TES-2");
  expect(inactive()).toBe(true);
  later.setProjectInactive(id, false);
  expect(inactive()).toBe(false);
  reopened.close();
});

it("refuses a removed project, and leaves one in Inactive when it returns to the list", () => {
  const dir = scratchDir("infinitary-inactive-removed-");
  const db = openDatabase(dir);
  seedProject(db, { id: "ferry", path: join(dir, "ferry"), name: "harbor-times", key: "TES" });
  const tasks = new TaskService({ db, strict: true });
  const id = tasks.projects.forRepo("ferry")?.id as string;
  tasks.setProjectInactive(id, true);
  new RepoRegistry(db, dir).unregister("ferry");
  expect(() => tasks.setProjectInactive(id, false)).toThrow("That project is not here.");
  tasks.projects.revive(id, "harbor-times");
  // Only a person's Restore brings it back to the row (the ask in issue 3175).
  expect(tasks.projects.get(id)).toMatchObject({
    archivedAt: null,
    inactiveAt: expect.any(Number),
  });
  tasks.setProjectInactive(id, false);
  expect(tasks.projects.get(id)).not.toHaveProperty("inactiveAt");
  db.close();
});
