import type { SentPictureBytes } from "@shared/sentPictures";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { SentPictures } from "../../src/renderer/src/cards/SentPictures";
import { StageEntry } from "../../src/renderer/src/cards/SurfaceReveal";
import {
  cancelViewer,
  claimViewer,
  isLatestViewer,
  isReserved,
  openWhenFree,
  requestViewer,
  viewerMounted,
} from "../../src/renderer/src/design/cards/viewerRequest";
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
  flushSync(() =>
    root.render(
      <SentPictures
        from={{ cardId: "card-viewer-race", line: 7 }}
        title="Which one?"
        pictures={[
          { n: 1, name: "first.png", mimeType: "image/png", bytes: 3 },
          { n: 2, name: "second.png", mimeType: "image/png", bytes: 3 },
        ]}
      />,
    ),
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

/** Each row has its own card id: a read the last test left in flight is shared by id, so it would answer this test's row. */
let rowMounts = 0;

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
  flushSync(() =>
    root.render(
      <SentPictures
        from={{ cardId: `card-keys-${++rowMounts}`, line: 3 }}
        title="Keys"
        pictures={["one", "two", "three"].slice(0, pictures).map((name, at) => ({
          n: at + 1,
          name: `${name}.png`,
          mimeType: "image/png",
          bytes: 3,
        }))}
      />,
    ),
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

/** Several lines (rows), all near the window, each answered by the test body. */
let mounted = 0;

function mountRows(lines: number, pictures: number) {
  nearRow = true;
  // Ids no earlier test used, so a read it left behind is never this test's.
  const batch = ++mounted;
  const watchers: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() {
        watchers.push(this.report);
        this.report([{ isIntersecting: true }]);
      }
      disconnect() {}
      unobserve() {}
    },
  );
  type Ask = { resolve: (picture: SentPictureBytes | null) => void; reject: (e: Error) => void };
  const asked: string[] = [];
  const open = new Map<string, Ask>();
  const bridge = fakeBridge({
    "inf:conversation:picture": (read: { cardId?: string; n: number }) =>
      new Promise<SentPictureBytes | null>((resolve, reject) => {
        const id = `${(read.cardId ?? "").replace(`b${batch}-`, "")}:${read.n}`;
        asked.push(id);
        open.set(id, { resolve, reject });
      }),
  });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  const render = (role: "shown" | "outgoing") =>
    flushSync(() =>
      root.render(
        <StageEntry entryId="entry" role={role} enabled={false} initial={false}>
          {Array.from({ length: lines }, (_, line) => (
            <SentPictures
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed rows, never reordered
              key={line}
              from={{ cardId: `b${batch}-line-${line}`, line: line + 1 }}
              title="Rows"
              pictures={Array.from({ length: pictures }, (_, at) => ({
                n: at + 1,
                name: `p${line}-${at + 1}.png`,
                mimeType: "image/png" as const,
                bytes: 3,
              }))}
            />
          ))}
        </StageEntry>,
      ),
    );
  render("shown");
  const answer = (id: string, picture: SentPictureBytes | null) => open.get(id)?.resolve(picture);
  const fail = (id: string) => open.get(id)?.reject(new Error("the link dropped"));
  const done = () => {
    for (const ask of open.values()) ask.resolve(null);
    root.unmount();
    mount.remove();
    vi.unstubAllGlobals();
    nearRow = false;
  };
  /** Every row scrolls out of reach, or back into it. */
  const scroll = (near: boolean) =>
    flushSync(() => {
      for (const report of watchers) report([{ isIntersecting: near }]);
    });
  return { mount, asked, answer, fail, done, render, scroll };
}

test("full-size reads are limited across rows, not within each", async () => {
  const { asked, done } = mountRows(3, 2);
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(asked.length).toBe(2);
  } finally {
    done();
  }
});

