import { join } from "node:path";
import {
  type SettingsArrival,
  type SettingsWindowState,
  settingsWindowArgument,
} from "@shared/settingsWindow";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { app, BrowserWindow, screen, type WebContents } from "electron";
import { hostDesktop, hostPlatform } from "../core/platform";
import { broadcast } from "./ipc";
import { followWindowCommands, moveCommands, shellCommands } from "./keyboard";
import type { KeyReminderStore } from "./keyReminders";
import { followRendererRecovery } from "./rendererRecovery";
import { assertSecurityBaseline, REQUIRED_WEB_PREFERENCES } from "./security/baseline";
import { lockdownNavigation } from "./security/navigation";
import type { RendererSourceOptions } from "./security/rendererSource";
import {
  type Box,
  placeBeside,
  SETTINGS_WINDOW_HEIGHT,
  SETTINGS_WINDOW_WIDTH,
  SettingsWindowSlot,
} from "./settingsWindowRules";
import type { Shell } from "./shell";
import { followWindowState } from "./windowControls";
import { mainWindowMaterial, windowMaterialOptions } from "./windowMaterial";
import { followWindowSize } from "./windowSize";
import { markSettingsWindow, openMainWindows } from "./windows";

/**
 * Settings in a window of its own (docs/settings-window.md): one window at
 * most, made like the main window and drawing Settings alone, so the card
 * that sent a person there stays on the main window's stack. A card's
 * Settings button opens it (`inf:settings-window:open`); it follows the main
 * window's first mate (`startWindowsOver` reloads it) and goes with the main
 * window.
 */

const desktop = hostDesktop();

export type SettingsWindowOptions = {
  mainDir: string;
  rendererSource: RendererSourceOptions;
  shell: Pick<
    Shell,
    "preferences" | "keymap" | "size" | "dispatch" | "windowFocused" | "windowFront"
  >;
  hideWindow: boolean;
  isDev: boolean;
  isRelease: boolean;
  pageArguments: () => string[];
  keyReminders: KeyReminderStore | null;
};

export type SettingsWindowHost = {
  /** Opens the window at the arrival's place, or brings the open one forward there. */
  open(arrival: SettingsArrival): SettingsWindowState;
  /** The window `sender` is the page of, closed; any other sender closes nothing. */
  close(sender: WebContents): void;
  /** Whether Settings is open in its window now. */
  state(): SettingsWindowState;
  /** The state the Settings window's own page reads as it starts, with the arrival that opened it, handed over once. */
  take(sender: WebContents): SettingsWindowState;
};

export function startSettingsWindow(options: SettingsWindowOptions): SettingsWindowHost {
  const slot = new SettingsWindowSlot<BrowserWindow>();
  // Where the window was left, for the rest of this run only.
  let left: Box | null = null;
  // Whether the page has taken its first arrival, so a later one is pushed to it.
  let pageTook = false;

  const state = (): SettingsWindowState => ({ open: slot.window() !== null });
  const tellState = () => broadcast("inf:settings-window:state", state());

  const arrive = (win: BrowserWindow, arrival: SettingsArrival) => {
    if (pageTook && !win.webContents.isDestroyed()) {
      win.webContents.send("inf:settings-window:arrive", arrival);
    } else {
      slot.hold(arrival);
    }
  };

  const bring = (win: BrowserWindow) => {
    if (win.isMinimized()) win.restore();
    // A window kept hidden, as every e2e run's is, stays hidden.
    if (options.hideWindow) return;
    win.show();
    if (hostPlatform() === "darwin") app.focus({ steal: true });
    win.focus();
  };

  const create = (arrival: SettingsArrival): BrowserWindow => {
    const { mainDir, shell, hideWindow, isDev, isRelease, rendererSource } = options;
    const material = windowMaterialOptions(
      mainWindowMaterial({ platform: hostPlatform(), hidden: hideWindow }),
    );
    const { additionalArguments, ...materialOptions } = material;
    const main = openMainWindows()[0];
    const place: Partial<Box> =
      left ??
      (main
        ? placeBeside(main.getBounds(), screen.getDisplayMatching(main.getBounds()).workArea)
        : { width: SETTINGS_WINDOW_WIDTH, height: SETTINGS_WINDOW_HEIGHT });
    const win = new BrowserWindow({
      ...place,
      minWidth: SMALLEST_WINDOW.width,
      minHeight: SMALLEST_WINDOW.height,
      ...materialOptions,
      show: false,
      ...(desktop.windowControls === "system"
        ? { titleBarStyle: "hiddenInset" as const }
        : { frame: false }),
      webPreferences: {
        preload: join(mainDir, "../preload/index.cjs"),
        additionalArguments: [
          ...additionalArguments,
          ...options.pageArguments(),
          settingsWindowArgument(),
        ],
        ...REQUIRED_WEB_PREFERENCES,
        devTools: !isRelease,
      },
    });
    markSettingsWindow(win);
    slot.made(win, arrival);
    pageTook = false;
    followRendererRecovery(win.webContents);
    followWindowSize(win, shell.preferences);
    if (desktop.windowControls === "app") followWindowState(win);
    const { panel: panelCommand, ...pageCommands } = shellCommands(win);
    followWindowCommands(
      win,
      { ...shell.size, ...moveCommands(win.webContents), ...pageCommands },
      shell.keymap,
      panelCommand,
      {
        system: desktop.keys,
        run: (action) => (action === "quit" ? app.quit() : win.close()),
      },
      (id) => options.keyReminders?.pressed(id, shell.keymap.bindings()),
      () => options.keyReminders?.letterCommandRan(),
    );
    // A reload (a first mate switch) starts the page over, so its next read takes no arrival.
    win.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) pageTook = false;
    });
    win.once("ready-to-show", () => {
      if (!hideWindow) win.show();
    });
    win.webContents.once("did-finish-load", () => {
      void assertSecurityBaseline(win, isDev);
    });
    win.on("focus", () => {
      shell.windowFocused();
      shell.windowFront(true);
    });
    win.on("close", () => {
      if (!win.isMinimized() && !win.isFullScreen()) left = win.getBounds();
    });
    win.on("closed", () => {
      slot.gone(win);
      shell.windowFront(
        BrowserWindow.getAllWindows().some((other) => !other.isDestroyed() && other.isFocused()),
      );
      tellState();
    });
    lockdownNavigation(win, rendererSource);
    if (isDev && rendererSource.devServerUrl) void win.loadURL(rendererSource.devServerUrl);
    else void win.loadFile(join(mainDir, "../renderer/index.html"));
    return win;
  };

  return {
    open(arrival) {
      const existing = slot.window();
      if (existing && !existing.isDestroyed()) {
        arrive(existing, arrival);
        bring(existing);
        return state();
      }
      const win = create(arrival);
      tellState();
      void win;
      return state();
    },
    close(sender) {
      const win = slot.window();
      if (win && !win.isDestroyed() && win.webContents === sender) win.close();
    },
    state,
    take(sender) {
      const win = slot.window();
      if (!win || win.isDestroyed() || win.webContents !== sender) return state();
      pageTook = true;
      const arrival = slot.take();
      return { open: true, ...(arrival ? { arrival } : {}) };
    },
  };
}
