import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { type InstalledApp, launchInstalled } from "../installed/installedApp";
import {
  clickAt,
  type DeskWindow,
  frontWindow,
  pressKeys,
  shownWindows,
  VK,
  workAreaAt,
} from "./overlayDesktop";
import { removalEntries, screenshot, uninstallerOf } from "./windowsMachine";

/**
 * The Settings window on Windows 11 (docs/settings-window.md), as a diagnostic: the installed app,
 * where a window is a real window. Keys and clicks go through Windows' own input (`SendInput`), and
 * which window is in front, where each sits and how many are shown are read through user32, so the
 * check sees what a person at this PC would. It proves what the source journeys cannot, since
 * those keep every window hidden: the window comes forward on a second open, Ctrl+W and the
 * window's own Close control close it, and a window moved before it closed reopens where it was.
 * It runs on Windows only; the Mac and Linux windows are not read by it. A named request runs it
 * (docs/windows.md, "Named journeys"); a batch's whole check leaves it out.
 */

const evidence = process.env.INFINITARY_INSTALLED_EVIDENCE;
/** How far a window edge may sit from where it was left: Windows' invisible resize border. */
const EDGE = 16;

const keep = (name: string, text: string) => {
  if (!evidence) return;
  mkdirSync(evidence, { recursive: true });
  writeFileSync(join(evidence, name), text);
};

/** Every page of the installed app's browser context. */
function pagesOf(app: InstalledApp): Page[] {
  const browser = app.page.context().browser();
  return (browser?.contexts() ?? [app.page.context()]).flatMap((context) => context.pages());
}

