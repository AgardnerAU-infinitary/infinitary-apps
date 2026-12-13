import { type ElectronApplication, expect, test } from "@playwright/test";
import { HOST_CARD_PRIORITY } from "../../src/core/orchestrator/hostCards";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { promptInput } from "./prompt";
import { settingsSection } from "./settings";
import {
  closeSettingsWindow,
  selectedTab,
  settingsWindowCount,
  settingsWindowId,
  settingsWindowOf,
} from "./settingsWindow";
import { showCard, shownCard } from "./stack";
import { focusOn, pressWindowKey } from "./windowKeys";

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
        const slot: { settled: boolean; error?: string; value?: unknown } = {
          settled: false,
        };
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
      (
        globalThis as unknown as {
          __holds?: Record<string, { release: () => void }>;
        }
      ).__holds?.[name]?.release();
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
          window.infinitary.settingsWindow.open({
            settingsSection: "automation",
          }),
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
        window.infinitary.settingsWindow.open({
          settingsSection: "automation",
        }),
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
      else
        await expect(settings.getByRole("tab").first()).toBeVisible({
          timeout: 20_000,
        });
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
        window.infinitary.settingsWindow.open({
          settingsSection: "automation",
        }),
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
      await expect(card.getByText(m.cardSettingsWindowFailed())).toBeVisible({
        timeout: 30_000,
      });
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

test("a key the Settings window forwards to a main window that refuses it leaves both windows where they were", async () => {
  const launched = await launchApp({
    userDataDir: scratchDir("settings-window-refused-key-"),
    withMockProvider: true,
  });
  try {
    const { app, page } = launched;
    await page.evaluate(() =>
      window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
    );
    const settings = await settingsWindowOf(app);
    await expect.poll(() => selectedTab(settings)).toBe("automation");
    const windowId = await settingsWindowId(app);
    const focusOf = () =>
      settings.evaluate(() => {
        const held = document.activeElement;
        return `${held?.tagName}:${held?.getAttribute("role")}:${held?.textContent?.trim()}`;
      });
    // Focus lands on the first tab a moment after the window opens: the key is judged against that.
    await expect.poll(focusOf).toMatch(/^BUTTON:tab:/);
    const focusBefore = await focusOf();
    const showMain = await watchHost(app, "inf:settings-window:show-main");
    const foreground = await watchHost(app, "inf:settings-window:foreground");

    // The main window's own listener ran before this one (listeners run in the order they were
    // added), so a count here means the main window finished handling that destination.
    const handled = () =>
      page.evaluate(() => (window as unknown as { handledKeys: string[] }).handledKeys);
    await page.evaluate(() => {
      const held = window as unknown as { handledKeys: string[] };
      held.handledKeys = [];
      window.infinitary.settingsWindow.onDestination((destination) => {
        held.handledKeys.push(JSON.stringify(destination));
      });
    });
    const prompt = promptInput(page);
    // A control that is not the message box holds the main window's focus, so a refusal that moves
    // focus anywhere, the message box included, shows.
    const gear = page.locator('[data-key-command="settings.open"]');
    await focusOn(gear);
    await expect(gear).toBeFocused();
    const mainState = () =>
      page.evaluate(() => ({
        view: document.querySelector("[data-screen-label]")?.getAttribute("data-screen-label"),
        focus: document.activeElement?.outerHTML ?? "",
      }));
    const settingsState = async () => ({
      tab: await selectedTab(settings),
      focus: await focusOf(),
    });
    const mainBefore = await mainState();
    const settingsBefore = await settingsState();

    // No card is on the stack, so the main window refuses the reply key; the forwarded key is
    // still handed to it, since only the main window knows what it holds.
    await pressWindowKey(app, "l", ["meta", "shift"], { into: "settings" });
    await expect.poll(showMain).toBe(1);
    expect(((await showMain.args()) as Array<[unknown]>)[0]?.[0]).toEqual({
      command: "focus.card-reply",
    });
    await expect.poll(async () => (await handled()).length).toBe(1);
    // Read at once after the main window finished the refused key: neither window moved.
    expect(await foreground()).toBe(0);
    expect(await mainState()).toEqual(mainBefore);
    expect(await settingsState()).toEqual(settingsBefore);
    await expect(prompt).not.toBeFocused();

    // A key the main window accepts follows it and is the positive control: it comes forward
    // and takes the message box.
    await pressWindowKey(app, "l", ["meta"], { into: "settings" });
    await expect.poll(showMain).toBe(2);
    expect(((await showMain.args()) as Array<[unknown]>)[1]?.[0]).toEqual({
      command: "focus.main-message",
    });
    await expect.poll(async () => (await handled()).length).toBe(2);
    await expect.poll(foreground).toBe(1);
    await expect(prompt).toBeFocused();

    // Settings stayed where it was: the same window, the same section, no extra window.
    expect(await settingsWindowId(app)).toBe(windowId);
    expect(await settingsWindowCount(app)).toBe(1);
    expect(await selectedTab(settings)).toBe("automation");
    expect(await focusOf()).toBe(focusBefore);
  } finally {
    await launched.close();
  }
});

