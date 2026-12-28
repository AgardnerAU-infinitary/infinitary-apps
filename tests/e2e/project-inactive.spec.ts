import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { resizeWindow } from "./layout";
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

const HISTORY = "Checked chapter two against the library's list.";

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
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "t-thesis",
    title: "Check the references",
    repoId: "repo-3-thesis",
    status: "completed",
  });
  tasks.noteProgress("t-thesis", HISTORY);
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
  page.evaluate(async (history) => {
    const board = await window.infinitary.tasks.board();
    const project = board.projects.find(({ key }) => key === "THN");
    const { activityLog } = await window.infinitary.tasks.detail("t-thesis");
    return {
      inactive: project?.inactive ?? false,
      tasks: board.tasks
        .filter((task) => task.projectId === project?.id)
        .map(({ id, key, title, status }) => ({ id, key, title, status })),
      // The app adds rows of its own, so the seeded one is read by its words.
      history: activityLog
        .flatMap(({ folded, ...row }) => [row, ...(folded ?? [])])
        .filter((row) => JSON.stringify(row).includes(history))
        .map(({ at }) => at),
    };
  }, HISTORY);

/** What a move must leave as it was: the project's folder, and its tasks and their history. */
async function kept(page: Page, userDataDir: string) {
  const folder = join(userDataDir, "thesis-notes");
  const { inactive: _, ...record } = await thesisOnBoard(page);
  return {
    ...record,
    path: await page.evaluate(
      async () =>
        (await window.infinitary.repos.list()).find(({ id }) => id === "repo-3-thesis")?.path,
    ),
    files: readdirSync(folder).map((name) => [name, readFileSync(join(folder, name), "utf8")]),
  };
}

test("a project moves into Inactive and back by keys and by a right-click, keeps its place, folder and tasks, and stays there across a restart", async () => {
  test.setTimeout(180_000);
  const userDataDir = seeded();
  let launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    let { app, page } = launched;
    await expect.poll(async () => (await thesisOnBoard(page)).tasks.length).toBe(1);
    const before = await kept(page, userDataDir);
    expect(before).toMatchObject({
      tasks: [{ id: "t-thesis", key: "THN-1", title: "Check the references" }],
      history: [expect.any(Number)],
      path: join(userDataDir, "thesis-notes"),
      files: [["keep.txt", "mine\n"]],
    });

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
      expect(await kept(page, userDataDir)).toEqual(before);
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
      await expect.poll(async () => (await thesisOnBoard(page)).inactive).toBe(true);
      expect(await kept(page, userDataDir)).toEqual(before);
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
      expect((await thesisOnBoard(page)).inactive).toBe(false);
      expect(await kept(page, userDataDir)).toEqual(before);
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

// The issue's own case: more projects than the row holds, so the dormant ones sit behind +N.
const CROWD = [
  "harbor-times",
  "recipe-box",
  "garden-planner",
  "photo-sorter",
  "budget-sheet",
  "trail-maps",
  "book-club",
  "old-website",
  "thesis-notes",
  "robot-arm",
  "weather-kiosk",
  "wedding-site",
] as const;
const LONG_NAME = `family-archive-${"scanned-letters-and-photographs-".repeat(4)}1950`;

test("in the smallest window, projects behind +N move to Inactive by a press and by keys and come back, and a long name keeps its Restore in the window", async () => {
  test.setTimeout(180_000);
  const userDataDir = scratchDir("infinitary-project-inactive-crowd-");
  const db = openDatabase(userDataDir);
  [...CROWD, LONG_NAME].forEach((name, at) => {
    const path = join(userDataDir, `folder-${at}`);
    mkdirSync(path);
    const id = `repo-${String(at).padStart(2, "0")}`;
    seedProject(db, { id, path, name, key: `P${String.fromCharCode(65 + at)}`, runsOn: null });
  });
  const seeding = new TaskService({ db, strict: true });
  seeding.setProjectInactive(seeding.projects.byKey("PM")?.id as string, true);
  db.close();
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    await resizeWindow(app, page, { width: 960, height: 640 });
    const more = row(page).locator("..").locator("[data-project-focus-more]");
    const behind = (key: string) =>
      page.locator(`[data-project-focus-menu] [data-project-focus-option="${key}"]`);
    const inactiveKeys = () =>
      page.evaluate(async () =>
        (await window.infinitary.tasks.board()).projects
          .filter((project) => project.inactive)
          .map(({ key }) => key),
      );
    await pressWindowKey(app, "p", ["meta", "shift"]);
    await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "1" }));

    await test.step("a right-click on a line behind +N moves that project", async () => {
      await more.click();
      await behind("PK").click({ button: "right" });
      await page
        .getByRole("menu", { name: "weather-kiosk", exact: true })
        .getByRole("menuitem", { name: m.shellProjectMoveInactive() })
        .click();
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "2" }));
      expect(await inactiveKeys()).toEqual(["PK", "PM"]);
    });

    await test.step("I on the next line moves it too, and focus stays among the rest", async () => {
      await expect(behind("PL")).toBeFocused();
      await page.keyboard.press("i");
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "3" }));
      expect(await inactiveKeys()).toEqual(["PK", "PL", "PM"]);
      await expect(behind("PJ")).toBeFocused();
    });

    await test.step("the list is one Tab stop, and the long name wraps inside the window", async () => {
      await page.keyboard.press("Escape");
      await pressKey(group(page), "ArrowDown");
      await expect(list(page).locator('[data-project-focus-option="PK"]')).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.locator("[data-project-focus-fold]")).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      await expect(list(page).locator('[data-project-focus-option="PK"]')).toBeFocused();
      for (const held of [
        list(page),
        list(page).locator('[data-project-focus-option="PM"]'),
        restore(page, LONG_NAME),
      ])
        await expect(held).toBeInViewport({ ratio: 1 });
      const name = list(page).locator('[data-project-focus-option="PM"]');
      expect(await name.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    });

    await test.step("Restore takes the pressed project out of Inactive, and it opens from the row again", async () => {
      await restore(page, "weather-kiosk").click();
      await expect(group(page)).toHaveText(m.shellProjectInactive({ count: "2" }));
      expect(await inactiveKeys()).toEqual(["PL", "PM"]);
      await page.keyboard.press("Escape");
      await more.click();
      await behind("PK").click();
      await expect(page.locator("[data-project-focus-pill]")).toContainText("weather-kiosk");
    });
  } finally {
    await launched.close();
  }
});
