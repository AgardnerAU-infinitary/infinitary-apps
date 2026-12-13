import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { claimLink } from "@core/devices/dial";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { readHomeNumber } from "../../src/core/devices/homeNumber";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { KeptJobs } from "../../src/core/tasks/keptJobs";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { ACTIONS } from "../../src/shared/actions";
import { INBOX_WORDS } from "../../src/shared/integrations";
import { KEPT_ITEM_PREFIX } from "../../src/shared/keptJobs";
import { SECRETS_AREAS, SECRETS_WORDS } from "../../src/shared/secrets";
import { connectClient } from "../helpers/connectionClient";
import { scratchDir } from "../helpers/scratchDirs";
import { panelBody } from "./frames";
import { handoverCard, leaveSettings, offeredCard } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { APP_CATALOG_PROMPT_MARKER } from "./mockProvider";
import { seedPersonalWorkspace } from "./personalFixtures";
import { projectSettings } from "./projects";
import { feedLine, recordCard } from "./rails";
import {
  ASKED_WITHOUT_EVIDENCE_MARKER,
  askedWithoutEvidence,
} from "./scenarios/askedWithoutEvidence";
import { launchSecrets, type SecretsJourneyGlobal, secretsArea } from "./secretsHarness";
import { settingsSection } from "./settings";
import { settingsWindowCount, settingsWindowOf, trackSettingsOpens } from "./settingsWindow";
import { expectNoCard, showCard, shownCard } from "./stack";
import { focusOn, pressKey, pressKeyTakingFrame } from "./windowKeys";

/**
 * INF-5326's approved plan, piece 2 (the captain: everything a person can do
 * in Settings, the first mate can do too, through one set of ways), with the
 * keyboard rule: for an act that stays the captain's click, the first mate's
 * card opens the exact place, and the first mate's show-settings and
 * show-task point the window at a place as a panel's point.openSettings and
 * point.openRecord do, through one check of what the window offers.
 * The data is the hermetic launcher's own: a disposable Secrets custody, a
 * phone that knows only the wire, a repository made in the launcher's home,
 * one seeded task, one kept job whose remove did not finish, and a panel of
 * the person's own (`tests/fixtures/panel-cards/settings-pointer`) that
 * calls point.openSettings from the captain's keys. Each step's completion
 * signal is the place opened, or for a refusal the window left as it was.
 * The computers' own cards are `device-sign-ins.spec.ts`'s, beside the
 * computer they need; the offers' refusals are
 * `src/shared/handoverActions.test.ts`'s.
 */

const POINTER = "settings-pointer";
const POINTER_FIXTURE = join(process.cwd(), "tests", "fixtures", "panel-cards", POINTER);
/** What the pointer panel says when its call to open Secrets opened nothing. */
const SECRETS_NOT_OPENED = "secrets not opened";

/**
 * Counts the links this first mate's computer makes from here on: each one is
 * the window's own request for it (`inf:devices:invite`), answered as before.
 */
async function countLinksMade(app: ElectronApplication): Promise<() => Promise<number>> {
  await app.evaluate(({ ipcMain }) => {
    const counted = globalThis as typeof globalThis & { linksMade?: number };
    const handlers = (
      ipcMain as typeof ipcMain & {
        _invokeHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>;
      }
    )._invokeHandlers;
    const original = handlers.get("inf:devices:invite");
    if (!original) throw new Error("Missing handler: inf:devices:invite");
    counted.linksMade = 0;
    ipcMain.removeHandler("inf:devices:invite");
    ipcMain.handle("inf:devices:invite", (event, ...args) => {
      counted.linksMade = (counted.linksMade ?? 0) + 1;
      return original(event, ...args);
    });
  });
  return () =>
    app.evaluate(() => (globalThis as typeof globalThis & { linksMade?: number }).linksMade ?? 0);
}

async function ask(page: Page, action: keyof typeof ACTIONS, value: unknown): Promise<void> {
  await askFirstmate(page, APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action, value }));
}

