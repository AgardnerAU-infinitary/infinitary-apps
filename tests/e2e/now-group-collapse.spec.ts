import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask, type TaskSeed } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { DISCARD_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { promptInput } from "./prompt";
import { expandDock, nowFrame, taskKey } from "./rails";
import { EMIT_CARDS_PROMPT_MARKER, everyCardKind } from "./scenarios/everyCardKind";
import { focusedRegion, focusOn, pressKey, regionAfter } from "./windowKeys";

/**
 * Issue 2211: the Tasks panel's Working and Queued groups collapse as Backlog
 * and Done do, by press and by keys, and a restart finds them as they were
 * left. Waiting on you never folds (pull request 3037's review).
 *
 * Data: a queued task held until next month and a backlog task, seeded; a
 * working task and a task waiting on a card, dispatched through the scripted
 * first mate.
 * Completion: each header's aria-expanded, and its rows leaving and returning.
 * Platforms: any; no Mac-only part. Shared resources: none beyond the app.
 */

const GROUPS = ["working", "queued"] as const;
const WORKING_ASK = "draft the welcome email";

function seeded(): string {
  const userDataDir = scratchDir("infinitary-now-groups-");
  const db = openDatabase(userDataDir);
  let clock = Date.now() - 60 * 60_000;
  const tasks = new TaskService({ db, strict: true, now: () => clock });
  const seed = (value: TaskSeed) => {
    clock += 60_000;
    seedTask(tasks, value);
  };
  seed({
    id: "venue",
    title: "Book the venue for the offsite",
    status: "queued",
    gate: { kind: "at-time", until: Date.now() + 30 * 24 * 60 * 60_000 },
  });
  seed({ id: "icons", title: "Retire the old icons", status: "queued", startPolicy: "on-request" });
  db.close();
  return userDataDir;
}

async function send(page: Page, text: string): Promise<void> {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

test("Working and Queued collapse by press and keys and stay collapsed after a restart; Waiting on you never does", async () => {
  test.setTimeout(240_000);
  const options = {
    userDataDir: seeded(),
    scenarios: [everyCardKind],
    withMockProvider: true,
  };
  let launched = await launchApp(options);
  try {
    let { app, page } = launched;
    const list = () => nowFrame(page);
    const header = (group: string) => list().locator(`[data-now-group-header="${group}"]`);
    const rows = (group: string) => list().locator(`[data-now-group="${group}"] [data-now-row]`);
    const count = (group: string) => list().locator(`[data-now-count="${group}"]`);
    // A press inside the frame: Chromium drops native clicks into a hidden window's frames.
    const press = (group: string) =>
      header(group).evaluate((element) => (element as HTMLElement).click());
    const isOpen = async (group: string) => {
      await expect(header(group)).toHaveAttribute("aria-expanded", "true");
      await expect(rows(group)).toHaveCount(1);
      await expect(count(group)).toHaveText("1");
    };
    const isClosed = async (group: string) => {
      await expect(header(group)).toHaveAttribute("aria-expanded", "false");
      await expect(rows(group)).toHaveCount(0);
      await expect(count(group)).toHaveText("1");
    };

    await test.step("Working and Queued start open; Waiting on you has no fold control", async () => {
      await send(page, `${SPAWN_PROMPT_MARKER} ${WORKING_ASK}`);
      await taskKey(page, WORKING_ASK);
      await waitForFirstmateIdle(page);
      await expandDock(page, "now");
      await send(page, `${SPAWN_PROMPT_MARKER} ${EMIT_CARDS_PROMPT_MARKER}`);
      await expect(rows("waiting")).toHaveCount(1, { timeout: 30_000 });
      await waitForFirstmateIdle(page);
      for (const group of GROUPS) await isOpen(group);
      await expect(header("waiting")).not.toHaveAttribute("aria-expanded", /./);
      await expect(count("waiting")).toHaveCount(0);
    });

    await test.step("a press collapses each to its count, and another opens it", async () => {
      for (const group of GROUPS) {
        await press(group);
        await isClosed(group);
        await press(group);
        await isOpen(group);
      }
    });

    await test.step("by keys: ← collapses from the header, → and Enter open, and Enter collapses", async () => {
      await promptInput(page).click();
      let region = await focusedRegion(page);
      while (region !== "panel:now") region = await regionAfter(app, page, region, "F6");
      const focused = (group: string) => list().locator(`[data-now-group-header="${group}"]:focus`);
      for (const group of GROUPS) {
        await focusOn(header(group));
        await page.keyboard.press("ArrowLeft");
        await isClosed(group);
        await page.keyboard.press("ArrowRight");
        await isOpen(group);
        await page.keyboard.press("Enter");
        await isClosed(group);
        await expect(focused(group)).toHaveCount(1);
        await page.keyboard.press("Enter");
        await isOpen(group);
      }
      await pressKey(header("queued"), "ArrowUp");
      await expect(rows("working").first()).toBeFocused();
      await page.keyboard.press("ArrowLeft");
      await expect(focused("working")).toHaveCount(1);
    });

    await test.step("a search lists the rows of collapsed groups, and leaves them collapsed", async () => {
      for (const group of GROUPS) await press(group);
      await page
        .locator('[data-side-panel="now"]')
        .getByRole("button", { name: "Search tasks" })
        .click();
      const query = list().locator("[data-now-query]");
      await query.fill("venue");
      await expect(rows("queued")).toHaveCount(1);
      await query.fill("");
      for (const group of GROUPS) await isClosed(group);
    });

    await test.step("a focused header that leaves with its last task hands focus to the list", async () => {
      await focusOn(header("working"));
      await expect(header("working")).toBeFocused();
      // Sent from the window's own page, so focus stays on the header.
      await page.evaluate(
        (text) => window.infinitary.conversation.send(text),
        `${DISCARD_PROMPT_MARKER}${WORKING_ASK}`,
      );
      await expect(header("working")).toHaveCount(0, { timeout: 30_000 });
      await expect(list().locator("[data-now-nav]:focus")).toHaveCount(1);
      await waitForFirstmateIdle(page);
    });

    await test.step("a restart keeps what was folded, and then what was opened again", async () => {
      const restart = async () => {
        await launched.close();
        launched = await launchApp(options);
        ({ app, page } = launched);
        await expandDock(page, "now");
      };
      await restart();
      await isClosed("queued");
      await press("queued");
      await isOpen("queued");
      await restart();
      await isOpen("queued");
      await expect(header("backlog")).toHaveAttribute("aria-expanded", "false");
    });
  } finally {
    await launched.close();
  }
});
