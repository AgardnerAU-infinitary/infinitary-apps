import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { KeptPutOff } from "../../src/shared/putOff";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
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
const EVENT_SOURCE = "gmail";
const MAINTAINERS_WORD = "maintainers";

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
  // Started tasks the captain put off on a card: an event a connected app tells lists with
  // the others, the captain's own word stays at Working's end.
  const cards = new CardStore(db);
  const putOff = (id: string, title: string, until: KeptPutOff["until"]) => {
    seedTask(tasks, { id, title, status: "idle", worktreeDir: worktreeOf(id) });
    cards.upsert({
      id: `card-${id}`,
      author: "crewmate",
      meta: "crewmate",
      title: `Decide on ${title}`,
      priority: 20,
      status: "ready",
      createdAt: Date.now(),
      body: "<p>Not now.</p>",
      actions: [{ id: "later", label: "Not now" }],
      taskId: id,
    });
    cards.resolve(`card-${id}`, "later");
    cards.keepPutOff(`card-${id}`, { action: "later", until, at: Date.now(), task: id });
  };
  // An open contribution upstream whose checks finished waits on the other project's maintainers.
  const head = "a".repeat(40);
  seedTask(tasks, {
    id: "maint",
    title: "Land the upstream fix",
    status: "idle",
    worktreeDir: worktreeOf("maint"),
  });
  seedDelivery(tasks, "maint", {
    mode: "direct-pr",
    prNumber: 41,
    headSha: head,
    contribution: {
      upstream: { id: 11, fullName: "acme/widgets", origin: "https://github.com/acme/widgets.git" },
      fork: { id: 12, fullName: "o/widgets", origin: "https://github.com/o/widgets.git" },
      destination: "upstream",
    },
    contributionState: { number: 41, state: "open" },
    checks: {
      headSha: head,
      prNumber: 41,
      items: [{ name: "test", state: "success" }],
      complete: true,
      absenceDeclared: false,
    },
  });
  putOff("po-event", "Read the supplier reply", {
    kind: "event",
    integration: "gmail",
    event: "mail",
  });
  putOff("po-word", "Settle the invoice", { kind: "word" });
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
      // A contribution waiting on the other project's maintainers rests in the group with their word.
      expect(await nowRowGroup(page, await keyOf("Land the upstream fix"))).toBe("others");
      await expect(
        nowRow(page, await keyOf("Land the upstream fix")).locator("[data-now-word]"),
      ).toHaveAttribute("data-now-word", MAINTAINERS_WORD);
      // A put-off until an event a connected app tells rests in the group, its source as the dim word.
      expect(await nowRowGroup(page, await keyOf("Read the supplier reply"))).toBe("others");
      await expect(
        nowRow(page, await keyOf("Read the supplier reply")).locator("[data-now-word]"),
      ).toHaveAttribute("data-now-word", EVENT_SOURCE);
      // A put-off until the captain's own word stays in Working, under its sub-line at the end.
      expect(await nowRowGroup(page, await keyOf("Settle the invoice"))).toBe("working");
      await expect(list.locator('[data-now-subline="you"]')).toHaveCount(1);
      // The sub-line sits inside Working, at the end, after the ordinary rows, directly above the put-off row.
      const order = await list
        .locator('[data-now-group="working"]')
        .evaluate((group) =>
          [...group.querySelectorAll("[data-now-subline], [data-now-row]")].map((one) =>
            one.hasAttribute("data-now-subline")
              ? "subline"
              : (one.getAttribute("data-now-key") ?? ""),
          ),
        );
      // Put off by you is Working's last entry: no ordinary row follows its heading and row.
      expect(order.slice(-2)).toEqual(["subline", await keyOf("Settle the invoice")]);
      expect(order.length).toBeGreaterThan(2);
      await expect(list.locator('[data-now-subline="others"]')).toHaveCount(0);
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
      // Hiding the backlogged part leaves its outside sibling in Working.
      await query.fill("proof");
      await expect(nowRow(page, await keyOf("Choose the paper"))).toHaveCount(0);
      expect(await nowRowGroup(page, await keyOf("Approve the proof"))).toBe("working");
    });
  } finally {
    await launched.close();
  }
});
