import { realpathSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { HOST_CARD_PRIORITY, PROVIDER_SIGN_IN_TITLE } from "../../src/core/orchestrator/hostCards";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { heroShot } from "./pictures";
import { promptInput } from "./prompt";
import { settingsSection } from "./settings";
import { settingsWindowCount, settingsWindowOf } from "./settingsWindow";
import { showCard, shownCard } from "./stack";
import { focusOn, pressKey, typeInto } from "./windowKeys";

/**
 * Settings in a window of its own (docs/settings-window.md; the approved plan
 * for opening Settings in its own window, answer "a card's Settings button
 * opens the window; the gear and the keys stay as today"): a person sent to
 * Settings by a card keeps the card's words in view on the main window while
 * Settings opens at the place the card names, once, and goes away on Escape.
 */
const OPEN_SETTINGS_LABEL = "Open settings";
const OPEN_DEVICES_LABEL = "Open devices";
const ANSWERABLE_TITLE = "Look over the projects";
const OPEN_PROJECTS_LABEL = "Open projects";
const ANSWER_LABEL = "Not now";
const SECOND_TITLE = "Pair the spare laptop";

/** The tab Settings shows selected on a page. */
async function selectedTab(page: Page): Promise<string | null> {
  return page.locator("[data-settings-section]").first().getAttribute("data-settings-section");
}

test("a card's Settings button opens one Settings window beside the card, which stays answerable; the window follows every way in and closes by its own rules", async () => {
  const userDataDir = scratchDir("infinitary-settings-window-");
  const db = openDatabase(userDataDir);
  try {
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
  const launched = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { app, page } = launched;
    const mainSettings = page.locator('[data-screen-label="Settings"]');
    await showCard(page, PROVIDER_SIGN_IN_TITLE);
    const card = shownCard(page, PROVIDER_SIGN_IN_TITLE);
    const press = card.getByRole("button", { name: OPEN_SETTINGS_LABEL, exact: true });
    let placed: { x: number; y: number; width: number; height: number } | undefined;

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

    await test.step("every section the window offers draws with its reads and no page error", async () => {
      const settings = await settingsWindowOf(app);
      const failures: string[] = [];
      settings.on("pageerror", (error) => failures.push(error.message));
      const tabs = settings.getByRole("tab");
      const names = await tabs.allTextContents();
      // The window offers the same sections as Settings in the main window, none fewer.
      expect(names.length).toBeGreaterThanOrEqual(8);
      for (const name of names) {
        await settings.getByRole("tab", { name, exact: true }).click();
        const section = settings.getByRole("tabpanel");
        await expect(section).toBeVisible();
        await expect(settings.getByRole("tab", { name, exact: true })).toHaveAttribute(
          "aria-selected",
          "true",
        );
        // Its reads came back: the section holds words, in the page or, for a panel's section, in
        // its frame, never an empty frame or an error line.
        await expect
          .poll(
            async () => {
              const page = ((await section.textContent()) ?? "").trim().length;
              if (page > 20) return page;
              return (
                (await section
                  .frameLocator("iframe")
                  .locator("body")
                  .textContent()
                  .catch(() => "")) ?? ""
              ).trim().length;
            },
            { message: name },
          )
          .toBeGreaterThan(20);
        await expect(settings.locator("[data-settings-error], [data-section-error]")).toHaveCount(
          0,
        );
      }
      expect(failures).toEqual([]);
    });

    await test.step("the gear brings the same window forward, never a second Settings", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect.poll(() => settingsWindowCount(app)).toBe(1);
      await expect(mainSettings).toHaveCount(0);
    });

    await test.step("the window opens beside the main window and large enough to use", async () => {
      const { boxes, area } = await app.evaluate(({ BrowserWindow, screen }) => ({
        boxes: BrowserWindow.getAllWindows().map((win) => win.getBounds()),
        area: screen.getPrimaryDisplay().workArea,
      }));
      expect(boxes).toHaveLength(2);
      const [mainBox, settingsBox] = await app.evaluate(async ({ BrowserWindow }) => {
        const out: Array<{ x: number; y: number; width: number; height: number } | undefined> = [];
        const all = BrowserWindow.getAllWindows();
        const marks = await Promise.all(
          all.map((win) =>
            win.webContents.executeJavaScript(
              'document.documentElement.hasAttribute("data-settings-window")',
            ),
          ),
        );
        out.push(all[marks.indexOf(false)]?.getBounds(), all[marks.indexOf(true)]?.getBounds());
        return out;
      });
      if (!mainBox || !settingsBox)
        throw new Error("the main window and the Settings window are both open");
      // Beside, never over, the main window wherever the display leaves room for it.
      const roomRight = area.x + area.width - (mainBox.x + mainBox.width);
      const roomLeft = mainBox.x - area.x;
      if (Math.max(roomLeft, roomRight) >= settingsBox.width) {
        const apart =
          settingsBox.x >= mainBox.x + mainBox.width ||
          settingsBox.x + settingsBox.width <= mainBox.x;
        expect(apart).toBe(true);
      }
      placed = settingsBox;
      for (const box of boxes) {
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
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(0);
      const tab = await selectedTab(page);
      const detach = page.getByRole("button", { name: "Open in its own window", exact: true });
      await focusOn(detach);
      await pressKey(detach, "Enter");
      const settings = await settingsWindowOf(app);
      await expect(mainSettings).toHaveCount(0);
      expect(await selectedTab(settings)).toBe(tab);
      // With no row to land on, focus starts on the tabs for a keyboard user.
      await expect(settings.getByRole("tab").first()).toBeFocused();
    });

    await test.step("closing the window natively leaves the main window as it was", async () => {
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
