import { expect, type Page, test } from "@playwright/test";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { dockSummaryParts, expandDock, nowFrame, nowRowGroup } from "./rails";
import {
  CLOCK_WAIT_TITLE,
  OUTSIDE_WAIT_ANSWER,
  OUTSIDE_WAIT_DECISION,
  OUTSIDE_WAIT_PROMPT,
  OUTSIDE_WAIT_TITLE,
  outsideWait,
} from "./scenarios/outsideWait";
import { pressKey } from "./windowKeys";

/**
 * Tasks lists a started task only someone outside can move in its own
 * Waiting on others group (INA-101's accepted plan, scope outside). The
 * captain's words have the Firstmate start a crewmate that reports a wait
 * on the caterer. The group starts folded with its count between the
 * groups the task is no longer in; Working lists no row and no sub-line for
 * it; → opens the header, ↓ reaches the row, ← goes back to the header and
 * ← again folds it; typed search words open the fold and clearing them
 * folds it again; the collapsed rail counts the clock wait as working and leaves
 * the outside wait out; when the wait ends under the focused header, focus moves to a stop in the list.
 * Data: two scripted crewmates, one waiting on the caterer and one on a clock.
 * Platforms: any. Shared resources: the app.
 */

/** Has the Firstmate start both crewmates and returns the caterer task's id once both wait. */
async function startOutsideWait(page: Page): Promise<string> {
  const input = promptInput(page);
  await input.fill(OUTSIDE_WAIT_PROMPT);
  await input.press("Enter");
  let id = "";
  await expect
    .poll(
      async () => {
        const board = await page.evaluate(() => window.infinitary.tasks.board());
        const task = board.tasks.find((one) => one.title === OUTSIDE_WAIT_TITLE);
        const clock = board.tasks.find((one) => one.title === CLOCK_WAIT_TITLE);
        id =
          task?.workPosture?.outside && clock?.workPosture?.reason === "timed-wait" ? task.id : "";
        return id;
      },
      { timeout: 60_000 },
    )
    .not.toBe("");
  await waitForFirstmateIdle(page);
  return id;
}

