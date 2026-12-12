import type { InvokeResponse } from "@shared/ipc";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack } from "./stack";
import { openSize, openWindow } from "./window";

/**
 * The card list's ↓ and ↑ go round past either end (INF-9442: the list on the
 * main stage cycles instead of dead-ending, under the arrows and under any
 * key a person gave Move down or Move up, such as Vim's j and k, which press
 * them): ↑ on the first row lights the last, ↓ on the last lights the first,
 * and the list scrolls to show the row it lit.
 */

const TITLES = [
  "Approve the outline for the setup guide",
  "Which payment methods should the first release take?",
  "Ship the rate limit fix today?",
  "Publish the search speed measurements?",
  "The docs site is updated",
  "Pick the release window",
  "Compare the two launch plans",
  "Merge the login timeout fix?",
  "The weekly report is ready",
  "Renew the signing certificate this month?",
  "Choose a name for the new panel",
  "The flaky upload test is fixed",
  "Move the nightly backup to 2 AM?",
  "The onboarding emails are drafted",
];

const listbox = () =>
  document.querySelector<HTMLElement>('[data-card-list-resting] [role="listbox"]');

const litRow = () => listbox()?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');

const litTitle = () => litRow()?.querySelector("[data-list-row-title]")?.textContent;

/** Whether the lit row lies wholly inside the list's scrolled box. */
function litInView(): boolean {
  const list = listbox()?.getBoundingClientRect();
  const row = litRow()?.getBoundingClientRect();
  if (!list || !row) return false;
  return row.top >= list.top - 0.5 && row.bottom <= list.bottom + 0.5;
}

test("the card list's ↓ and ↑ go round past either end", async () => {
  const seeded = subscribed(await seededHome({ titles: TITLES }));
  const prefs = seeded["inf:shell:preferences"] as InvokeResponse<"inf:shell:preferences">;
  const home = {
    ...seeded,
    "inf:shell:preferences": {
      ...prefs,
      appearance: { ...prefs.appearance, cardView: "list" as const },
    },
  };
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await openSize();
  await openWindow(bridge);
  await expect
    .poll(() => listbox()?.querySelectorAll('[role="option"]').length)
    .toBe(TITLES.length);
  const list = listbox();
  if (!list) throw new Error("The window drew no resting card list");
  expect(list.scrollHeight, "the list holds more rows than it shows").toBeGreaterThan(
    list.clientHeight,
  );
  list.focus();
  await expect.poll(litTitle).toBe(TITLES[0]);

  // Section: ↑ on the first row lights the last, scrolled into view.
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(litTitle).toBe(TITLES.at(-1));
  await expect.poll(litInView).toBe(true);

  // Section: ↓ on the last row lights the first, scrolled into view.
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(litTitle).toBe(TITLES[0]);
  await expect.poll(litInView).toBe(true);

  // Section: "N new" below the list walks the new rows in list order, scrolling each into
  // view and opening none (INA-131): the first step by its key, the rest by presses of the
  // badge, and after the last row the badge is gone and the key does nothing. No row is marked
  // seen along the way.
  const newBadge = () => document.querySelector<HTMLElement>("[data-card-new]");
  const unreadDots = () => document.querySelectorAll('[data-list-row-dot="unread"]').length;
  // The key's command reaches the window from the shell, as `inf:keyboard:command` pushes it.
  const pressNewKey = () => bridge.push("inf:keyboard:command", { command: "cards.next-new" });
  const seenRequests = () =>
    bridge.requests("inf:cards:seen").length + bridge.requests("inf:cards:seen-update").length;
  expect(unreadDots(), "every row starts new").toBe(TITLES.length);
  pressNewKey();
  await expect.poll(litTitle).toBe(TITLES[1]);
  for (const title of TITLES.slice(2)) {
    await expect.poll(newBadge).not.toBeNull();
    newBadge()?.click();
    await expect.poll(litTitle).toBe(title);
    await expect.poll(litInView).toBe(true);
  }
  await expect.poll(newBadge).toBeNull();
  pressNewKey();
  await new Promise((frame) => requestAnimationFrame(() => requestAnimationFrame(frame)));
  expect(litTitle(), "the key does nothing once every new row was lit").toBe(TITLES.at(-1));
  expect(listbox(), "the list is still resting").not.toBeNull();
  expect(unreadDots(), "no row was read").toBe(TITLES.length);
  expect(seenRequests(), "no sighting was sent").toBe(0);

  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
