import { expect, type Locator, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { CARD_CHOICE_COMMANDS } from "../../src/shared/keyboard";
import { closeDoneLabel } from "../../src/shared/recordCloseDone";
import { DROP_CANCEL_LABEL, DROP_TASK_LABEL } from "../../src/shared/recordDrop";
import { scratchDir } from "../helpers/scratchDirs";
import { hintOf } from "./desktop";
import { launchApp } from "./launch";
import { expandDock, nowFrame, pressRow, recordBar, recordCard } from "./rails";
import { showCard, shownCard } from "./stack";
import { pressKey, pressWindowKey, runFromSearch } from "./windowKeys";

const DECISION = "Send the monitor change for review";

/**
 * The captain's words: a task record's buttons take the same keys as a
 * card's, "Command + 1 = show the card, command + 2 = close as done etc."
 * The record, its buttons and the native keys are real; no model turn
 * answers anything and no account is used.
 */
test("a task record's buttons take a card's number keys, and no key answers what one asks", async () => {
  const userDataDir = scratchDir("infinitary-record-choice-keys-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  seedTask(tasks, {
    id: "waiting",
    title: "Monitor the runner temperature",
    status: "idle",
    outcome: "Ready for review.",
  });
  seedTask(tasks, {
    id: "started",
    title: "Correct the meter",
    status: "idle",
    outcome: "The meter reads on time.",
  });
  for (const [id, title] of [
    ["blocker", "Replace the sensor"],
    ["held", "Calibrate the sensor"],
  ] as const) {
    seedTask(tasks, { id, title, status: "queued", startPolicy: "on-request", worktreeDir: "" });
  }
  tasks.graph.link("blocker", "held", "blocks", "host");
  new CardStore(db).upsert({
    id: "card-monitor",
    title: DECISION,
    taskId: "waiting",
    author: "crewmate",
    priority: 30,
    meta: "Runner monitor",
    body: "<p>The monitor reports unreadable temperature pins.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [
      { id: "not-now", label: "Not now", variant: "secondary" },
      { id: "send", label: "Send for review", variant: "primary", default: true },
    ],
  });
  db.close();

  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    const bar = recordBar(page);
    const confirm = bar.locator("[data-record-confirm]");
    const cancel = bar.getByRole("button", { name: DROP_CANCEL_LABEL });
    const show = bar.getByRole("button", { name: "Show the card" });
    const closeDone = bar.locator("[data-record-close-done]");
    const drop = bar.getByRole("button", { name: DROP_TASK_LABEL });
    const hasKey = (button: Locator, place: 0 | 1 | 2) =>
      expect(button.locator("[data-button-key]")).toHaveText(hintOf(CARD_CHOICE_COMMANDS[place]));
    /** The ask stands through both keys that could answer it, neither of which it takes. */
    const unanswered = async (ask: string) => {
      await expect(confirm).toHaveAttribute("data-record-confirm", ask);
      await expect(cancel).toBeFocused();
      await expect(bar.locator("[data-card-choice]")).toHaveCount(0);
      await pressWindowKey(app, "1", ["meta"]);
      await pressWindowKey(app, "2", ["meta"]);
      await expect(confirm).toHaveAttribute("data-record-confirm", ask);
      await pressKey(cancel, "Enter");
      await expect(confirm).toHaveCount(0);
    };

    await test.step("a waiting record: ⌘2 asks Close as done, ⌘1 shows the card", async () => {
      await showCard(page, DECISION);
      await runFromSearch(app, page, "cards.show-info");
      await expect(recordCard(page)).toHaveAttribute("data-task-record", "waiting");
      await hasKey(show, 0);
      await hasKey(closeDone, 1);
      await hasKey(drop, 2);

      await pressWindowKey(app, "2", ["meta"]);
      await unanswered("close-done");

      await pressWindowKey(app, "1", ["meta"]);
      await expect(shownCard(page, DECISION)).toBeVisible();
    });

    await test.step("with no next step the keys count from the right edge", async () => {
      const key = await page.evaluate(
        async () => (await window.infinitary.tasks.detail("started")).key as string,
      );
      await pressRow(page, key);
      await expect(recordCard(page)).toHaveAttribute("data-task-record", "started");
      await expect(closeDone).toHaveText(new RegExp(`^${closeDoneLabel()}`));
      await hasKey(closeDone, 0);
      await hasKey(drop, 1);

      await pressWindowKey(app, "2", ["meta"]);
      await unanswered("stop-task");

      await pressWindowKey(app, "1", ["meta"]);
      await unanswered("close-done");
    });

    await test.step("a disabled next step keeps ⌘1, and the button after it keeps ⌘2", async () => {
      const key = await page.evaluate(
        async () => (await window.infinitary.tasks.detail("held")).key as string,
      );
      // Planned work waits behind the Tasks panel's collapsed backlog header.
      // Chromium drops a native click into a hidden window's sandboxed frame.
      await expandDock(page, "now");
      const backlog = nowFrame(page).locator('[data-now-group-header="backlog"]');
      await backlog.evaluate((header) => (header as HTMLElement).click());
      await expect(backlog).toHaveAttribute("aria-expanded", "true");
      await pressRow(page, key);
      await expect(recordCard(page)).toHaveAttribute("data-task-record", "held");
      const start = bar.getByRole("button", { name: "Start" });
      await expect(start).toBeDisabled();
      await hasKey(start, 0);
      await hasKey(drop, 1);

      await pressWindowKey(app, "1", ["meta"]);
      await expect(confirm).toHaveCount(0);
      await pressWindowKey(app, "2", ["meta"]);
      await unanswered("drop-task");
    });

    // Every ask was cancelled, so neither task closed.
    for (const id of ["waiting", "started"]) {
      const detail = await page.evaluate((task) => window.infinitary.tasks.detail(task), id);
      expect(detail.status).toBe("active");
    }
  } finally {
    await launched.close();
  }

  // ⌘1 on the record only brought the decision forward; it answered nothing.
  const after = openDatabase(userDataDir);
  try {
    const seen = new CardStore(after).observations("card-monitor");
    expect(seen.filter((event) => event.kind === "action")).toEqual([]);
  } finally {
    after.close();
  }
});
