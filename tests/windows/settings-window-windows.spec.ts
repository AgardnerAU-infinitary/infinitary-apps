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
    const scaleOf = () => page.evaluate(() => window.devicePixelRatio);
    const closeSettings = async () => {
      const own = await settingsPage(app);
      await own.evaluate(() => window.infinitary.settingsWindow.close());
      await expect.poll(() => settingsPageCount(app)).toBe(0);
    };
    /** Puts the main window `side` of the work area at a width that leaves Settings' 960-pixel minimum beside it, or says there is no room. */
    const arrangeMain = async (side: "left" | "right"): Promise<boolean> => {
      const main = await windowOf(page, pid);
      const area = workAreaAt(main.left + 8, main.top + 8);
      const scale = await scaleOf();
      const width = 800 * scale;
      if (area.right - area.left < width + 960 * scale + EDGE * 4) return false;
      const left = side === "left" ? area.left : area.right - width;
      await page.evaluate(
        ([x = 0, y = 0, w = 800, h = 700]) => {
          window.resizeTo(w, h);
          window.moveTo(x, y);
        },
        [left / scale, area.top / scale, 800, Math.min(700, (area.bottom - area.top) / scale)],
      );
      await expect
        .poll(async () => Math.abs((await windowOf(page, pid)).left - left))
        .toBeLessThanOrEqual(EDGE);
      return true;
    };

    for (const side of ["left", "right"] as const) {
      await test.step(`opened with the main window at the ${side} edge, it sits on the roomy side`, async () => {
        const room = await arrangeMain(side);
        observed[`room-${side}`] = room;
        if (!room) {
          test.info().annotations.push({
            type: `no-room-${side}`,
            description: "this display is too narrow to fit both windows side by side",
          });
          return;
        }
        await openAt("devices");
        const settings = await settingsPage(app);
        await expect.poll(() => shownWindows([pid]).length).toBe(2);
        const win = await windowOf(settings, pid);
        const main = await windowOf(page, pid);
        if (side === "left") expect(win.left).toBeGreaterThanOrEqual(main.right - EDGE);
        else expect(win.right).toBeLessThanOrEqual(main.left + EDGE);
        const area = workAreaAt(win.left + 8, win.top + 8);
        expect(win.left).toBeGreaterThanOrEqual(area.left - EDGE);
        expect(win.right).toBeLessThanOrEqual(area.right + EDGE);
        expect(win.top).toBeGreaterThanOrEqual(area.top - EDGE);
        expect(win.bottom).toBeLessThanOrEqual(area.bottom + EDGE);
        observed[`placement-${side}`] = { main, settings: win, area };
        if (evidence) screenshot(join(evidence, `settings-window-placed-${side}.png`));
        await closeSettings();
      });
    }

    await test.step("opened over a main window that fills the display, it still sits on the work area", async () => {
      await page.evaluate(() => window.moveTo(0, 0));
      const main = await windowOf(page, pid);
      const area = workAreaAt(main.left + 8, main.top + 8);
      await page.evaluate(
        ([w = 800, h = 700]) => window.resizeTo(w, h),
        [
          (area.right - area.left) / (await scaleOf()),
          (area.bottom - area.top) / (await scaleOf()),
        ],
      );
      await openAt("devices");
      const settings = await settingsPage(app);
      await expect.poll(() => shownWindows([pid]).length).toBe(2);
      first = await windowOf(settings, pid);
      expect(first.left).toBeGreaterThanOrEqual(area.left - EDGE);
      expect(first.right).toBeLessThanOrEqual(area.right + EDGE);
      expect(first.top).toBeGreaterThanOrEqual(area.top - EDGE);
      expect(first.bottom).toBeLessThanOrEqual(area.bottom + EDGE);
      // With no room beside it the window may overlap the main one but never leave the display.
      observed.placement = { main: await windowOf(page, pid), settings: first, area };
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
      const close = settings
        .locator("[data-window-controls]")
        .getByRole("button", { name: m.shellTopBarCloseWindow(), exact: true });
      await expect(close).toHaveCount(1);
      // Page pixels to screen pixels: the window's outer corner plus the frame around the page.
      const at = await settings.evaluate(
        (box) => {
          const frame = (window.outerWidth - window.innerWidth) / 2;
          const caption = window.outerHeight - window.innerHeight - frame;
          return {
            x: (window.screenX + frame + box.x + box.width / 2) * window.devicePixelRatio,
            y: (window.screenY + caption + box.y + box.height / 2) * window.devicePixelRatio,
          };
        },
        (await close.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 },
      );
      clickAt(at.x, at.y);
      await expect.poll(() => settingsPageCount(app), { timeout: 15_000 }).toBe(0);
      // Only the Settings window went: the main window is still shown and still answers.
      await expect.poll(() => shownWindows([pid]).length).toBe(1);
      expect((await page.evaluate(() => window.infinitary.app.healthcheck())).platform).toBe(
        "win32",
      );
    });

    await test.step("a window moved and resized before it closed reopens at those bounds, not the ones it opened at", async () => {
      await openAt("devices");
      let settings = await settingsPage(app);
      const original = await windowOf(settings, pid);
      const scale = await scaleOf();
      const area = workAreaAt(original.left + 8, original.top + 8);
      const toLeft = original.left + 64 * scale > area.right - 200 * scale;
      await settings.evaluate(
        ([dx = 0, dy = 0]) => {
          window.moveBy(dx, dy);
          window.resizeBy(48, 40);
        },
        [toLeft ? -64 : 64, original.top + 90 * scale > area.bottom - 200 * scale ? -48 : 48],
      );
      await expect
        .poll(async () => apart(await windowOf(settings, pid), original), { timeout: 10_000 })
        .toBeGreaterThan(EDGE * 2);
      const moved = await windowOf(settings, pid);
      await closeSettings();
      await openAt("devices");
      settings = await settingsPage(app);
      const again = await windowOf(settings, pid);
      expect(apart(again, moved)).toBeLessThanOrEqual(EDGE);
      expect(apart(again, original)).toBeGreaterThan(EDGE);
      observed.reopen = { original, moved, again };
      await closeSettings();
    });
  } finally {
    keep("settings-window-windows.json", JSON.stringify(observed, null, 2));
    await app.close();
  }
});
