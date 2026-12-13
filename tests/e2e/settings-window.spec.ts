import { realpathSync } from "node:fs";
import { type ElectronApplication, expect, type Locator, type Page, test } from "@playwright/test";
import { HOST_CARD_PRIORITY, PROVIDER_SIGN_IN_TITLE } from "../../src/core/orchestrator/hostCards";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { SETTINGS_WINDOW_WIDTH } from "../../src/main/settingsWindowRules";
import { COST_LIMIT_WORDS } from "../../src/renderer/src/settings/costLimitWords";
import * as m from "../../src/shared/i18n/messages.generated";
import { PRIVATE_SITES_WORDS } from "../../src/shared/privateSites";
import { scratchDir } from "../helpers/scratchDirs";
import { bodyIn } from "./frames";
import { launchApp } from "./launch";
import { seedClockPanels, seedRunbookCopy } from "./personalFixtures";
import { heroShot } from "./pictures";
import { seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { launchSecrets, type SecretsJourneyGlobal } from "./secretsHarness";
import { refuseNext, settingRow, settingsSection } from "./settings";
import {
  closeSettingsWindow,
  selectedTab,
  settingsWindowCount,
  settingsWindowOf,
  trackSettingsOpens,
} from "./settingsWindow";
import { showCard, shownCard } from "./stack";
import {
  commandSearch,
  focusedRegion,
  focusOn,
  pressKey,
  pressWindowKey,
  regionAfter,
  runFromSearch,
  typeInto,
} from "./windowKeys";

/**
 * Settings in a window of its own (docs/settings-window.md; the approved plan
 * for opening Settings in its own window, answer "a card's Settings button
 * opens the window; the gear and the keys stay as today"): a person sent to
 * Settings by a card keeps the card's words in view on the main window while
 * Settings opens at the section the card names (and starts nothing there), once, and goes away on Escape.
 */
const OPEN_SETTINGS_LABEL = "Open settings";
const OPEN_DEVICES_LABEL = "Open devices";
const ANSWERABLE_TITLE = "Look over the projects";
const OPEN_PROJECTS_LABEL = "Open projects";
const ANSWER_LABEL = "Not now";
const SECOND_TITLE = "Pair the spare laptop";
const SIGN_IN_TITLE = "Start the hosting sign-in";
const OPEN_SIGN_IN_LABEL = "Sign in";
// The words a section opens with (its heading and first line): live lists below them differ between windows.
const READ_PREFIX = 60;
const FIXTURE_SITE = "wiki.fixture-zq.example";
const FIXTURE_CREW = { id: "crew-zq", title: "Crew record zq" };
const FIXTURE_PROJECT = "zq-ledger";
const FIXTURE_RULE = "Fixture daily rule zq";
const FIXTURE_RUNBOOK = "Zq workflows";
const FIXTURE_DEVICE = "Fixture Mac zq";
const FIXTURE_SECRET = "Zq staging token";
const FIXTURE_COST_LIMIT = "33";
// A command bound to a key of its own, so Keyboard reads a saved shortcut, not the defaults.
const FIXTURE_COMMAND = "cards.minimize";
const FIXTURE_KEY = "F8";
const FIXTURE_PANEL = "Zq clock";
// Saved as the opposite of what a fresh home has.
let FIXTURE_KEEP_MAXIMIZED = "true";
// Every section a home with this fixture offers: a missing or extra tab fails in both windows.
const EXPECTED_TABS = [
  "General",
  "Appearance",
  "Panels",
  "Keyboard",
  "Projects",
  "Intelligence",
  "Runbooks",
  "Usage",
  "Automation",
  "Integrations",
  "Secrets",
  "Devices",
  "Observe",
];
// What each section reads from this home that no static text could: asserted, retrying, in each window.
const FIXTURE_READS: Record<string, string> = {
  Integrations: FIXTURE_SITE,
  Projects: FIXTURE_PROJECT,
  Observe: FIXTURE_CREW.title,
  Automation: FIXTURE_RULE,
  Runbooks: FIXTURE_RUNBOOK,
  Devices: FIXTURE_DEVICE,
  Secrets: FIXTURE_SECRET,
  Panels: FIXTURE_PANEL,
};
// The sections whose page draws in a frame the screen mounts after the tab opens; read through the
// drawn-frame door, never by counting frames at one instant.
const FRAMED = new Set(["Observe"]);
const BOX_KEYS = ["x", "y", "width", "height"] as const;
type Bounds = { x: number; y: number; width: number; height: number };

/** The main window's and the Settings window's bounds, and the work area of the display they are on. */
async function windowBoxes(app: ElectronApplication): Promise<{
  main: Bounds;
  settings: Bounds;
  area: Bounds;
}> {
  const read = await app.evaluate(async ({ BrowserWindow, screen }) => {
    const all = BrowserWindow.getAllWindows();
    const marks = await Promise.all(
      all.map((win) =>
        win.webContents.executeJavaScript(
          'document.documentElement.hasAttribute("data-settings-window")',
        ),
      ),
    );
    const main = all[marks.indexOf(false)]?.getBounds();
    const settings = all[marks.indexOf(true)]?.getBounds();
    return {
      main,
      settings,
      area: screen.getDisplayMatching(main ?? screen.getPrimaryDisplay().bounds).workArea,
    };
  });
  if (!read.main || !read.settings)
    throw new Error("the main window and the Settings window are both open");
  return { main: read.main, settings: read.settings, area: read.area };
}

/** The value this home seeded for a section, read in its page or, for a panel, inside its frame. */
async function fixtureRead(scope: Locator, name: string): Promise<void> {
  if (name === "Intelligence") {
    await expect(
      scope.locator('[data-setting="cost-limit"]').getByRole("spinbutton", {
        name: COST_LIMIT_WORDS.amountLabel,
      }),
      name,
    ).toHaveValue(FIXTURE_COST_LIMIT);
    return;
  }
  if (name === "General") {
    // The dictation key was saved as a right Command/Super key, not the default Option/Alt key.
    await expect(scope.locator('[data-setting="dictation"]'), name).toContainText(/⌘|Super/);
    return;
  }
  if (name === "Appearance") {
    await expect(
      scope.locator('[data-setting="keep-cards-maximized"] [role="switch"]'),
      name,
    ).toHaveAttribute("aria-checked", FIXTURE_KEEP_MAXIMIZED);
    return;
  }
  if (name === "Usage") {
    await expect(scope.locator("[data-usage-unit] input:checked"), name).toHaveValue("tokens");
    return;
  }
  if (name === "Keyboard") {
    await expect(scope.locator(`[data-keyboard-command="${FIXTURE_COMMAND}"]`), name).toContainText(
      FIXTURE_KEY,
    );
    return;
  }
  const want = FIXTURE_READS[name];
  if (!want) throw new Error(`no seeded value is asserted for the ${name} section`);
  if (FRAMED.has(name)) {
    // The seeded row itself, visible in the drawn frame, and the frame's own error line absent.
    await expect(bodyIn(scope).getByText(want).first(), name).toBeVisible();
    await expect(bodyIn(scope).locator("[data-observe-error]"), `${name} error`).toBeHidden();
  } else {
    await expect(scope, name).toContainText(want);
  }
}

/** No section error line is showing in `scope`. */
async function noSectionError(scope: Locator, name: string): Promise<void> {
  await expect(scope.locator('[role="alert"], [data-settings-error]'), `${name} error`).toHaveCount(
    0,
  );
}

/** The tab Settings shows selected on a page. */
test("a card's Settings button opens one Settings window beside the card, which stays answerable; the window follows every way in and closes by its own rules", async () => {
  const userDataDir = scratchDir("infinitary-settings-window-");
  seedRunbookCopy(userDataDir, "sequences", "zq-workflows", FIXTURE_RUNBOOK);
  seedClockPanels(userDataDir, [{ title: FIXTURE_PANEL, zone: "Asia/Tokyo" }]);
  const db = openDatabase(userDataDir);
  try {
    seedTask(new TaskService({ db, strict: true }), {
      id: FIXTURE_CREW.id,
      title: FIXTURE_CREW.title,
      status: "cancelled",
      // Newer than every task the run itself records, so the list draws its row at the top.
      createdAt: Date.now() + 86_400_000,
      prompt: "Kept brief zq",
    });
    seedProject(db, {
      id: "repo-zq",
      path: scratchDir("infinitary-settings-zq-"),
      name: FIXTURE_PROJECT,
      setupKind: "clone",
      delivery: "local-only",
      rigor: "quick",
      addedAt: 1,
    });
    const store = new CardStore(db);
    store.upsert({
      id: "auth-provider",
      author: "host",
      priority: HOST_CARD_PRIORITY,
      title: PROVIDER_SIGN_IN_TITLE,
      meta: "Codex",
      body: "<p>Codex stopped answering: its sign-in ran out. Sign in on the Intelligence tab.</p>",
      actions: [
        {
          id: "open-settings",
          label: OPEN_SETTINGS_LABEL,
          variant: "primary",
          effect: { kind: "open", target: "subscriptions" },
        },
      ],
      status: "ready",
      createdAt: Date.now(),
    });
    store.upsert({
      id: "add-computer",
      author: "host",
      priority: HOST_CARD_PRIORITY - 1,
      title: SECOND_TITLE,
      meta: "Devices",
      body: "<p>Make a link in Settings, on the Devices tab.</p>",
      actions: [
        {
          id: "open-devices",
          label: OPEN_DEVICES_LABEL,
          variant: "primary",
          effect: { kind: "open", target: "devices" },
        },
      ],
      status: "ready",
      createdAt: Date.now(),
    });
    store.upsert({
      id: "github-sign-in",
      author: "host",
      priority: HOST_CARD_PRIORITY - 3,
      title: SIGN_IN_TITLE,
      meta: "Integrations",
      body: "<p>Sign in to GitHub in Settings, on the Integrations tab.</p>",
      actions: [
        {
          id: "open-sign-in",
          label: OPEN_SIGN_IN_LABEL,
          variant: "primary",
          effect: { kind: "open", target: "projects", signIn: "github" },
        },
      ],
      status: "ready",
      createdAt: Date.now(),
    });
    store.upsert({
      id: "answerable",
      author: "host",
      priority: HOST_CARD_PRIORITY - 2,
      title: ANSWERABLE_TITLE,
      meta: "Projects",
      body: "<p>Review your projects in Settings, then say when.</p>",
      actions: [
        {
          id: "open-projects",
          label: OPEN_PROJECTS_LABEL,
          variant: "primary",
          effect: { kind: "open", target: "projects" },
        },
        { id: "later", label: ANSWER_LABEL, variant: "ghost", declines: true },
      ],
      status: "ready",
      createdAt: Date.now(),
    });
  } finally {
    db.close();
  }
  const launched = await launchSecrets({
    userDataDir,
    withMockProvider: true,
    env: { INFINITARY_DEVICE_NAME: FIXTURE_DEVICE },
  });
  try {
    const { app, page } = launched;
    await app.evaluate(async (_electron, label) => {
      const secrets = (globalThis as SecretsJourneyGlobal).secretsJourney.core.services.secrets;
      await secrets.put({
        label,
        value: "invented-zq-value",
        expectedVersion: 0,
        expectedRevision: null,
        environment: "staging",
      });
    }, FIXTURE_SECRET);
    await page.evaluate(
      (usd) => window.infinitary.settings.setCostLimit({ usd }),
      Number(FIXTURE_COST_LIMIT),
    );
    const look = await page.evaluate(async () => {
      const own = await window.infinitary.settings.getAppearance();
      const next = { ...own, keepCardsMaximized: !own.keepCardsMaximized, usageUnit: "tokens" };
      await window.infinitary.settings.setAppearance(next as never);
      const dictation = await window.infinitary.settings.getDictation();
      await window.infinitary.settings.setDictation({ ...dictation, key: "MetaRight" });
      return String(next.keepCardsMaximized);
    });
    FIXTURE_KEEP_MAXIMIZED = look;
    // Once this computer has a chosen name its row also shows the name it was launched with.
    await page.evaluate(() => window.infinitary.devices.rename("this", "Zq chosen Mac"));
    await page.evaluate(
      async ({ id, key }) => {
        const { saved } = await window.infinitary.keyboard.keymap();
        await window.infinitary.keyboard.save({
          ...saved,
          keys: { ...saved.keys, [id]: [{ key }] },
        });
      },
      { id: FIXTURE_COMMAND, key: FIXTURE_KEY },
    );
    const mainSettings = page.locator('[data-screen-label="Settings"]');
    await showCard(page, PROVIDER_SIGN_IN_TITLE);
    const card = shownCard(page, PROVIDER_SIGN_IN_TITLE);
    const press = card.getByRole("button", { name: OPEN_SETTINGS_LABEL, exact: true });
    // A value only this home holds, so a section's read cannot pass on static words.
    await page.evaluate((site) => window.infinitary.browser.addPrivateSite(site), FIXTURE_SITE);
    const ruleProject = (await page.evaluate(() => window.infinitary.tasks.board())).projects.find(
      (entry) => entry.repo?.name === FIXTURE_PROJECT,
    )?.id;
    if (!ruleProject) throw new Error("the board lists the fixture project");
    // Turned on and then paused: a saved rule, not a draft, so its sheet offers Discard, and it never fires.
    const turnedOn = await page.evaluate((draft) => window.infinitary.automation.save(draft), {
      name: FIXTURE_RULE,
      prompt: "Check the fixture.",
      projectId: ruleProject,
      spec: { kind: "daily" as const, hour: 9, minute: 0 },
      enable: true,
    });
    const rule = await page.evaluate(
      (id) => window.infinitary.automation.setState(id, "pause"),
      turnedOn.id,
    );
    expect(rule).toMatchObject({ id: turnedOn.id, state: "paused" });
    let placed: Bounds | undefined;
    let firstPlace: Bounds | undefined;
    let windowTabs: string[] = [];
    // What each page section read in the window, to be read again in the main window's Settings.
    const windowReads = new Map<string, string>();

    await test.step("the card's button opens Settings at its place in a window of its own, and the offer stays answerable", async () => {
      await press.click();
      const settings = await settingsWindowOf(app);
      await expect(settingsSection(settings, "subscriptions")).toBeVisible();
      // The press answered nothing: the same offer is still on the stack with its button, and in the core.
      await expect(card).toBeVisible();
      await expect(press).toBeEnabled();
      const cards = await page.evaluate(() => window.infinitary.cards.list());
      expect(cards.find((each) => each.id === "auth-provider")?.status).toBe("ready");
      await expect(mainSettings).toHaveCount(0);
      await heroShot(app, settings, {
        region: settings.locator("[data-settings-column]"),
        name: "settings-in-its-own-window",
      });
    });

    await test.step("a card's own answer is separate: Settings stays open and the card leaves", async () => {
      await showCard(page, ANSWERABLE_TITLE);
      const answerable = shownCard(page, ANSWERABLE_TITLE);
      await answerable.getByRole("button", { name: OPEN_PROJECTS_LABEL, exact: true }).click();
      const settings = await settingsWindowOf(app);
      await expect(settingsSection(settings, "projects")).toBeVisible();
      await expect(settings.getByRole("tab", { name: "Projects", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await expect(answerable).toBeVisible();
      await answerable.getByRole("button", { name: ANSWER_LABEL, exact: true }).click();
      await expect
        .poll(async () =>
          (await page.evaluate(() => window.infinitary.cards.list())).some(
            (each) => each.id === "answerable" && each.status === "ready",
          ),
        )
        .toBe(false);
      expect(await settingsWindowCount(app)).toBe(1);
    });

    await test.step("Move from the first mate in the Settings window drafts its ask in the main window's message box and reports how it came out", async () => {
      const folder = realpathSync(scratchDir("infinitary-settings-window-migrate-"));
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, folder);
      const settings = await settingsWindowOf(app);
      const move = settings.locator("[data-add-project-firstmate]");
      await move.click();
      // The draft is the main window's: its box holds the ask with the chosen folder, unsent.
      await expect(promptInput(page)).toHaveValue(
        m.welcomeStarterFirstmateDraftPath({ path: folder }),
      );
      // The press waited for that outcome, so the button is free again and the window stays where it was.
      await expect(move).toBeEnabled();
      await expect(settingsSection(settings, "projects")).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(1);
    });

    await test.step("a second card's press, and a command, reach the same window at their own place", async () => {
      await showCard(page, SECOND_TITLE);
      await shownCard(page, SECOND_TITLE)
        .getByRole("button", { name: OPEN_DEVICES_LABEL, exact: true })
        .click();
      const settings = await settingsWindowOf(app);
      await expect(settingsSection(settings, "devices")).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(1);
      // A command that opens Settings while the window is open takes its place there, focus included.
      // The key's own path: the main process names the command to the main window's page.
      await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents.executeJavaScript(
            'document.documentElement.hasAttribute("data-settings-window")',
          );
          if (!own) win.webContents.send("inf:keyboard:command", { command: "settings.usage" });
        }
      });
      await expect(settingsSection(settings, "usage")).toBeVisible();
      await expect(mainSettings).toHaveCount(0);
      await expect(page.locator("[data-prompt-input], textarea").first()).toBeVisible();
    });

    await test.step("Find a setting picked on the main window lands on that row in the open Settings window", async () => {
      const settings = await settingsWindowOf(app);
      // The key's own path: the main process names the command to the main window's page.
      await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents.executeJavaScript(
            'document.documentElement.hasAttribute("data-settings-window")',
          );
          if (!own) win.webContents.send("inf:keyboard:command", { command: "settings.find" });
        }
      });
      const dialog = page.getByRole("dialog", { name: m.shellSettingSearchLabel(), exact: true });
      await typeInto(dialog.getByRole("combobox"), "theme");
      await expect(dialog.getByRole("option")).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(dialog).toHaveCount(0);
      // The row the search named is landed on in the window, not only its section shown.
      await expect(settingRow(settings, "theme")).toHaveAttribute("data-setting-landed", "on");
      await expect(settingsSection(settings, "appearance")).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(1);
    });

    await test.step("every section the window offers draws with its reads and no page error", async () => {
      const settings = await settingsWindowOf(app);
      const failures: string[] = [];
      settings.on("pageerror", (error) => failures.push(error.message));
      const tabs = settings.getByRole("tab");
      windowTabs = await tabs.allTextContents();
      expect([...windowTabs].sort()).toEqual([...EXPECTED_TABS].sort());
      let framed = 0;
      for (const name of windowTabs) {
        await settings.getByRole("tab", { name, exact: true }).click();
        const section = settings.getByRole("tabpanel");
        await expect(section).toBeVisible();
        await expect(settings.getByRole("tab", { name, exact: true })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        // Its reads came back: nothing still loads, and the section shows a control or words of
        // its own, in the page or, for a panel's section, in its frame.
        await expect(section.locator('[aria-busy="true"]')).toHaveCount(0);
        await fixtureRead(section, name);
        await noSectionError(section, name);
        if (FRAMED.has(name)) {
          framed += 1;
          await expect(bodyIn(section).locator("body")).not.toBeEmpty();
          // A panel's own words, read from inside its frame, compared with the main window's below.
          windowReads.set(
            name,
            ((await bodyIn(section).locator("body").innerText()) ?? "").replace(/\s+/g, " ").trim(),
          );
        } else {
          await expect(
            section.locator("h1, h2, h3, button, input, select, [role=switch], a").first(),
            name,
          ).toBeVisible();
          await expect(section).not.toHaveText("");
          const read = (await section.innerText()).replace(/\s+/g, " ").trim();
          windowReads.set(name, read);
        }
        await expect(settings.locator("[data-settings-error], [data-section-error]")).toHaveCount(
          0,
        );
      }
      // A panel's section is among them, so its frame was read too.
      expect(framed).toBeGreaterThanOrEqual(1);
      expect(failures).toEqual([]);
    });

    await test.step("the window shows the main window's non-default theme, size, fonts and language, and a press made with a language change ends at the section asked for", async () => {
      const settings = await settingsWindowOf(app);
      const saved = await page.evaluate(() => window.infinitary.settings.getAppearance());
      const setLook = (look: Record<string, unknown>) =>
        page.evaluate((next) => window.infinitary.settings.setAppearance(next as never), {
          ...saved,
          ...look,
        });
      const zoomOf = (marked: boolean) =>
        app.evaluate(async ({ BrowserWindow }, want) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const own = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (own === want) return win.webContents.getZoomFactor();
          }
          return null;
        }, marked);
      const look = (target: Page) =>
        target.evaluate(() => ({
          theme: document.body.dataset.theme ?? "",
          lang: document.documentElement.lang,
          dir: document.documentElement.dir,
          family: getComputedStyle(document.body).fontFamily,
        }));
      const other = saved.theme === "light" ? "dark" : "light";
      await setLook({ theme: other, size: 125, language: "de", fonts: { app: "Georgia" } });
      // Both windows are read on every poll: the main window's own change lands after setLook returns.
      await expect
        .poll(async () => JSON.stringify(await look(settings)) === JSON.stringify(await look(page)))
        .toBe(true);
      await expect.poll(async () => (await look(settings)).theme).toBe(other);
      await expect.poll(async () => (await look(settings)).lang).toBe("de");
      expect((await look(settings)).family).toContain("Georgia");
      await expect.poll(() => zoomOf(true)).toBe(await zoomOf(false));
      expect(await zoomOf(true)).toBeGreaterThan(1);
      // The press and the language write race, and either order can happen: this shows the final
      // section and right-to-left parity, not an arrival held pending across the remount.
      await settings.locator("[data-settings-section]").first().waitFor();
      await showCard(page, SECOND_TITLE);
      const press = shownCard(page, SECOND_TITLE).getByRole("button", {
        name: OPEN_DEVICES_LABEL,
        exact: true,
      });
      await Promise.all([
        press.click(),
        setLook({ theme: other, size: 125, language: "ar", fonts: { app: "Georgia" } }),
      ]);
      const again = await settingsWindowOf(app);
      await expect(settingsSection(again, "devices")).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => (await look(again)).dir).toBe("rtl");
      // Both windows agree in Arabic: direction, language, theme and font, and the Electron zoom.
      await expect.poll(async () => (await look(page)).dir).toBe("rtl");
      await expect
        .poll(async () => JSON.stringify(await look(again)) === JSON.stringify(await look(page)))
        .toBe(true);
      await expect.poll(() => zoomOf(true)).toBe(await zoomOf(false));
      // Back to the saved look for the steps that follow.
      await page.evaluate((next) => window.infinitary.settings.setAppearance(next as never), saved);
      await expect.poll(async () => (await look(page)).lang).toBe(saved.language ?? "en");
      await expect
        .poll(async () => JSON.stringify(await look(again)) === JSON.stringify(await look(page)))
        .toBe(true);
    });

    await test.step("a card that names a sign-in opens the section and starts nothing: the person starts it", async () => {
      await showCard(page, SIGN_IN_TITLE);
      const signIn = shownCard(page, SIGN_IN_TITLE);
      await signIn.getByRole("button", { name: OPEN_SIGN_IN_LABEL, exact: true }).click();
      const settings = await settingsWindowOf(app);
      await expect(settingsSection(settings, "integrations")).toBeVisible();
      await expect(
        settings.getByRole("tab", { name: "Integrations", exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      // Settled before looking: the window has drawn its tab, and no sign-in step came up.
      await expect(settings.locator("[data-sign-in-step], [data-code-step]")).toHaveCount(0);
      await expect(signIn).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(1);
      await expect(mainSettings).toHaveCount(0);
    });

    await test.step("the gear brings the same window forward, never a second Settings", async () => {
      const settingsWindowId = () =>
        app.evaluate(async ({ BrowserWindow }) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const own = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (own) return win.id;
          }
          return null;
        });
      const before = await settingsWindowId();
      expect(before).not.toBeNull();
      // Put the window away first, so a gear that does nothing leaves it away.
      const settingsState = () =>
        app.evaluate(async ({ BrowserWindow }) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const own = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (own) return { minimized: win.isMinimized() };
          }
          return null;
        });
      await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents.executeJavaScript(
            'document.documentElement.hasAttribute("data-settings-window")',
          );
          if (own) win.minimize();
        }
      });
      // The Linux lane runs with no window manager (docs/testing.md, "The Linux source desktop"),
      // which minimizes nothing, so there the window reads as minimized through a stand-in until
      // the gear restores it: the gear's own restore call is the observable, and a gear that does
      // nothing leaves the count at zero.
      const minimizes = process.platform !== "linux";
      if (minimizes) await expect.poll(async () => (await settingsState())?.minimized).toBe(true);
      else
        await app.evaluate(async ({ BrowserWindow }) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const own = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (!own) continue;
            const probe = { away: true, restores: 0 };
            (globalThis as { __gearProbe?: typeof probe }).__gearProbe = probe;
            win.isMinimized = () => probe.away;
            win.restore = () => {
              probe.restores += 1;
              probe.away = false;
            };
          }
        });
      // The gear's own open: what the host answers it, and what the Settings page sends back as
      // drawn for the delivery the gear's press handed it. A receipt still pending from an earlier
      // open carries another delivery, so it cannot stand in. Restoring the window comes first in
      // the host, so only these show the open settled.
      const settingsPage = await settingsWindowOf(app);
      const opens = await trackSettingsOpens(app, settingsPage);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      // One delivery reached the Settings page from the press, and the host answered exactly that
      // delivery as drawn, once.
      await opens.settled(1);
      await expect.poll(() => settingsWindowCount(app)).toBe(1);
      // Every journey's windows stay hidden, so the restore is the observable: showing and focusing are not.
      if (minimizes) await expect.poll(async () => (await settingsState())?.minimized).toBe(false);
      else
        await expect
          .poll(() =>
            app.evaluate(
              () => (globalThis as { __gearProbe?: { restores: number } }).__gearProbe?.restores,
            ),
          )
          .toBe(1);
      expect(await settingsWindowId()).toBe(before);
      await expect(mainSettings).toHaveCount(0);
    });

    await test.step("the arrow keys move between the window's tabs and select them", async () => {
      const settings = await settingsWindowOf(app);
      const tabs = settings.getByRole("tab");
      const names = (await tabs.allTextContents()).map((name) => name.trim());
      const start = await tabs.evaluateAll((all) =>
        all.findIndex((tab) => tab.getAttribute("aria-selected") === "true"),
      );
      // Start on a known tab with the focus on it, and one with a neighbour on each side.
      expect(start).toBeGreaterThanOrEqual(0);
      expect(names.length).toBeGreaterThan(start + 1);
      const at = (index: number) => settings.getByRole("tab", { name: names[index], exact: true });
      await focusOn(at(start));
      await settings.keyboard.press("ArrowDown");
      await expect(at(start + 1)).toHaveAttribute("aria-selected", "true");
      await expect(at(start + 1)).toBeFocused();
      await expect(at(start)).toHaveAttribute("aria-selected", "false");
      await settings.keyboard.press("ArrowUp");
      await expect(at(start)).toHaveAttribute("aria-selected", "true");
      await expect(at(start)).toBeFocused();
    });

    await test.step("arrows with the focus elsewhere select nothing", async () => {
      const settings = await settingsWindowOf(app);
      const before = await selectedTab(settings);
      await settings.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      expect(await focusedRegion(settings)).toBeNull();
      await settings.keyboard.press("ArrowDown");
      expect(await selectedTab(settings)).toBe(before);
    });

    await test.step("F6 and Shift+F6 move between the window's own parts, pressed in its own page", async () => {
      const settings = await settingsWindowOf(app);
      await focusOn(settings.getByRole("tab").first());
      const tabs = await focusedRegion(settings);
      expect(tabs).toBe("settings-tabs");
      const section = await regionAfter(app, settings, tabs, "F6", [], "settings");
      expect(section).toBe("settings-section");
      expect(await regionAfter(app, settings, section, "F6", ["shift"], "settings")).toBe(tabs);
    });

    await test.step("the window is on the display, with its controls reachable", async () => {
      const { main, settings, area } = await windowBoxes(app);
      firstPlace = settings;
      placed = settings;
      for (const box of [main, settings]) {
        expect(box.x).toBeGreaterThanOrEqual(area.x);
        expect(box.y).toBeGreaterThanOrEqual(area.y);
        expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
        expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
      }
    });

    await test.step("Escape in a field leaves the window open; on the page it closes it", async () => {
      const settings = await settingsWindowOf(app);
      await settings.getByRole("tab", { name: "Keyboard", exact: true }).click();
      const search = settings.locator("[data-keyboard-search] input");
      await expect(search).toBeVisible();
      await focusOn(search);
      await typeInto(search, "close");
      await pressKey(search, "Escape");
      expect(await settingsWindowCount(app)).toBe(1);
      // Focus on the first tab, as a keyboard user lands, then Escape closes it.
      await focusOn(settings.getByRole("tab").first());
      // The key closes the page it is pressed in, so Playwright's release finds it gone.
      await settings.keyboard.press("Escape").catch((error: Error) => {
        if (!error.message.includes("has been closed")) throw error;
      });
      await expect.poll(() => settingsWindowCount(app)).toBe(0);
      await showCard(page, PROVIDER_SIGN_IN_TITLE);
      await expect(card).toBeVisible();
    });

    await test.step("with no window open the gear opens Settings in the main window, whose button moves it to a window", async () => {
      const mainFailures: string[] = [];
      const onMainError = (error: Error) => mainFailures.push(error.message);
      page.on("pageerror", onMainError);
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(0);
      const tab = await selectedTab(page);
      // The window offers the sections the main window's Settings does, no more and no fewer, and
      // each reads the same there as it did in the window.
      expect([...(await page.getByRole("tab").allTextContents())].sort()).toEqual(
        [...EXPECTED_TABS].sort(),
      );
      expect(await page.getByRole("tab").allTextContents()).toEqual(windowTabs);
      const startedOn = (await page.getByRole("tab", { selected: true }).textContent()) ?? "";
      for (const [name, read] of windowReads) {
        await page.getByRole("tab", { name, exact: true }).click();
        // The seeded value is asserted on its own here, not only by the two windows agreeing.
        await expect(page.getByRole("tab", { name, exact: true })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        await expect(page.getByRole("tabpanel").locator('[aria-busy="true"]')).toHaveCount(0);
        await fixtureRead(page.getByRole("tabpanel"), name);
        await noSectionError(page.getByRole("tabpanel"), name);
        await expect
          .poll(
            async () =>
              (FRAMED.has(name)
                ? await bodyIn(page.getByRole("tabpanel")).locator("body").innerText()
                : await page.getByRole("tabpanel").innerText()
              )
                .replace(/\s+/g, " ")
                .trim()
                .slice(0, READ_PREFIX),
            { message: name },
          )
          .toBe(read.slice(0, READ_PREFIX));
      }
      await page.getByRole("tab", { name: startedOn, exact: true }).click();
      page.off("pageerror", onMainError);
      expect(mainFailures).toEqual([]);
      const detach = page.getByRole("button", { name: "Open in its own window", exact: true });
      await focusOn(detach);
      await pressKey(detach, "Enter");
      const settings = await settingsWindowOf(app);
      await expect(mainSettings).toHaveCount(0);
      expect(await selectedTab(settings)).toBe(tab);
      // With no row to land on, focus starts on the tabs for a keyboard user.
      await expect(settings.getByRole("tab").first()).toBeFocused();
    });

    await test.step("moving Settings waits for an edit in progress, through the button and the command, and goes once it is saved or cancelled", async () => {
      // The window the step before left open goes first, so the gear opens Settings here.
      await closeSettingsWindow(app, await settingsWindowOf(app));
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      await page.getByRole("tab", { name: "Integrations", exact: true }).click();
      const sites = settingsSection(page, "integrations").locator("[data-private-sites]");
      const field = sites.getByRole("textbox", { name: PRIVATE_SITES_WORDS.field, exact: true });
      const detach = page.getByRole("button", { name: "Open in its own window", exact: true });
      const refusal = page.locator("[data-settings-window-refusal]");
      const commandRow = commandSearch(page).row("settings.window");
      // The command's own refusal is what command search shows beside its row.
      const commandRefused = async (words: string | null) => {
        await pressWindowKey(app, "k", ["meta"]);
        await expect(commandRow).toBeVisible();
        if (words === null) await expect(commandRow).not.toHaveAttribute("aria-disabled", "true");
        else {
          await expect(commandRow).toHaveAttribute("aria-disabled", "true");
          await expect(commandRow.locator("[data-command-refusal]")).toHaveText(words);
        }
        await page.keyboard.press("Escape");
        await expect(commandSearch(page).dialog).toHaveCount(0);
      };
      const held = async () => {
        await detach.click();
        await expect(refusal).toHaveText(m.refuseSettingsHasAnEditInProgress());
        expect(await settingsWindowCount(app)).toBe(0);
        await expect(mainSettings).toBeVisible();
        await commandRefused(m.refuseSettingsHasAnEditInProgress());
      };
      const open = async () => {
        await sites.locator("[data-private-sites-open]").click();
        await expect(field).toBeVisible();
      };

      // Holds the host's answer to a save until released, and counts the requests that reached it.
      const holdSave = (channel: string) =>
        app.evaluate(({ ipcMain }, name) => {
          const handlers = (
            ipcMain as unknown as {
              _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>>;
            }
          )._invokeHandlers;
          const real = handlers.get(name);
          if (!real) throw new Error(`No handler for ${name}`);
          const held = globalThis as unknown as {
            savesHeld?: number;
            releaseSave?: () => void;
          };
          held.savesHeld = 0;
          let release: () => void = () => {};
          const gate = new Promise<void>((resolve) => {
            release = resolve;
          });
          held.releaseSave = () => {
            release();
            handlers.set(name, real);
          };
          handlers.set(name, async (...args) => {
            held.savesHeld = (held.savesHeld ?? 0) + 1;
            await gate;
            return real(...args);
          });
        }, channel);
      const saveReachedHost = () =>
        expect
          .poll(() => app.evaluate(() => (globalThis as { savesHeld?: number }).savesHeld ?? 0))
          .toBe(1);
      const releaseSave = () =>
        app.evaluate(() => (globalThis as { releaseSave?: () => void }).releaseSave?.());

      await open();
      await field.fill("an unsaved word");
      await held();
      await expect(field).toHaveValue("an unsaved word");

      // A valid address the host refuses keeps the hold and the typed address, on both routes.
      await refuseNext(app, "inf:browser:private-sites:add");
      await field.fill("*.refused.example.com");
      await pressKey(field, "Enter");
      await expect(sites.locator("[data-private-sites-error]").first()).toBeVisible();
      await held();
      await expect(field).toHaveValue("*.refused.example.com");
      await expect(sites.locator('[data-private-site*="refused.example.com"]')).toHaveCount(0);

      // A valid save still running keeps it: it reaches the host once and waits there.
      await holdSave("inf:browser:private-sites:add");
      await field.fill("*.held.example.com");
      await pressKey(field, "Enter");
      await saveReachedHost();
      await held();
      await releaseSave();
      // The save succeeded: the form closed with it, and both routes go.
      await expect(field).toHaveCount(0);
      await expect(
        sites.locator(
          '[data-private-site="*.held.example.com"], [data-private-site=".held.example.com"]',
        ),
      ).toHaveCount(1);
      await commandRefused(null);
      await runFromSearch(app, page, "settings.window");
      await settingsWindowOf(app);
      await expect(mainSettings).toHaveCount(0);

      // A cost limit whose save is still running holds it the same way, then lets go once saved.
      await closeSettingsWindow(app, await settingsWindowOf(app));
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      const intelligence = page.locator('[role="tab"][id$="-tab-subscriptions"]');
      await intelligence.click();
      const amount = settingRow(page, "cost-limit").getByRole("spinbutton", {
        name: COST_LIMIT_WORDS.amountLabel,
      });
      await holdSave("inf:settings:cost-limit:set");
      await amount.fill("77");
      await pressKey(amount, "Enter");
      await saveReachedHost();
      await held();
      await releaseSave();
      await expect(amount).toBeEnabled();
      await expect(amount).toHaveValue("77");
      await commandRefused(null);

      // Saved, the cost limit lets Settings move.
      await detach.click();
      await settingsWindowOf(app);
      await expect(mainSettings).toHaveCount(0);

      // A saved daily rule edited only by a button (Add a time) holds it too; Discard lets go.
      await closeSettingsWindow(app, await settingsWindowOf(app));
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      await page.getByRole("tab", { name: "Automation", exact: true }).click();
      const automation = settingsSection(page, "automation");
      await automation.locator(`[data-automation-row="${rule.id}"] button`).first().click();
      const sheet = automation.locator(`[data-automation-sheet="${rule.id}"]`);
      await sheet.locator("[data-automation-add-time]").click();
      await held();
      await sheet.locator("[data-automation-discard]").click();
      await commandRefused(null);
      await runFromSearch(app, page, "settings.window");
      await settingsWindowOf(app);
      await expect(mainSettings).toHaveCount(0);

      // Cancelling releases the same way, through the command.
      await closeSettingsWindow(app, await settingsWindowOf(app));
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      await page.getByRole("tab", { name: "Integrations", exact: true }).click();
      await open();
      await typeInto(field, "another unsaved word");
      await held();
      await sites.getByRole("button", { name: PRIVATE_SITES_WORDS.cancel, exact: true }).click();
      await expect(field).toHaveCount(0);
      await commandRefused(null);
      await runFromSearch(app, page, "settings.window");
      await settingsWindowOf(app);
      await expect(mainSettings).toHaveCount(0);
    });

    await test.step("closing the window natively leaves the main window as it was", async () => {
      // Moved and resized first: it reopens where it was left, not where it first opened.
      const left = await app.evaluate(async ({ BrowserWindow, screen }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents.executeJavaScript(
            'document.documentElement.hasAttribute("data-settings-window")',
          );
          if (!own) continue;
          const here = win.getBounds();
          const area = screen.getDisplayMatching(here).workArea;
          const [, minHeight] = win.getMinimumSize();
          const shift = here.x + here.width + 24 <= area.x + area.width ? 24 : -24;
          win.setBounds({
            x: here.x + shift,
            y: here.y,
            width: here.width,
            height: Math.max(minHeight ?? 0, here.height - 24),
          });
          return win.getBounds();
        }
        return null;
      });
      expect(left).not.toBeNull();
      placed = left ?? undefined;
      expect(placed).not.toEqual(firstPlace);
      await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const own = await win.webContents.executeJavaScript(
            'document.documentElement.hasAttribute("data-settings-window")',
          );
          if (own) win.close();
        }
      });
      await expect.poll(() => settingsWindowCount(app)).toBe(0);
      await showCard(page, PROVIDER_SIGN_IN_TITLE);
      await expect(card).toBeVisible();
    });

    await test.step("closing the main window closes an open Settings window with it", async () => {
      await press.click();
      await settingsWindowOf(app);
      // Reopened, it is where it was left, not at a default place.
      const reopened = await app.evaluate(async ({ BrowserWindow }) => {
        for (const win of BrowserWindow.getAllWindows()) {
          const marked = await win.webContents.executeJavaScript(
            'document.documentElement.hasAttribute("data-settings-window")',
          );
          if (marked) return win.getBounds();
        }
        return null;
      });
      expect(reopened).toEqual(placed);
      expect(reopened).not.toEqual(firstPlace);
      // Position and size are kept independently: a move alone, then a resize alone, each survive
      // a close and a reopen without the other falling back to where the window first opened.
      const settingsBounds = () =>
        app.evaluate(async ({ BrowserWindow }) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const marked = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (marked) return win.getBounds();
          }
          return null;
        });
      // The change is chosen from the margins the work area leaves on each side, so the window
      // stays inside it and a clamped reopen cannot differ from what was kept.
      const change = (how: "move" | "resize") =>
        app.evaluate(async ({ BrowserWindow, screen }, kind) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const marked = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (!marked) continue;
            const here = win.getBounds();
            const area = screen.getDisplayMatching(here).workArea;
            const [minWidth = 0, minHeight = 0] = win.getMinimumSize();
            const roomLeft = here.x - area.x;
            const roomRight = area.x + area.width - (here.x + here.width);
            const roomTop = here.y - area.y;
            const roomBottom = area.y + area.height - (here.y + here.height);
            // A step toward the side with more room, as far as 40 px.
            const step = (more: number, less: number) =>
              more >= less ? Math.min(40, more) : -Math.min(40, less);
            if (kind === "move") {
              win.setBounds({
                ...here,
                x: here.x + step(roomRight, roomLeft),
                y: here.y + step(roomBottom, roomTop),
              });
            } else {
              // Size alone, position untouched: shrink where the window is above its minimum,
              // else grow into the room right of or below it, on each axis.
              // Each change is capped at the room the axis really has.
              const along = (size: number, least: number, grow: number, by: number) =>
                size > least ? -Math.min(by, size - least) : grow > 0 ? Math.min(by, grow) : 0;
              const widthBy = along(here.width, minWidth, roomRight, 30);
              const heightBy = along(here.height, minHeight, roomBottom, 20);
              if (widthBy === 0 && heightBy === 0) return { unavailable: true as const, area };
              win.setBounds({
                ...here,
                width: here.width + widthBy,
                height: here.height + heightBy,
              });
            }
            return { bounds: win.getBounds(), area };
          }
          return null;
        }, how);
      const inside = (box: Bounds, area: Bounds) =>
        box.x >= area.x &&
        box.y >= area.y &&
        box.x + box.width <= area.x + area.width &&
        box.y + box.height <= area.y + area.height;
      const closeAndReopen = async () => {
        await app.evaluate(async ({ BrowserWindow }) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const own = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (own) win.close();
          }
        });
        await expect.poll(() => settingsWindowCount(app)).toBe(0);
        await showCard(page, PROVIDER_SIGN_IN_TITLE);
        await press.click();
        await settingsWindowOf(app);
        return settingsBounds();
      };
      const beforeMove = await settingsBounds();
      const movedRead = await change("move");
      expect(movedRead).not.toBeNull();
      const moved = movedRead?.bounds;
      expect(inside(moved as Bounds, movedRead?.area as Bounds)).toBe(true);
      expect({ width: moved?.width, height: moved?.height }).toEqual({
        width: beforeMove?.width,
        height: beforeMove?.height,
      });
      expect({ x: moved?.x, y: moved?.y }).not.toEqual({ x: beforeMove?.x, y: beforeMove?.y });
      expect(await closeAndReopen()).toEqual(moved);
      const resizedRead = await change("resize");
      expect(resizedRead).not.toBeNull();
      // A window at its minimum with no room to grow cannot be resized: that is this display, not
      // the product, so the resize-only check is recorded as unavailable.
      if (resizedRead && "unavailable" in resizedRead) {
        test.info().annotations.push({
          type: "resize-only-unavailable",
          description: JSON.stringify(resizedRead.area),
        });
      } else {
        const resized = resizedRead?.bounds;
        expect(inside(resized as Bounds, resizedRead?.area as Bounds)).toBe(true);
        expect({ x: resized?.x, y: resized?.y }).toEqual({ x: moved?.x, y: moved?.y });
        expect({ width: resized?.width, height: resized?.height }).not.toEqual({
          width: moved?.width,
          height: moved?.height,
        });
        expect(await closeAndReopen()).toEqual(resized);
      }
      // Only the main window is closed: the Settings window goes with it.
      await app
        .evaluate(async ({ BrowserWindow }) => {
          for (const win of BrowserWindow.getAllWindows()) {
            const own = await win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            );
            if (!own) win.close();
          }
        })
        .catch(() => undefined);
      await expect
        .poll(() =>
          app
            .evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
            // The app ended with its last window, as it does where closing the last window quits.
            .catch(() => 0),
        )
        .toBe(0);
    });
  } finally {
    await launched.close();
  }
});

