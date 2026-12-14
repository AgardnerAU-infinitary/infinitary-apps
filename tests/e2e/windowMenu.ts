import type { ElectronApplication, Page } from "@playwright/test";
import { readInMain } from "./mainProcess";

/**
 * The disposable Linux CI desktop, the one place a journey may use the system clipboard: there the
 * window's copy fills the clipboard Electron's edit flags read, so a menu's Paste can be picked.
 */
export const DISPOSABLE_DESKTOP = process.platform === "linux" && process.env.CI === "true";

/** A row of a menu the window popped: an item with whether it can be picked, or the line between items. */
export type ShownRow = { id: string; enabled: boolean } | "separator";

/** Where a menu the window popped was placed: at a point, or at the pointer when `x` and `y` are absent. */
export type ShownPlacement = { x?: number; y?: number; sourceType?: string };

type Watch = {
  menus: Electron.Menu[];
  placements: ShownPlacement[];
  held: () => Promise<string>;
  hold: (words: string) => Promise<void>;
};

/**
 * Watches the window's own right-click menus (docs/keyboard.md, "Copy with the pointer") from the
 * main process: each menu the window pops is kept for `shownMenus` and `pickInMenu` and drawn
 * nowhere, since a native menu would hold the main process until it closes.
 *
 * The window's copy command reaches the system clipboard only on `DISPOSABLE_DESKTOP`. Anywhere
 * else it goes to a private clipboard here, so a run never replaces the clipboard of the computer
 * it runs on: copy keeps the selection of the frame holding focus, as the system's copy would.
 * A menu's Paste follows that computer's own clipboard, so a journey picks it only on
 * `DISPOSABLE_DESKTOP`.
 */
export async function watchWindowMenus(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow, Menu, clipboard }, system) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!contents) throw new Error("no window to watch");
    const watch: Watch = {
      menus: [],
      placements: [],
      held: async () => clipboard.readText(),
      hold: async (words) => clipboard.writeText(words),
    };
    Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
      watch.menus.push(this);
      watch.placements.push({ x: options?.x, y: options?.y, sourceType: options?.sourceType });
    };
    if (!system) {
      let held = "";
      let copying: Promise<unknown> = Promise.resolve();
      watch.held = async () => {
        await copying;
        return held;
      };
      watch.hold = async (words) => {
        held = words;
      };
      contents.copy = () => {
        copying = (contents.focusedFrame ?? contents.mainFrame)
          .executeJavaScript("getSelection().toString()")
          .then((words: unknown) => {
            held = String(words);
          });
      };
    }
    (globalThis as { windowMenuWatch?: Watch }).windowMenuWatch = watch;
  }, DISPOSABLE_DESKTOP);
}

/** Every menu the window popped since `watchWindowMenus`, in order, each as its rows. */
export function shownMenus(app: ElectronApplication): Promise<ShownRow[][]> {
  return readInMain(() =>
    app.evaluate(() => {
      const watch = (globalThis as { windowMenuWatch?: Watch }).windowMenuWatch;
      if (!watch) throw new Error("watchWindowMenus first");
      return watch.menus.map((menu) =>
        menu.items.map(
          (item): ShownRow =>
            item.type === "separator" ? "separator" : { id: item.id, enabled: item.enabled },
        ),
      );
    }),
  );
}

/** Where each menu the window popped since `watchWindowMenus` was placed, in order. */
export function shownPlacements(app: ElectronApplication): Promise<ShownPlacement[]> {
  return readInMain(() =>
    app.evaluate(() => {
      const watch = (globalThis as { windowMenuWatch?: Watch }).windowMenuWatch;
      if (!watch) throw new Error("watchWindowMenus first");
      return watch.placements;
    }),
  );
}

/**
 * Picks the item `id` in the newest menu the window popped, as the person's click would; a
 * greyed-out item refuses, since the person cannot click it.
 */
export async function pickInMenu(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate((_, id) => {
    const watch = (globalThis as { windowMenuWatch?: Watch }).windowMenuWatch;
    const item = watch?.menus.at(-1)?.getMenuItemById(id);
    if (!item) throw new Error(`no ${id} in the window's newest menu`);
    if (!item.enabled) throw new Error(`${id} is greyed out in the window's newest menu`);
    item.click();
  }, id);
}

