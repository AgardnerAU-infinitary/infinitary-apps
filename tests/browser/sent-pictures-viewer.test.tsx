import type { SentPictureBytes } from "@shared/sentPictures";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { SentPictures } from "../../src/renderer/src/cards/SentPictures";
import { fakeBridge } from "./bridge";

/**
 * Intent: a click opens the picture the captain pressed (INA-18, "opens in
 * the picture viewer at that picture"). The second copy of a line finishes
 * loading first and is pressed; the first copy that arrives after must not
 * move the open viewer to another picture.
 */

/** A one-pixel PNG, so each copy draws. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const bytes = (): SentPictureBytes => ({ mimeType: "image/png", data: PNG });

test("a copy that loads after another was opened joins the viewer and leaves it on the opened one", async () => {
  const waiting = new Map<number, (picture: SentPictureBytes) => void>();
  const bridge = fakeBridge({
    "inf:conversation:picture": (read: { n: number }) =>
      new Promise<SentPictureBytes>((resolve) => waiting.set(read.n, resolve)),
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  root.render(
    <SentPictures
      from={{ cardId: "card-viewer-race", line: 7 }}
      title="Which one?"
      pictures={[
        { n: 1, name: "first.png", mimeType: "image/png", bytes: 3 },
        { n: 2, name: "second.png", mimeType: "image/png", bytes: 3 },
      ]}
    />,
  );
  try {
    await expect.poll(() => waiting.size).toBe(2);
    // A picture still loading is a button Tab reaches, and it is the one the loaded copy becomes.
    const pending = mount.querySelector('[data-sent-pending="1"]') as HTMLElement;
    expect(pending.tagName).toBe("BUTTON");
    pending.focus();
    expect(document.activeElement).toBe(pending);
    waiting.get(2)?.(bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="2"]')).not.toBeNull();
    (mount.querySelector('[data-sent-picture="2"]') as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    const dialog = document.querySelector("[data-picture-viewer]");
    const shownName = () => document.querySelector("[data-picture-viewer]")?.textContent ?? "";
    expect(shownName()).toContain("second.png");
    waiting.get(1)?.(bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    // The late copy joins the viewer, which stays on the picture opened.
    await expect.poll(shownName).toContain("2 / 2");
    expect(shownName()).toContain("second.png");
    // The one dialog stays: it is not drawn again, so a close in progress is never undone.
    expect(document.querySelector("[data-picture-viewer]")).toBe(dialog);
    expect(mount.querySelector('[data-sent-picture="1"]')).toBe(pending);
    expect(document.querySelector("[data-picture-viewer]")?.getAttribute("aria-label")).toBe(
      "Pictures from Which one?",
    );
  } finally {
    root.unmount();
    mount.remove();
  }
});