test("an open whose section is not yet offered stays waiting across a language remount and ends drawn once its gate answers", async () => {
  const launched = await launchApp({
    userDataDir: scratchDir("settings-window-held-remount-"),
  });
  try {
    const { app, page } = launched;
    await page.evaluate(() =>
      window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
    );
    const settings = await settingsWindowOf(app);
    await expect.poll(() => selectedTab(settings)).toBe("automation");
    const saved = await page.evaluate(() => window.infinitary.settings.getAppearance());
    const setLanguage = (language: string) =>
      page.evaluate((next) => window.infinitary.settings.setAppearance(next as never), {
        ...saved,
        language,
      });
    const languageIs = (language: string) =>
      expect
        .poll(() => settings.evaluate(() => document.documentElement.lang), {
          timeout: 20_000,
        })
        .toBe(language);
    const receipts = await watchHost(app, "inf:settings-window:applied");
    const opens = await watchHost(app, "inf:settings-window:open");
    // Devices is offered only once these two reads answer, and a remounted page asks them again.
    const thisMac = await watchHost(app, "inf:devices:this-mac", false, true);
    const shown = await watchHost(app, "inf:devices:shown", false, true);

    // The deliveries the Settings page is handed, so the drawn receipt can be matched to this open.
    await settings.evaluate(() => {
      const held = window as unknown as { arrivals: Array<number | undefined> };
      held.arrivals = [];
      window.infinitary.settingsWindow.onArrive((arrival) => {
        held.arrivals.push(arrival.delivery);
      });
    });
    const settingsId = await settingsWebContentsId(app);
    // Only the Settings page's own asks count: the main window reads the same gate.
    const asks = async () =>
      ((await thisMac.senders()) ?? []).filter((id) => id === settingsId).length;

    // The first language change puts the gate on hold, so the open below meets a section that is not offered.
    await setLanguage("de");
    await languageIs("de");
    await expect.poll(asks).toBeGreaterThan(0);
    await page.evaluate(() => {
      (window as unknown as { held: Promise<string> }).held = window.infinitary.settingsWindow
        .open({ settingsSection: "devices" })
        .then(
          () => "fulfilled",
          () => "rejected",
        );
    });
    await expect.poll(opens).toBe(1);
    // The Settings page has taken the delivery before it is remounted again.
    await expect
      .poll(() =>
        settings.evaluate(() => (window as unknown as { arrivals: unknown[] }).arrivals.length),
      )
      .toBe(1);
    // The gate has not answered, so the section is not offered: nothing is drawn and the open waits.
    await expect(settingsSection(settings, "devices")).toHaveCount(0);
    expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);

    // The remount while the arrival waits asks the held gate again from the Settings page itself.
    let asked = await asks();
    for (const language of ["ar"]) {
      await setLanguage(language);
      await languageIs(language);
      await expect.poll(asks).toBeGreaterThan(asked);
      asked = await asks();
      await expect(settingsSection(settings, "devices")).toHaveCount(0);
      expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);
    }
    const drawnBefore = ((await receipts.args()) as Array<[number, string]>).filter(
      ([, how]) => how === "drawn",
    );
    expect(drawnBefore).toEqual([]);

    await thisMac.release();
    await shown.release();
    await expect(settingsSection(settings, "devices")).toBeVisible({
      timeout: 30_000,
    });
    expect(await page.evaluate(() => (window as unknown as { held: Promise<string> }).held)).toBe(
      "fulfilled",
    );
    const drawn = ((await receipts.args()) as Array<[number, string]>).filter(
      ([, how]) => how === "drawn",
    );
    expect(drawn.length).toBe(1);
    // The drawn receipt is for the delivery this very open was handed, the only one the page took.
    const arrivals = await settings.evaluate(
      () => (window as unknown as { arrivals: Array<number | undefined> }).arrivals,
    );
    expect(arrivals).toHaveLength(1);
    expect(drawn[0]?.[0]).toBe(arrivals[0]);
    expect(await selectedTab(settings)).toBe("devices");
    expect(await settingsWindowCount(app)).toBe(1);
    await setLanguage(saved.language ?? "en");
  } finally {
    await launched.close();
  }
});