/**
 * The panel's call to point.openSettings, from the captain's keys in its frame;
 * Settings takes the window, and the frame with it, unless the call opens nothing.
 */
async function pointAt(page: Page, section: string, item: string, opens = true): Promise<Locator> {
  const body = panelBody(page, POINTER);
  await body.locator("[data-pointer-item]").fill(item);
  const button = body.locator(`[data-pointer-open="${section}"]`);
  await (opens ? pressKeyTakingFrame(button, "Enter") : pressKey(button, "Enter"));
  return body.locator("[data-pointer-said]");
}

/** The crewmate's card of outside request #385, which asked its author for the Infinitary command's switch. */
const INBOX_ASK = {
  title: "Turn on the Infinitary Inbox",
  label: "Open Settings",
  place: "Settings › Integrations › Infinitary command",
};

/** A second crewmate card, at Keyboard, whose section-only press follows a pointing at a row that section does not draw here. */
/** How long the page waits before it says a pointed-at row is not drawn, in the one step that holds it back. */
const KEYBOARD_ASK = { title: "Look at the keyboard preset", label: "Open keyboard settings" };

function seedInboxAsk(userDataDir: string): void {
  const db = openDatabase(userDataDir);
  seedTask(new TaskService({ db, strict: true }), {
    id: "inbox-ask",
    title: "Send build results to the first mate",
    status: "running",
  });
  new CardStore(db).upsert({
    id: "card-inbox-ask",
    taskId: "inbox-ask",
    author: "crewmate",
    priority: 30,
    title: INBOX_ASK.title,
    meta: "crewmate 1",
    body: "<p>I need the Inbox switch on so your scripts can send me notes.</p>",
    status: "ready",
    createdAt: Date.now(),
    actions: [
      {
        id: "open",
        label: INBOX_ASK.label,
        default: true,
        effect: { kind: "open", target: "settings", section: "integrations", item: "inbox" },
      },
      { id: "not-now", label: "Not now", declines: true },
    ],
  });
  new CardStore(db).upsert({
    id: "card-keyboard-ask",
    taskId: "inbox-ask",
    author: "crewmate",
    priority: 30,
    title: KEYBOARD_ASK.title,
    meta: "crewmate 1",
    body: "<p>Take a look at the keyboard preset when you can.</p>",
    status: "ready",
    createdAt: Date.now() + 1,
    actions: [
      {
        id: "open",
        label: KEYBOARD_ASK.label,
        default: true,
        effect: { kind: "open", target: "settings", section: "keyboard" },
      },
      { id: "not-now", label: "Not now", declines: true },
    ],
  });
  db.close();
}

