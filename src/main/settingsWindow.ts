import { join } from "node:path";
import {
  type DraftOutcome,
  type HomeDestination,
  type SettingsArrival,
  type SettingsWindowState,
  settingsWindowArgument,
} from "@shared/settingsWindow";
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
  keepReachable,
  placeBeside,
  SETTINGS_WINDOW_HEIGHT,
  SETTINGS_WINDOW_WIDTH,
  SettingsWindowSlot,
  settingsMinimum,
} from "./settingsWindowRules";
import type { Shell } from "./shell";
import { followWindowState } from "./windowControls";
import { mainWindowMaterial, windowMaterialOptions } from "./windowMaterial";
import { followWindowSize } from "./windowSize";
import { appWindows, markSettingsWindow, openMainWindows } from "./windows";

/**
 * Settings in a window of its own (docs/settings-window.md): one window at
 * most, made like the main window and drawing Settings alone, so the card
 * that sent a person there stays on the main window's stack. A card's
 * Settings button opens it (`inf:settings-window:open`); it follows the main
 * window's first mate (`startWindowsOver` reloads it) and goes with the main
 * window.
 */

const desktop = hostDesktop();

/** How long a draft waits for the main window's answer: a folder picker may stay open that long. */
const DRAFT_ANSWER_MS = 10 * 60_000;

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
  /**
   * Opens the window at the arrival's place, or brings the open one forward there.
   * Answers once the page has read its place, and refuses where it could not (the page did
   * not load, or the window closed first), so the caller draws Settings where it was.
   */
  open(arrival: SettingsArrival): Promise<SettingsWindowState>;
  /** The main window, brought forward at the card or task a press in the Settings window named. */
  showMain(destination: HomeDestination): Promise<DraftOutcome | undefined>;
  /** The main window says how the draft of this receipt came out; the press waiting on it answers. */
  drafted(reply: number, outcome: DraftOutcome): void;
  /** The window `sender` is the page of, closed; any other sender closes nothing. */
  close(sender: WebContents): void;
  /** Whether Settings is open in its window now. */
  state(): SettingsWindowState;
  /**
   * The state the Settings window's own page reads as it starts, with the arrival that opened it.
   * A read does not use the arrival up: a page that starts twice, as React's development
   * checks make it, reads it again. A later arrival, a reload and the window's close drop it.
   */
  take(sender: WebContents): SettingsWindowState;
  /** The page of the window `sender` belongs to has drawn the arrival of this delivery: the open waiting on it answers, and the arrival is spent. */
  applied(sender: WebContents, delivery: number): void;
};