/** The words the window's copy command last put on the clipboard. */
export function clipboardWords(app: ElectronApplication): Promise<string> {
  return readInMain(() =>
    app.evaluate(() => {
      const watch = (globalThis as { windowMenuWatch?: Watch }).windowMenuWatch;
      if (!watch) throw new Error("watchWindowMenus first");
      return watch.held();
    }),
  );
}

/** Puts `words` on the clipboard, so a later copy that copied nothing cannot pass for one that did. */
export async function holdOnClipboard(app: ElectronApplication, words: string): Promise<void> {
  await app.evaluate((_, words) => {
    const watch = (globalThis as { windowMenuWatch?: Watch }).windowMenuWatch;
    if (!watch) throw new Error("watchWindowMenus first");
    return watch.hold(words);
  }, words);
}

/** A right click at a point of the window, as the person's pointer gives one. */
export async function rightClickAt(page: Page, point: { x: number; y: number }): Promise<void> {
  await page.mouse.click(point.x, point.y, { button: "right" });
}

/**
 * Arms the next menu the window pops, shown for real rather than watched, to be picked by keys
 * on a Mac: as the native menu opens, the app's own event queue gets Down once for each item
 * the arrows stop on up to `id`, then Return, the key events the keyboard sends the open menu.
 * The events are posted to this app alone, so no other app on the desktop receives them. A menu
 * without the item closes at once, and one the keys miss after a few seconds, so neither holds
 * the main process.
 */
export async function pickNextMenuByKeys(app: ElectronApplication, id: string): Promise<void> {
  await app.evaluate(({ app: electronApp, Menu }, id) => {
    const load = process.getBuiltinModule("node:module").createRequire;
    const koffi = load(`${electronApp.getAppPath()}/package.json`)("koffi");
    const objc = koffi.load("/usr/lib/libobjc.A.dylib");
    koffi.load("/System/Library/Frameworks/AppKit.framework/AppKit");
    const keys = globalThis as { menuKeyPoint?: unknown; menuPopup?: Electron.Menu["popup"] };
    keys.menuKeyPoint ??= koffi.struct("InfinitaryMenuKeyPoint", { x: "double", y: "double" });
    const getClass = objc.func("objc_getClass", "void *", ["str"]);
    const selector = objc.func("sel_registerName", "void *", ["str"]);
    const send = objc.func("objc_msgSend", "void *", ["void *", "void *"]);
    const sendString = objc.func("objc_msgSend", "void *", ["void *", "void *", "str"]);
    // keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:
    const keyEvent = objc.func("objc_msgSend", "void *", [
      "void *",
      "void *",
      "ulong",
      keys.menuKeyPoint,
      "ulong",
      "double",
      "long",
      "void *",
      "void *",
      "void *",
      "bool",
      "ushort",
    ]);
    const post = objc.func("objc_msgSend", "void", ["void *", "void *", "void *", "bool"]);
    const application = send(getClass("NSApplication"), selector("sharedApplication"));
    const press = (characters: string, keyCode: number) => {
      const text = sendString(getClass("NSString"), selector("stringWithUTF8String:"), characters);
      // NSEventTypeKeyDown and NSEventTypeKeyUp.
      for (const type of [10, 11])
        post(
          application,
          selector("postEvent:atStart:"),
          keyEvent(
            getClass("NSEvent"),
            selector(
              "keyEventWithType:location:modifierFlags:timestamp:windowNumber:context:characters:charactersIgnoringModifiers:isARepeat:keyCode:",
            ),
            type,
            { x: 0, y: 0 },
            0,
            0,
            0,
            null,
            text,
            text,
            false,
            keyCode,
          ),
          false,
        );
    };
    // A try whose command opened no menu leaves its wrapper in place; wrapping that one too
    // would press the keys twice, so each wrapper wraps the real popup.
    keys.menuPopup ??= Menu.prototype.popup;
    const popup = keys.menuPopup;
    Menu.prototype.popup = function (this: Electron.Menu, options?: Electron.PopupOptions) {
      Menu.prototype.popup = popup;
      const stops = this.items.filter((item) => item.type !== "separator" && item.enabled);
      const downs = stops.findIndex((item) => item.id === id) + 1;
      this.once("menu-will-show", () => {
        if (downs === 0) {
          this.closePopup();
          return;
        }
        // NSDownArrowFunctionKey and the Down key's code, then Return's.
        for (let down = 0; down < downs; down++) press("\uF701", 125);
        press("\r", 36);
        setTimeout(() => this.closePopup(), 3000);
      });
      popup.call(this, options);
    };
  }, id);
}
