import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, SHOWN_ENTRY } from "./stack";
import { openWindow } from "./window";

/**
 * Intent: the captain asked to open a picture he sent in the chat again
 * (INA-18 part 1). A card's thread draws each picture a captain line sent as
 * a small copy in place of the app's `[attached ...]` line; Enter opens the
 * picture viewer at it and Esc returns focus to the copy; a copy the
 * computer no longer keeps shows a quiet tile that opens nothing. The home is
 * real: its core wrote the two lines and answers each picture's read.
 */

const TITLE = "Which login screen do you mean?";

const shown = (selector: string) =>
  document.querySelector<HTMLElement>(`${SHOWN_ENTRY} ${selector}`);

test("a thread draws a sent picture's copy, Enter opens the viewer at it and Esc returns focus", async () => {
  const home = subscribed(await seededHome({ title: TITLE }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  await page.viewport(1280, 820);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();

  // Section: the copy stands in for the app's own picture line.
  await expect.poll(() => shown("[data-sent-picture]")).not.toBeNull();
  const lines = [...document.querySelectorAll(`${SHOWN_ENTRY} [data-thread-message="captain"]`)];
  expect(lines).toHaveLength(2);
  expect(lines[0]?.textContent).toContain("is this the one you mean?");
  expect(lines[0]?.textContent).not.toContain("[attached");

  // Section: Enter on the focused copy opens the viewer at that picture.
  const copy = shown("[data-sent-picture]") as HTMLElement;
  expect(copy.getAttribute("aria-label")).toBe("Open login.png");
  copy.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
  const viewer = document.querySelector("[data-picture-viewer]") as HTMLElement;
  expect(viewer.getAttribute("aria-label")).toBe(`Pictures from ${TITLE}`);
  expect(viewer.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/png;base64,/);

  // Section: Esc closes it and focus goes back to the copy.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
  await expect.poll(() => document.activeElement === copy).toBe(true);

  // Section: the copy the computer no longer keeps is a tile, never a button.
  const tile = shown("[data-sent-picture-gone]");
  expect(tile?.textContent).toBe("This picture is no longer kept");
  expect(tile?.tagName).not.toBe("BUTTON");
  expect(shown("[data-sent-picture]")).toBe(copy);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
