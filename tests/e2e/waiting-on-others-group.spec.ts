import { expect, type Page, test } from "@playwright/test";
import { waitForFirstmateIdle } from "./crew";
import { launchApp } from "./launch";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { dockSummaryParts, expandDock, nowFrame } from "./rails";
import { OUTSIDE_WAIT_PROMPT, OUTSIDE_WAIT_TITLE, outsideWait } from "./scenarios/outsideWait";
import { pressKey } from "./windowKeys";

/**
 * Tasks lists a started task only someone outside can move in its own
 * Waiting on others group (INA-101's accepted plan, scope outside). The
 * captain's words have the Firstmate start a crewmate that reports a wait
 * on the caterer. The group starts folded with its count between the
 * groups the task is no longer in; Working lists no row and no sub-line for
 * it; → opens the header, ↓ reaches the row, ← goes back to the header and
 * ← again folds it; typed search words open the fold and clearing them
 * folds it again; the collapsed header's working count leaves the task out.
 * Data: one scripted crewmate. Platforms: any. Shared resources: the app.
 */

test("a task waiting on a person outside lists in its own folded group, opened and folded by keys and search", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ withMockProvider: true, scenarios: [outsideWait] });
  try {
    const { app, page } = launched;
    const list = nowFrame(page);
    const input = promptInput(page);
    await input.fill(OUTSIDE_WAIT_PROMPT);
    await input.press("Enter");
    let id = "";
    await expect
      .poll(
        async () => {
          const board = await page.evaluate(() => window.infinitary.tasks.board());
          const task = board.tasks.find((one) => one.title === OUTSIDE_WAIT_TITLE);
          id = task?.workPosture?.outside ? task.id : "";
          return id;
        },
        { timeout: 60_000 },
      )
      .not.toBe("");
    await waitForFirstmateIdle(page);
    await expandDock(page, "now");

    const header = list.locator('[data-now-group-header="others"]');
    const rows = list.locator('[data-now-group="others"] [data-now-row]');
    await test.step("the group starts folded with its count, and Working keeps no row or sub-line for it", async () => {
      await expect(header).toHaveAttribute("aria-expanded", "false");
      await expect(header.locator("[data-now-count]")).toHaveText("1");
      await expect(rows).toHaveCount(0);
      await expect(list.locator('[data-now-group="working"] [data-now-row]')).toHaveCount(0);
      await expect(list.locator('[data-now-subline="others"]')).toHaveCount(0);
      expect((await dockSummaryParts(page, "now")).join(" ")).not.toMatch(/[1-9]\d* working/);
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
          region: page.locator('[data-side-panel="now"]'),
          name: "waiting-on-others-own-group",
        });
      }
      await query.fill("");
      await expect(header).toHaveAttribute("aria-expanded", "false");
    });
  } finally {
    await launched.close();
  }
});
