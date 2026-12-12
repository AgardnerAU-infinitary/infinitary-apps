import { type ElectronApplication, expect, test } from "@playwright/test";
import { HOST_CARD_PRIORITY } from "../../src/core/orchestrator/hostCards";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import {
  closeSettingsWindow,
  selectedTab,
  settingsWindowCount,
  settingsWindowId,
  settingsWindowOf,
} from "./settingsWindow";
import { showCard, shownCard } from "./stack";

/**
 * Opens of the Settings window that overlap or meet a failure (docs/settings-window.md, "A reload
 * or close"): the newer open carries the window, an open that meets a reload settles and the window
 * is left at a place a person can read, and a card's open the window refuses says so on the card's
 * own error line and leaves the card ready.
 */
const REFUSED_TITLE = "Open a section this home does not offer";
const DEVICES_TITLE = "Open the devices section";

/**
 * Holds the Settings window's next document load at the network layer, so an open made while the
 * window is loading meets a page that has not read its place yet. `release` lets the load go.
 */
async function holdSettingsLoads(app: ElectronApplication, mainId: number) {
  await app.evaluate(({ session }, main) => {
    const g = globalThis as unknown as {
      __held: Array<(answer: object) => void>;
      __holding: boolean;
    };
    g.__held = [];
    g.__holding = true;
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ["file://*/*"] },
      (details, callback) => {
        if (g.__holding && details.resourceType === "mainFrame" && details.webContentsId !== main)
          g.__held.push(callback);
        else callback({});
      },
    );
  }, mainId);
  return {
    held: () => app.evaluate(() => (globalThis as unknown as { __held: unknown[] }).__held.length),
    release: () =>
      app.evaluate(({ session }) => {
        const g = globalThis as unknown as {
          __held: Array<(answer: object) => void>;
          __holding: boolean;
        };
        g.__holding = false;
        for (const callback of g.__held.splice(0)) callback({});
        session.defaultSession.webRequest.onBeforeRequest(null);
      }),
  };
}

/** The main window's web contents id, which a held load must leave alone. */
function mainWebContentsId(app: ElectronApplication): Promise<number> {
  return app.evaluate(async ({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const own = await win.webContents
        .executeJavaScript('document.documentElement.hasAttribute("data-settings-window")')
        .catch(() => true);
      if (!own) return win.webContents.id;
    }
    return -1;
  });
}

/**
 * Counts the calls an IPC channel's handler receives in the main process, from now on. `stub`
 * answers them without running the real handler, for a channel whose effect (a folder opened in
 * the system's file manager) a test must not perform.
 */
