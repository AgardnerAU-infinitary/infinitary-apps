import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { expandDock, nowFrame, nowRow, nowRowGroup } from "./rails";
import { pressKey } from "./windowKeys";

/**
 * Where Tasks lists trees that wait on someone outside (INA-101's accepted
 * plan, scope outside). Seeded rows: an unstarted parent whose two parts
 * both wait on outside owners, an unstarted parent whose parts are one
 * outside wait and one started part sent back to the backlog with its outside
 * report, a queued task held behind a backlog task.
 * Completion: the group order reads Queued, Waiting on others, Backlog with a
 * chevron on the header; the all-outside tree lists in the group with its
 * parts one level in; the mixed tree stays in Working with no group row; a
 * search that hides one part of the all-outside tree leaves it in the group.
 * Data: seeded through the task service. Platforms: any. Shared resources: the app.
 */

const HALL_OWNER = "the hall manager";
const CATERER_OWNER = "the caterer";

function fixture(): string {
  const userDataDir = scratchDir("infinitary-outside-placement-");
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const worktreeOf = (id: string) => {
    const worktreeDir = join(userDataDir, "worktrees", id);
    mkdirSync(worktreeDir, { recursive: true });
    return worktreeDir;
  };
  const waits = (id: string, title: string, owner: string, parentId: string) => {
    seedTask(tasks, { id, title, status: "idle", worktreeDir: worktreeOf(id), parentId });
    tasks.turns.recordReport(id, {
      text: `Waiting for ${owner}.`,
      summary: `Waiting for ${owner}.`,
      declared: {
        workWait: {
          owner,
          observation: "The request went out and no answer has come.",
          cheapestWay: "None: only they can answer.",
          outside: true,
        },
      },
    });
  };
  const onRequest = { status: "queued", startPolicy: "on-request" } as const;
  seedTask(tasks, { id: "venue", title: "Plan the venue", ...onRequest });
  waits("venue-a", "Confirm the hall", HALL_OWNER, "venue");
  waits("venue-b", "Confirm the caterer", CATERER_OWNER, "venue");
  seedTask(tasks, { id: "menus", title: "Print the menus", ...onRequest });
  waits("menus-a", "Approve the proof", "the printer", "menus");
  // Started work the captain sent back to the backlog keeps its outside report.
  waits("menus-b", "Choose the paper", "the paper supplier", "menus");
  tasks.starts.setQueued("menus-b", "unqueue-task", { actor: "captain" });
  seedTask(tasks, { id: "shelf", title: "Someday: repaint the sign", ...onRequest });
  // Held behind a task that never starts, so Queued stays populated.
  seedTask(tasks, { id: "band", title: "Book the band", status: "queued", blockedBy: ["shelf"] });
  // A decision for the captain on a task that also carries an outside report.
  const decisionDir = worktreeOf("sign");
  seedTask(tasks, {
    id: "sign",
    title: "Sign the contract",
    status: "idle",
    worktreeDir: decisionDir,
  });
  tasks.turns.recordReport("sign", {
    text: "Waiting for the lawyer.",
    summary: "Waiting for the lawyer.",
    declared: {
      workWait: {
        owner: "the lawyer",
        observation: "The draft is with them.",
        cheapestWay: "None: only they can answer.",
        outside: true,
      },
    },
  });
  tasks.turns.recordReport("sign", {
    text: "Which draft should we sign?",
    summary: "Which draft should we sign?",
    declared: { wait: { reason: "The draft needs your pick." } },
  });
  tasks.placement.setGate("sign", { kind: "captain" });
  new CardStore(db).upsert({
    id: "pick-draft",
    taskId: "sign",
    author: "firstmate",
    title: "Which draft should we sign?",
    meta: "firstmate",
    body: "<p>Pick one.</p>",
    priority: 0,
    actions: [
      { id: "a", label: "Draft A" },
      { id: "b", label: "Draft B" },
    ],
    status: "ready",
    createdAt: Date.now(),
  });
  db.close();
  return userDataDir;
}

