import { afterEach, expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import {
  dialogs,
  holdFaces,
  isDrawing,
  isSent,
  mountWindow,
  quiet,
  shown,
} from "./sentDiagramWindow";

/**
 * Intent: INA-18 part 1, "Pictures open in the existing picture viewer, never
 * a new one": through the real window, a diagram pressed while a sent picture
 * is open waits for it and opens alone after Escape.
 */
afterEach(() => vi.restoreAllMocks());

test("a diagram pressed while a sent picture is open waits for it and opens alone after Escape", async () => {
  const { pressDiagram } = await mountWindow();
  await expect.poll(() => shown("[data-sent-picture]")).not.toBeNull();
  const faces = holdFaces();
  shown("[data-sent-picture]")?.click();
  await expect.poll(() => dialogs().length).toBe(1);
  await pressDiagram();
  await expect.poll(faces.count).toBeGreaterThan(0);
  faces.release();
  await quiet();
  expect(dialogs()).toHaveLength(1);
  expect(isSent(dialogs()[0])).toBe(true);
  // The diagram press moved focus into the card behind the viewer; the person goes back to the viewer.
  dialogs()[0]?.focus();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => isDrawing(dialogs()[0])).toBe(true);
  expect(dialogs()).toHaveLength(1);
});