test("the Inbox and Secrets cards and a panel's call open their own place in Settings, by keys", async () => {
  const userDataDir = scratchDir("handover-secrets-");
  seedPersonalWorkspace(userDataDir, POINTER_FIXTURE, POINTER);
  seedInboxAsk(userDataDir);
  const launched = await launchSecrets({ userDataDir });
  try {
    const { page } = launched;
    await test.step("#385: a crewmate's card names the Infinitary command's place and opens the window at its section only, with the switch unmarked, unfocused and still off", async () => {
      const card = shownCard(page, INBOX_ASK.title);
      const open = card.getByRole("button", { name: INBOX_ASK.label, exact: true });
      await focusOn(open);
      await expect(page.locator("[data-icon-label]")).toContainText(INBOX_ASK.place);
      await expect(open).toHaveAttribute("aria-description", INBOX_ASK.place);
      await pressKey(open, "Enter");
      // The card's Settings button opens the window at the section only and leaves the card up:
      // the row is left alone (the captain's narrow-arrival decision), where a pointing reaches it.
      const settings = await settingsWindowOf(launched.app);
      await expect(card).toBeVisible();
      const row = settingsSection(settings, "integrations").locator('[data-setting="inbox"]');
      const toggle = row.getByRole("switch", { name: INBOX_WORDS.toggle });
      await expect(toggle).toBeVisible();
      await expect(toggle).not.toBeChecked();
      await expect(toggle).not.toBeFocused();
      await expect(row).not.toHaveAttribute("data-setting-landed", "on");

      // A pointing's row waits for a control that is not enabled yet; a later card press at the
      // same section ends that wait, so the control enabling afterwards takes no focus. Each press
      // is waited on until the host answered it and the page drew its own delivery.
      const opens = await trackSettingsOpens(launched.app, settings);
      await toggle.evaluate((control) => control.setAttribute("disabled", ""));
      await ask(page, "show-settings", { section: "integrations", item: "inbox" });
      await opens.settled(1);
      await expect(row).toHaveAttribute("data-setting-landed", "on");
      await showCard(page, INBOX_ASK.title);
      await pressKey(open, "Enter");
      await opens.settled(2);
      await toggle.evaluate((control) => {
        control.removeAttribute("disabled");
        return new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await expect(toggle).not.toBeFocused();

      // A pointing at a row Keyboard does not draw here queues the callback that says so; a card
      // press at Keyboard ends that wait. The callbacks are held, not run, so the check sees the
      // pointing queue its own and then releases it after the press: the line must not appear.
      await settings.evaluate(() => {
        const held: Array<() => void> = [];
        const original = window.setTimeout.bind(window);
        (window as unknown as { __heldLandingTimers: Array<() => void> }).__heldLandingTimers =
          held;
        window.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => {
          if (ms !== 1000 || typeof handler !== "function") return original(handler, ms, ...args);
          held.push(handler as () => void);
          return original(() => {}, 2 ** 30);
        }) as typeof window.setTimeout;
      });
      const heldTimers = () =>
        settings.evaluate(
          () =>
            (window as unknown as { __heldLandingTimers: Array<() => void> }).__heldLandingTimers
              .length,
        );
      const release = (from: number) =>
        settings.evaluate((start) => {
          const held = (window as unknown as { __heldLandingTimers: Array<() => void> })
            .__heldLandingTimers;
          for (const run of held.slice(start)) run();
          return new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          );
        }, from);
      // Positive control: with nothing replacing it, the held work of this very pointing says the
      // row is missing, so what is held below is that pointing's own callback.
      const controlFrom = await heldTimers();
      await ask(page, "show-settings", { section: "keyboard", item: "keyboard-prefix" });
      await opens.settled(3);
      await expect.poll(heldTimers).toBeGreaterThan(controlFrom);
      await release(controlFrom);
      await expect(settings.locator("[data-setting-missing]")).toHaveCount(1);

      const heldBefore = await heldTimers();
      await ask(page, "show-settings", { section: "keyboard", item: "keyboard-prefix" });
      await opens.settled(4);
      await expect.poll(heldTimers).toBeGreaterThan(heldBefore);
      await showCard(page, KEYBOARD_ASK.title);
      await pressKey(
        shownCard(page, KEYBOARD_ASK.title).getByRole("button", {
          name: KEYBOARD_ASK.label,
          exact: true,
        }),
        "Enter",
      );
      await opens.settled(5);
      await release(heldBefore);
      await expect(settings.locator("[data-setting-missing]")).toHaveCount(0);

      // An open with no place named (the gear's) is a newer arrival too: it ends the wait of a
      // pointing's row, so the control that enables afterwards takes no focus.
      await ask(page, "show-settings", { section: "integrations", item: "inbox" });
      await opens.settled(6);
      await expect(toggle).toBeVisible();
      await toggle.evaluate((control) => control.setAttribute("disabled", ""));
      await ask(page, "show-settings", { section: "integrations", item: "inbox" });
      await opens.settled(7);
      await expect(row).toHaveAttribute("data-setting-landed", "on");
      await page.evaluate(() => window.infinitary.settingsWindow.open({}));
      await opens.settled(8);
      await toggle.evaluate((control) => {
        control.removeAttribute("disabled");
        return new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      });
      await expect(toggle).not.toBeFocused();

      // Closing the window while a pointing's receipt is still in flight is the person's choice:
      // the pointing is not drawn in the main window afterwards.
      await opens.holdReceipts(true);
      const inFlight = (await opens.host()).opens.length;
      await ask(page, "show-settings", { section: "integrations", item: "inbox" });
      await expect.poll(async () => (await opens.host()).opens.length).toBe(inFlight + 1);
      await leaveSettings(settings);
      await expect
        .poll(async () => {
          const slot = (await opens.host()).opens[inFlight];
          return slot?.settled === true && slot.error !== undefined;
        })
        .toBe(true);
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      await expect(page.locator("[data-settings-column]")).toHaveCount(0);

      // The same close before the window's first receipt: a card's press opens a fresh window,
      // the person closes it before it answers, and the card neither draws Settings in the main
      // window nor writes an error on its own line.
      const first = (await opens.host()).opens.length;
      await showCard(page, INBOX_ASK.title);
      await pressKey(
        shownCard(page, INBOX_ASK.title).getByRole("button", {
          name: INBOX_ASK.label,
          exact: true,
        }),
        "Enter",
      );
      await expect.poll(async () => (await opens.host()).opens.length).toBe(first + 1);
      await leaveSettings(await settingsWindowOf(launched.app));
      await expect
        .poll(async () => {
          const slot = (await opens.host()).opens[first];
          return slot?.settled === true && slot.error !== undefined;
        })
        .toBe(true);
      // The card has finished its press (its button is usable again) before its error line is judged.
      const inboxButton = shownCard(page, INBOX_ASK.title).getByRole("button", {
        name: INBOX_ASK.label,
        exact: true,
      });
      await expect(inboxButton).toBeEnabled();
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      await expect(page.locator("[data-settings-column]")).toHaveCount(0);
      await expect(
        shownCard(page, INBOX_ASK.title).getByText(m.cardSettingsWindowFailed()),
      ).toHaveCount(0);

      // Contrast: the same press whose window starts over (a reload) before it answers is a real
      // failure, and the card says so on its own error line.
      const reloaded = (await opens.host()).opens.length;
      await pressKey(inboxButton, "Enter");
      await expect.poll(async () => (await opens.host()).opens.length).toBe(reloaded + 1);
      const fresh = await settingsWindowOf(launched.app);
      // The open is still waiting for its receipt when the page starts over, and it ends because of
      // that (not at its own deadline): the host's answer names the page starting over.
      expect((await opens.host()).opens[reloaded]?.settled).toBe(false);
      await fresh.reload();
      await expect
        .poll(async () => (await opens.host()).opens[reloaded]?.error ?? "", { timeout: 15_000 })
        .toContain("started over before it drew");
      await expect(
        shownCard(page, INBOX_ASK.title).getByText(m.cardSettingsWindowFailed()),
      ).toBeVisible({ timeout: 30_000 });
      await expect(inboxButton).toBeEnabled();
      await opens.holdReceipts(false);
      await leaveSettings(await settingsWindowOf(launched.app));
    });

    await test.step("INF-5348: the Inbox card opens Integrations beside the Infinitary command's switch, with no key form or sign-in", async () => {
      await ask(page, "integration-add", { kind: "inbox" });
      const offer = offeredCard(
        "integration-add",
        { kind: "inbox" },
        { integrations: [], addable: [] },
      );
      const card = await handoverCard(page, offer);
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      // The card's Settings button opens the Settings window and leaves the card where it is.
      const settings = await settingsWindowOf(launched.app);
      await expect(card).toBeVisible();
      const integrations = settingsSection(settings, "integrations");
      const toggle = integrations
        .locator("[data-inbox-section]")
        .getByRole("switch", { name: INBOX_WORDS.toggle });
      // The window opens Integrations only and focuses nothing: the switch is there to be used.
      await expect(toggle).toBeVisible();
      // Turning it on stays the captain's own switch.
      await expect(toggle).not.toBeChecked();
      await expect(
        settings.locator("[data-forge-key-form], [data-code-step], [data-sign-in-there]"),
      ).toHaveCount(0);
      await leaveSettings(settings);
    });

    const pageName = SECRETS_AREAS[2].value;
    const onlyOpen = async (open: string) => {
      const secrets = settingsSection(page, "secrets");
      await expect(secrets.locator(`details[data-secrets-area="${open}"]`)).toHaveAttribute(
        "open",
        "",
      );
      for (const other of SECRETS_AREAS.filter((area) => area.value !== open))
        await expect(
          secrets.locator(`details[data-secrets-area="${other.value}"]`),
        ).not.toHaveAttribute("open", "");
    };

    await test.step("show-settings lands on the Infinitary command's switch by its row", async () => {
      // No Settings window is open, so the pointing draws Settings in place with its row.
      await ask(page, "show-settings", { section: "integrations", item: "inbox" });
      const row = settingsSection(page, "integrations").locator('[data-setting="inbox"]');
      await expect(row.getByRole("switch", { name: INBOX_WORDS.toggle })).toBeFocused();
      await expect(row).toHaveAttribute("data-setting-landed", "on");
      await leaveSettings(page);
    });

    await test.step("a Secrets page card opens Manage on that page", async () => {
      await ask(page, "secrets-page", { page: pageName });
      const offer = offeredCard("secrets-page", { page: pageName }, null);
      const card = await handoverCard(page, offer);
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      const settings = await settingsWindowOf(launched.app);
      await expect(card).toBeVisible();
      // The window opens Secrets only and opens no page: the person opens the page there.
      const secrets = settingsSection(settings, "secrets");
      await expect(secrets).toBeVisible();
      await expect(
        secrets.getByRole("button", { name: SECRETS_WORDS.management, exact: true }),
      ).toBeVisible();
      await expect(secrets.locator("[data-secrets-management-back]")).toHaveCount(0);
      await expect(secrets.locator("details[data-secrets-area][open]")).toHaveCount(0);
      await secretsArea(settings, pageName);
      await leaveSettings(settings);
    });

    await test.step("a panel's point.openSettings opens another Secrets page by name", async () => {
      const other = SECRETS_AREAS[0].value;
      // Settings takes the window and the panel draws afresh after it, so the place is the signal.
      await pointAt(page, "secrets", other);
      await onlyOpen(other);
      await leaveSettings(page);
    });
  } finally {
    await launched.close();
  }
});