export function startSettingsWindow(options: SettingsWindowOptions): SettingsWindowHost {
  const slot = new SettingsWindowSlot<BrowserWindow>();
  // Where the window was left, for the rest of this run only.
  let left: Box | null = null;
  // Whether the page has read its first arrival, so a later one is pushed to it.
  let pageTook = false;
  // Whether the first load ended: a navigation after it is a reload, which carries no arrival over.
  let loaded = false;
  // Each open waits on a receipt of its own arrival: the page says it has drawn that delivery
  // (`applied`). A receipt fails when a later place replaces its arrival before the page took
  // it, or when the page does not load, its renderer dies, it is reloaded over or the window
  // closes first, so no open reports a place that was never drawn.
  type Receipt = { promise: Promise<void>; resolve(): void; reject(error: Error): void };
  const receipts = new Map<number, Receipt>();
  // A draft sent to the main window waits for its outcome, so the press that asked for it draws
  // what happened there, not a success it never saw.
  const pendingDrafts = new Map<number, (outcome: DraftOutcome) => void>();
  let drafts = 0;
  const settleDraft = (reply: number, outcome: DraftOutcome) => {
    pendingDrafts.get(reply)?.(outcome);
    pendingDrafts.delete(reply);
  };
  let deliveries = 0;
  const settle = (delivery: number | undefined, error?: Error) => {
    const receipt = delivery === undefined ? undefined : receipts.get(delivery);
    if (!receipt || delivery === undefined) return;
    receipts.delete(delivery);
    if (error) receipt.reject(error);
    else receipt.resolve();
  };
  const settleAll = (error: Error) => {
    for (const delivery of [...receipts.keys()]) settle(delivery, error);
  };
  const stamp = (arrival: SettingsArrival): { stamped: SettingsArrival; receipt: Receipt } => {
    const delivery = ++deliveries;
    const receipt = {} as Receipt;
    receipt.promise = new Promise<void>((resolve, reject) => {
      receipt.resolve = resolve;
      receipt.reject = reject;
    });
    // The caller awaits it; a failure nobody awaits any more is not an unhandled one.
    receipt.promise.catch(() => {});
    receipts.set(delivery, receipt);
    return { stamped: { ...arrival, delivery }, receipt };
  };

  const state = (): SettingsWindowState => ({ open: slot.window() !== null });
  const tellState = () => broadcast("inf:settings-window:state", state());

  const arrive = (win: BrowserWindow, arrival: SettingsArrival) => {
    if (pageTook && !win.webContents.isDestroyed()) {
      slot.take();
      win.webContents.send("inf:settings-window:arrive", arrival);
    } else {
      settle(
        slot.peek()?.delivery,
        new Error("A later place replaced this one before the page drew it."),
      );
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
    const anchor = left ?? main?.getBounds();
    const workArea = (anchor ? screen.getDisplayMatching(anchor) : screen.getPrimaryDisplay())
      .workArea;
    const place: Partial<Box> =
      (left ? keepReachable(left, workArea) : null) ??
      (main
        ? placeBeside(main.getBounds(), workArea)
        : { width: SETTINGS_WINDOW_WIDTH, height: SETTINGS_WINDOW_HEIGHT });
    const minimum = settingsMinimum(workArea);
    const win = new BrowserWindow({
      ...place,
      minWidth: minimum.width,
      minHeight: minimum.height,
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
    loaded = false;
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
      if (!details.isMainFrame || !loaded) return;
      pageTook = false;
      slot.take();
      settleAll(new Error("The Settings page started over before it drew."));
    });
    win.webContents.on("render-process-gone", () => {
      settleAll(new Error("The Settings page stopped before it drew."));
    });
    win.once("ready-to-show", () => {
      if (!hideWindow) win.show();
    });
    win.webContents.once("did-finish-load", () => {
      loaded = true;
      void assertSecurityBaseline(win, isDev);
    });
    win.webContents.on("did-fail-load", (_event, code, text, _url, isMainFrame) => {
      if (isMainFrame) settleAll(new Error(`The Settings window did not load: ${text} (${code})`));
    });
    // Each window says when it comes to the front and when it leaves it, as the main window does
    // (docs/phone-push.md), so a first mate in another program pushes to a phone while none is in front.
    win.on("focus", () => {
      shell.windowFocused();
      shell.windowFront(true);
    });
    win.on("blur", () => {
      shell.windowFront(
        appWindows().some((other) => other !== win && !other.isDestroyed() && other.isFocused()),
      );
    });
    win.on("close", () => {
      if (!win.isMinimized() && !win.isFullScreen()) left = win.getBounds();
    });
    win.on("closed", () => {
      settleAll(new Error("The Settings window closed before it drew."));
      slot.gone(win);
      shell.windowFront(
        BrowserWindow.getAllWindows().some((other) => !other.isDestroyed() && other.isFocused()),
      );
      tellState();
    });
    lockdownNavigation(win, rendererSource);
    const started =
      isDev && rendererSource.devServerUrl
        ? win.loadURL(rendererSource.devServerUrl)
        : win.loadFile(join(mainDir, "../renderer/index.html"));
    started.catch(() => {});
    return win;
  };

  return {
    async open(arrival) {
      const { stamped, receipt } = stamp(arrival);
      const existing = slot.window();
      if (existing && !existing.isDestroyed()) {
        arrive(existing, stamped);
        bring(existing);
        await receipt.promise;
        return state();
      }
      const win = create(stamped);
      tellState();
      try {
        await receipt.promise;
      } catch (error) {
        // A window that never drew leaves the person where they were: the caller shows Settings in place.
        if (!win.isDestroyed()) win.destroy();
        throw error;
      }
      return state();
    },
    async showMain(destination) {
      const main = openMainWindows()[0];
      if (!main || main.webContents.isDestroyed()) return undefined;
      let outcome: Promise<DraftOutcome> | undefined;
      if ("draft" in destination) {
        const reply = ++drafts;
        destination = { draft: destination.draft, reply };
        outcome = new Promise<DraftOutcome>((resolve) => {
          pendingDrafts.set(reply, resolve);
          // A main window that closes, or never answers, leaves the press undone rather than waiting.
          main.once("closed", () => settleDraft(reply, { kind: "cancelled" }));
          setTimeout(() => settleDraft(reply, { kind: "cancelled" }), DRAFT_ANSWER_MS).unref();
        });
      }
      if (main.isMinimized()) main.restore();
      if (!options.hideWindow) {
        main.show();
        if (hostPlatform() === "darwin") app.focus({ steal: true });
        main.focus();
      }
      main.webContents.send("inf:settings-window:destination", destination);
      return outcome;
    },
    drafted(reply, outcome) {
      settleDraft(reply, outcome);
    },
    close(sender) {
      const win = slot.window();
      if (win && !win.isDestroyed() && win.webContents === sender) win.close();
    },
    state,
    applied(sender, delivery) {
      const win = slot.window();
      if (!win || win.isDestroyed() || win.webContents !== sender) return;
      // A drawn arrival is spent: a page that starts again in this window, as a language change
      // does, reads none to replay a sign-in, an invitation or a site that was already acted on.
      if (slot.peek()?.delivery === delivery) slot.take();
      settle(delivery);
    },
    take(sender) {
      const win = slot.window();
      if (!win || win.isDestroyed() || win.webContents !== sender) return state();
      pageTook = true;
      const arrival = slot.peek();
      return { open: true, ...(arrival ? { arrival } : {}) };
    },
  };
}
