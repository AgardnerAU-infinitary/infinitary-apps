import type { SentPictureBytes } from "@shared/sentPictures";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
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

/**
 * Intent: the keyboard reaches and opens each sent picture (INA-18, "Tab
 * reaches each copy, Enter opens it"). A stand-in observer that never reports
 * the row near makes focus the only reason to read, so the read, the press on a
 * loading copy, the focused viewer thumbnail and the release on blur are each
 * the keyboard's doing.
 */
let nearRow = false;

function mountRow(
  pictures: number,
  answer?: (n: number, call: number) => Promise<SentPictureBytes | null> | null,
) {
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() {
        if (nearRow) this.report([{ isIntersecting: true }]);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  const waiting = new Map<number, (picture: SentPictureBytes | null) => void>();
  const calls = new Map<number, number>();
  // Reads asked again after a release are never answered by the test body; the
  // shared read limit would otherwise carry their slot into the next test.
  const every: Array<(picture: null) => void> = [];
  const bridge = fakeBridge({
    "inf:conversation:picture": (read: { n: number }) => {
      const call = (calls.get(read.n) ?? 0) + 1;
      calls.set(read.n, call);
      const answered = answer?.(read.n, call);
      if (answered) return answered;
      return new Promise<SentPictureBytes | null>((resolve) => {
        waiting.set(read.n, resolve);
        every.push(resolve);
      });
    },
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  mount.innerHTML = '<button id="before">before</button>';
  const row = document.createElement("div");
  const after = document.createElement("button");
  after.id = "after";
  mount.append(row, after);
  document.body.append(mount);
  const root = createRoot(row);
  root.render(
    <SentPictures
      from={{ cardId: "card-keys", line: 3 }}
      title="Keys"
      pictures={["one", "two", "three"].slice(0, pictures).map((name, at) => ({
        n: at + 1,
        name: `${name}.png`,
        mimeType: "image/png",
        bytes: 3,
      }))}
    />,
  );
  mount.querySelector<HTMLElement>("#before")?.focus();
  const done = () => {
    for (const resolve of every) resolve(null);
    root.unmount();
    mount.remove();
    vi.unstubAllGlobals();
  };
  return { mount, waiting, done };
}

test("Tab reads a far-off row, Enter on a loading copy opens it, a late copy keeps the focused thumbnail, and leaving lets the bytes go", async () => {
  const { mount, waiting, done } = mountRow(3);
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(waiting.size).toBe(0);
    await userEvent.tab();
    expect((document.activeElement as HTMLElement).dataset.sentPending).toBe("1");
    // Two full-size reads at a time, whatever the number of rows.
    await expect.poll(() => waiting.size).toBe(2);
    await userEvent.tab();
    await userEvent.tab();
    expect((document.activeElement as HTMLElement).dataset.sentPending).toBe("3");
    await userEvent.keyboard("{Enter}");
    waiting.get(2)?.(bytes());
    await expect.poll(() => waiting.has(3)).toBe(true);
    await expect.poll(() => mount.querySelector('[data-sent-picture="2"]')).not.toBeNull();
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
    waiting.get(3)?.(bytes());
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    const shown = () => document.querySelector("[data-picture-viewer]")?.textContent ?? "";
    expect(shown()).toContain("three.png");
    const thumb = [...document.querySelectorAll<HTMLElement>("[data-picture-viewer] button")].find(
      (button) => button.getAttribute("aria-label")?.includes("three.png"),
    );
    thumb?.focus();
    expect(document.activeElement).toBe(thumb);
    waiting.get(1)?.(bytes());
    await expect.poll(shown).toContain("3 / 3");
    expect(document.activeElement).toBe(thumb);
    expect(document.activeElement?.getAttribute("aria-label")).toContain("three.png");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
    expect((document.activeElement as HTMLElement).dataset.sentPicture).toBe("3");
    await userEvent.tab();
    expect(document.activeElement?.id).toBe("after");
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(0);
    expect(mount.querySelectorAll("[data-sent-pending]").length).toBe(3);
  } finally {
    done();
  }
});

test("a focused copy found missing hands focus on, and the missing tile stays out of Tab order after the bytes are let go", async () => {
  const { mount, waiting, done } = mountRow(2);
  try {
    await userEvent.tab();
    await expect.poll(() => waiting.size).toBe(2);
    waiting.get(1)?.(null);
    waiting.get(2)?.(bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture-gone="1"]')).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(mount.contains(document.activeElement)).toBe(true);
    await userEvent.tab({ shift: true });
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement?.id).toBe("after");
    await expect.poll(() => mount.querySelectorAll("[data-sent-pending]").length).toBe(1);
    expect(mount.querySelector('[data-sent-picture-gone="1"]')).not.toBeNull();
    expect(mount.querySelector('[data-sent-pending="1"]')).toBeNull();
  } finally {
    done();
  }
});

test("a press on a loading copy is replaced by a later press on a loaded one, so closing it stays closed", async () => {
  const { mount, waiting, done } = mountRow(2);
  try {
    await userEvent.tab();
    await expect.poll(() => waiting.size).toBe(2);
    await userEvent.keyboard("{Enter}");
    await userEvent.tab();
    waiting.get(2)?.(bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="2"]')).not.toBeNull();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
    waiting.get(1)?.(bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
  } finally {
    done();
  }
});

test("a copy found missing after the reader left the row takes no focus back", async () => {
  nearRow = true;
  const { mount, waiting, done } = mountRow(1);
  try {
    await expect.poll(() => waiting.size).toBe(1);
    (mount.querySelector("[data-sent-pending]") as HTMLElement).focus();
    (document.activeElement as HTMLElement).blur();
    waiting.get(1)?.(null);
    await expect.poll(() => mount.querySelector('[data-sent-picture-gone="1"]')).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
  } finally {
    nearRow = false;
    done();
  }
});

test("the last focused copy found missing leaves focus on the row, which has a ring", async () => {
  const { mount, waiting, done } = mountRow(1);
  try {
    await userEvent.tab();
    await expect.poll(() => waiting.size).toBe(1);
    waiting.get(1)?.(null);
    await expect.poll(() => mount.querySelector('[data-sent-picture-gone="1"]')).not.toBeNull();
    expect(document.activeElement).toBe(mount.querySelector("[data-sent-pictures]"));
  } finally {
    done();
  }
});

test("a read that fails is asked again and shows the copy, never the missing tile", async () => {
  const { mount, done } = mountRow(1, (_n, call) =>
    call === 1
      ? Promise.reject(new Error("the link dropped"))
      : Promise.resolve({ mimeType: "image/png", data: PNG }),
  );
  try {
    await userEvent.tab();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mount.querySelector("[data-sent-picture-gone]")).toBeNull();
    expect(mount.querySelector('[data-sent-pending="1"]')).not.toBeNull();
    await expect
      .poll(() => mount.querySelector('[data-sent-picture="1"]'), { timeout: 5_000 })
      .not.toBeNull();
  } finally {
    done();
  }
});
