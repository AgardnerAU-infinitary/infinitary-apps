import { join } from "node:path";
import type { ProjectMarkChange } from "@shared/projectMarks";
import { expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { taskProtocolFixture } from "../../../tests/helpers/taskProtocol";
import { openDatabase } from "../storage/db";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { TaskService } from "./taskService";

/**
 * A project's mark as the record keeps it (docs/project-marks.md), from the
 * ask in https://github.com/infinitary-labs/infinitary-apps/issues/3160: a
 * color, an emoji or both per project, the emoji left of the key, right of
 * it or on both sides, and either taken away again.
 */
it("shows each change on the project's own line of the board, keeping the parts it leaves out", async () => {
  const f = taskProtocolFixture();
  try {
    const projectId = f.tasks.get(
      f.tasks.create({ id: "work", title: "Show ferry times", prompt: "", repoId: "r1" }).id,
    )?.projectId as string;
    const markOnBoard = () => f.fresh().projects.find(({ id }) => id === projectId)?.mark;
    const after = (change: Omit<ProjectMarkChange, "projectId">) => {
      f.tasks.changeProjectMark({ projectId, ...change });
      return markOnBoard();
    };
    expect(markOnBoard()).toBeUndefined();
    expect(after({ emoji: "🚢" })).toEqual({ emoji: "🚢", side: "right" });
    expect(after({ side: "left" })).toEqual({ emoji: "🚢", side: "left" });
    expect(after({ color: "orange" })).toEqual({ color: "orange", emoji: "🚢", side: "left" });
    // The side goes with its emoji: the next one starts on the right.
    expect(after({ emoji: null })).toEqual({ color: "orange" });
    expect(after({ emoji: "⛴️" })).toEqual({ color: "orange", emoji: "⛴️", side: "right" });
    f.tasks.changeProjectMark({ projectId, emoji: null });
    expect(after({ color: null })).toBeUndefined();
    // The answer names the first board that carries the change, so a window knows an older one.
    const before = f.fresh().seq;
    const { seq } = f.tasks.changeProjectMark({ projectId, color: "blue" });
    expect(seq).toBeGreaterThan(before);
    expect(f.fresh().seq).toBe(seq);
    // An open window hears of a change without asking again.
    await f.settle();
    f.tasks.changeProjectMark({ projectId, color: "teal" });
    await f.settle();
    expect(JSON.stringify(f.carried().at(-1)?.payload)).toContain('"mark":{"color":"teal"}');
  } finally {
    f.protocol.dispose();
    f.db.close();
  }
});

it("keeps a mark across a restart, and refuses one for a removed project and the personal workspace", () => {
  const dir = scratchDir("infinitary-project-marks-");
  const db = openDatabase(dir);
  seedProject(db, { id: "ferry", path: join(dir, "ferry"), name: "harbor-times", key: "TES" });
  seedProject(db, { id: "own", path: join(dir, "own"), name: "Personal", kind: "personal" });
  const tasks = new TaskService({ db, strict: true });
  const ferry = tasks.projects.forRepo("ferry")?.id as string;
  const own = tasks.projects.forRepo("own")?.id as string;
  tasks.changeProjectMark({ projectId: ferry, color: "blue", emoji: "🚢", side: "both" });
  expect(() => tasks.changeProjectMark({ projectId: own, color: "blue" })).toThrow(
    "Personal is the personal workspace and takes no mark.",
  );
  db.close();

  const reopened = openDatabase(dir);
  const later = new TaskService({ db: reopened, strict: true });
  expect(later.projects.get(ferry)?.mark).toEqual({ color: "blue", emoji: "🚢", side: "both" });
  new RepoRegistry(reopened, dir).unregister("ferry");
  expect(() => later.changeProjectMark({ projectId: ferry, color: null })).toThrow(
    "That project is not here.",
  );
  reopened.close();
});
