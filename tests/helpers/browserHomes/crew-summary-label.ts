import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { HomeRead } from "../browserFreshHome";

type Input = { crew: number };

const MOST = 6;

const crewId = (index: number) => `label-crew-${index}`;

/** Each crewmate's task record, read when a summary opens. */
export const asked: HomeRead[] = Array.from({ length: MOST }, (_, i) => [
  "inf:tasks:detail",
  [crewId(i)],
]);

export default function seed(userDataDir: string, { crew }: Input): void {
  if (crew > MOST) throw new Error(`The crew-summary-label home reads at most ${MOST} crew`);
  const db = openDatabase(userDataDir);
  try {
    const tasks = new TaskService({ db, strict: true });
    for (let i = 0; i < crew; i++) {
      // A real idle task has a workspace, or boot starts it again.
      const worktreeDir = join(userDataDir, "crew", String(i));
      mkdirSync(worktreeDir, { recursive: true });
      seedTask(tasks, {
        id: crewId(i),
        title: `Label crew ${i}`,
        status: "idle",
        model: { provider: "anthropic", id: "claude-opus-5-5" },
        worktreeDir,
        outcome: "Fixture crew is waiting for the captain.",
        createdAt: Date.now() + i,
      });
    }
  } finally {
    db.close();
  }
}