async function watchHost(app: ElectronApplication, channel: string, stub = false, hold = false) {
  await app.evaluate(
    ({ ipcMain }, { channel, stub, hold }) => {
      const handlers = (
        ipcMain as typeof ipcMain & {
          _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
        }
      )._invokeHandlers;
      const g = globalThis as unknown as {
        __originals?: Record<string, Parameters<typeof ipcMain.handle>[1]>;
        __calls?: Record<string, number>;
        __args?: Record<string, unknown[]>;
        __senders?: Record<string, number[]>;
        __results?: Record<string, Array<{ settled: boolean; error?: string; value?: unknown }>>;
        __holds?: Record<string, { gate: Promise<void>; release: () => void }>;
      };
      // A channel watched again wraps the host's own handler, not the earlier watch, so each call is recorded once.
      g.__originals ??= {};
      const original = g.__originals[channel] ?? handlers.get(channel);
      if (!original) throw new Error(`Missing handler: ${channel}`);
      g.__originals[channel] = original;
      g.__calls ??= {};
      g.__args ??= {};
      g.__senders ??= {};
      g.__results ??= {};
      const calls = g.__calls;
      const argsOf = g.__args;
      const sendersOf = g.__senders;
      const resultsOf = g.__results;
      if (hold) {
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        g.__holds ??= {};
        g.__holds[channel] = { gate, release };
      } else if (g.__holds) delete g.__holds[channel];
      calls[channel] = 0;
      argsOf[channel] = [];
      sendersOf[channel] = [];
      resultsOf[channel] = [];
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (event, ...args) => {
        calls[channel] = (calls[channel] ?? 0) + 1;
        argsOf[channel]?.push(args);
        sendersOf[channel]?.push(event.sender.id);
        // The host's answer to this very call, in call order: nothing recorded yet means unsettled.
        const slot: { settled: boolean; error?: string; value?: unknown } = { settled: false };
        resultsOf[channel]?.push(slot);
        // A held channel answers only after `release`, so the host's own handler runs after the test has looked.
        const held = g.__holds?.[channel];
        const answer = stub
          ? undefined
          : held
            ? held.gate.then(() => original(event, ...args))
            : original(event, ...args);
        Promise.resolve(answer).then(
          (value: unknown) => {
            slot.settled = true;
            try {
              slot.value = JSON.parse(JSON.stringify(value ?? null));
            } catch {
              slot.value = null;
            }
          },
          (error: unknown) => {
            slot.settled = true;
            slot.error = String(error);
          },
        );
        return answer;
      });
    },
    { channel, stub, hold },
  );
  const calls = () =>
    app.evaluate(
      (_electron, name) =>
        (globalThis as unknown as { __calls: Record<string, number> }).__calls[name],
      channel,
    );
  calls.args = () =>
    app.evaluate(
      (_electron, name) =>
        (globalThis as unknown as { __args: Record<string, unknown[]> }).__args[name],
      channel,
    );
  calls.release = () =>
    app.evaluate((_electron, name) => {
      (globalThis as unknown as { __holds?: Record<string, { release: () => void }> }).__holds?.[
        name
      ]?.release();
    }, channel);
  calls.senders = () =>
    app.evaluate(
      (_electron, name) =>
        (globalThis as unknown as { __senders: Record<string, number[]> }).__senders[name],
      channel,
    );
  calls.results = () =>
    app.evaluate(
      (_electron, name) =>
        (
          globalThis as unknown as {
            __results: Record<string, Array<{ settled: boolean; error?: string; value?: unknown }>>;
          }
        ).__results[name],
      channel,
    );
  return calls;
}

/** The web contents id of the Settings window's page, which a receipt's sender must equal. */
function settingsWebContentsId(app: ElectronApplication): Promise<number> {
  return app.evaluate(async ({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) {
      const own = await win.webContents
        .executeJavaScript('document.documentElement.hasAttribute("data-settings-window")')
        .catch(() => false);
      if (own) return win.webContents.id;
    }
    return -1;
  });
}

