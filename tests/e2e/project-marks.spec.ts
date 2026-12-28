import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { type Browser, chromium, expect, type Locator, type Page, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { contrast } from "../../src/shared/colorThemes";
import type { ProjectMark } from "../../src/shared/projectMarks";
import { claimedPort } from "../helpers/claimedPort";
import { scratchDir } from "../helpers/scratchDirs";
import { leaveSettings } from "./handoverCards";
import { launchApp } from "./launch";
import { startMockProvider } from "./mockProvider";
import { pairTab } from "./pairedBrowser";
import { seedProject } from "./projectSeed";
import { projectLine } from "./projects";
import { recordCard } from "./rails";
import { showCard, shownCard } from "./stack";
import { setThemeViaSettings } from "./theme";
import { commandSearch, pressKey, pressWindowKey, typeInto, untilFocused } from "./windowKeys";

/**
 * A project's mark on its cards (docs/project-marks.md), from the ask in
 * https://github.com/infinitary-labs/infinitary-apps/issues/3160: "set
 * different colour codes or emojis against a project", the emoji "left of
 * code, right of code, or both", and a color as "a small rounded box of
 * that colour behind the project text". Its three examples are the data.
 *
 * Data: projects keyed CAP, ILD and TES, and QRY, which is never marked,
 * each with one decision card; the narrow browser's ILD holds two
 * repositories.
 * Completion: the key as its card draws it, read after each choice, and
 * again after a restart.
 * Platforms: any; no Mac-only part. Shared resources: none beyond the app.
 */

const PROJECTS = [
  { id: "repo-capmap", name: "capacity-map", key: "CAP", number: 839, title: "Keep which field?" },
  { id: "repo-books", name: "reading-list", key: "ILD", number: 877, title: "Which book is next?" },
  { id: "repo-ferry", name: "harbor-times", key: "TES", number: 234, title: "Ship the timetable?" },
  { id: "repo-quarry", name: "quarry-log", key: "QRY", number: 51, title: "Close the north pit?" },
] as const;
const [CAP, ILD, TES, QRY] = PROJECTS;
/** The second repository of ILD's project, where a test asks for one. */
const SECOND = { id: "repo-shelves", name: "shelf-labels" };

function seeded(marks: Partial<Record<string, ProjectMark>> = {}, second = false): string {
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
    if (second && id === ILD.id) {
      const shelves = join(userDataDir, SECOND.name);
      mkdirSync(shelves);
      seedProject(db, { ...SECOND, path: shelves, runsOn: null, project: projectId });
    }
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

/** Teal and orange in red, green and blue, and how much of each the box lays over what is behind it. */
const TEAL = [15, 181, 166];
const ORANGE = [245, 130, 32];
const TINT = { dark: 0.38, light: 0.3 };

/**
 * What the key paints: the box behind its project's letters as red, green,
 * blue and opacity, or null for none, whether its corners are round, what is
 * painted behind the number, and the letters' contrast over the box as it
 * lies on everything under it.
 */
async function painted(key: Locator) {
  const { box, rounded, number, words, under } = await key
    .locator('[data-task-key-part="project"]')
    .first()
    .evaluate((part) => {
      const read = (color: string): number[] => {
        const parts = (color.match(/[\d.]+/g) ?? []).map(Number);
        const scale = color.startsWith("color(srgb") ? 255 : 1;
        const [r = 0, g = 0, b = 0, a = 1] = parts;
        return [r * scale, g * scale, b * scale, a];
      };
      const behind = (node: Element | null) => (node ? getComputedStyle(node).backgroundColor : "");
      const under: number[][] = [];
      for (let node = part.parentElement; node; node = node.parentElement) {
        const layer = read(behind(node));
        if (layer[3]) under.push(layer);
        if (layer[3] === 1) break;
      }
      const style = getComputedStyle(part);
      return {
        box: read(style.backgroundColor),
        rounded: Number.parseFloat(style.borderRadius) > 0,
        number: read(
          behind(part.parentElement?.querySelector('[data-task-key-part="number"]') ?? null),
        ),
        words: read(style.color),
        under,
      };
    });
  const over = (top: number[], base: number[]) =>
    base.slice(0, 3).map((c, i) => c * (1 - (top[3] ?? 1)) + (top[i] ?? 0) * (top[3] ?? 1));
  const hex = (rgb: number[]) =>
    `#${rgb
      .slice(0, 3)
      .map((c) => Math.round(c).toString(16).padStart(2, "0"))
      .join("")}`;
  const ground = over(
    box,
    under.reduceRight((base, layer) => over(layer, base), [0, 0, 0]),
  );
  return {
    box: box[3] ? [...box.slice(0, 3).map(Math.round), box[3]] : null,
    rounded,
    numberBare: number[3] === 0,
    contrast: contrast(hex(words), hex(ground)),
  };
}

/** The key's letters stand on a small rounded box of `color`, the number on none, and both themes keep the letters readable. */
async function expectBox(key: Locator, color: number[] | null, theme: "dark" | "light" = "dark") {
  await expect.poll(async () => (await painted(key)).box).toEqual(color && [...color, TINT[theme]]);
  const { rounded, numberBare, contrast: read } = await painted(key);
  expect(numberBare).toBe(true);
  if (color) expect(rounded).toBe(true);
  expect(read).toBeGreaterThanOrEqual(4.5);
}

/** Presses Tab, or ⇧Tab, until `target` holds focus, as a person walks there. */
async function tabTo(target: Locator, key: "Tab" | "Shift+Tab" = "Tab") {
  const page = target.page();
  await expect(target).toBeVisible();
  const reached = () =>
    target.evaluate((node) => node.ownerDocument.activeElement === node).catch(() => false);
  for (let presses = 0; presses < 40 && !(await reached()); presses++)
    await page.keyboard.press(key);
  await untilFocused(target);
}

/** Opens a project's page in Settings with keys alone, from anywhere in the window. */
async function walkToMarks(page: Page, app: Parameters<typeof pressWindowKey>[0], id: string) {
  await pressWindowKey(app, ",", ["meta"]);
  const tabs = page.locator("[data-settings-tab]");
  const projects = page.locator('[data-settings-tab="projects"]');
  await expect(projects).toBeVisible();
  await tabTo(page.locator('[data-settings-tab][aria-selected="true"]'));
  const count = await tabs.count();
  for (let step = 0; step < count; step++) {
    if ((await projects.getAttribute("aria-selected")) === "true") break;
    await page.keyboard.press("ArrowDown");
  }
  await untilFocused(projects);
  await tabTo(projectLine(page, id).getByRole("button"));
  await page.keyboard.press("Enter");
  return page.locator("[data-project-marks]");
}

/** Finds a project's color and emoji by words, as a person who knows neither page does. */
async function findMarks(page: Page, app: Parameters<typeof pressWindowKey>[0], words: string) {
  const search = commandSearch(page);
  await pressWindowKey(app, "k", ["meta"]);
  await untilFocused(search.field);
  await typeInto(search.field, words);
  const row = search.dialog.locator('[data-command-setting^="mark:"]');
  await expect(row).toHaveCount(1);
  for (let step = await search.rows.count(); step > 0; step--) {
    if ((await row.getAttribute("aria-selected")) === "true") break;
    await page.keyboard.press("ArrowDown");
  }
  await expect(row).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  const marks = page.locator("[data-project-marks]");
  await untilFocused(colors(marks).locator("input:checked"));
  return marks;
}

const colors = (marks: Locator) => marks.locator('[data-project-mark-row="color"]');
const sides = (marks: Locator) =>
  marks.locator('[data-project-mark-row="emoji"]').getByRole("radiogroup");

test("a project's emoji and color, chosen from the keyboard, show on its card's key and stay after a restart", async () => {
  const userDataDir = seeded();
  const provider = await startMockProvider();
  let launched = await launchApp({ userDataDir, reuseMockProvider: provider });
  try {
    const { app, page, homeDir } = launched;
    await showCard(page, CAP.title);
    const key = cardKey(page, CAP.title);
    await expect(key).toHaveText("CAP-839");
    await expectBox(key, null);

    // Words are refused where they were typed, and nothing is saved.
    let marks = await walkToMarks(page, app, CAP.id);
    const heading = page.locator("[data-project-heading-words]");
    const choose = marks.locator("[data-project-emoji-choose]");
    await tabTo(choose);
    await page.keyboard.press("Enter");
    const field = marks.getByRole("textbox");
    await typeInto(field, "ship");
    await page.keyboard.press("Enter");
    await expect(marks.getByText("Enter one emoji.")).toBeVisible();
    await expect(heading).toHaveText("CAP · 1 repository");
    await field.fill("");
    await typeInto(field, "😄", { insert: true });
    await page.keyboard.press("Enter");
    // Focus is back on the button that opened the form, so the next key goes on from there.
    await untilFocused(choose);
    await expect(heading).toHaveText("CAP😄 · 1 repository");

    // Escape puts the form away with another emoji typed: the page stays, and so does the choice.
    await page.keyboard.press("Enter");
    await typeInto(field, "🚢", { insert: true });
    await page.keyboard.press("Escape");
    await expect(field).toHaveCount(0);
    await untilFocused(choose);
    await expect(heading).toHaveText("CAP😄 · 1 repository");

    // A new emoji sits on the right, then where each side chosen puts it.
    await leaveSettings(page);
    await expect(key).toHaveText("CAP-839😄");
    for (const [side, shown] of [
      ["left", "😄CAP-839"],
      ["both", "😄CAP-839😄"],
    ] as const) {
      marks = await findMarks(page, app, "capacity emoji");
      await tabTo(sides(marks).locator("input:checked"));
      await page.keyboard.press("ArrowLeft");
      await expect(sides(marks).locator(`input[value="${side}"]`)).toBeChecked();
      await leaveSettings(page);
      await expect(key).toHaveText(shown);
    }

    // Five steps right of None is Teal.
    marks = await findMarks(page, app, "capacity color");
    for (let step = 0; step < 5; step++) await page.keyboard.press("ArrowRight");
    await expect(colors(marks).locator('input[value="teal"]')).toBeChecked();
    await leaveSettings(page);
    await expectBox(key, TEAL);
    // The box is behind the letters alone, and a screen reader still hears the key by itself.
    await expect(key.locator("[data-project-color]")).toHaveText("CAP");
    await expect(key.getByRole("link", { name: "CAP-839", exact: true })).toHaveCount(2);
    await setThemeViaSettings(page, "light");
    await expectBox(key, TEAL, "light");

    await launched.close();
    launched = await launchApp({ userDataDir, homeDir, reuseMockProvider: provider });
    const again = launched.page;
    await showCard(again, CAP.title);
    const kept = cardKey(again, CAP.title);
    await expect(kept).toHaveText("😄CAP-839😄");
    await expectBox(kept, TEAL, "light");

    // Settings opens on what was kept, and takes both away.
    marks = await walkToMarks(again, launched.app, CAP.id);
    await expect(colors(marks).locator("input:checked")).toHaveValue("teal");
    await expect(sides(marks).locator("input:checked")).toHaveValue("both");
    await expect(marks.locator("[data-project-emoji-glyph]").first()).toHaveText("😄");
    await tabTo(colors(marks).locator("input:checked"));
    for (let step = 0; step < 5; step++) await again.keyboard.press("ArrowLeft");
    await tabTo(marks.locator("[data-project-emoji-remove]"));
    await again.keyboard.press("Enter");
    await untilFocused(marks.locator("[data-project-emoji-choose]"));
    await leaveSettings(again);
    await expect(kept).toHaveText("CAP-839");
    await expectBox(kept, null);
  } finally {
    await launched.close();
    await provider.close();
  }
});

test("cards of four projects are told apart by their marks, on the stage, in the list and in a record", async () => {
  const userDataDir = seeded({
    CAP: { color: "teal", emoji: "😄", side: "both" },
    ILD: { emoji: "📖", side: "right" },
    TES: { color: "orange", emoji: "🚢", side: "left" },
  });
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page } = launched;
    const drawn = [
      { title: CAP.title, text: "😄CAP-839😄", box: TEAL },
      { title: ILD.title, text: "ILD-877📖", box: null },
      { title: TES.title, text: "🚢TES-234", box: ORANGE },
      { title: QRY.title, text: "QRY-51", box: null },
    ];
    for (const { title, text, box } of drawn) {
      await showCard(page, title);
      await expect(cardKey(page, title)).toHaveText(text);
      await expectBox(cardKey(page, title), box);
    }

    // Enter on the boxed letters opens the task's record, as it does on a plain key.
    await showCard(page, TES.title);
    await pressKey(cardKey(page, TES.title).locator('[data-task-key-part="project"]'), "Enter");
    await expect(recordCard(page)).toHaveAttribute("data-task-record", "t-TES");
    await expect(recordCard(page).locator('[data-project-mark="left"]').first()).toHaveText(
      "🚢TES-234",
    );
    await page.keyboard.press("Escape");
    await expect(shownCard(page, TES.title)).toBeVisible();

    // Each row of the list holds its own project's key, in both themes.
    for (const theme of ["dark", "light"] as const) {
      await setThemeViaSettings(page, theme);
      if (theme === "dark")
        await page.locator('[data-card-view-switch] [data-card-view="list"] button').click();
      const rows = page.locator("[data-card-list-resting]").getByRole("option");
      await expect(rows).toHaveCount(4);
      for (const { title, text, box } of drawn) {
        const row = rows.filter({ hasText: title });
        await expect(row.getByText(text, { exact: true })).toBeVisible();
        await expect(row.locator("[data-project-emoji]")).toHaveCount(
          [...text].filter((one) => /\p{Extended_Pictographic}/u.test(one)).length,
        );
        await expectBox(row, box, theme);
      }
    }
  } finally {
    await launched.close();
  }
});