// Intent: the captain's narrow-arrival decision (INA-121): a card's press opens the section alone,
// so a row an earlier pointing named and the Secrets list had not yet drawn is not opened, focused
// or ringed once a section-only open has replaced it.
// Data: the hermetic launcher's disposable Secrets custody and one invented token added through the
// core; the actual view response is held, then released.
// Completion: the row is drawn, closed and unfocused after the release.
test("a Secrets row a pointing named before the list was read stays closed after a section-only open", async () => {
  const userDataDir = scratchDir("handover-secrets-row-");
  seedPersonalWorkspace(userDataDir, POINTER_FIXTURE, POINTER);
  const launched = await launchSecrets({ userDataDir });
  try {
    const { app, page } = launched;
    const label = "Staging deploy token";
    await app.evaluate(async (_electron, name) => {
      await (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets.put({
        label: name,
        value: "ghp_invented0PendingRow7Q2xV9mK4tR8wL1nB6cZ3",
        expectedVersion: 0,
        expectedRevision: null,
        environment: "",
      });
    }, label);
    await page.evaluate(() =>
      window.infinitary.settingsWindow.open({ settingsSection: "devices" }),
    );
    const settings = await settingsWindowOf(app);
    const opens = await trackSettingsOpens(app, settings);
    // The list's read is held, so a pointing's row waits for it.
    await app.evaluate(() => {
      const fixture = (globalThis as SecretsJourneyGlobal).secretsJourney;
      const secrets = fixture.core.services.secrets;
      const read = secrets.view.bind(secrets);
      const pending = new Promise<void>((resolve) => {
        fixture.finishViewRead = () => {
          secrets.view = read;
          resolve();
        };
      });
      secrets.view = async () => {
        await pending;
        return read();
      };
    });
    try {
      await pointAt(page, "secrets", `secret:${label.toLowerCase()}`, false);
      await opens.settled(1);
      await expect(settingsSection(settings, "secrets").getByRole("status")).toBeVisible();
      // A section-only open replaces the pointing before the list is read.
      await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "secrets" }),
      );
      await opens.settled(2);
    } finally {
      await app.evaluate(() =>
        (globalThis as SecretsJourneyGlobal).secretsJourney.finishViewRead?.(),
      );
    }
    const row = settingsSection(settings, "secrets").locator("li[data-secret-row]", {
      hasText: label,
    });
    await expect(row).toBeVisible();
    await settings.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await expect(row.locator(":scope > details")).not.toHaveAttribute("open", "");
    await expect(row.locator(":scope > details > summary")).not.toBeFocused();
  } finally {
    await launched.close();
  }
});

