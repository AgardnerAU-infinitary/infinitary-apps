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
