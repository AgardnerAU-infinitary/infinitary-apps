import { type ElectronApplication, expect, type Page } from "@playwright/test";

/** The app's pages that are the Settings window's (docs/settings-window.md), as its preload marks them. */
async function settingsPages(app: ElectronApplication): Promise<Page[]> {
  const found: Page[] = [];
  for (const page of app.windows()) {
    const marked = await page
      .evaluate(() => document.documentElement.hasAttribute("data-settings-window"))
      .catch(() => false);
    if (marked) found.push(page);
  }
  return found;
}

/** The Settings window's page, once it opened. */
export async function settingsWindowOf(app: ElectronApplication): Promise<Page> {
  let page: Page | undefined;
  await expect
    .poll(async () => {
      page = (await settingsPages(app))[0];
      return page !== undefined;
    })
    .toBe(true);
  return page as Page;
}

/** How many Settings windows are open: never more than one. */
export async function settingsWindowCount(app: ElectronApplication): Promise<number> {
  return (await settingsPages(app)).length;
}

/** Closes the Settings window by its own close control and waits until it is gone. */
export async function closeSettingsWindow(app: ElectronApplication, page: Page): Promise<void> {
  // The page that asked is the one closing, so its own call may end with the page.
  await page.evaluate(() => window.infinitary.settingsWindow.close()).catch(() => undefined);
  await expect.poll(() => settingsWindowCount(app)).toBe(0);
}

/** The section the page shows, as its own mark names it. */
export async function selectedTab(page: Page): Promise<string | null> {
  return page.locator("[data-settings-section]").first().getAttribute("data-settings-section");
}

/** The native id of the Settings window's BrowserWindow, or null when none is open. */
export function settingsWindowId(app: ElectronApplication): Promise<number | null> {
  return app.evaluate(async ({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const own = await win.webContents
        .executeJavaScript('document.documentElement.hasAttribute("data-settings-window")')
        .catch(() => false);
      if (own) return win.id;
    }
    return null;
  });
}

/**
 * Marks the Settings page's current document. A page that starts over (a first-mate switch or
 * removal) is a new document, so the mark is gone from it while the native window stays.
 */
export async function stampSettingsDocument(page: Page): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __documentStamp?: boolean }).__documentStamp = true;
  });
}

/** Whether the page still holds the mark `stampSettingsDocument` set, so it is the same document. */
export function holdsDocumentStamp(page: Page): Promise<boolean> {
  // A read that fails (the page is between documents) throws, so a poll retries it and only a
  // completed read of the new document can say the mark is gone.
  return page.evaluate(
    () => (window as unknown as { __documentStamp?: boolean }).__documentStamp === true,
  );
}

interface OpenSeen {
  opens: Array<{ settled: boolean; error?: string }>;
  drawn: number[];
}

/**
 * Watches every open the main window hands the Settings window: the arrival the Settings page is
 * given, the host's answer to the open, and the page's receipt for that delivery. An open has
 * settled once all three agree, so a check made after it cannot be answering an earlier one. Call
 * it once per launch, before the opens to watch.
 */
export async function trackSettingsOpens(app: ElectronApplication, settingsPage: Page) {
  await settingsPage.evaluate(() => {
    const held = window as unknown as { openArrivals: Array<number | undefined> };
    held.openArrivals = [];
    window.infinitary.settingsWindow.onArrive((arrival) => {
      held.openArrivals.push(arrival.delivery);
    });
  });
  await app.evaluate(({ ipcMain }) => {
    const handlers = (
      ipcMain as typeof ipcMain & {
        _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
      }
    )._invokeHandlers;
    const seen: OpenSeen = { opens: [], drawn: [] };
    (globalThis as { __openSeen?: OpenSeen }).__openSeen = seen;
    const open = handlers.get("inf:settings-window:open");
    const applied = handlers.get("inf:settings-window:applied");
    if (!open || !applied) throw new Error("Missing Settings window handler");
    ipcMain.removeHandler("inf:settings-window:open");
    ipcMain.handle("inf:settings-window:open", (event, ...args) => {
      const slot: { settled: boolean; error?: string } = { settled: false };
      seen.opens.push(slot);
      const answer = open(event, ...args);
      Promise.resolve(answer).then(
        () => {
          slot.settled = true;
        },
        (error: unknown) => {
          slot.settled = true;
          slot.error = String(error);
        },
      );
      return answer;
    });
    ipcMain.removeHandler("inf:settings-window:applied");
    ipcMain.handle("inf:settings-window:applied", (event, delivery: number, how: string) => {
      // A held receipt is never answered, so the open waiting on it stays in flight.
      if ((globalThis as { __holdReceipts?: boolean }).__holdReceipts)
        return new Promise<void>(() => {});
      if (how === "drawn") seen.drawn.push(delivery);
      return applied(event, delivery, how);
    });
  });
  const arrivals = () =>
    settingsPage.evaluate(
      () => (window as unknown as { openArrivals: Array<number | undefined> }).openArrivals,
    );
  const host = () =>
    app.evaluate(() => {
      const seen = (globalThis as { __openSeen?: OpenSeen }).__openSeen;
      return { opens: seen?.opens ?? [], drawn: seen?.drawn ?? [] };
    });
  return {
    arrivals,
    host,
    /** Holds back the Settings page's receipts for the opens that follow, so they stay in flight, or lets them through again. */
    holdReceipts(on: boolean): Promise<void> {
      return app.evaluate((_, hold) => {
        (globalThis as { __holdReceipts?: boolean }).__holdReceipts = hold;
      }, on);
    },
    /** Waits until an open after the first `before` the host has seen has settled, and none is in flight. */
    async settledSince(before: number): Promise<void> {
      await expect
        .poll(async () => {
          const { opens } = await host();
          return opens.length > before && opens.every((open) => open.settled);
        })
        .toBe(true);
    },
    /** Waits until exactly `count` opens reached the page, each answered by the host without error and drawn once. */
    async settled(count: number): Promise<void> {
      await expect
        .poll(async () => {
          const given = await arrivals();
          const seen = await host();
          return JSON.stringify({
            arrivals: given.length,
            opens: seen.opens,
            drawn: given.map((delivery) => seen.drawn.filter((one) => one === delivery).length),
          });
        })
        .toBe(
          JSON.stringify({
            arrivals: count,
            opens: Array.from({ length: count }, () => ({ settled: true })),
            drawn: Array.from({ length: count }, () => 1),
          }),
        );
    },
  };
}