test("an all-outside tree lists in the folded group between Queued and Backlog, a mixed tree stays in Working, and search does not move it", async () => {
  test.setTimeout(180_000);
  const launched = await launchApp({ userDataDir: fixture(), withMockProvider: true });
  try {
    const { page } = launched;
    const list = nowFrame(page);
    await expandDock(page, "now");
    const keyOf = async (title: string) => {
      const board = await page.evaluate(() => window.infinitary.tasks.board());
      return board.tasks.find((task) => task.title === title)?.key ?? "";
    };
    await test.step("the group sits between populated Queued and Backlog, folded, with its chevron", async () => {
      const header = list.locator('[data-now-group-header="others"]');
      await expect(header).toHaveAttribute("aria-expanded", "false");
      await expect(header.locator("svg")).toHaveCount(1);
      await expect
        .poll(() =>
          list
            .locator("[data-now-group-header]")
            .evaluateAll((all) => all.map((one) => one.getAttribute("data-now-group-header"))),
        )
        .toEqual(expect.arrayContaining(["queued", "others", "backlog"]));
      const order = await list
        .locator("[data-now-group-header]")
        .evaluateAll((all) => all.map((one) => one.getAttribute("data-now-group-header")));
      expect(order.indexOf("queued")).toBeLessThan(order.indexOf("others"));
      expect(order.indexOf("others")).toBeLessThan(order.indexOf("backlog"));
    });
    await test.step("opened, the parent lists with its parts one level in; the mixed tree stays in Working", async () => {
      await pressKey(list.locator('[data-now-group-header="others"]'), "ArrowRight");
      const depthOf = async (title: string) =>
        list
          .locator(`[data-now-row][data-now-key="${await keyOf(title)}"]`)
          .evaluate((row) => (row as HTMLElement).style.getPropertyValue("--depth"));
      expect(await nowRowGroup(page, await keyOf("Plan the venue"))).toBe("others");
      expect(await depthOf("Plan the venue")).toBe("0");
      expect(await nowRowGroup(page, await keyOf("Confirm the hall"))).toBe("others");
      expect(await depthOf("Confirm the hall")).toBe("1");
      expect(await nowRowGroup(page, await keyOf("Confirm the caterer"))).toBe("others");
      // The caterer's title holds its owner's words too, so read the dim word itself.
      await expect(
        nowRow(page, await keyOf("Confirm the hall")).locator("[data-now-word]"),
      ).toHaveAttribute("data-now-word", HALL_OWNER);
      await expect(
        nowRow(page, await keyOf("Confirm the caterer")).locator("[data-now-word]"),
      ).toHaveAttribute("data-now-word", CATERER_OWNER);
      expect(await nowRowGroup(page, await keyOf("Sign the contract"))).toBe("waiting");
      expect(await nowRowGroup(page, await keyOf("Print the menus"))).toBe("working");
      expect(await nowRowGroup(page, await keyOf("Approve the proof"))).toBe("working");
    });
    await test.step("a search hiding a sibling leaves an all-outside tree in the group, and one finding the backlogged part leaves the mixed tree in Working", async () => {
      await page
        .locator('[data-side-panel="now"] header')
        .getByRole("button", { name: "Search tasks" })
        .click();
      const query = list.locator("[data-now-query]");
      await query.fill("hall");
      await expect(nowRow(page, await keyOf("Confirm the caterer"))).toHaveCount(0);
      expect(await nowRowGroup(page, await keyOf("Confirm the hall"))).toBe("others");
      await query.fill("paper");
      await expect(nowRow(page, await keyOf("Approve the proof"))).toHaveCount(0);
      expect(await nowRowGroup(page, await keyOf("Choose the paper"))).toBe("working");
      // Hiding the backlogged part leaves its outside sibling in Working with the parent.
      await query.fill("proof");
      await expect(nowRow(page, await keyOf("Choose the paper"))).toHaveCount(0);
      expect(await nowRowGroup(page, await keyOf("Approve the proof"))).toBe("working");
    });
  } finally {
    await launched.close();
  }
});
