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

/** Whether the page's selected tab is its first, which is where a document that starts over lands. */
export async function atStartSection(page: Page): Promise<boolean> {
  const tabs = page.getByRole("tab");
  const first = await tabs.first().getAttribute("aria-selected");
  return first === "true";
}
