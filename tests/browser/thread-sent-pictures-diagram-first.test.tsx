import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { dialogs, drawn, holdFaces, isSent, mountWindow, shown } from "./sentDiagramWindow";

/**
 * Intent: INA-18 part 1, "Pictures open in the existing picture viewer, never
 * a new one": through the real window, a diagram pressed first that waits for
 * the card's typefaces loses to the sent picture pressed after it.
 */
afterEach(() => vi.restoreAllMocks());

test("a diagram pressed first and waiting for its typefaces loses to the sent picture pressed after it", async () => {
  const { pressDiagram } = await mountWindow();
  await expect.poll(() => shown("[data-sent-picture]")).not.toBeNull();
  const faces = holdFaces();
  await pressDiagram();
  await expect.poll(faces.count).toBeGreaterThan(0);
  shown("[data-sent-picture]")?.click();
  await expect.poll(() => dialogs().length).toBe(1);
  faces.release();
  await faces.settled();
  expect(dialogs()).toHaveLength(1);
  expect(isSent(dialogs()[0])).toBe(true);
  // Closing the one dialog leaves nothing behind it: the superseded press never reopens.
  dialogs()[0]?.focus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => dialogs().length).toBe(0);
  await drawn();
  expect(dialogs()).toHaveLength(0);
});
