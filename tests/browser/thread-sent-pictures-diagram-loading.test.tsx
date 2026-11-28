import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { dialogs, drawn, holdFaces, isDrawing, mountWindow, shown } from "./sentDiagramWindow";

/**
 * Intent: INA-18 part 1, "Pictures open in the existing picture viewer, never
 * a new one": through the real window, a sent picture still loading when a
 * diagram is pressed after it never opens over the diagram.
 */
afterEach(() => vi.restoreAllMocks());

test("a sent picture still loading when a diagram is pressed after it never opens over the diagram", async () => {
  const { pressDiagram, release } = await mountWindow(true);
  await expect.poll(() => shown("[data-sent-pending]")).not.toBeNull();
  const faces = holdFaces();
  shown("[data-sent-pending]")?.click();
  await pressDiagram();
  await expect.poll(faces.count).toBeGreaterThan(0);
  faces.release();
  await expect.poll(() => isDrawing(dialogs()[0])).toBe(true);
  release();
  await expect.poll(() => shown("[data-sent-picture]")).not.toBeNull();
  await drawn();
  expect(dialogs()).toHaveLength(1);
  expect(isDrawing(dialogs()[0])).toBe(true);
  // Closing the one dialog leaves nothing behind it: the superseded press never reopens.
  dialogs()[0]?.focus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => dialogs().length).toBe(0);
  await drawn();
  expect(dialogs()).toHaveLength(0);
});
