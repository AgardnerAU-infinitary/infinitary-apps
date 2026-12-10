import { expect, test } from "@playwright/test";
import { HOST_CARD_PRIORITY, PROVIDER_SIGN_IN_TITLE } from "../../src/core/orchestrator/hostCards";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { settingsSection } from "./settings";
import { settingsWindowCount, settingsWindowOf } from "./settingsWindow";
import { showCard, shownCard } from "./stack";

/**
 * Settings in a window of its own (docs/settings-window.md; the approved plan
 * for opening Settings in its own window, answer "a card's Settings button
 * opens the window; the gear and the keys stay as today"): a person sent to
 * Settings by a card keeps the card's words in view on the main window while
 * Settings opens at the place the card names, once, and goes away on Escape.
 */
const OPEN_SETTINGS_LABEL = "Open settings";

test("a card's Settings button opens one Settings window beside the card, which Escape closes", async () => {
  const userDataDir = scratchDir("infinitary-settings-window-");
  const db = openDatabase(userDataDir);
  try {
    new CardStore(db).upsert({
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
  } finally {
    db.close();
  }
  const launched = await launchApp({ userDataDir });
  try {
    const { app, page } = launched;
    const mainSettings = page.locator('[data-screen-label="Settings"]');
    await showCard(page, PROVIDER_SIGN_IN_TITLE);
    const card = shownCard(page, PROVIDER_SIGN_IN_TITLE);
    await page.screenshot({ path: test.info().outputPath("before-the-press.png") });

    await test.step("the card's button opens Settings at its place in a window of its own", async () => {
      await card.getByRole("button", { name: OPEN_SETTINGS_LABEL, exact: true }).click();
      const settings = await settingsWindowOf(app);
      await expect(settingsSection(settings, "subscriptions")).toBeVisible();
      await expect(settings.locator('[data-screen-label="Settings"]')).toBeVisible();
      // The press answered the card, which stays in view as it closed, and the main window never shows Settings.
      await expect(card).toBeVisible();
      await expect(mainSettings).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("main-window-card-stays.png") });
      await settings.screenshot({ path: test.info().outputPath("settings-window.png") });
    });

    await test.step("the gear brings the same window forward, never a second Settings", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect.poll(() => settingsWindowCount(app)).toBe(1);
      await expect(mainSettings).toHaveCount(0);
      await expect(card).toBeVisible();
    });

    await test.step("focus lands on the first tab, and Escape closes the window", async () => {
      const settings = await settingsWindowOf(app);
      await expect(settings.getByRole("tab").first()).toBeFocused();
      // The key closes the page it is pressed in, so Playwright's release finds it gone.
      await settings.keyboard.press("Escape").catch((error: Error) => {
        if (!error.message.includes("has been closed")) throw error;
      });
      await expect.poll(() => settingsWindowCount(app)).toBe(0);
    });

    await test.step("with no window open the gear opens Settings in the main window, as before", async () => {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await expect(mainSettings).toBeVisible();
      expect(await settingsWindowCount(app)).toBe(0);
    });
  } finally {
    await launched.close();
  }
});
