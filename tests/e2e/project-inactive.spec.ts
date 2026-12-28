import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { seedProject } from "./projectSeed";
import { openProject } from "./projects";
import { pressKey, pressWindowKey } from "./windowKeys";

/**
 * Inactive projects (docs/project-focus.md, "Inactive projects"), from the
 * ask in https://github.com/infinitary-labs/infinitary-apps/issues/3175: with
 * many projects the row is hard to read, so a person moves the dormant ones
 * into a folded Inactive (n) at its end and restores them there. Nothing
 * but their own press moves one, and its folder and tasks stay.
 *
 * Data: four projects kept on this computer, one task done in thesis-notes.
 * Completion: the pills the row draws and the group's count, read after each
 * move, and again after a restart.
 * Platforms: any; no Mac-only part. Shared resources: none beyond the app.
 */

// Projects made in one millisecond list by id, so the ids sort as they are seeded.
const PROJECTS = [
  { id: "repo-1-ferry", name: "harbor-times", key: "TES" },
  { id: "repo-2-books", name: "reading-list", key: "ILD" },
  { id: "repo-3-thesis", name: "thesis-notes", key: "THN" },
  { id: "repo-4-quiz", name: "quiz-night", key: "QUI" },
] as const;

function seeded(): string {
  const userDataDir = scratchDir("infinitary-project-inactive-");
  const db = openDatabase(userDataDir);
  PROJECTS.forEach(({ id, name, key }, at) => {
    const path = join(userDataDir, name);
    mkdirSync(path);
    // e2e-fixture: input -- the person's own file, which a move must leave where it is
    writeFileSync(join(path, "keep.txt"), "mine\n");
    seedProject(db, { id, path, name, key, runsOn: null, addedAt: 1_000 + at });
  });
  seedTask(new TaskService({ db, strict: true }), {
    id: "t-thesis",
    title: "Check the references",
    repoId: "repo-3-thesis",
    status: "completed",
  });
  db.close();
  return userDataDir;
}

const row = (page: Page): Locator => page.locator("[data-project-focus-row]");
const pillOf = (page: Page, key: string): Locator =>
  row(page).locator(`[data-project-focus-option="${key}"]`);
const group = (page: Page): Locator => page.locator("[data-project-focus-inactive]");
const list = (page: Page): Locator =>
  page.getByRole("dialog", { name: m.shellProjectInactiveList(), exact: true });
const restore = (page: Page, name: string): Locator =>
  list(page).getByRole("button", { name: m.shellProjectRestoreNamed({ name }), exact: true });

/** The projects with a pill of their own in the open row, in its order. */
const inRow = (page: Page): Promise<(string | null)[]> =>
  row(page)
    .getByRole("radio")
    .evaluateAll((pills) =>
      pills
        .map((pill) => pill.getAttribute("data-project-focus-option"))
        .filter((k) => k !== "all"),
    );
const thesisOnBoard = (page: Page) =>
  page.evaluate(async () => {
    const board = await window.infinitary.tasks.board();
    const project = board.projects.find(({ key }) => key === "THN");
    return {
      inactive: project?.inactive ?? false,
      tasks: board.tasks
        .filter((task) => task.projectId === project?.id)
        .map(({ key, title, status }) => ({ key, title, status })),
    };
  });

test("a project moves into Inactive and back by keys and by a right-click, keeps its place, folder and tasks, and stays there across a restart", async () => {
  test.setTimeout(180_000);
  const userDataDir = seeded();
  let launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    let { app, page } = launched;
    await expect.poll(async () => (await thesisOnBoard(page)).tasks.length).toBe(1);
    const { tasks } = await thesisOnBoard(page);

    await test.step("I on a project's pill moves it, and focus goes to the next pill", async () => {
      await pressWindowKey(app, "p", ["meta", "shift"]);
      await expect(pillOf(page, "all")).toBeFocused();
      await expect(group(page)).toHaveCount(0);
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect(pillOf(page, "THN")).toBeFocused();
      await page.keyboard.press("i");
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "1" }));
      await expect.poll(() => inRow(page)).toEqual(["TES", "ILD", "QUI"]);
      await expect(pillOf(page, "QUI")).toBeFocused();
    });

    await test.step("a right-click's Move to Inactive moves another, and the row stays open", async () => {
      await pillOf(page, "TES").click({ button: "right" });
      await page
        .getByRole("menu", { name: "harbor-times", exact: true })
        .getByRole("menuitem", { name: m.shellProjectMoveInactive() })
        .click();
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "2" }));
      await expect.poll(() => inRow(page)).toEqual(["ILD", "QUI"]);
      await page.keyboard.press("Escape");
      await expect(row(page)).toHaveCount(0);
    });

    await test.step("both stay inactive after a restart, with the task and the folder as they were", async () => {
      await launched.close();
      launched = await launchApp({ userDataDir, withMockProvider: true });
      ({ app, page } = launched);
      await expect.poll(() => thesisOnBoard(page)).toEqual({ inactive: true, tasks });
      expect(existsSync(join(userDataDir, "thesis-notes", "keep.txt"))).toBe(true);
      await pressWindowKey(app, "p", ["meta", "shift"]);
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "2" }));
      expect(await inRow(page)).toEqual(["ILD", "QUI"]);
    });

    await test.step("a name in the list focuses the window on it and leaves it inactive", async () => {
      await pressKey(group(page), "ArrowDown");
      await expect(list(page).locator('[data-project-focus-option="TES"]')).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await expect(list(page).locator('[data-project-focus-option="THN"]')).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("[data-project-focus-pill]")).toContainText("thesis-notes");
      expect((await thesisOnBoard(page)).inactive).toBe(true);
      await pressWindowKey(app, "p", ["meta", "shift"]);
      await expect(group(page)).toBeFocused();
    });

    await test.step("Restore brings each back to its own place, by keys and by a press, and the group leaves with the last", async () => {
      await page.keyboard.press("ArrowDown");
      await expect(list(page).locator('[data-project-focus-option="THN"]')).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect(restore(page, "thesis-notes")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect.poll(() => inRow(page)).toEqual(["ILD", "THN", "QUI"]);
      await expect(restore(page, "harbor-times")).toBeFocused();
      await restore(page, "harbor-times").click();
      await expect.poll(() => inRow(page)).toEqual(["TES", "ILD", "THN", "QUI"]);
      await expect(group(page)).toHaveCount(0);
      await expect(pillOf(page, "TES")).toBeFocused();
      expect(await thesisOnBoard(page)).toEqual({ inactive: false, tasks });
    });

    await test.step("the project's page in Settings moves it too, and the row follows", async () => {
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page.getByRole("tab", { name: "Projects", exact: true }).click();
      const line = (await openProject(page, "repo-4-quiz")).locator("[data-project-activity]");
      const press = (name: string) => line.getByRole("button", { name, exact: true }).click();
      await press(m.shellProjectMoveInactive());
      await expect(line).toHaveAttribute("data-project-activity", "inactive");
      await press(m.shellProjectRestore());
      await expect(line).toHaveAttribute("data-project-activity", "active");
      await press(m.shellProjectMoveInactive());
      await expect(line).toContainText(m.settingsProjectsInactive());
      await leaveSettings(page);
      await pressWindowKey(app, "p", ["meta", "shift"]);
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "1" }));
      expect(await inRow(page)).toEqual(["TES", "ILD", "THN"]);
    });
  } finally {
    await launched.close();
  }
});
