import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { ProjectMark } from "../../src/shared/projectMarks";
import { scratchDir } from "../helpers/scratchDirs";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { startMockProvider } from "./mockProvider";
import { seedProject } from "./projectSeed";
import { openProject } from "./projects";
import { recordCard } from "./rails";
import { showCard, shownCard } from "./stack";
import { pressKey, pressWindowKey, typeInto, untilFocused } from "./windowKeys";

/**
 * A project's mark on its cards (docs/project-marks.md), from the ask in
 * https://github.com/infinitary-labs/infinitary-apps/issues/3160: "set
 * different colour codes or emojis against a project", the emoji "left of
 * code, right of code, or both", and a color as "a small rounded box of
 * that colour behind the project text". Its three examples are the data.
 *
 * Data: three projects keyed CAP, ILD and TES, each with one decision card.
 * Completion: the key as its card draws it, read after each choice, and
 * again after a restart.
 * Platforms: any; no Mac-only part. Shared resources: none beyond the app.
 */

const PROJECTS = [
  { id: "repo-capmap", name: "capacity-map", key: "CAP", number: 839, title: "Keep which field?" },
  { id: "repo-books", name: "reading-list", key: "ILD", number: 877, title: "Which book is next?" },
  { id: "repo-ferry", name: "harbor-times", key: "TES", number: 234, title: "Ship the timetable?" },
] as const;
const [CAP, ILD, TES] = PROJECTS;