test("a browser as narrow as a phone sets the mark of a project of two repositories", async () => {
  const userDataDir = seeded({}, true);
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_BROWSER_DOOR_PORT: String(await claimedPort()) },
  });
  let browser: Browser | undefined;
  try {
    browser = await chromium.launch();
    const tab = await browser.newPage({ viewport: { width: 393, height: 852 } });
    await pairTab(launched.page, tab);
    const gear = tab.locator("button[data-phone-settings]");
    await pressKey(gear, "Enter");
    const sheet = tab.locator('[data-phone-sheet="settings"]');
    await tabTo(sheet.locator('[data-phone-open="projects"]'));
    await tab.keyboard.press("Enter");
    await tabTo(sheet.locator(`[data-phone-open="${SECOND.id}"]`));
    await tab.keyboard.press("Enter");

    // The rows name the project the two repositories share.
    const marks = sheet.locator("[data-project-marks]");
    await expect(sheet.getByText("reading-list, whole project", { exact: true })).toBeVisible();
    await tabTo(colors(marks).locator("input:checked"));
    for (let step = 0; step < 2; step++) await tab.keyboard.press("ArrowRight");
    await expect(colors(marks).locator('input[value="orange"]')).toBeChecked();
    const choose = marks.locator("[data-project-emoji-choose]");
    await tabTo(choose);
    await tab.keyboard.press("Enter");
    await tab.keyboard.press("Escape");
    // Escape puts the form away and leaves its page open.
    await untilFocused(choose);
    await tab.keyboard.press("Enter");
    await typeInto(marks.getByRole("textbox"), "📖", { insert: true });
    await tab.keyboard.press("Enter");
    await expect(sides(marks).locator("input:checked")).toHaveValue("right");

    // Another window moves this repository: the rows left open are its new project's, unmarked.
    await launched.page.evaluate(
      ([repo, project]) => window.infinitary.repos.move([repo], project),
      [SECOND.id, "CAP"] as const,
    );
    await expect(sheet.getByText("capacity-map, whole project", { exact: true })).toBeVisible();
    await expect(colors(marks).locator("input:checked")).toHaveValue("none");
    await tabTo(colors(marks).locator("input:checked"));
    for (let step = 0; step < 5; step++) await tab.keyboard.press("ArrowRight");
    await expect(colors(marks).locator('input[value="teal"]')).toBeChecked();
    await tab.locator("[data-phone-done]").click();

    // The tab's card and the first mate's own window both show it, on a task of the other repository.
    for (const page of [tab, launched.page]) {
      if (page === launched.page) await leaveSettings(page);
      await showCard(page, ILD.title);
      await expect(cardKey(page, ILD.title)).toHaveText("ILD-877📖");
      await expectBox(cardKey(page, ILD.title), ORANGE);
      await showCard(page, CAP.title);
      await expect(cardKey(page, CAP.title)).toHaveText("CAP-839");
      await expectBox(cardKey(page, CAP.title), TEAL);
    }
  } finally {
    await browser?.close();
    await launched.close();
  }
});