test("a press on a loading copy in one row is replaced by a later press on a loaded copy in another", async () => {
  const { mount, asked, answer, done } = mountRows(2, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    (mount.querySelector('[data-sent-pending="1"]') as HTMLElement).click();
    answer("line-1:1", bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    (mount.querySelector('[data-sent-picture="1"]') as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
    answer("line-0:1", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
  } finally {
    done();
  }
});

test("the latest press reads first, also when its read is asked again after a failure", async () => {
  const { mount, asked, answer, fail, done } = mountRows(5, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    const pending = (line: number) =>
      mount.querySelectorAll<HTMLElement>("[data-sent-pending]")[line] as HTMLElement;
    pending(3).click();
    answer("line-0:1", bytes());
    await expect.poll(() => asked.at(-1)).toBe("line-3:1");
    // Its read fails, so the next waiting copy takes the free place.
    fail("line-3:1");
    await expect.poll(() => asked.at(-1)).toBe("line-2:1");
    // Asked again a second later, the pressed copy still goes before line 4.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    answer("line-1:1", bytes());
    await expect.poll(() => asked.at(-1), { timeout: 3_000 }).toBe("line-3:1");
    expect(asked.filter((a) => a === "line-3:1").length).toBe(2);
    expect(asked).not.toContain("line-4:1");
  } finally {
    done();
  }
});

test("the last copy found missing hands focus to a ringed row that Tab leaves", async () => {
  // The token the ring is drawn from comes from the app's stylesheet, which this test does not load.
  document.documentElement.style.setProperty("--focus-ring", "0 0 0 3px rgb(255, 0, 0)");
  const { mount, waiting, done } = mountRow(1);
  try {
    await userEvent.tab();
    await expect.poll(() => waiting.size).toBe(1);
    waiting.get(1)?.(null);
    await expect.poll(() => mount.querySelector('[data-sent-picture-gone="1"]')).not.toBeNull();
    const row = mount.querySelector("[data-sent-pictures]") as HTMLElement;
    expect(document.activeElement).toBe(row);
    expect(getComputedStyle(row).boxShadow).not.toBe("none");
    await userEvent.tab();
    expect(document.activeElement?.id).toBe("after");
  } finally {
    document.documentElement.style.removeProperty("--focus-ring");
    done();
  }
});

test("a press still loading is dropped, with its read priority, once its card has left the stage", async () => {
  const { mount, asked, answer, done, render } = mountRows(5, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    mount.querySelectorAll<HTMLElement>("[data-sent-pending]")[3]?.click();
    // The card leaves: the stage marks its entry as outgoing, and it keeps drawing for a moment.
    render("outgoing");
    answer("line-0:1", bytes());
    await expect.poll(() => asked.at(-1)).toBe("line-2:1");
    answer("line-1:1", bytes());
    answer("line-2:1", bytes());
    await expect.poll(() => asked.includes("line-3:1")).toBe(true);
    answer("line-3:1", bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
  } finally {
    done();
  }
});

test("a press still loading does not open over a viewer request a card part claimed after it", async () => {
  const { mount, asked, answer, done } = mountRows(1, 1);
  try {
    await expect.poll(() => asked.length).toBe(1);
    (mount.querySelector("[data-sent-pending]") as HTMLElement).click();
    // A card-body picture pressed next claims the viewer at its press, whenever its dialog mounts.
    const body = claimViewer();
    answer("line-0:1", bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
    expect(isLatestViewer(body)).toBe(true);
    // And the other way: a sent picture pressed after a card-body request that still waits supersedes it.
    (mount.querySelector("[data-sent-picture]") as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    expect(isLatestViewer(body)).toBe(false);
  } finally {
    done();
  }
});

test("a card that leaves the stage and comes back before the read lands does not reopen the press, and one that leaves while open closes its viewer", async () => {
  const { mount, asked, answer, done, render } = mountRows(1, 1);
  try {
    await expect.poll(() => asked.length).toBe(1);
    (mount.querySelector("[data-sent-pending]") as HTMLElement).click();
    render("outgoing");
    await new Promise((resolve) => setTimeout(resolve, 50));
    render("shown");
    answer("line-0:1", bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
    (mount.querySelector('[data-sent-picture="1"]') as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    render("outgoing");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
  } finally {
    done();
  }
});

test("a press during the close fade opens the picture pressed in one new viewer, and Escape returns focus to it", async () => {
  document.documentElement.style.setProperty("--dur-med", "600ms");
  document.documentElement.style.setProperty("--ease-drift", "ease");
  // The window the test runs in asks for reduced motion, which closes at once; this test needs the fade.
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) =>
    query.includes("reduced-motion")
      ? ({ ...media(query), matches: false } as MediaQueryList)
      : media(query),
  );
  const { mount, asked, answer, done } = mountRows(1, 2);
  try {
    await expect.poll(() => asked.length).toBe(2);
    answer("line-0:1", bytes());
    answer("line-0:2", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    (mount.querySelector('[data-sent-picture="1"]') as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    // The old dialog is fading out and lets clicks through to the copies under it.
    await expect
      .poll(
        () =>
          getComputedStyle(document.querySelector("[data-picture-viewer]") as Element)
            .pointerEvents,
      )
      .toBe("none");
    (mount.querySelector('[data-sent-picture="2"]') as HTMLElement).click();
    await expect
      .poll(() => document.querySelector("[data-picture-viewer]")?.textContent ?? "", {
        timeout: 3_000,
      })
      .toContain("p0-2.png");
    expect(document.querySelectorAll("[data-picture-viewer]").length).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.querySelector("[data-picture-viewer]"), { timeout: 3_000 })
      .toBeNull();
    expect((document.activeElement as HTMLElement).dataset.sentPicture).toBe("2");
  } finally {
    document.documentElement.style.removeProperty("--dur-med");
    document.documentElement.style.removeProperty("--ease-drift");
    vi.restoreAllMocks();
    done();
  }
});

test("a press a card part superseded stops going first in the read queue", async () => {
  const { mount, asked, answer, done } = mountRows(5, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    mount.querySelectorAll<HTMLElement>("[data-sent-pending]")[3]?.click();
    claimViewer();
    answer("line-0:1", bytes());
    await expect.poll(() => asked.at(-1)).toBe("line-2:1");
  } finally {
    done();
  }
});

test("a card-body request that waits opens only while it is the latest, in either press order", async () => {
  const { mount, asked, answer, done } = mountRows(1, 1);
  try {
    await expect.poll(() => asked.length).toBe(1);
    answer("line-0:1", bytes());
    await expect.poll(() => mount.querySelector('[data-sent-picture="1"]')).not.toBeNull();
    // The diagram is pressed first and waits for its typefaces; the sent picture pressed next wins.
    const diagram = vi.fn(() => false);
    let faces: (value: string[]) => void = () => {};
    requestViewer(() => new Promise<string[]>((resolve) => (faces = resolve)), diagram);
    (mount.querySelector('[data-sent-picture="1"]') as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    faces(["drawn"]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(diagram).not.toHaveBeenCalled();
    // Pressed the other way round, the waiting diagram is the latest and opens.
    const later = vi.fn(() => false);
    requestViewer(() => Promise.resolve(["drawn"]), later);
    // It waits for the open viewer to go, then opens, being the latest.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(later).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => later.mock.calls.length).toBe(1);
    // The request that took over owns focus; closing must not hand it back to the copy.
    expect(document.activeElement).not.toBe(mount.querySelector('[data-sent-picture="1"]'));
  } finally {
    done();
  }
});

/** A window whose viewers fade out over 600 ms, so a press can land while one is closing. */
function withFade() {
  document.documentElement.style.setProperty("--dur-med", "600ms");
  document.documentElement.style.setProperty("--ease-drift", "ease");
  const media = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) =>
    query.includes("reduced-motion")
      ? ({ ...media(query), matches: false } as MediaQueryList)
      : media(query),
  );
  return () => {
    document.documentElement.style.removeProperty("--dur-med");
    document.documentElement.style.removeProperty("--ease-drift");
    vi.restoreAllMocks();
  };
}

test("during one viewer's close fade, a press in another row and a loading press both wait and only the latest opens, once", async () => {
  const unfade = withFade();
  const { mount, asked, answer, done } = mountRows(3, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    answer("line-0:1", bytes());
    answer("line-1:1", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    (mount.querySelector('[data-sent-picture="1"]') as HTMLElement).click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(
        () =>
          getComputedStyle(document.querySelector("[data-picture-viewer]") as Element)
            .pointerEvents,
      )
      .toBe("none");
    // Another row's copy and a copy still loading are both pressed while it fades; the loading one is latest.
    (mount.querySelectorAll('[data-sent-picture="1"]')[1] as HTMLElement).click();
    mount.querySelectorAll<HTMLElement>("[data-sent-pending]")[0]?.click();
    await expect.poll(() => asked.includes("line-2:1")).toBe(true);
    // The superseded press must not open when the closing viewer goes; only the late answer opens one.
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
    answer("line-2:1", bytes());
    await expect
      .poll(() => document.querySelector("[data-picture-viewer]")?.textContent ?? "", {
        timeout: 3_000,
      })
      .toContain("p2-1.png");
    expect(document.querySelectorAll("[data-picture-viewer]").length).toBe(1);
  } finally {
    unfade();
    done();
  }
});

test("two copies pressed in the same instant open one viewer, the latest after the first goes", async () => {
  const { mount, asked, answer, done } = mountRows(2, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    answer("line-0:1", bytes());
    answer("line-1:1", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    const copies = mount.querySelectorAll<HTMLElement>('[data-sent-picture="1"]');
    // Both presses land before React has mounted the first dialog.
    copies[0]?.click();
    copies[1]?.click();
    await expect.poll(() => document.querySelectorAll("[data-picture-viewer]").length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(document.querySelectorAll("[data-picture-viewer]").length).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect
      .poll(() => document.querySelector("[data-picture-viewer]")?.textContent ?? "")
      .toContain("p1-1.png");
    expect(document.querySelectorAll("[data-picture-viewer]").length).toBe(1);
  } finally {
    done();
  }
});

test("Escape returns focus to the copy that opened the viewer, not a loading copy pressed meanwhile or a request whose card left", async () => {
  const { mount, asked, answer, done } = mountRows(3, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    answer("line-0:1", bytes());
    answer("line-1:1", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    const opener = mount.querySelector('[data-sent-picture="1"]') as HTMLElement;
    opener.click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    mount.querySelector<HTMLElement>("[data-sent-pending]")?.click();
    // A request whose source has left by the time the viewer closes owns nothing.
    let sourceHere = true;
    const gone = vi.fn();
    requestViewer(
      () => "x",
      gone,
      () => sourceHere,
    );
    sourceHere = false;
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
    expect(gone).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(opener);
  } finally {
    done();
  }
});

test("a press queued behind an open viewer is dropped when its row lets the bytes go, and focus goes back to the opener", async () => {
  const { mount, asked, answer, done, scroll } = mountRows(2, 1);
  try {
    await expect.poll(() => asked.length).toBe(2);
    answer("line-0:1", bytes());
    answer("line-1:1", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    const opener = mount.querySelector('[data-sent-picture="1"]') as HTMLElement;
    opener.click();
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).not.toBeNull();
    (mount.querySelectorAll('[data-sent-picture="1"]')[1] as HTMLElement).click();
    // The queued copy's row scrolls away and lets its bytes go before the handoff.
    scroll(false);
    // The open viewer's row keeps its bytes; the queued one lets go.
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => document.querySelector("[data-picture-viewer]")).toBeNull();
    // Focus goes back to the copy that opened the viewer, not to the dropped one or another.
    expect(document.activeElement).toBe(opener);
    const asks = () => asked.filter((id) => id === "line-1:1").length;
    scroll(true);
    await expect.poll(asks).toBe(2);
    answer("line-1:1", bytes());
    await expect.poll(() => mount.querySelectorAll("[data-sent-picture]").length).toBe(2);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.querySelector("[data-picture-viewer]")).toBeNull();
    expect(document.activeElement).toBe(opener);
  } finally {
    done();
  }
});

test("a viewer's hand-on waits out a remount in the same commit and a scheduled open holds the slot until its source cancels", async () => {
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
  // A development remount unmounts and mounts the shell in one commit: the waiter must not run between.
  const end = viewerMounted();
  const waiter = vi.fn(() => false);
  openWhenFree(claimViewer(), waiter);
  end();
  const again = viewerMounted();
  await turn();
  expect(waiter).not.toHaveBeenCalled();
  again();
  await turn();
  expect(waiter).toHaveBeenCalledTimes(1);
  // An open that never attaches holds the slot past any timer, until its source cancels it.
  const first = claimViewer();
  let sourceHere = true;
  openWhenFree(
    first,
    () => true,
    () => sourceHere,
  );
  // Its render is scheduled already: the source going away later does not free the slot by itself.
  sourceHere = false;
  const second = vi.fn(() => true);
  const secondTicket = claimViewer();
  openWhenFree(secondTicket, second);
  await new Promise((resolve) => setTimeout(resolve, 1_300));
  expect(second).not.toHaveBeenCalled();
  cancelViewer(first);
  expect(second).toHaveBeenCalledTimes(1);
  cancelViewer(secondTicket);
});

test("a request hands the ticket that scheduled it to its opener, so a source leaving after that frees the slot for the next", async () => {
  let scheduledBy = 0;
  let sourceHere = true;
  const claimedFirst = requestViewer(
    () => "first",
    (_, ticket) => {
      scheduledBy = ticket;
    },
    () => sourceHere,
  );
  expect(scheduledBy).toBe(claimedFirst);
  // A newer request claims after the first was handed on, and waits for the slot.
  const next = vi.fn(() => true);
  const claimedNext = requestViewer(() => "next", next);
  expect(claimedNext).not.toBe(scheduledBy);
  sourceHere = false;
  expect(next).not.toHaveBeenCalled();
  cancelViewer(scheduledBy);
  expect(next).toHaveBeenCalledTimes(1);
  cancelViewer(claimedNext);
});

test("an open handed to its renderer holds the slot until its dialog attaches, and a source leaving then can tell it has not", () => {
  let ticket = 0;
  requestViewer(
    () => "only",
    (_, scheduling) => {
      ticket = scheduling;
    },
  );
  expect(isReserved(ticket)).toBe(true);
  const attached = viewerMounted();
  expect(isReserved(ticket)).toBe(false);
  attached();
});