test("a card's Settings press whose section is not yet offered stays waiting across a language remount and ends drawn once its gate answers", async () => {
  // The card press is the captain's route (a card's Settings button); the test above holds a direct
  // open. This one holds the press the card sends, from its own button, across the page starting over.
  const userDataDir = scratchDir("settings-window-card-remount-");
  const db = openDatabase(userDataDir);
  try {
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
      createdAt: Date.now(),
    });
  } finally {
    db.close();
  }
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    await page.evaluate(() =>
      window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
    );
    const settings = await settingsWindowOf(app);
    await expect.poll(() => selectedTab(settings)).toBe("automation");
    const saved = await page.evaluate(() => window.infinitary.settings.getAppearance());
    const setLanguage = (language: string) =>
      page.evaluate((next) => window.infinitary.settings.setAppearance(next as never), {
        ...saved,
        language,
      });
    const languageIs = (language: string) =>
      expect
        .poll(() => settings.evaluate(() => document.documentElement.lang), { timeout: 20_000 })
        .toBe(language);
    // Held before the host's handler, so the open can settle only on the page's own drawn receipt.
    const receipts = await watchHost(app, "inf:settings-window:applied", false, true);
    const opens = await watchHost(app, "inf:settings-window:open");
    const acts = await watchHost(app, "inf:cards:act");
    const thisMac = await watchHost(app, "inf:devices:this-mac", false, true);
    const shown = await watchHost(app, "inf:devices:shown", false, true);
    await settings.evaluate(() => {
      const held = window as unknown as { arrivals: Array<number | undefined> };
      held.arrivals = [];
      window.infinitary.settingsWindow.onArrive((arrival) => {
        held.arrivals.push(arrival.delivery);
      });
    });
    const settingsId = await settingsWebContentsId(app);
    const asks = async () =>
      ((await thisMac.senders()) ?? []).filter((id) => id === settingsId).length;

    await setLanguage("de");
    await languageIs("de");
    await expect.poll(asks).toBeGreaterThan(0);
    await showCard(page, DEVICES_TITLE);
    await shownCard(page, DEVICES_TITLE)
      .getByRole("button", { name: "Open devices", exact: true })
      .click();
    // The press is the card's own navigation-only action, and the host's open for it waits.
    await expect.poll(acts).toBe(1);
    const pressed = (await acts.args()) as Array<[string, string, string, unknown]>;
    expect(pressed[0]?.slice(0, 2)).toEqual(["devices-open", "open-devices"]);
    expect(pressed[0]?.[3]).toEqual({ navigate: true });
    await expect.poll(opens).toBe(1);
    await expect
      .poll(() =>
        settings.evaluate(() => (window as unknown as { arrivals: unknown[] }).arrivals.length),
      )
      .toBe(1);
    await expect(settingsSection(settings, "devices")).toHaveCount(0);
    expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);

    const asked = await asks();
    await setLanguage("ar");
    await languageIs("ar");
    await expect.poll(asks).toBeGreaterThan(asked);
    await expect(settingsSection(settings, "devices")).toHaveCount(0);
    expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);
    expect(
      ((await receipts.args()) as Array<[number, string]>).filter(([, how]) => how === "drawn"),
    ).toEqual([]);

    await thisMac.release();
    await shown.release();
    await expect(settingsSection(settings, "devices")).toBeVisible({ timeout: 30_000 });
    // The page has drawn the section and sent its receipt, which the host holds. The held receipt
    // is the Settings page's own, for the delivery this press was handed, and the open is still
    // pending: an open that settled without it would show here.
    await expect
      .poll(async () => ((await receipts.args()) ?? []).length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const arrivals = await settings.evaluate(
      () => (window as unknown as { arrivals: Array<number | undefined> }).arrivals,
    );
    expect(arrivals).toHaveLength(1);
    const held = (await receipts.args()) as Array<[number, string]>;
    const heldFrom = (await receipts.senders()) ?? [];
    const drawnHeld = held.filter(
      ([, how], index) => how === "drawn" && heldFrom[index] === settingsId,
    );
    expect(drawnHeld.map(([delivery]) => delivery)).toEqual([arrivals[0]]);
    expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);
    const card = shownCard(page, DEVICES_TITLE);
    await receipts.release();
    await expect
      .poll(async () => ((await opens.results()) ?? []).at(-1)?.settled, { timeout: 30_000 })
      .toBe(true);
    expect(((await opens.results()) ?? []).at(-1)?.error).toBeUndefined();
    // The same card finished its press: ready again, button usable, no error line, answered once.
    await expect(card.getByRole("button", { name: "Open devices", exact: true })).toBeEnabled();
    // Any alert, not the English wording: the page is in Arabic by now.
    await expect(card.getByRole("alert")).toHaveCount(0);
    const cards = await page.evaluate(() => window.infinitary.cards.list());
    expect(cards.find((each) => each.id === "devices-open")?.status).toBe("ready");
    expect(await acts()).toBe(1);
    expect(await selectedTab(settings)).toBe("devices");
    expect(await settingsWindowCount(app)).toBe(1);
    await setLanguage(saved.language ?? "en");
  } finally {
    await launched.close();
  }
});

