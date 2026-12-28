import { join } from "node:path";
import { BOARD_RECENT_MS } from "@shared/tasks";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import { seedProject } from "../../../src/core/workspace/seedProject";
import type { HomeRead } from "../browserFreshHome";

type Input = { cardId: string; title: string };

export const asked: HomeRead[] = [
  ["inf:cards:thread", ["closed-task-card"]],
  ["inf:cards:past", ["closed-task-card"]],
  ["inf:tasks:keys", [["CAP-839"]]],
];

/** The capacity-map project, marked teal with a smile on both sides, whose one task closed too long ago for the board to list it. */
export default function seed(userDataDir: string, { cardId, title }: Input): void {
  const db = openDatabase(userDataDir);
  try {
    const closedAt = Date.now() - 2 * BOARD_RECENT_MS;
    const tasks = new TaskService({ db, strict: true, now: () => closedAt });
    seedProject(db, {
      id: "repo-capmap",
      name: "capacity-map",
      path: join(userDataDir, "capacity-map"),
      key: "CAP",
      setupKind: "init",
      runsOn: null,
      addedAt: Date.now(),
    });
    const projectId = tasks.projects.forRepo("repo-capmap")?.id as string;
    tasks.projects.raiseNextSeq(projectId, 839);
    tasks.changeProjectMark({ projectId, color: "teal", emoji: "😄", side: "both" });
    const task = seedTask(tasks, {
      id: "t-capmap",
      repoId: "repo-capmap",
      title,
      status: "cancelled",
    });
    const cards = new CardStore(db);
    cards.upsert({
      id: cardId,
      taskId: task.id,
      author: "crewmate",
      meta: title,
      priority: 50,
      title,
      body: "<p>Two fields hold the same figure.</p>",
      status: "ready",
      createdAt: closedAt - 60_000,
      actions: [
        { id: "later", label: "Not now" },
        { id: "keep", label: "Keep it", default: true },
      ],
    });
    cards.resolve(cardId, "keep");
  } finally {
    db.close();
  }
}