test("the phone and kept-job cards, a panel's calls and the asked lines point at their place, and refusals open nothing", async () => {
  const userDataDir = scratchDir("handover-cards-");
  const db = openDatabase(userDataDir);
  const task = (() => {
    try {
      return seedTask(new TaskService({ db, strict: true }), {
        id: "handover-record",
        title: "Write the harbour charts guide",
        status: "queued",
        startPolicy: "on-request",
      });
    } finally {
      db.close();
    }
  })();
  // A job kept running past its task's close whose remove did not finish.
  const folder = join(userDataDir, "kept", "task-9-s1");
  mkdirSync(folder, { recursive: true });
  const keptFile = join(userDataDir, "kept", "jobs.json");
  const jobs = new KeptJobs(keptFile);
  jobs.record(
    [
      {
        id: "s1",
        label: "Weekly photo sync",
        check: "true",
        remove: "exit 3",
        folder,
        account: "captain",
      },
    ],
    { computer: null, task: "task-9", key: "INF-9" },
  );
  jobs.note(null, folder, { removeFailed: { at: 1, outcome: "failed", exitCode: 3 } });
  seedPersonalWorkspace(userDataDir, POINTER_FIXTURE, POINTER);
  const launched = await launchApp({
    userDataDir,
    withMockProvider: true,
    scenarios: [askedWithoutEvidence],
  });
  try {
    const { page } = launched;
    const settings = page.locator("[data-settings-column]");
    const linksMade = await countLinksMade(launched.app);

    const phone =
      await test.step("the phone card makes no link before its click or after Not now, and with no phone yet opens at Get the app", async () => {
        const offer = offeredCard("device-invite", { how: "phone" }, []);
        await ask(page, "device-invite", { how: "phone" });
        let card = await handoverCard(page, offer);
        expect(await linksMade()).toBe(0);
        await pressKey(card.getByRole("button", { name: offer.decline, exact: true }), "Enter");
        await expectNoCard(page, offer.title);
        await expect(settings).toHaveCount(0);
        expect(await linksMade()).toBe(0);

        await ask(page, "device-invite", { how: "phone" });
        card = await handoverCard(page, offer);
        await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
        // The phone's invitation is made on arrival, so this button is a choice: it answers its
        // card and draws Settings here with the work.
        // The card follows + A phone's rule, so a first phone gets the app
        // before any link exists.
        const getApp = page.locator('[data-panel-state="app"]');
        await expect(
          getApp.getByRole("img", { name: m.settingsDevicesPhoneAppCodeLabel(), exact: true }),
        ).toBeVisible();
        expect(await linksMade()).toBe(0);
        await pressKey(
          getApp.getByRole("button", { name: m.settingsDevicesPanelPhoneHaveApp(), exact: true }),
          "Enter",
        );
        const panel = page.locator('[data-panel-state="open"]');
        await expect(panel.locator("[data-phone-code]")).toBeVisible();
        // The one link the first mate's own computer made is the captain's click's.
        expect(await linksMade()).toBe(1);
        const link = await panel.locator("[data-device-link]").innerText();
        const joined = await claimLink(link, { kind: "mac", name: "Test iPhone", system: "ios" });
        await expect(page.locator('[data-panel-state="joined"]')).toContainText("Test iPhone");
        await leaveSettings(page);
        return joined;
      });

    await test.step("the kept-job card opens Automation at its row, where only Forget takes it off", async () => {
      const id = "task-9-s1";
      const current = await page.evaluate(() => window.infinitary.automation.kept());
      const offer = offeredCard("kept-job-forget", { id }, current);
      await ask(page, "kept-job-forget", { id });
      const card = await handoverCard(page, offer);
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      const settingsPage = await settingsWindowOf(launched.app);
      const row = settingsSection(settingsPage, "automation").locator(`[data-kept-job="${id}"]`);
      // The window opens Automation and focuses no button: the row's Forget is there for the person.
      await expect(card).toBeVisible();
      await expect(row.locator("[data-kept-check]")).toBeVisible();
      await expect(row.locator("[data-kept-forget]")).toBeVisible();
      // Still kept: the card only opened the row. A reader of its own sees
      // what the app wrote, since a `KeptJobs` answers from memory once read.
      expect(new KeptJobs(keptFile).list().map((job) => job.label)).toEqual(["Weekly photo sync"]);
      expect(offer.arrival).toEqual({ section: "automation", item: `${KEPT_ITEM_PREFIX}${id}` });
      await leaveSettings(settingsPage);
    });

    const { repo } = await page.evaluate(() =>
      window.infinitary.repos.setup({ kind: "init", name: "harbour", key: "HAR" }),
    );

    await test.step("a panel's point.openSettings opens a project by key, a computer by id, and a section with an unknown item as it is", async () => {
      // Settings takes the window and the panel draws afresh after it, so the place is the signal.
      await pointAt(page, "projects", "HAR");
      await expect(projectSettings(page, repo.id)).toBeVisible();
      await leaveSettings(page);

      await pointAt(page, "devices", phone.deviceId);
      await expect(page.locator(`[data-device-row="${phone.deviceId}"]`)).toBeVisible();
      await leaveSettings(page);

      await pointAt(page, "projects", "NO-SUCH-PROJECT");
      await expect(settingsSection(page, "projects")).toBeVisible();
      await expect(projectSettings(page, repo.id)).toHaveCount(0);
      await leaveSettings(page);
    });

    await test.step("with Settings already in its window, the first mate's show-settings and a panel's call arrive there and the main window draws none", async () => {
      const id = "task-9-s1";
      const current = await page.evaluate(() => window.infinitary.automation.kept());
      const offer = offeredCard("kept-job-forget", { id }, current);
      await ask(page, "kept-job-forget", { id });
      const card = await handoverCard(page, offer);
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      const detached = await settingsWindowOf(launched.app);
      await expect(settingsSection(detached, "automation")).toBeVisible();
      const opens = await trackSettingsOpens(launched.app, detached);

      await ask(page, "show-settings", { section: "devices", item: phone.deviceId });
      // A pointing carries its row to the open window: the computer's row is there.
      await expect(settingsSection(detached, "devices")).toBeVisible();
      await expect(detached.locator(`[data-device-row="${phone.deviceId}"]`)).toBeVisible();
      await opens.settled(1);
      await expect(settings).toHaveCount(0);

      // The panel's key press reaches the window at once, so the main page keeps its frame.
      await pointAt(page, "projects", "HAR", false);
      await expect(projectSettings(detached, repo.id)).toBeVisible();
      // The window closes only after both pointings were answered and drawn there, so closing is
      // not what settles them.
      await opens.settled(2);
      await expect(settings).toHaveCount(0);
      expect(await settingsWindowCount(launched.app)).toBe(1);
      await leaveSettings(detached);
    });

    await test.step("a section this window does not offer opens nothing, from a panel or the first mate", async () => {
      // Without protected storage this launch offers no Secrets.
      await expect(await pointAt(page, "secrets", "history", false)).toHaveText(SECRETS_NOT_OPENED);
      await expect(settings).toHaveCount(0);
      await ask(page, "show-settings", { section: "secrets", item: "history" });
      await expect(
        feedLine(page, ACTIONS["show-settings"].done({ section: "secrets" })),
      ).toBeVisible();
      await expect(settings).toHaveCount(0);
    });

    await test.step("show-settings chooses a computer's row in Devices and opens a project by key", async () => {
      await ask(page, "show-settings", { section: "devices", item: phone.deviceId });
      await expect(page.locator(`[data-device-row="${phone.deviceId}"]`)).toBeVisible();
      await leaveSettings(page);
      await ask(page, "show-settings", { section: "projects", item: "HAR" });
      await expect(projectSettings(page, repo.id)).toBeVisible();
      await leaveSettings(page);
    });

    await test.step("an asked line with none of the captain's words as its evidence opens nothing and says nothing", async () => {
      for (const [action, value, line] of [
        [
          "show-task",
          { task: task.key },
          ACTIONS["show-task"].done({ key: task.key, title: task.title }),
        ],
        [
          "show-settings",
          { section: "projects", item: "HAR" },
          ACTIONS["show-settings"].done({ section: "projects" }),
        ],
      ] as const) {
        // The earlier steps' own asks wrote these lines already; a refused ask adds none.
        const before = await feedLine(page, line).count();
        await askFirstmate(page, ASKED_WITHOUT_EVIDENCE_MARKER + JSON.stringify({ action, value }));
        await expect(recordCard(page)).toHaveCount(0);
        await expect(settings).toHaveCount(0);
        await expect(feedLine(page, line)).toHaveCount(before);
      }
    });

    await test.step("show-task opens the task's record by its key with one feed line, and an unknown key opens nothing", async () => {
      await ask(page, "show-task", { task: "HAR-404" });
      await expect(recordCard(page)).toHaveCount(0);
      await expect(feedLine(page, ACTIONS["show-task"].done({ key: "HAR-404" }))).toHaveCount(0);
      await ask(page, "show-task", { task: task.key });
      await expect(recordCard(page)).toHaveAttribute("data-task-record", task.id);
      await expect(
        feedLine(page, ACTIONS["show-task"].done({ key: task.key, title: task.title })),
      ).toBeVisible();
    });

    await test.step("once a window tells it of a second first mate with its number, the keep-one card opens Devices at that question", async () => {
      // The phone that joined hears another home answer with this one's number after another
      // takeover, and tells this one, as a window does (docs/devices.md, "Two homes with one number").
      const client = await connectClient(phone, { as: "view" });
      try {
        const told = await client.invoke("inf:standby:other-home", [
          {
            name: "Mac Studio",
            homeNumber: readHomeNumber(join(userDataDir, "devices")),
            takeOver: randomUUID(),
            addresses: ["127.0.0.1:9"],
          },
        ]);
        expect(told).toEqual({ ok: true });
      } finally {
        await client.close();
      }
      const current = await page.evaluate(() => window.infinitary.devices.standby.list());
      const offer = offeredCard("keep-home", {}, current);
      await ask(page, "keep-home", {});
      const card = await handoverCard(page, offer);
      await pressKey(card.getByRole("button", { name: offer.label, exact: true }), "Enter");
      const settingsPage = await settingsWindowOf(launched.app);
      const question = settingsSection(settingsPage, "devices").locator("[data-keep-home]");
      await expect(question).toBeVisible();
      // Keeping one stays the captain's own button: both still answer.
      expect(
        (await page.evaluate(() => window.infinitary.devices.standby.list())).twoHomes,
      ).toEqual(current.twoHomes);
      await leaveSettings(settingsPage);
    });
  } finally {
    await launched.close();
  }
});
