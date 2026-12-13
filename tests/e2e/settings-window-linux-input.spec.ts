import { expect, test } from "@playwright/test";
import { HOST_CARD_PRIORITY, PROVIDER_SIGN_IN_TITLE } from "../../src/core/orchestrator/hostCards";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { scratchDir } from "../helpers/scratchDirs";
import { launchApp } from "./launch";
import { settingsWindowCount, settingsWindowOf } from "./settingsWindow";
import { showCard, shownCard } from "./stack";
import { pressCtrlWAt } from "./xInput";

const OPEN_SETTINGS_LABEL = "Open Settings";

/**
 * Diagnostic for the Settings window's close key (docs/keyboard.md): on a virtual screen with no
 * window manager, a real Ctrl+W sent through the X server closes the Settings window and nothing
 * else. Only the Settings window is shown; every other window of the run stays hidden.
 */
test("a real Ctrl+W on the X screen closes the Settings window and leaves the main window open", async () => {
  test.skip(process.platform !== "linux", "needs an X screen");
  const userDataDir = scratchDir("infinitary-settings-xkey-");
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
    await showCard(page, PROVIDER_SIGN_IN_TITLE);
    await shownCard(page, PROVIDER_SIGN_IN_TITLE)
      .getByRole("button", { name: OPEN_SETTINGS_LABEL, exact: true })
      .click();
    await settingsWindowOf(app);
    // Mapped and focused, so the X server has a window to hand the key to.
    const centre = await app.evaluate(async ({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const own = await win.webContents.executeJavaScript(
          'document.documentElement.hasAttribute("data-settings-window")',
        );
        if (!own) continue;
        win.show();
        win.focus();
        const box = win.getBounds();
        return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
      }
      throw new Error("the Settings window is open");
    });
    // The pointer is over the window, so on a screen with no window manager it takes the key.
    await expect(async () => {
      pressCtrlWAt(centre.x, centre.y);
      expect(await settingsWindowCount(app)).toBe(0);
    }, "Ctrl+W through the X server did not close the Settings window").toPass({ timeout: 10_000 });
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
  } finally {
    await launched.close();
  }
});
