import { expect, test } from "@playwright/test";
import { launchApp } from "./launch";
import { minimumWindowSize, resizeWindow } from "./layout";
import { focusOn, pressKey, typeInto } from "./windowKeys";

// INA-242 / issue #2996: optional two-pane Settings layout for General and Appearance on wide windows.
test("Settings two-pane layout opt-in, threshold, persistence, tab stability, search, and fallbacks", async () => {
  const app = await launchApp({ withMockProvider: true });
  try {
    const { page } = app;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await resizeWindow(app.app, page, { width: 1440, height: 900 });

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const generalTab = page.getByRole("tab", { name: "General", exact: true });
    const appearanceTab = page.getByRole("tab", { name: "Appearance", exact: true });
    const panelsTab = page.getByRole("tab", { name: "Panels", exact: true });
    await expect(generalTab).toHaveAttribute("aria-selected", "true");

    const column = page.locator("[data-settings-column]");
    const section = page.locator("[data-settings-section]");

    // Fresh install stays single-column even at 1,440x900.
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    await expect(section).toHaveAttribute("data-settings-panes", "single");

    // In single-column baseline at 1,440x900, Version is below the fold.
    const baselineVersionInView = await page
      .locator('[data-setting="version"]')
      .evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight);
    expect(baselineVersionInView).toBe(false);

    // Opt in via Settings layout in Appearance.
    await appearanceTab.click();
    const layoutRow = page.locator('[data-setting="settings-layout"]');
    const singleRadio = layoutRow.getByRole("radio", { name: "Single column", exact: true });
    const twoRadio = layoutRow.getByRole("radio", { name: "Two columns", exact: true });
    await expect(singleRadio).toBeChecked();
    await layoutRow.getByText("Two columns", { exact: true }).click();
    await expect(twoRadio).toBeChecked();
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await expect(section).toHaveAttribute("data-settings-panes", "two");

    // Appearance puts appearance controls in primary pane and Sound in secondary pane side by side.
    const appearancePanes = await page.evaluate(() => {
      const primary = document
        .querySelector('[data-settings-pane="primary"]')
        ?.getBoundingClientRect();
      const secondary = document
        .querySelector('[data-settings-pane="secondary"]')
        ?.getBoundingClientRect();
      return { primary, secondary };
    });
    expect(appearancePanes.primary).toBeTruthy();
    expect(appearancePanes.secondary).toBeTruthy();
    expect(appearancePanes.secondary!.left).toBeGreaterThan(appearancePanes.primary!.right);

    // Side-by-side views remains independent of Settings layout.
    const sideBySide = page.locator('[data-setting="side-by-side-views"]').getByRole("switch");
    await sideBySide.click();
    await expect
      .poll(() => page.evaluate(() => window.infinitary.settings.getPreferences()))
      .toMatchObject({
        appearance: { settingsLayout: "two", sideBySideViews: false },
      });
    await sideBySide.click();

    // General at 1,440x900 shows Start at login, Crew actions, Diagnostics, and Version together without scrolling.
    await generalTab.click();
    await expect(section).toHaveAttribute("data-settings-panes", "two");
    for (const id of ["start-at-login", "crew-actions", "diagnostics", "version"]) {
      const row = page.locator(`[data-setting="${id}"]`);
      await expect(row).toBeVisible();
      const inView = await row.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.top >= 52 && rect.bottom <= window.innerHeight;
      });
      expect(inView, `${id} should be visible without scrolling at 1,440x900`).toBe(true);
    }

    // Tab rail leading edge and shell width stay stable across General, Appearance, and Panels,
    // and the shell caps at 1,560 CSS px on wider windows.
    await resizeWindow(app.app, page, { width: 1720, height: 900 });
    const measureShell = () =>
      page.evaluate(() => {
        const col = document.querySelector("[data-settings-column]")!.getBoundingClientRect();
        const nav = document.querySelector("[data-settings-nav]")!.getBoundingClientRect();
        return {
          colWidth: Math.round(col.width),
          navLeft: Math.round(nav.left),
          windowWidth: window.innerWidth,
        };
      });
    const generalShell = await measureShell();
    expect(generalShell.colWidth).toBeLessThan(generalShell.windowWidth);
    expect(generalShell.navLeft).toBeGreaterThan(0);
    await appearanceTab.click();
    expect(await measureShell()).toEqual(generalShell);
    await panelsTab.click();
    await expect(section).toHaveAttribute("data-settings-panes", "single");
    expect(await measureShell()).toEqual(generalShell);

    // Persistence across reload.
    await page.reload();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await expect(section).toHaveAttribute("data-settings-panes", "two");

    // Threshold 1,320 / 1,319 CSS px: resize below threshold falls back without changing saved choice,
    // and keeps focused control mounted.
    const startSwitch = page.locator('[data-setting="start-at-login"]').getByRole("switch");
    await focusOn(startSwitch);
    await expect(startSwitch).toBeFocused();
    await resizeWindow(app.app, page, { width: 1300, height: 900 });
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    await expect(section).toHaveAttribute("data-settings-panes", "single");
    await expect(startSwitch).toBeFocused();
    expect(
      await page.evaluate(
        async () => (await window.infinitary.settings.getAppearance()).settingsLayout,
      ),
    ).toBe("two");

    await resizeWindow(app.app, page, { width: 1440, height: 900 });
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await expect(section).toHaveAttribute("data-settings-panes", "two");
    await expect(startSwitch).toBeFocused();

    // Find a setting locates Settings layout and right-pane Diagnostics.
    const findField = page.getByRole("textbox", { name: "Find a setting" });
    await typeInto(findField, "Settings layout");
    await pressKey(page, "Enter");
    await expect(appearanceTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-setting="settings-layout"]')).toHaveAttribute(
      "data-setting-landed",
      "on",
    );

    await typeInto(findField, "Diagnostics");
    await pressKey(page, "Enter");
    await expect(generalTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-setting="diagnostics"]')).toHaveAttribute(
      "data-setting-landed",
      "on",
    );

    // Narrow minimum window 960x640 has no horizontal overflow.
    await resizeWindow(app.app, page, await minimumWindowSize(app.app));
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );

    // Enlarged 125% UI zoom at 1,440x900 reduces CSS width below 1,320 px and falls back cleanly.
    await resizeWindow(app.app, page, { width: 1440, height: 900 });
    await page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...current, size: 125 });
    });
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );

    // Restore 100% size and explicitly switch back to Single column; verify persistence.
    await page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...current, size: 100 });
    });
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await appearanceTab.click();
    await layoutRow.getByText("Single column", { exact: true }).click();
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    await page.reload();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(column).toHaveAttribute("data-settings-layout", "single");
  } finally {
    await app.close();
  }
});