test("a click queued on the warm Settings window runs once for its own open, and never for one a newer open replaced", async () => {
  const launched = await launchApp({
    userDataDir: scratchDir("settings-window-warm-click-"),
  });
  try {
    const { app, page } = launched;
    await page.evaluate(() =>
      window.infinitary.settingsWindow.open({ settingsSection: "automation" }),
    );
    const settings = await settingsWindowOf(app);
    await expect.poll(() => selectedTab(settings)).toBe("automation");
    const opens = await watchHost(app, "inf:settings-window:open");
    const receipts = await watchHost(app, "inf:settings-window:applied");
    // The deliveries the page is handed, in order: the page's own listener ran before this one.
    await settings.evaluate(() => {
      const held = window as unknown as { arrivals: Array<number | undefined> };
      held.arrivals = [];
      window.infinitary.settingsWindow.onArrive((arrival) => {
        held.arrivals.push(arrival.delivery);
      });
    });
    const arrivals = () =>
      settings.evaluate(
        () => (window as unknown as { arrivals: Array<number | undefined> }).arrivals,
      );
    const queued = () =>
      settings.evaluate(
        () => (window as unknown as { queuedFrames: FrameRequestCallback[] }).queuedFrames.length,
      );
    const clicks = () =>
      settings.evaluate(() => (window as unknown as { lateClicks?: number }).lateClicks ?? 0);
    // The page's frames wait, so a click on a control that is not drawn yet is still queued when the
    // control arrives and the frames run again: the order a slow warm page puts them in.
    const freeze = () =>
      settings.evaluate(() => {
        const w = window as unknown as {
          queuedFrames: FrameRequestCallback[];
          realFrame: typeof requestAnimationFrame;
          lateClicks: number;
        };
        w.queuedFrames = [];
        w.lateClicks = 0;
        w.realFrame = window.requestAnimationFrame.bind(window);
        window.requestAnimationFrame = (callback) => w.queuedFrames.push(callback);
      });
    // An arrival queues its receipt check first and then the frame that waits for its click's
    // control, in one task: the last queued frame is that click's, held apart from the rest.
    const holdTheClickFrame = () =>
      settings.evaluate(() => {
        const w = window as unknown as {
          queuedFrames: FrameRequestCallback[];
          heldClick?: FrameRequestCallback;
        };
        w.heldClick = w.queuedFrames.pop();
        return w.heldClick !== undefined;
      });
    // The control is drawn first, then the held click frame runs, then every other frame; the control
    // stays until the last of them has run, so a click that was not retired would land on it.
    const drawControlAndRelease = () =>
      settings.evaluate(() => {
        const w = window as unknown as {
          queuedFrames: FrameRequestCallback[];
          realFrame: typeof requestAnimationFrame;
          lateClicks: number;
          heldClick?: FrameRequestCallback;
        };
        const late = document.createElement("button");
        late.setAttribute("data-late-control", "");
        late.addEventListener("click", () => {
          w.lateClicks += 1;
        });
        document.body.append(late);
        window.requestAnimationFrame = w.realFrame;
        const held = w.heldClick;
        w.heldClick = undefined;
        held?.(performance.now());
        // The control stays until every frame the page queued, and any they queue in turn, has run.
        let rounds = 0;
        for (; rounds < 40 && w.queuedFrames.length > 0; rounds += 1)
          for (const callback of w.queuedFrames.splice(0)) callback(performance.now());
        late.remove();
        return w.queuedFrames.length;
      });
    const press = (section: string, clickLate: boolean) =>
      page.evaluate(
        ([next, click]) => {
          const held = window as unknown as { answers: Array<Promise<string>> };
          held.answers ??= [];
          held.answers.push(
            window.infinitary.settingsWindow
              .open({
                settingsSection: next as string,
                ...(click
                  ? {
                      focus: {
                        place: "[data-late-control]",
                        mode: "click" as const,
                      },
                    }
                  : {}),
              })
              .then(
                () => "fulfilled",
                () => "rejected",
              ),
          );
        },
        [section, clickLate] as const,
      );
    const answers = () =>
      page.evaluate(() =>
        Promise.all((window as unknown as { answers: Array<Promise<string>> }).answers),
      );

    await test.step("an open that queues a click has it run once when its control is drawn", async () => {
      await freeze();
      await press("runbooks", true);
      await expect.poll(opens).toBe(1);
      expect(((await opens.results()) ?? []).at(-1)?.settled).toBe(false);
      await expect.poll(queued).toBeGreaterThanOrEqual(2);
      expect(await holdTheClickFrame()).toBe(true);
      // The held frame is the click's: with its control drawn it clicks, which the next step needs
      // the replaced open not to do.
      expect(await drawControlAndRelease()).toBe(0);
      expect(await answers()).toEqual(["fulfilled"]);
      await expect.poll(() => selectedTab(settings)).toBe("runbooks");
      expect(await clicks()).toBe(1);
    });

    await test.step("an open that queues a click is replaced by a newer one before its control is drawn: the click never runs", async () => {
      await page.evaluate(() => {
        (window as unknown as { answers: Array<Promise<string>> }).answers = [];
      });
      await freeze();
      const taken = (await arrivals()).length;
      await press("runbooks", true);
      await expect.poll(opens).toBe(2);
      // The page took the older arrival and queued its click behind the frozen frames.
      await expect.poll(async () => (await arrivals()).length).toBe(taken + 1);
      const older = (await arrivals()).at(-1);
      expect(older).toBeDefined();
      await expect.poll(queued).toBeGreaterThanOrEqual(2);
      expect(await holdTheClickFrame()).toBe(true);
      await press("usage", false);
      await expect.poll(opens).toBe(3);
      await expect.poll(async () => (await arrivals()).length).toBe(taken + 2);
      // The page says the older delivery, by its number, was replaced once it read the newer one.
      await expect
        .poll(async () =>
          ((await receipts.args()) as Array<[number, string]>).some(
            ([delivery, how]) => delivery === older && how === "replaced",
          ),
        )
        .toBe(true);
      // The old click's own frame runs now, with its control present, and the queue ends empty.
      expect(await drawControlAndRelease()).toBe(0);
      expect(await answers()).toEqual(["fulfilled", "fulfilled"]);
      await expect.poll(() => selectedTab(settings)).toBe("usage");
      expect(await clicks()).toBe(0);
    });
  } finally {
    await launched.close();
  }
});