/**
 * Where Settings first opens (docs/settings-window.md, "Where it opens"): on the side of the main
 * window that has room, and over its corner, inside the display, where neither side does.
 */
for (const side of ["left", "right", "none"] as const) {
  test(`Settings first opens ${side === "none" ? "over the main window, on the display, when neither side has room" : `to the ${side === "left" ? "right" : "left"} of a main window held at the ${side} edge`}`, async () => {
    const userDataDir = scratchDir("infinitary-settings-place-");
    const db = openDatabase(userDataDir);
    try {
      new CardStore(db).upsert({
        id: "auth-provider",
        author: "host",
        priority: HOST_CARD_PRIORITY,
        title: PROVIDER_SIGN_IN_TITLE,
        meta: "Codex",
        body: "<p>Sign in on the Intelligence tab.</p>",
        actions: [
          {
            id: "open-settings",
            label: OPEN_SETTINGS_LABEL,
            variant: "primary",
            effect: { kind: "open", target: "subscriptions" },
          },
        ],
        status: "ready",
        createdAt: Date.now(),
      });
    } finally {
      db.close();
    }
    const launched = await launchApp({ userDataDir, withMockProvider: true });
    try {
      const { app, page } = launched;
      const area = await app.evaluate(
        ({ BrowserWindow, screen }, { side, minimum }) => {
          const win = BrowserWindow.getAllWindows()[0];
          if (!win) throw new Error("the main window is open");
          const work = screen.getDisplayMatching(win.getBounds()).workArea;
          const here = win.getBounds();
          // The narrowest the window can be, so a display twice that wide has room beside it.
          const width = Math.min(minimum, work.width);
          const box =
            side === "none"
              ? { x: work.x, y: work.y, width: work.width, height: work.height }
              : {
                  x: side === "left" ? work.x : work.x + work.width - width,
                  y: work.y,
                  width,
                  height: Math.min(here.height, work.height),
                };
          win.setBounds(box);
          return work;
        },
        { side, minimum: SETTINGS_WINDOW_WIDTH },
      );
      const room = await app.evaluate(({ BrowserWindow }) => {
        const main = BrowserWindow.getAllWindows()[0]?.getBounds();
        if (!main) throw new Error("the main window is open");
        return { x: main.x, width: main.width };
      });
      const roomRight = area.x + area.width - (room.x + room.width);
      const roomLeft = room.x - area.x;
      // The check needs a display with room for the window beside the main one: a smaller display
      // cannot show the side it names, so the case is not run rather than passed.
      test.skip(
        side !== "none" && Math.max(roomLeft, roomRight) < SETTINGS_WINDOW_WIDTH,
        "this display has no room for Settings beside the main window",
      );
      await showCard(page, PROVIDER_SIGN_IN_TITLE);
      await shownCard(page, PROVIDER_SIGN_IN_TITLE)
        .getByRole("button", { name: OPEN_SETTINGS_LABEL, exact: true })
        .click();
      await settingsWindowOf(app);
      const { main, settings } = await windowBoxes(app);
      for (const key of BOX_KEYS) expect(Number.isFinite(settings[key])).toBe(true);
      expect(settings.x).toBeGreaterThanOrEqual(area.x);
      expect(settings.y).toBeGreaterThanOrEqual(area.y);
      expect(settings.x + settings.width).toBeLessThanOrEqual(area.x + area.width);
      expect(settings.y + settings.height).toBeLessThanOrEqual(area.y + area.height);
      const overlaps = settings.x < main.x + main.width && settings.x + settings.width > main.x;
      if (side === "left") expect(settings.x).toBeGreaterThanOrEqual(main.x + main.width);
      else if (side === "right") expect(settings.x + settings.width).toBeLessThanOrEqual(main.x);
      else expect(overlaps).toBe(true);
    } finally {
      await launched.close();
    }
  });
}
