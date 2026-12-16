import { join } from "node:path";
import {
  type DraftOutcome,
  type HomeDestination,
  type PlaceReceipt,
  type SettingsArrival,
  type SettingsWindowState,
  settingsWindowArgument,
} from "@shared/settingsWindow";
import { app, BrowserWindow, screen, type WebContents, type WebFrameMain } from "electron";
import { hostDesktop, hostPlatform } from "../core/platform";
import { SETTINGS_WINDOW_CLOSED_BY_PERSON } from "../shared/settingsWindow";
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
import { showWhenReady } from "./showWhenReady";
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

/** A place a later one replaced before the page drew it: the window itself is fine. */
class Superseded extends Error {}

/** A place the page took but never brought up: the window is fine, the caller reports it. */
class Stalled extends Error {}

/** How long an open may wait for its page to say it drew the place, loading included. */
const RECEIPT_MS = 20_000;

/** How long the main page has to take a draft in hand once sent; a picker it then opens has no limit. */
const ACCEPT_MS = 5_000;

/** The document a message came from: the page's main frame as it stands, so a reloaded page is another. */
const frameKey = (frame: WebFrameMain | null | undefined): string | null =>
  frame ? `${frame.processId}:${frame.routingId}` : null;

/** Chromium's code for a load a newer navigation cut short: the page that replaced it answers. */
const NAVIGATION_ABORTED = -3;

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
  /** The main window comes to the front; it asks once the destination it was sent passed its own gates. */
  foregroundMain(): void;
  /** The main window's page `sender` follows the Settings window's destinations from now on. */
  listening(sender: WebContents, frame: WebFrameMain | null): void;
  /** The main page the draft of this receipt went to took it in hand. */
  accepted(sender: WebContents, frame: WebFrameMain | null, reply: number): boolean;
  /** The main page the draft of this receipt went to says how it came out; the press waiting on it answers. Any other page answers nothing. */
  drafted(
    sender: WebContents,
    frame: WebFrameMain | null,
    reply: number,
    outcome: DraftOutcome,
  ): void;
  /** The window `sender` is the page of, closed; any other sender closes nothing. */
  close(sender: WebContents, why?: "control-lost"): void;
  /** Whether Settings is open in its window now. */
  state(): SettingsWindowState;
  /**
   * The state the Settings window's own page reads as it starts, with the arrival that opened it.
   * A read does not use the arrival up: a page that starts twice, as React's development
   * checks make it, reads it again. A later arrival, a reload and the window's close drop it.
   */
  take(sender: WebContents): SettingsWindowState;
  /** The page of the window `sender` belongs to has drawn the arrival of this delivery: the open waiting on it answers, and the arrival is spent. */
  applied(sender: WebContents, delivery: number, how: PlaceReceipt): void;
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
  const pendingDrafts = new Map<
    number,
    {
      page: WebContents;
      frame: string | null;
      accepted: boolean;
      resolve(outcome: DraftOutcome): void;
      clean(): void;
    }
  >();
  // Main pages that said they follow destinations, by the document that said so; a page that
  // starts over is not one until its new document says so again.
  const listeners = new Map<WebContents, string | null>();
  let drafts = 0;
  const settleDraft = (
    reply: number,
    outcome: DraftOutcome,
    from?: { page: WebContents; frame: WebFrameMain | null },
  ) => {
    const pending = pendingDrafts.get(reply);
    if (!pending) return;
    if (from && (from.page !== pending.page || frameKey(from.frame) !== pending.frame)) return;
    pendingDrafts.delete(reply);
    pending.clean();
    pending.resolve(outcome);
  };
  let deliveries = 0;
  // Set when the page closes its window because this computer lost control: that close is no
  // person's choice, so an open still waiting on the window fails with its own error.
  let controlLost = false;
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
    return { stamped: { ...arrival, delivery, expiresAt: Date.now() + RECEIPT_MS }, receipt };
  };

  // A place a newer one replaced is not a failure of the window: the open answers, and the newer
  // open carries the window.
  const settledPlace = async (receipt: Receipt) => {
    try {
      await receipt.promise;
    } catch (error) {
      if (!(error instanceof Superseded)) throw error;
    }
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
        // i18n-exempt: a failure the caller replaces with its own words, never shown
        new Superseded("A later place replaced this one before the page drew it."),
      );
      slot.hold(arrival);
    }
  };

  // A page that loads but never reads or answers its place leaves an open waiting for ever. The
  // delivery is cancelled, not replayed: its one-shot work is dropped from the slot, a window that
  // never loaded goes with it, and the caller shows its own refusal.
  const bound = (win: BrowserWindow, delivery: number | undefined) => {
    if (delivery === undefined) return;
    const timer = setTimeout(() => {
      if (!receipts.has(delivery)) return;
      if (slot.peek()?.delivery === delivery) slot.take();
      // The page drops what it has not started of this delivery before the caller falls back, so
      // a renderer that was only slow cannot draw the place after the refusal.
      if (!win.isDestroyed() && !win.webContents.isDestroyed())
        win.webContents.send("inf:settings-window:cancel", delivery);
      // i18n-exempt: a failure the caller replaces with its own words, never shown
      settle(delivery, new Stalled("The Settings page did not answer for the place asked."));
      // Only a window no other delivery waits on goes with its failure; a later open has its own deadline.
      if (!loaded && receipts.size === 0 && !win.isDestroyed()) win.destroy();
    }, RECEIPT_MS);
    receipts.get(delivery)?.promise.then(
      () => clearTimeout(timer),
      () => clearTimeout(timer),
    );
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
    controlLost = false;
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
    // The first main-frame navigation is the page's own load; every later one, before or after it
    // finished, starts a page that must not take an arrival made for the one it replaced.
    let navigations = 0;
    win.webContents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      navigations += 1;
      if (navigations === 1) return;
      pageTook = false;
      slot.take();
      // i18n-exempt: a failure the caller replaces with its own words, never shown
      settleAll(new Error("The Settings page started over before it drew."));
    });
    win.webContents.on("render-process-gone", () => {
      // i18n-exempt: a failure the caller replaces with its own words, never shown
      settleAll(new Error("The Settings page stopped before it drew."));
    });
    if (!hideWindow) showWhenReady(win, app.commandLine.getSwitchValue("ozone-platform"));
    win.webContents.once("did-finish-load", () => {
      loaded = true;
      void assertSecurityBaseline(win, isDev);
    });
    // The window is lost with the load that failed, not with whichever open was waiting on it: a
    // first mate's start-over replaces the page of a window still loading and keeps it.
    win.webContents.on("did-fail-load", (_event, code, text, _url, isMainFrame) => {
      if (!isMainFrame || code === NAVIGATION_ABORTED) return;
      settleAll(new Error(`The Settings window did not load: ${text} (${code})`));
      if (!loaded && !win.isDestroyed()) win.destroy();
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
      // i18n-exempt: a failure the caller replaces with its own words, never shown
      settleAll(
        new Error(
          controlLost
            ? "The Settings window closed because this computer lost control."
            : SETTINGS_WINDOW_CLOSED_BY_PERSON,
        ),
      );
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
        bound(existing, stamped.delivery);
        bring(existing);
        await settledPlace(receipt);
        return state();
      }
      const win = create(stamped);
      bound(win, stamped.delivery);
      tellState();
      await settledPlace(receipt);
      return state();
    },
    async showMain(destination) {
      const main = openMainWindows()[0];
      if (!main || main.webContents.isDestroyed())
        return "draft" in destination ? { kind: "unreached" } : undefined;
      let outcome: Promise<DraftOutcome> | undefined;
      if ("draft" in destination) {
        // A page that has not yet said it follows destinations never heard this one.
        const registered = listeners.get(main.webContents);
        if (registered === undefined || registered !== frameKey(main.webContents.mainFrame))
          return { kind: "unreached" };
        const reply = ++drafts;
        destination = { draft: destination.draft, reply };
        const contents = main.webContents;
        outcome = new Promise<DraftOutcome>((resolve) => {
          // The reply belongs to this page of the main window: it may take as long as a folder
          // picker stays open, and ends unreached only when that page goes (closed, gone or
          // reloaded), never on a clock, so a draft that can still happen is never reported undone.
          const gone = () => settleDraft(reply, { kind: "unreached" });
          const left = (details: { isMainFrame: boolean; isSameDocument: boolean }) => {
            if (details.isMainFrame && !details.isSameDocument) gone();
          };
          main.once("closed", gone);
          contents.once("render-process-gone", gone);
          contents.on("did-start-navigation", left);
          pendingDrafts.set(reply, {
            page: contents,
            frame: registered,
            accepted: false,
            resolve,
            clean: () => {
              main.removeListener("closed", gone);
              contents.removeListener("render-process-gone", gone);
              contents.removeListener("did-start-navigation", left);
            },
          });
        });
      }
      main.webContents.send("inf:settings-window:destination", destination);
      // A registered page that never takes this draft in hand (a message it missed) must not leave
      // the press waiting for ever; one that did may keep a picker open as long as it likes.
      if ("reply" in destination && destination.reply !== undefined) {
        const reply = destination.reply;
        const timer = setTimeout(() => {
          if (pendingDrafts.get(reply)?.accepted === false)
            settleDraft(reply, { kind: "unreached" });
        }, ACCEPT_MS);
        void outcome?.finally(() => clearTimeout(timer));
      }
      return outcome;
    },
    foregroundMain() {
      const main = openMainWindows()[0];
      if (!main || main.isDestroyed()) return;
      if (main.isMinimized()) main.restore();
      if (options.hideWindow) return;
      main.show();
      if (hostPlatform() === "darwin") app.focus({ steal: true });
      main.focus();
    },
    listening(sender, frame) {
      listeners.set(sender, frameKey(frame));
      // A page that starts over no longer follows until it says so again.
      sender.once("did-start-navigation", function forget(details) {
        if (details.isMainFrame && !details.isSameDocument) listeners.delete(sender);
        else sender.once("did-start-navigation", forget);
      });
    },
    accepted(sender, frame, reply) {
      const pending = pendingDrafts.get(reply);
      if (!pending || pending.page !== sender || pending.frame !== frameKey(frame)) return false;
      pending.accepted = true;
      return true;
    },
    drafted(sender, frame, reply, outcome) {
      settleDraft(reply, outcome, { page: sender, frame });
    },
    close(sender, why) {
      const win = slot.window();
      if (!win || win.isDestroyed() || win.webContents !== sender) return;
      controlLost = why === "control-lost";
      win.close();
    },
    state,
    applied(sender, delivery, how) {
      const win = slot.window();
      if (!win || win.isDestroyed() || win.webContents !== sender) return;
      // An arrival the page has answered for is spent, drawn or not: a page that starts again in
      // this window, as a language change does, reads none to replay a sign-in, an invitation or
      // a site that was already acted on.
      if (slot.peek()?.delivery === delivery) slot.take();
      if (how === "drawn") settle(delivery);
      else if (how === "replaced")
        // i18n-exempt: a failure the caller replaces with its own words, never shown
        settle(delivery, new Superseded("A later place replaced this one in the page."));
      // i18n-exempt: a failure the caller replaces with its own words, never shown
      else settle(delivery, new Stalled("The Settings page did not come up at the place asked."));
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