test("a task waiting on a person outside lists in its own folded group, opened and folded by keys and search", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ withMockProvider: true, scenarios: [outsideWait] });
  try {
    const { app, page } = launched;
    const list = nowFrame(page);
    const id = await startOutsideWait(page);
    await test.step("the collapsed rail counts the clock wait as working and leaves the outside wait out", async () => {
      await expandDock(page, "now");
      await page
        .locator('[data-side-panel="now"]')
        .getByRole("button", { name: "Collapse Tasks" })
        .click();
      await expect.poll(() => dockSummaryParts(page, "now")).toEqual(["0 waiting", "1 working"]);
    });
    await expandDock(page, "now");

    const header = list.locator('[data-now-group-header="others"]');
    const rows = list.locator('[data-now-group="others"] [data-now-row]');
    await test.step("the group starts folded with its count, and Working keeps no row or sub-line for it", async () => {
      await expect(header).toHaveAttribute("aria-expanded", "false");
      await expect(header.locator("[data-now-count]")).toHaveText("1");
      await expect(rows).toHaveCount(0);
      await expect(list.locator('[data-now-group="working"] [data-now-row]')).toHaveCount(1);
      await expect(list.locator('[data-now-group="working"] [data-now-row]')).toContainText(
        CLOCK_WAIT_TITLE,
      );
      await expect(list.locator('[data-now-subline="others"]')).toHaveCount(0);
    });

    await test.step("→ opens the header, ↓ reaches the row, ← returns to the header and ← folds it", async () => {
      await pressKey(header, "ArrowRight");
      await expect(header).toHaveAttribute("aria-expanded", "true");
      await expect(rows).toHaveCount(1);
      await expect(list.locator('[data-now-subline="others"]')).toHaveCount(0);
      await page.keyboard.press("ArrowDown");
      await expect(list.locator(`[data-now-nav="row:${id}"]:focus`)).toHaveCount(1);
      await page.keyboard.press("ArrowLeft");
      await expect(list.locator('[data-now-nav="group:others"]:focus')).toHaveCount(1);
      await page.keyboard.press("ArrowLeft");
      await expect(header).toHaveAttribute("aria-expanded", "false");
      await expect(rows).toHaveCount(0);
    });

    await test.step("typed search words open the fold, and clearing them folds it again", async () => {
      await page
        .locator('[data-side-panel="now"] header')
        .getByRole("button", { name: "Search tasks" })
        .click();
      const query = list.locator("[data-now-query]");
      await query.fill("caterer");
      await expect(header).toHaveAttribute("aria-expanded", "true");
      await expect(rows).toHaveCount(1);
      if (test.info().repeatEachIndex === 0 && process.env.INFINITARY_TASK_EVIDENCE_DIR) {
        await heroShot(app, page, {
          dir: process.env.INFINITARY_TASK_EVIDENCE_DIR,
          region: page.locator('[data-side-panel="now"]'),
          name: "waiting-on-others-own-group",
        });
      }
      await query.fill("");
      await expect(header).toHaveAttribute("aria-expanded", "false");
    });

    await test.step("focus stays in the list when the last outside wait ends under the focused header", async () => {
      await pressKey(header, "ArrowLeft");
      await expect(list.locator('[data-now-nav="group:others"]:focus')).toHaveCount(1);
      await page.evaluate(([taskId, words]) => window.infinitary.task.steer(taskId, words), [
        id,
        OUTSIDE_WAIT_ANSWER,
      ] as const);
      await expect(header).toHaveCount(0);
      await expect(list.locator("[data-now-nav]:focus")).toHaveCount(1);
    });
  } finally {
    await launched.close();
  }
});

test("a focus that left the group header is not taken back when the header goes", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ withMockProvider: true, scenarios: [outsideWait] });
  try {
    const { page } = launched;
    const list = nowFrame(page);
    const id = await startOutsideWait(page);
    await expandDock(page, "now");
    const header = list.locator('[data-now-group-header="others"]');
    await pressKey(header, "ArrowLeft");
    await expect(list.locator('[data-now-nav="group:others"]:focus')).toHaveCount(1);
    // Focus falling to the page body is the case a remembered header would reclaim.
    await header.evaluate((node) => (node as HTMLElement).blur());
    await expect(list.locator("[data-now-nav]:focus")).toHaveCount(0);
    await page.evaluate(([taskId, words]) => window.infinitary.task.steer(taskId, words), [
      id,
      OUTSIDE_WAIT_ANSWER,
    ] as const);
    await expect(header).toHaveCount(0);
    await expect(list.locator("[data-now-nav]:focus")).toHaveCount(0);
  } finally {
    await launched.close();
  }
});

test("a decision arriving on an outside wait moves its row from the fold to Waiting on you", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ withMockProvider: true, scenarios: [outsideWait] });
  try {
    const { page } = launched;
    const list = nowFrame(page);
    const id = await startOutsideWait(page);
    await expandDock(page, "now");
    const keyOf = async () =>
      (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
        (task) => task.id === id,
      )?.key ?? "";
    const header = list.locator('[data-now-group-header="others"]');
    await expect(header.locator("[data-now-count]")).toHaveText("1");
    await pressKey(header, "ArrowRight");
    expect(await nowRowGroup(page, await keyOf())).toBe("others");
    await page.evaluate(([taskId, words]) => window.infinitary.task.steer(taskId, words), [
      id,
      OUTSIDE_WAIT_DECISION,
    ] as const);
    await expect.poll(async () => nowRowGroup(page, await keyOf())).toBe("waiting");
    await expect(header).toHaveCount(0);
  } finally {
    await launched.close();
  }
});