test("overlapping opens end at the newer place, an open that meets a reload settles, and a refused card open keeps its card ready", async () => {
  const userDataDir = scratchDir("settings-window-opens-");
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
      id: "secrets-refused",
      author: "host",
      priority: HOST_CARD_PRIORITY,
      title: REFUSED_TITLE,
      meta: "Secrets",
      body: "<p>Open Secrets in Settings.</p>",
      actions: [
        {
          id: "open-secrets",
          label: "Open secrets",
          variant: "primary",
          effect: { kind: "open", target: "settings", section: "secrets" },
        },
      ],
      status: "ready",
      createdAt: Date.now(),
    });
    new CardStore(db).upsert({
      id: "devices-open",
      author: "host",
      priority: HOST_CARD_PRIORITY,
      title: DEVICES_TITLE,
      meta: "Devices",
      body: "<p>Open Devices in Settings.</p>",
      actions: [
        {
          id: "open-devices",
          label: "Open devices",
          variant: "primary",
          effect: { kind: "open", target: "settings", section: "devices" },
        },
      ],
      status: "ready",
      createdAt: Date.now() + 1,
    });
  } finally {
    db.close();
  }
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;

    await test.step("two opens made while the window is still loading leave one window at the newer place, and the older one never reaches the page", async () => {
      const opens = await watchHost(app, "inf:settings-window:open");
      const folderClicks = await watchHost(app, "inf:app:open-runbook-folder", true);
      const gate = await holdSettingsLoads(app, await mainWebContentsId(app));
      const answers = page.evaluate(() =>
        Promise.allSettled([
          // The older open queues a click on Runbooks' folder button, which the newer one must retire.
          window.infinitary.settingsWindow.open({
            settingsSection: "runbooks",
            focus: { place: "[data-runbooks-open-folder]", mode: "click" },
          }),
          window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
        ]).then((all) => all.map((one) => one.status)),
      );
      // The host has taken both opens while the page they go to has not loaded.
      await expect.poll(opens).toBe(2);
      await expect.poll(() => gate.held()).toBeGreaterThan(0);
      expect(await settingsWindowCount(app)).toBe(0);
      await gate.release();
      expect(await answers).toEqual(["fulfilled", "fulfilled"]);
      const settings = await settingsWindowOf(app);
      await expect.poll(() => selectedTab(settings)).toBe("automation");
      expect(await settingsWindowCount(app)).toBe(1);
      // The host replaced the older open before the page read it, so this shows cold supersession
      // only; a click already queued in a warm page is retired in settingsArrival.test.ts. Runbooks
      // draws its folder button now, so a click the older open still delivered would run.
      await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "runbooks" }),
      );
      await expect.poll(() => selectedTab(settings)).toBe("runbooks");
      await expect(settings.locator("[data-runbooks-open-folder]")).toBeVisible();
      expect(await folderClicks()).toBe(0);
      await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
      );
      await expect.poll(() => selectedTab(settings)).toBe("automation");
    });

    await test.step("an open made as the page reloads settles, and a delivered one is the section drawn", async () => {
      const issued = Date.now();
      await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents
            .executeJavaScript('document.documentElement.hasAttribute("data-settings-window")')
            .catch(() => false);
          if (own) win.webContents.reload();
        }
      });
      const settled = await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "devices" }).then(
          () => "fulfilled",
          () => "rejected",
        ),
      );
      const settledAfterMs = Date.now() - issued;
      expect(["fulfilled", "rejected"]).toContain(settled);
      // The reloaded page is unmarked until it loads, so the count is read once it has.
      await expect.poll(() => settingsWindowCount(app), { timeout: 20_000 }).toBe(1);
      const settings = await settingsWindowOf(app);
      // A delivered open is the section drawn; a rejected one claims nothing, and the window still loads.
      if (settled === "fulfilled")
        await expect.poll(() => selectedTab(settings), { timeout: 20_000 }).toBe("devices");
      else await expect(settings.getByRole("tab").first()).toBeVisible({ timeout: 20_000 });
      // Which outcome the race produced, and how long after the reload it came, is recorded with the run.
      test.info().annotations.push({
        type: "reload-open",
        description: `outcome=${settled} settledAfterMs=${settledAfterMs}`,
      });
      await settings
        .evaluate(() => window.infinitary.settingsWindow.close())
        .catch(() => undefined);
      await expect.poll(() => settingsWindowCount(app)).toBe(0);
    });

    await test.step("a card's open pressed while the window's page is held mid-reload draws its section or visibly refuses, and the card stays ready", async () => {
      await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
      );
      const settings = await settingsWindowOf(app);
      await expect.poll(() => selectedTab(settings)).toBe("automation");
      await showCard(page, DEVICES_TITLE);
      const card = shownCard(page, DEVICES_TITLE);
      const acts = await watchHost(app, "inf:cards:act");
      const opens = await watchHost(app, "inf:settings-window:open");
      const receipts = await watchHost(app, "inf:settings-window:applied", false, true);
      const states = await watchHost(app, "inf:settings-window:state");
      const windowId = await settingsWindowId(app);
      // The Settings page's web contents before it reloads: a receipt's sender is compared with it.
      const settingsId = await settingsWebContentsId(app);
      const gate = await holdSettingsLoads(app, await mainWebContentsId(app));
      const issued = Date.now();
      await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents
            .executeJavaScript('document.documentElement.hasAttribute("data-settings-window")')
            .catch(() => false);
          if (own) win.webContents.reload();
        }
      });
      await expect.poll(() => gate.held()).toBeGreaterThan(0);
      await card.getByRole("button", { name: "Open devices", exact: true }).click();
      // The press reaches the host as this card's own action, and as a request to the window,
      // while the page it goes to is still held.
      await expect.poll(acts).toBe(1);
      const pressed = (await acts.args()) as Array<[string, string, string, unknown]>;
      const [cardId, actionId, source, marker] = pressed[0] ?? [];
      expect([cardId, actionId]).toEqual(["devices-open", "open-devices"]);
      expect(source).toBe("chrome");
      // The press is navigation only: it carries the marker that tells the core not to answer.
      expect(marker).toEqual({ navigate: true });
      await expect.poll(opens).toBeGreaterThan(0);
      expect(await gate.held()).toBeGreaterThan(0);
      // The page it goes to is held, so the host has not answered the open: nothing is drawn yet.
      expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);
      expect((await receipts()) ?? 0).toBe(0);
      await gate.release();
      // The held page reads its place and sends its receipt; the host holds that call before its own
      // handler, so the open must still be waiting for it, however long the state read took.
      await expect
        .poll(async () => (await receipts()) ?? 0, { timeout: 30_000 })
        .toBeGreaterThan(0);
      expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);
      await receipts.release();
      const failed = card.getByText(m.cardSettingsWindowFailed());
      // Receipts the Settings page itself sent, as drawn: another sender's cannot stand in for it.
      const drawnReceipts = async () => {
        const sent = (await receipts.args()) as Array<[number, string]>;
        const senders = (await receipts.senders()) ?? [];
        return sent.filter(([, how], index) => how === "drawn" && senders[index] === settingsId);
      };
      // The host's own answer to the press's open: settled and without an error means it drew.
      const openAnswer = async () => ((await opens.results()) ?? []).at(-1);
      const outcomeOf = async () => {
        if (await failed.isVisible()) return "refused";
        const answer = await openAnswer();
        if (!answer?.settled) return "pending";
        if (answer.error) return "refused";
        const onDevices = (await selectedTab(await settingsWindowOf(app))) === "devices";
        return onDevices && (await drawnReceipts()).length > 0 ? "drawn" : "pending";
      };
      await expect.poll(outcomeOf, { timeout: 30_000 }).not.toBe("pending");
      const outcome = await outcomeOf();
      test.info().annotations.push({
        type: "card-press-held-reload",
        description: `outcome=${outcome} settledAfterMs=${Date.now() - issued}`,
      });
      // The controlled case is a successful one: a lost, early or foreign receipt turns it into
      // a refusal or a timeout. A refusal has its own step below.
      expect(outcome).toBe("drawn");
      expect((await openAnswer())?.error).toBeUndefined();
      // Exactly one receipt, sent by the Settings page itself, answers this press, and it is for the
      // delivery the held page's own start read returned: the one stamped for this open.
      const drawn = await drawnReceipts();
      expect(drawn.length).toBe(1);
      const stamped = ((await states.results()) ?? [])
        .map(
          (read) => (read.value as { arrival?: { delivery?: number } } | null)?.arrival?.delivery,
        )
        .filter((delivery): delivery is number => typeof delivery === "number");
      expect(stamped.length).toBeGreaterThan(0);
      expect(drawn[0]?.[0]).toBe(stamped.at(-1));
      // One open answered it: no superseded request stands in for the press.
      expect(((await opens.results()) ?? []).length).toBe(1);
      // Every request the press made, across the whole outcome, names the section and nothing else.
      const sent = (await opens.args()) as Array<[Record<string, unknown>]>;
      expect(sent.length).toBeGreaterThan(0);
      for (const [arrival] of sent) expect(arrival).toEqual({ settingsSection: "devices" });
      expect(await settingsWindowId(app)).toBe(windowId);
      // The card is still the one on the stack, ready, and its button answers again.
      await expect(card.getByRole("button", { name: "Open devices", exact: true })).toBeEnabled();
      const cards = await page.evaluate(() => window.infinitary.cards.list());
      expect(cards.find((each) => each.id === "devices-open")?.status).toBe("ready");
      // The host took no second answer for this card.
      expect(await acts()).toBe(1);
      await closeSettingsWindow(app, await settingsWindowOf(app));
    });

    await test.step("a card's open the window refuses says so on the card and leaves it ready", async () => {
      await showCard(page, REFUSED_TITLE);
      const card = shownCard(page, REFUSED_TITLE);
      await card.getByRole("button", { name: "Open secrets", exact: true }).click();
      await expect(card.getByText(m.cardSettingsWindowFailed())).toBeVisible({ timeout: 30_000 });
      await expect(card).toBeVisible();
      const cards = await page.evaluate(() => window.infinitary.cards.list());
      expect(cards.find((each) => each.id === "secrets-refused")?.status).toBe("ready");
      // The refused open may leave the window it created, but never at a section it did not draw.
      expect(await settingsWindowCount(app)).toBeLessThanOrEqual(1);
      if ((await settingsWindowCount(app)) === 1)
        expect(await selectedTab(await settingsWindowOf(app))).not.toBe("secrets");
    });
  } finally {
    await launched.close();
  }
});
