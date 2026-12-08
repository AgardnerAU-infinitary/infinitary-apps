import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { GROUP_ASK } from "../../src/panels/now/words";
import { panelCommandId } from "../../src/shared/keyboard";
import { scratchDir } from "../helpers/scratchDirs";
import { seedRepo } from "./githubStub";
import { launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { expandDock, nowFrame } from "./rails";
import { runFromSearch } from "./windowKeys";

/**
 * A task waiting on someone outside keeps its place in By tag grouping: in
 * its tag's group it lists after the moving and before the queued and
 * backlog rows (INA-101's accepted plan), and the top bar's project pill
 * leaves it out of its working count, which reads exactly the one moving task.
 * Data: one project with the tag bug on an outside wait and on a backlog task, and a moving task. Platforms: any. Shared resources: the app.
 */

function seeded(): string {
  const userDataDir = scratchDir("infinitary-outside-tags-");
  const { repoDir } = seedRepo(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, { id: "repo-harbour", path: repoDir, name: "harbour", key: "HAR", runsOn: null });
  // The pill draws only beside a second project.
  const second = seedRepo(join(userDataDir, "second"));
  seedProject(db, {
    id: "repo-marina",
    path: second.repoDir,
    name: "marina",
    key: "MAR",
    runsOn: null,
  });
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "mar-1",
    repoId: "repo-marina",
    title: "Order the ropes",
    startPolicy: "on-request",
    status: "queued",
  });
  const worktreeDir = join(userDataDir, "worktrees", "tg-out");
  mkdirSync(worktreeDir, { recursive: true });
  seedTask(tasks, {
    id: "tg-out",
    repoId: "repo-harbour",
    title: "Confirm the berth",
    status: "idle",
    worktreeDir,
  });
  const projectId = tasks.get("tg-out")?.projectId ?? "";
  tasks.changeProjectTags({ op: "add", projectId, name: "bug", description: "Tasks about bug." });
  tasks.turns.recordReport("tg-out", {
    text: "Waiting for the harbourmaster.",
    summary: "Waiting for the harbourmaster.",
    declared: {
      workWait: {
        owner: "the harbourmaster",
        observation: "The request went out and no answer has come.",
        cheapestWay: "None: only they can answer.",
        outside: true,
      },
    },
  });
  tasks.replaceTags("tg-out", { names: ["bug"] }, "captain");
  seedTask(tasks, {
    id: "tg-later",
    repoId: "repo-harbour",
    title: "Repaint the buoy",
    startPolicy: "on-request",
    status: "queued",
  });
  tasks.replaceTags("tg-later", { names: ["bug"] }, "captain");
  // Moving work beside the outside wait: a check-back is a live witness the pill counts as
  // working (a saved running flag alone would read idle), so its one working count is this task.
  const movingDir = join(userDataDir, "worktrees", "tg-moving");
  mkdirSync(movingDir, { recursive: true });
  seedTask(tasks, {
    id: "tg-moving",
    repoId: "repo-harbour",
    title: "Caulk the hull",
    status: "idle",
    worktreeDir: movingDir,
  });
  tasks.turns.recordReport("tg-moving", {
    text: "Checking back in an hour.",
    declared: { checkBack: { minutes: 60, waitingFor: "the paint to dry" } },
  });
  db.close();
  return userDataDir;
}

test("an outside wait lists in its tag's group before the backlog row, and the project pill leaves it out of working", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ userDataDir: seeded(), withMockProvider: true });
  try {
    const { app, page } = launched;
    const list = nowFrame(page);
    await expandDock(page, "now");
    await runFromSearch(app, page, panelCommandId("now", GROUP_ASK));
    // The menu opens with focus on By status; ↓ before it has focus would pick the wrong item.
    const menu = list.locator('[role="menu"]');
    await expect(menu.locator('[role="menuitemradio"][aria-checked="true"]:focus')).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(menu).toHaveCount(0);
    await expect(list.locator("[data-now-grouping]")).toHaveAttribute("data-now-grouping", "tag");
    const header = list.locator('[data-now-group-header^="tag:"]').first();
    await expect(header).toHaveCount(1);
    await header.press("ArrowRight");
    await expect(header).toHaveAttribute("aria-expanded", "true");
    const keys = await list
      .locator('[data-now-group^="tag:"] [data-now-row]')
      .evaluateAll((rows) =>
        rows.map((row) => row.getAttribute("data-now-id") ?? row.getAttribute("data-now-row")),
      );
    expect(keys).toEqual(["tg-out", "tg-later"]);
    await expect(page.locator("[data-project-focus-pill]")).toHaveCount(1);
    // Exactly the moving task: counting the outside wait too would read 2, a dropped count none.
    await expect(page.locator('[data-project-focus-pill] [data-pf-count="working"]')).toHaveText(
      "1",
    );
    // The outside wait rests in neither bucket: it adds no idle count either.
    await expect(page.locator('[data-project-focus-pill] [data-pf-count="idle"]')).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