function seeded(marks: Partial<Record<string, ProjectMark>> = {}): string {
  const userDataDir = scratchDir("infinitary-project-marks-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const cards = new CardStore(db);
  for (const { id, name, key, number, title } of PROJECTS) {
    const path = join(userDataDir, name);
    mkdirSync(path);
    seedProject(db, { id, path, name, key, runsOn: null });
    const projectId = tasks.projects.forRepo(id)?.id as string;
    tasks.projects.raiseNextSeq(projectId, number);
    const mark = marks[key];
    if (mark) tasks.changeProjectMark({ projectId, ...mark });
    const task = seedTask(tasks, { id: `t-${key}`, repoId: id, title, status: "idle" });
    cards.upsert({
      id: `card-${key}`,
      title,
      body: "<p>Two choices are ready to compare.</p>",
      author: "crewmate",
      meta: title,
      taskId: task.id,
      priority: 20,
      status: "ready",
      actions: [
        { id: "yes", label: "Approve", default: true },
        { id: "no", label: "Not now" },
      ],
      createdAt: Date.now(),
    });
  }
  db.close();
  return userDataDir;
}

const cardKey = (page: Page, title: string) =>
  shownCard(page, title).locator("[data-card-task-key]");

/** The color behind the project's letters alone, or null where they stand on no box. */
const boxed = (key: Locator) =>
  key.locator('[data-task-key-part="project"]').evaluate((part) => {
    const { backgroundColor, borderRadius } = getComputedStyle(part);
    if (backgroundColor === "rgba(0, 0, 0, 0)") return null;
    return { color: part.getAttribute("data-project-color"), rounded: borderRadius !== "0px" };
  });

async function openMarks(page: Page, app: Parameters<typeof pressWindowKey>[0], id: string) {
  await pressWindowKey(app, ",", ["meta"]);
  await page.locator('[role="tab"][id$="-tab-projects"]').click();
  await openProject(page, id);
  return page.locator("[data-project-marks]");
}

test("a project's emoji and color, chosen from the keyboard, show on its card's key and stay after a restart", async () => {
  const userDataDir = seeded();
  const provider = await startMockProvider();
  let launched = await launchApp({ userDataDir, reuseMockProvider: provider });
  try {
    const { app, page, homeDir } = launched;
    await showCard(page, CAP.title);
    const key = cardKey(page, CAP.title);
    await expect(key).toHaveText("CAP-839");
    expect(await boxed(key)).toBeNull();

    // Words are refused where they were typed, and nothing is saved.
    let marks = await openMarks(page, app, CAP.id);
    const heading = page.locator("[data-project-heading-words]");
    await pressKey(marks.locator("[data-project-emoji-choose]"), "Enter");
    const field = marks.getByRole("textbox");
    await typeInto(field, "ship");
    await page.keyboard.press("Enter");
    await expect(marks.getByText("Enter one emoji.")).toBeVisible();
    await expect(heading).toHaveText("CAP · 1 repository");
    await field.fill("");
    await typeInto(field, "😄", { insert: true });
    await page.keyboard.press("Enter");
    // Focus is back on the button that opened the form, so the next key goes on from there.
    await untilFocused(marks.locator("[data-project-emoji-choose]"));
    await expect(heading).toHaveText("CAP😄 · 1 repository");

    // A new emoji sits on the right, then where each side chosen puts it.
    await leaveSettings(page);
    await expect(key).toHaveText("CAP-839😄");
    for (const [from, arrow, shown] of [
      ["right", "ArrowLeft", "😄CAP-839"],
      ["left", "ArrowLeft", "😄CAP-839😄"],
    ] as const) {
      marks = await openMarks(page, app, CAP.id);
      await pressKey(marks.locator(`input[type="radio"][value="${from}"]`), arrow);
      await leaveSettings(page);
      await expect(key).toHaveText(shown);
    }

    // Five steps right of None is Teal.
    marks = await openMarks(page, app, CAP.id);
    await pressKey(marks.locator('input[type="radio"][value="none"]'), "ArrowRight");
    for (let step = 0; step < 4; step++) await page.keyboard.press("ArrowRight");
    await expect(marks.locator('input[type="radio"][value="teal"]')).toBeChecked();
    await leaveSettings(page);
    await expect.poll(() => boxed(key)).toEqual({ color: "teal", rounded: true });
    // The box is behind the letters alone, and a screen reader still hears the key by itself.
    await expect(key.locator("[data-project-color]")).toHaveText("CAP");
    await expect(key.getByRole("link", { name: "CAP-839", exact: true })).toHaveCount(2);

    await launched.close();
    launched = await launchApp({ userDataDir, homeDir, reuseMockProvider: provider });
    const again = launched.page;
    await showCard(again, CAP.title);
    const kept = cardKey(again, CAP.title);
    await expect(kept).toHaveText("😄CAP-839😄");
    expect(await boxed(kept)).toEqual({ color: "teal", rounded: true });

    marks = await openMarks(again, launched.app, CAP.id);
    await pressKey(marks.locator("[data-project-emoji-remove]"), "Enter");
    await pressKey(marks.locator('input[type="radio"][value="teal"]'), "ArrowLeft");
    for (let step = 0; step < 4; step++) await again.keyboard.press("ArrowLeft");
    await leaveSettings(again);
    await expect(kept).toHaveText("CAP-839");
    await expect.poll(() => boxed(kept)).toBeNull();
  } finally {
    await launched.close();
    await provider.close();
  }
});

test("cards of three projects are told apart by their marks, on the stage, in the list and in a record", async () => {
  const userDataDir = seeded({
    CAP: { color: "teal", emoji: "😄", side: "both" },
    ILD: { emoji: "📖", side: "right" },
    TES: { color: "orange", emoji: "🚢", side: "left" },
  });
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page } = launched;
    const drawn = {
      [CAP.title]: { text: "😄CAP-839😄", box: { color: "teal", rounded: true } },
      [ILD.title]: { text: "ILD-877📖", box: null },
      [TES.title]: { text: "🚢TES-234", box: { color: "orange", rounded: true } },
    };
    for (const [title, { text, box }] of Object.entries(drawn)) {
      await showCard(page, title);
      await expect(cardKey(page, title)).toHaveText(text);
      expect(await boxed(cardKey(page, title))).toEqual(box);
    }

    // Enter on the boxed letters opens the task's record, as it does on a plain key.
    await pressKey(cardKey(page, TES.title).locator('[data-task-key-part="project"]'), "Enter");
    await expect(recordCard(page)).toHaveAttribute("data-task-record", "t-TES");
    await expect(recordCard(page).locator('[data-project-mark="left"]').first()).toHaveText(
      "🚢TES-234",
    );
    await page.keyboard.press("Escape");
    await expect(shownCard(page, TES.title)).toBeVisible();

    await page.locator('[data-card-view-switch] [data-card-view="list"] button').click();
    const list = page.locator("[data-card-list-resting]");
    for (const { text } of Object.values(drawn))
      await expect(list.getByText(text, { exact: true })).toBeVisible();
  } finally {
    await launched.close();
  }
});