/** The Settings window's page, once it is open. */
async function settingsPage(app: InstalledApp): Promise<Page> {
  let found: Page | undefined;
  await expect
    .poll(
      async () => {
        for (const page of pagesOf(app)) {
          if (page.isClosed()) continue;
          const own = await page
            .evaluate(() => document.documentElement.hasAttribute("data-settings-window"))
            .catch(() => false);
          if (own) {
            found = page;
            return true;
          }
        }
        return false;
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return found as Page;
}

async function settingsPageCount(app: InstalledApp): Promise<number> {
  let count = 0;
  for (const page of pagesOf(app)) {
    if (page.isClosed()) continue;
    if (
      await page
        .evaluate(() => document.documentElement.hasAttribute("data-settings-window"))
        .catch(() => false)
    )
      count += 1;
  }
  return count;
}

/** The native window that draws a page: the shown one whose edges match the page's own, in Windows' pixels. */
async function windowOf(page: Page, pid: number): Promise<DeskWindow> {
  const frame = await page.evaluate(() => ({
    x: window.screenX,
    y: window.screenY,
    width: window.outerWidth,
    height: window.outerHeight,
    scale: window.devicePixelRatio,
  }));
  const want = {
    left: frame.x * frame.scale,
    top: frame.y * frame.scale,
    width: frame.width * frame.scale,
    height: frame.height * frame.scale,
  };
  const near = shownWindows([pid]).filter(
    (win) =>
      Math.abs(win.left - want.left) <= EDGE &&
      Math.abs(win.top - want.top) <= EDGE &&
      Math.abs(win.right - win.left - want.width) <= EDGE * 2 &&
      Math.abs(win.bottom - win.top - want.height) <= EDGE * 2,
  );
  if (near.length === 0) throw new Error("No shown window of the app matches this page's edges");
  return near[0] as DeskWindow;
}

const apart = (a: DeskWindow, b: DeskWindow) =>
  Math.max(
    Math.abs(a.left - b.left),
    Math.abs(a.top - b.top),
    Math.abs(a.right - b.right),
    Math.abs(a.bottom - b.bottom),
  );

/** Brings the window to the front by a real click on its title strip. */
async function clickFront(win: DeskWindow, pid: number): Promise<void> {
  clickAt((win.left + win.right) / 2, win.top + 16);
  await expect.poll(() => frontWindow().hwnd).toBe(win.hwnd);
  expect(frontWindow().pid).toBe(pid);
}

test("on Windows the Settings window comes forward on a second open, closes by Ctrl+W and by its Close control, and reopens where it was left", async () => {
  test.setTimeout(20 * 60_000);
  const [entry] = removalEntries();
  if (!entry) throw new Error("The app is not installed");
  process.env.INFINITARY_INSTALLED_APP = join(dirname(uninstallerOf(entry)), "Infinitary.exe");

  const app = await launchInstalled();
  const pid = app.process.pid ?? 0;
  const observed: Record<string, unknown> = {};
  try {
    const { page } = app;
    expect((await page.evaluate(() => window.infinitary.app.healthcheck())).platform).toBe("win32");
    const openAt = (settingsSection: string) =>
      page.evaluate(
        (section) => window.infinitary.settingsWindow.open({ settingsSection: section }),
        settingsSection,
      );

    let first: DeskWindow;
    await test.step("opened, it is a second window of its own, placed on the work area", async () => {
      await openAt("devices");
      const settings = await settingsPage(app);
      await expect.poll(() => shownWindows([pid]).length).toBe(2);
      first = await windowOf(settings, pid);
      const main = await windowOf(page, pid);
      const area = workAreaAt(first.left + 8, first.top + 8);
      expect(first.left).toBeGreaterThanOrEqual(area.left - EDGE);
      expect(first.right).toBeLessThanOrEqual(area.right + EDGE);
      expect(first.top).toBeGreaterThanOrEqual(area.top - EDGE);
      expect(first.bottom).toBeLessThanOrEqual(area.bottom + EDGE);
      // Beside the main window on a side, or over it when the display has no room for either.
      const beside = first.right <= main.left + EDGE || first.left >= main.right - EDGE;
      const over = first.left < main.right && first.right > main.left;
      expect(beside || over).toBe(true);
      observed.placement = { beside, main, settings: first, area };
      if (evidence) screenshot(join(evidence, "settings-window-placed.png"));
    });

    await test.step("a second open from another place brings the same window in front, at the new section", async () => {
      const main = await windowOf(page, pid);
      await clickFront(main, pid);
      const before = first;
      await openAt("automation");
      const settings = await settingsPage(app);
      await expect.poll(() => frontWindow().hwnd).toBe(before.hwnd);
      expect(await settingsPageCount(app)).toBe(1);
      await expect(settings.locator('[data-settings-section="automation"]')).toBeVisible();
      observed.foreground = { frontHwnd: frontWindow().hwnd, settingsHwnd: before.hwnd };
    });

    await test.step("the gear of the main window brings the window forward without drawing Settings there", async () => {
      await clickFront(await windowOf(page, pid), pid);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect.poll(() => frontWindow().hwnd).toBe(first.hwnd);
      await expect(page.locator("[data-settings-tabs]")).toHaveCount(0);
    });

    await test.step("Ctrl+W, pressed as a person presses it, closes the window", async () => {
      expect(frontWindow().hwnd).toBe(first.hwnd);
      pressKeys(VK.ctrl, VK.w);
      await expect.poll(() => settingsPageCount(app), { timeout: 15_000 }).toBe(0);
      await expect.poll(() => shownWindows([pid]).length).toBe(1);
    });

    await test.step("its own Close control closes it, pressed with a real click", async () => {
      await openAt("devices");
      const settings = await settingsPage(app);
      const win = await windowOf(settings, pid);
      await clickFront(win, pid);
      const close = settings.getByRole("button", { name: m.shellTopBarCloseWindow(), exact: true });
      const box = await close.boundingBox();
      if (!box) throw new Error("The Close control is not on the page");
      const scale = await settings.evaluate(() => window.devicePixelRatio);
      clickAt(
        win.left + (box.x + box.width / 2) * scale,
        win.top + (box.y + box.height / 2) * scale,
      );
      await expect.poll(() => settingsPageCount(app), { timeout: 15_000 }).toBe(0);
    });

    await test.step("a window moved before it closed reopens at the bounds it was left at", async () => {
      await openAt("devices");
      let settings = await settingsPage(app);
      await settings.evaluate(() => window.moveBy(24, 24));
      await expect
        .poll(async () => apart(await windowOf(settings, pid), first), { timeout: 10_000 })
        .toBeGreaterThan(8);
      const left = await windowOf(settings, pid);
      await settings.evaluate(() => window.infinitary.settingsWindow.close());
      await expect.poll(() => settingsPageCount(app)).toBe(0);
      await openAt("devices");
      settings = await settingsPage(app);
      const again = await windowOf(settings, pid);
      expect(apart(again, left)).toBeLessThanOrEqual(EDGE);
      observed.reopen = { left, again };
      await settings.evaluate(() => window.infinitary.settingsWindow.close());
    });
  } finally {
    keep("settings-window-windows.json", JSON.stringify(observed, null, 2));
    await app.close();
  }
});
