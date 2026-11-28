import { expect, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { seededHome, subscribed } from "./freshHome";
import { answerStack, bodyDrawn, inCardBody, SHOWN_ENTRY } from "./stack";
import { openWindow } from "./window";

/**
 * The real window with a card whose body holds a diagram and whose thread
 * holds a sent picture (INA-18 part 1): a diagram press waits for the card's
 * typefaces, which the window reads once, so each scenario owns its window.
 */
/** The task of the browser view the docked scenario opens; the seed names the same one. */
export const BROWSER_TASK = "browser-task-1";
export const TITLE = "Which login screen do you mean?";

export const shown = (selector: string) =>
  document.querySelector<HTMLElement>(`${SHOWN_ENTRY} ${selector}`);
export const dialogs = () => [...document.querySelectorAll<HTMLElement>("[data-picture-viewer]")];
const source = (dialog: HTMLElement | undefined) =>
  dialog?.querySelector("img")?.getAttribute("src") ?? "";
export const isDrawing = (dialog: HTMLElement | undefined) =>
  source(dialog).startsWith("data:image/svg");
export const isSent = (dialog: HTMLElement | undefined) =>
  source(dialog).startsWith("data:image/png");

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/**
 * Holds each typeface read the viewer asks for until `release`, as a slow disk would.
 * `settled` answers once every released read has been read into the diagram's request and the
 * window has drawn after it, so a test can assert that nothing opened afterwards.
 */
export function holdFaces() {
  const real = window.fetch.bind(window);
  const held: (() => void)[] = [];
  const fetches: Promise<unknown>[] = [];
  const readers: Promise<unknown>[] = [];
  vi.spyOn(window, "fetch").mockImplementation((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!/\.woff2(\?|$)/.test(url)) return real(input, init);
    return new Promise((resolve, reject) => {
      held.push(() => {
        const read = real(input, init);
        fetches.push(read.catch(() => undefined));
        read.then(resolve, reject);
      });
    });
  });
  const readAsDataURL = FileReader.prototype.readAsDataURL;
  vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function (
    this: FileReader,
    blob,
  ) {
    readers.push(new Promise((done) => this.addEventListener("loadend", done, { once: true })));
    readAsDataURL.call(this, blob);
  });
  return {
    count: () => held.length,
    release: () => {
      for (const go of held.splice(0)) go();
    },
    async settled() {
      await Promise.all(fetches);
      await expect.poll(() => readers.length).toBe(fetches.length);
      await Promise.all(readers);
      await turn();
      await frame();
      await frame();
    },
  };
}

/** Opens the window on the card; `holdSentBytes` keeps the sent copy loading until the returned `release`. */
export async function mountWindow(holdSentBytes = false, docked = false) {
  const home = subscribed(await seededHome({ title: TITLE, docked }));
  const bridge = fakeBridge(home);
  answerStack(bridge, home);
  let release: () => void = () => {};
  if (holdSentBytes) {
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = home["inf:conversation:picture"];
    bridge.answer("inf:conversation:picture", async (...request) => {
      await gate;
      return typeof real === "function" ? await real(...request) : (real ?? null);
    });
  }
  if (docked) {
    // The core holds a task's browser in memory, so the seeded record has none: its one open page
    // is all the view needs to dock the card that opened it.
    const record = home["inf:tasks:detail"];
    bridge.answer("inf:tasks:detail", async (...request) => {
      const detail = typeof record === "function" ? await record(...request) : record;
      if (!detail) throw new Error("The seeded home read no record for the browser's task");
      return {
        ...detail,
        browser: {
          state: "open",
          site: "localhost:5173",
          url: "http://localhost:5173/",
          title: "Login",
          session: "session-1",
          generation: 1,
        },
      };
    });
    for (const channel of ["inf:browser:watch", "inf:browser:unwatch", "inf:browser:size"] as const)
      bridge.answer(channel, { ok: true } as never);
  }
  await page.viewport(1280, 820);
  await openWindow(bridge);
  await expect.element(page.getByRole("region", { name: TITLE, exact: true })).toBeVisible();
  const frame = await bodyDrawn(TITLE);
  return {
    release,
    frame,
    bridge,
    home,
    /** Focuses the diagram in the card's body and presses Enter, the way the keyboard opens it. */
    async pressDiagram() {
      frame.focus();
      await inCardBody(TITLE, () => document.querySelector<SVGElement>("figure svg")?.focus());
      await userEvent.keyboard("{Enter}");
    },
  };
}

/** Two drawn frames: what the window did in answer to the last event has been drawn. */
export const drawn = async () => {
  await frame();
  await frame();
};
