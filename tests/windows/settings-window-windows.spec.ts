import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "../../src/shared/smallestWindow";
import { type InstalledApp, launchInstalled } from "../installed/installedApp";
import {
  clickAt,
  clientOrigin,
  type DeskWindow,
  frontWindow,
  pressKeys,
  shownWindows,
  VK,
  windowAt,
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

/**
 * Brings the window to the front by a real click on its title strip, at a point Windows' own
 * hit test says belongs to this window: where Settings overlaps the main window, the strip's
 * centre can be Settings'.
 */
async function clickFront(win: DeskWindow, pid: number, page?: Page): Promise<void> {
  // A window already in front needs no click, and its strip may lie wholly inside another's rectangle.
  if (frontWindow().hwnd === win.hwnd) return;
  const width = win.right - win.left;
  // shownWindows lists frontmost first, so only the windows listed before this one can cover it.
  const shown = shownWindows([pid]);
  const above = shown.slice(
    0,
    shown.findIndex((other) => other.hwnd === win.hwnd),
  );
  // The page's own controls along the title strip, in screen pixels: a click on one would operate it.
  const controls: Array<{ left: number; right: number; top: number; bottom: number }> = [];
  if (page) {
    const origin = clientOrigin(win.hwnd);
    const ratio = await page.evaluate(() => window.devicePixelRatio);
    const boxes = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'button, a, input, select, textarea, [role="button"], [role="tab"], [tabindex]:not([tabindex="-1"])',
        ),
      ]
        .map((el) => el.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.top < 48)
        .map((box) => ({ left: box.left, right: box.right, top: box.top, bottom: box.bottom })),
    );
    for (const box of boxes)
      controls.push({
        left: origin.x + box.left * ratio - 4,
        right: origin.x + box.right * ratio + 4,
        top: origin.y + box.top * ratio - 4,
        bottom: origin.y + box.bottom * ratio + 4,
      });
  }
  let point: { x: number; y: number } | undefined;
  // Rows from the usual strip centre outwards, then down the whole top bar, so a point exposed
  // only below the first rows, or beside a control, is still found.
  const rows = [16, ...Array.from({ length: 24 }, (_, i) => 4 + i * 4)].filter(
    (row, i, all) => all.indexOf(row) === i,
  );
  search: for (const down of rows) {
    // Every other pixel across the whole width, centre first, so a narrow exposed part is still found.
    const xs = Array.from({ length: Math.max(0, Math.floor((width - 2) / 2)) }, (_, i) =>
      Math.round(win.left + 1 + i * 2),
    ).sort((a, b) => Math.abs(a - (win.left + width / 2)) - Math.abs(b - (win.left + width / 2)));
    for (const x of xs) {
      const y = win.top + down;
      const covered = above.some(
        (other) => x >= other.left && x < other.right && y >= other.top && y < other.bottom,
      );
      // The hit test is a process each time, so only a point no window above covers is asked.
      const onControl = controls.some(
        (box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
      if (!covered && !onControl && windowAt(x, y).hwnd === win.hwnd) {
        point = { x, y };
        break search;
      }
    }
  }
  if (!point)
    throw new Error("No point on the window's title area belongs to it: another window covers it");
  clickAt(point.x, point.y);
  await expect.poll(() => frontWindow().hwnd).toBe(win.hwnd);
  expect(frontWindow().pid).toBe(pid);
}

/** The installed app, started on a data folder of its own so no earlier window's bounds are remembered. */
async function startInstalled() {
  const [entry] = removalEntries();
  if (!entry) throw new Error("The app is not installed");
  process.env.INFINITARY_INSTALLED_APP = join(dirname(uninstallerOf(entry)), "Infinitary.exe");
  const app = await launchInstalled();
  const { page } = app;
  expect((await page.evaluate(() => window.infinitary.app.healthcheck())).platform).toBe("win32");
  return {
    app,
    page,
    pid: app.process.pid ?? 0,
    openAt: (settingsSection: string) =>
      page.evaluate(
        (section) => window.infinitary.settingsWindow.open({ settingsSection: section }),
        settingsSection,
      ),
    scale: () => page.evaluate(() => window.devicePixelRatio),
  };
}

/**
 * Moves and sizes a page's window in Windows' pixels and waits until Windows reports it there.
 * With `from`, the same native sample must also show the move and the resize each past the
 * tolerance, so a window that has barely changed is not taken for placed.
 */
async function placeWindow(
  page: Page,
  pid: number,
  scale: number,
  to: { left: number; top: number; width: number; height: number },
  from?: DeskWindow,
): Promise<DeskWindow> {
  // The window API takes whole page pixels; the wait targets what those arguments really mean.
  const args = [to.left, to.top, to.width, to.height].map((value) => Math.round(value / scale));
  const [left = 0, top = 0, width = 0, height = 0] = args.map((value) => value * scale);
  await page.evaluate(([x = 0, y = 0, w = 0, h = 0]) => {
    window.resizeTo(w, h);
    window.moveTo(x, y);
  }, args);
  let placed: DeskWindow | undefined;
  await expect
    .poll(async () => {
      const win = await windowOf(page, pid);
      const off = Math.max(
        Math.abs(win.left - left),
        Math.abs(win.top - top),
        Math.abs(win.right - win.left - width),
        Math.abs(win.bottom - win.top - height),
      );
      const changed =
        !from ||
        (Math.max(Math.abs(win.left - from.left), Math.abs(win.top - from.top)) > EDGE &&
          Math.max(
            Math.abs(win.right - win.left - (from.right - from.left)),
            Math.abs(win.bottom - win.top - (from.bottom - from.top)),
          ) > EDGE);
      if (off <= EDGE && changed) placed = win;
      return placed !== undefined;
    })
    .toBe(true);
  return placed as DeskWindow;
}

/** A window's visible edges, in the same Windows pixels as the display's work area. */
const framed = (win: DeskWindow) => ({
  left: win.frameLeft,
  top: win.frameTop,
  right: win.frameRight,
  bottom: win.frameBottom,
});
const inside = (
  win: DeskWindow,
  area: { left: number; top: number; right: number; bottom: number },
) => {
  const f = framed(win);
  return (
    f.left >= area.left && f.right <= area.right && f.top >= area.top && f.bottom <= area.bottom
  );
};
const overlaps = (a: DeskWindow, b: DeskWindow) => {
  const x = framed(a);
  const y = framed(b);
  return x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom;
};

// Each first placement starts its own app process: Settings saves the bounds it closed at, so a
// second case in one process would measure a reopen.
for (const side of ["left", "right"] as const) {
  test(`on Windows Settings opens on the roomy side of a main window at the ${side} edge`, async () => {
    test.setTimeout(10 * 60_000);
    const { app, page, pid, openAt, scale } = await startInstalled();
    const observed: Record<string, unknown> = {};
    try {
      const ratio = await scale();
      const start = await windowOf(page, pid);
      const area = workAreaAt(start.left + 8, start.top + 8);
      const height = Math.min(SMALLEST_WINDOW.height * ratio + 100, area.bottom - area.top);
      const width = SMALLEST_WINDOW.width * ratio;
      const main = await placeWindow(page, pid, ratio, {
        left: side === "left" ? area.left : area.right - width,
        top: area.top,
        width,
        height,
      });
      // Room is read from where Windows settled the main window, never from the size asked for,
      // in the same Windows pixels as the Settings window's own edges.
      const roomOnRight = area.right - main.frameRight;
      const roomOnLeft = main.frameLeft - area.left;
      const needs = SMALLEST_WINDOW.width * ratio;
      const roomier = roomOnRight >= roomOnLeft ? "right" : "left";
      const most = Math.max(roomOnLeft, roomOnRight);
      // Windows' invisible resize border is up to EDGE wide on each window, so a room within EDGE
      // of the width needed is neither clearly enough nor clearly too little.
      const clearlyRoom = most >= needs + EDGE;
      const clearlyNone = most < needs - EDGE;
      observed[`measured-${side}`] = { main, area, roomOnLeft, roomOnRight, needs, roomier };
      // The no-room case has its own test below; a side test runs only where its room is forced.
      test.skip(
        !clearlyRoom,
        `The display leaves ${most} px beside the main window against ${needs} needed${clearlyNone ? "" : `, within the window border's ${EDGE} px`}: this display cannot force the ${side} case`,
      );
      await openAt("devices");
      const settings = await settingsPage(app);
      await expect.poll(() => shownWindows([pid]).length).toBe(2);
      const win = await windowOf(settings, pid);
      expect(inside(win, area)).toBe(true);
      // Beside the main window, on the side with more room, and not on the other one.
      if (roomier === "right") expect(win.frameLeft).toBeGreaterThanOrEqual(main.frameRight);
      else expect(win.frameRight).toBeLessThanOrEqual(main.frameLeft);
      expect(overlaps(win, main)).toBe(false);
      observed[`placement-${side}`] = { main, settings: win, area, roomier };
      if (evidence) screenshot(join(evidence, `settings-window-placed-${side}.png`));
    } finally {
      keep(`settings-window-windows-${side}.json`, JSON.stringify(observed, null, 2));
      await app.close();
    }
  });
}

test("on Windows Settings opens over a main window that fills the display, still on the work area", async () => {
  test.setTimeout(10 * 60_000);
  const { app, page, pid, openAt, scale } = await startInstalled();
  const observed: Record<string, unknown> = {};
  try {
    const ratio = await scale();
    const start = await windowOf(page, pid);
    const area = workAreaAt(start.left + 8, start.top + 8);
    const main = await placeWindow(page, pid, ratio, {
      left: area.left,
      top: area.top,
      width: area.right - area.left,
      height: area.bottom - area.top,
    });
    await openAt("devices");
    const settings = await settingsPage(app);
    await expect.poll(() => shownWindows([pid]).length).toBe(2);
    const win = await windowOf(settings, pid);
    expect(inside(win, area)).toBe(true);
    expect(overlaps(win, main)).toBe(true);
    observed.placement = { main, settings: win, area };
    if (evidence) screenshot(join(evidence, "settings-window-placed.png"));
  } finally {
    keep("settings-window-windows-full.json", JSON.stringify(observed, null, 2));
    await app.close();
  }
});

test("on Windows the Settings window comes forward on a second open, closes by Ctrl+W and by its Close control, and reopens where it was left", async () => {
  test.setTimeout(20 * 60_000);
  const { app, page, pid, openAt, scale } = await startInstalled();
  const observed: Record<string, unknown> = {};
  const closeSettings = async () => {
    const own = await settingsPage(app);
    await own.evaluate(() => window.infinitary.settingsWindow.close());
    await expect.poll(() => settingsPageCount(app)).toBe(0);
  };
  try {
    await openAt("devices");
    const first = await windowOf(await settingsPage(app), pid);
    await expect.poll(() => shownWindows([pid]).length).toBe(2);

    await test.step("a second open from another place brings the same window in front, at the new section", async () => {
      const main = await windowOf(page, pid);
      await clickFront(main, pid, page);
      await openAt("automation");
      const settings = await settingsPage(app);
      await expect.poll(() => frontWindow().hwnd).toBe(first.hwnd);
      expect(await settingsPageCount(app)).toBe(1);
      await expect(settings.locator('[data-settings-section="automation"]')).toBeVisible();
      observed.foreground = { frontHwnd: frontWindow().hwnd, settingsHwnd: first.hwnd };
    });

    await test.step("the gear of the main window brings the window forward without drawing Settings there", async () => {
      await clickFront(await windowOf(page, pid), pid, page);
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

    await test.step("its own Close control closes that window, pressed with a real click, and leaves the main one", async () => {
      const main = await windowOf(page, pid);
      await openAt("devices");
      const settings = await settingsPage(app);
      const win = await windowOf(settings, pid);
      await clickFront(win, pid, settings);
      const close = settings
        .locator("[data-window-controls]")
        .getByRole("button", { name: m.shellTopBarCloseWindow(), exact: true });
      await expect(close).toHaveCount(1);
      await expect(close).toBeVisible();
      const box = await close.boundingBox();
      if (!box) throw new Error("The Close control has no box on the page");
      // Page pixels to screen pixels from this window's own client origin, as Windows maps it.
      const origin = clientOrigin(win.hwnd);
      const ratio = await scale();
      clickAt(
        origin.x + (box.x + box.width / 2) * ratio,
        origin.y + (box.y + box.height / 2) * ratio,
      );
      await expect
        .poll(() => shownWindows([pid]).some((w) => w.hwnd === win.hwnd), { timeout: 15_000 })
        .toBe(false);
      expect(shownWindows([pid]).map((w) => w.hwnd)).toEqual([main.hwnd]);
      expect(await settingsPageCount(app)).toBe(0);
      expect((await page.evaluate(() => window.infinitary.app.healthcheck())).platform).toBe(
        "win32",
      );
    });

    await test.step("a window moved and resized before it closed reopens at those bounds, not the ones it opened at", async () => {
      await openAt("devices");
      let settings = await settingsPage(app);
      const original = await windowOf(settings, pid);
      const ratio = await scale();
      const area = workAreaAt(original.left + 8, original.top + 8);
      const minW = SMALLEST_WINDOW.width * ratio;
      const minH = SMALLEST_WINDOW.height * ratio;
      const w = original.right - original.left;
      const h = original.bottom - original.top;
      // A target the window can really take: inside the work area and at least its minimum size.
      // Position and size change independently, so some axis moves past the tolerance and some
      // axis resizes past it; the display is a prerequisite only when no rectangle gives both.
      // Amounts come from the margins themselves, so a display with little room is still searched:
      // the room left in the work area and the size the window can give up, whole and halved.
      const options = (start: number, size: number, from: number, to: number, min: number) => {
        const room = to - from - size;
        const spare = size - min;
        const before = start - from;
        const after = to - start - size;
        // The window API takes whole page pixels, so each amount is a whole number of them: the
        // smallest above the tolerance is one of the candidates, not rounded up to a coarser step.
        const wholePage = (amount: number) => Math.floor(amount / ratio) * ratio;
        const snap = (value: number) => Math.round(value / ratio) * ratio;
        const smallest = Math.ceil((EDGE + 1) / ratio) * ratio;
        const amounts = [
          ...new Set(
            [
              80 * ratio,
              60 * ratio,
              40 * ratio,
              smallest,
              smallest + ratio,
              room,
              room / 2,
              spare,
              spare / 2,
              before,
              after,
            ]
              .map(wholePage)
              .filter((amount) => amount > EDGE),
          ),
        ];
        const found: Array<{ next: number; length: number; move: number; grow: number }> = [];
        for (const move of [0, ...amounts, ...amounts.map((a) => -a)]) {
          for (const grow of [0, ...amounts, ...amounts.map((a) => -a)]) {
            // The window takes whole page pixels for origin and size alike, so the target is
            // snapped to one and the move and growth are what that target really changes.
            const next = snap(start + move);
            const length = snap(size + grow);
            if (next >= from && next + length <= to && length >= min)
              found.push({ next, length, move: next - start, grow: length - size });
          }
        }
        return found;
      };
      const acrossOptions = options(original.left, w, area.left, area.right, minW);
      const downOptions = options(original.top, h, area.top, area.bottom, minH);
      let choice:
        | { across: (typeof acrossOptions)[number]; down: (typeof downOptions)[number] }
        | undefined;
      for (const across of acrossOptions) {
        for (const down of downOptions) {
          const movesEnough = Math.max(Math.abs(across.move), Math.abs(down.move)) > EDGE;
          const growsEnough = Math.max(Math.abs(across.grow), Math.abs(down.grow)) > EDGE;
          if (movesEnough && growsEnough) {
            choice = { across, down };
            break;
          }
        }
        if (choice) break;
      }
      if (!choice)
        throw new Error(
          "The work area leaves no room to move and resize the window past the tolerance",
        );
      const { across, down } = choice;
      const moved = await placeWindow(
        settings,
        pid,
        ratio,
        {
          left: across.next,
          top: down.next,
          width: across.length,
          height: down.length,
        },
        original,
      );
      const shifted = (a: DeskWindow, b: DeskWindow) =>
        Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top));
      const resized = (a: DeskWindow, b: DeskWindow) =>
        Math.max(
          Math.abs(a.right - a.left - (b.right - b.left)),
          Math.abs(a.bottom - a.top - (b.bottom - b.top)),
        );
      expect(shifted(moved, original)).toBeGreaterThan(EDGE);
      expect(resized(moved, original)).toBeGreaterThan(EDGE);
      await closeSettings();
      await openAt("devices");
      settings = await settingsPage(app);
      const again = await windowOf(settings, pid);
      expect(shifted(again, moved)).toBeLessThanOrEqual(EDGE);
      expect(resized(again, moved)).toBeLessThanOrEqual(EDGE);
      expect(shifted(again, original)).toBeGreaterThan(EDGE);
      expect(resized(again, original)).toBeGreaterThan(EDGE);
      observed.reopen = { original, moved, again };
      await closeSettings();
    });
  } finally {
    keep("settings-window-windows.json", JSON.stringify(observed, null, 2));
    await app.close();
  }
});
