import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import * as m from "@shared/i18n/messages.generated";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { buildUpdateTarget } from "../../src/core/update/updateChannels";
import { scratchDir } from "../helpers/scratchDirs";
import { type LaunchedApp, launchApp } from "./launch";
import { minimumWindowSize, overflows, resizeWindow } from "./layout";
import { writeInstallerMarker } from "./savedDataFixtures";
import { shownCard } from "./stack";
import { focusOn, pressWindowKey, typeInto } from "./windowKeys";

async function startUpdateStandIn() {
  const target = buildUpdateTarget({
    version: "0.9.0",
    assetName: "Infinitary-0.9.0-universal.zip",
    sha256: "5".repeat(64),
    sourceCommit: "7".repeat(40),
  });
  const server = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url === "/targets") {
      res.end(JSON.stringify({ schemaVersion: 1, targets: { stable: target, alpha: target } }));
      return;
    }
    res.end("[]");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    env: {
      INFINITARY_SIMULATE_UPDATE: "0",
      INFINITARY_UPDATE_TARGETS_URL: `${base}/targets`,
      INFINITARY_UPDATE_RELEASES_URL: `${base}/releases`,
      INFINITARY_UPDATE_BUILDS_URL: `${base}/builds`,
      INFINITARY_UPDATE_CURRENT_VERSION: "0.9.0",
      ...(process.platform === "darwin"
        ? { INFINITARY_MAC_UPDATE_STAND_IN: "0.9.0" }
        : { INFINITARY_UPDATE_LINUX_PACKAGE: "deb" }),
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Resizes the window so Settings' scroll container has the exact CSS clientWidth requested. */
async function resizeToSettingsAvailableWidth(
  app: LaunchedApp["app"],
  page: Page,
  targetClientWidth: number,
  height = 900,
) {
  await resizeWindow(app, page, { width: targetClientWidth, height });
  const actual = await page.evaluate(
    () => document.querySelector<HTMLElement>('[data-screen-label="Settings"]')?.clientWidth ?? 0,
  );
  const delta = targetClientWidth - actual;
  if (delta !== 0) {
    await resizeWindow(app, page, { width: targetClientWidth + delta, height });
  }
}

/** Asserts that Settings' scroll container, primary pane, and every setting row have zero horizontal overflow. */
async function expectNoSettingsOverflow(page: Page) {
  expect(await overflows(page.locator('[data-screen-label="Settings"]'))).toBe(0);
  const primary = page.locator('[data-settings-pane="primary"]');
  if ((await primary.count()) > 0) expect(await overflows(primary)).toBe(0);
  // SharingSection's Disclosure wrapper uses an intentional -6px optical margin, so check
  // secondary pane rows directly against the secondary pane's right edge.
  const secondary = page.locator('[data-settings-pane="secondary"]');
  if ((await secondary.count()) > 0) {
    const escaped = await secondary.evaluate((pane) => {
      const paneRect = pane.getBoundingClientRect();
      return [...pane.querySelectorAll<HTMLElement>("[data-setting-row]")].filter(
        (row) =>
          row.scrollWidth > row.clientWidth ||
          row.getBoundingClientRect().right > paneRect.right + 1,
      ).length;
    });
    expect(escaped).toBe(0);
  }
}

// Issue #2996: optional two-pane Settings layout for General and Appearance on wide windows.
test("Settings two-pane layout opt-in, exact 1320/1319 threshold, persistence, keyboard, search, card link, themes, RTL, and fallbacks", async () => {
  test.setTimeout(180_000);
  const tap = await startUpdateStandIn();
  const userDataDir = scratchDir("infinitary-settings-layout-");
  writeInstallerMarker(userDataDir, "stable");
  // Seed a card whose button opens Settings → General → Diagnostics (a right-pane row).
  const db = openDatabase(userDataDir);
  new CardStore(db).upsert({
    id: "open-diagnostics",
    title: "Review sharing settings",
    author: "firstmate",
    meta: "firstmate",
    createdAt: 1,
    priority: 50,
    status: "ready",
    body: "<p>Open Diagnostics in Settings.</p>",
    actions: [
      {
        id: "open",
        label: "Open Diagnostics",
        default: true,
        effect: { kind: "open", target: "settings", section: "general", item: "diagnostics" },
      },
      { id: "dismiss", label: "Dismiss" },
    ],
  });
  db.close();

  const app = await launchApp({ userDataDir, withMockProvider: true, env: tap.env });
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

    // In single-column baseline at 1,440x900, Version and Update channel are below the fold.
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
    await expectNoSettingsOverflow(page);

    // Side-by-side views remains independent of Settings layout.
    const sideBySide = page.locator('[data-setting="side-by-side-views"]').getByRole("switch");
    await sideBySide.click();
    await expect
      .poll(() => page.evaluate(() => window.infinitary.settings.getPreferences()))
      .toMatchObject({
        appearance: { settingsLayout: "two", sideBySideViews: false },
      });
    await sideBySide.click();

    // General at 1,440x900 shows Start at login, Crew actions, and Diagnostics together without scrolling,
    // and Version + Update channel sit in the right pane within the 900px viewport once the dev-only
    // LocalSeatSection (absent in packaged builds) is discounted.
    await generalTab.click();
    await expect(section).toHaveAttribute("data-settings-panes", "two");
    const devLocalSeatHeight = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>("[data-local-seat]");
      return el ? el.getBoundingClientRect().height + 32 : 0;
    });
    for (const id of [
      "start-at-login",
      "crew-actions",
      "diagnostics",
      "version",
      "update-channel",
    ]) {
      const row = page.locator(`[data-setting="${id}"]`);
      await expect(row).toBeVisible();
      const discount = id === "version" || id === "update-channel" ? devLocalSeatHeight : 0;
      const inView = await row.evaluate((el, offset) => {
        const rect = el.getBoundingClientRect();
        return rect.top >= 52 && rect.bottom - offset <= window.innerHeight;
      }, discount);
      expect(inView, `${id} should fit in the first screen at 1,440x900`).toBe(true);
    }
    await expectNoSettingsOverflow(page);

    // Purge and Reset keep their two-step confirmations unchanged.
    const purgeButton = page.locator('[data-setting="purge-task-data"]').getByRole("button");
    await purgeButton.click();
    await expect(purgeButton).toContainText("Confirm purge");
    const resetRow = page.locator('[data-setting="reset-infinitary"]');
    await resetRow.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(resetRow.locator("[data-reset-question]")).toBeVisible();
    await expect(
      resetRow.getByRole("button", { name: "Reset Infinitary", exact: true }),
    ).toBeVisible();
    await resetRow.getByRole("button", { name: "Keep everything", exact: true }).click();
    await expect(resetRow.locator("[data-reset-question]")).toHaveCount(0);

    // Tab rail leading edge and shell width stay stable across General, Appearance, and Panels,
    // and the shell caps narrower than a 1,720 px window.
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

    // Persistence across reload and card link to right-pane Diagnostics.
    await page.reload();
    const card = shownCard(page, "Review sharing settings");
    await card.getByRole("button", { name: "Open Diagnostics", exact: true }).click();
    await expect(generalTab).toHaveAttribute("aria-selected", "true");
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await expect(section).toHaveAttribute("data-settings-panes", "two");
    await expect(page.locator('[data-setting="diagnostics"]')).toHaveAttribute(
      "data-setting-landed",
      "on",
    );

    // Keyboard: F6 moves between settings-tabs and settings-section; DOM reading order visits primary before secondary.
    await focusOn(generalTab);
    await pressWindowKey(app.app, "F6");
    await expect
      .poll(() =>
        page.evaluate(() =>
          document.activeElement
            ?.closest("[data-window-region]")
            ?.getAttribute("data-window-region"),
        ),
      )
      .toBe("settings-section");
    const domOrderPrimaryBeforeSecondary = await page.evaluate(() => {
      const primary = document.querySelector('[data-settings-pane="primary"]')!;
      const secondary = document.querySelector('[data-settings-pane="secondary"]')!;
      return Boolean(primary.compareDocumentPosition(secondary) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(domOrderPrimaryBeforeSecondary).toBe(true);

    // Exact 1,320 / 1,319 CSS px boundary: below 1,320 falls back without changing saved choice,
    // keeps focused control mounted, and returns at 1,320.
    const startSwitch = page.locator('[data-setting="start-at-login"]').getByRole("switch");
    await focusOn(startSwitch);
    await expect(startSwitch).toBeFocused();
    await resizeToSettingsAvailableWidth(app.app, page, 1319);
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    await expect(section).toHaveAttribute("data-settings-panes", "single");
    await expect(startSwitch).toBeFocused();
    expect(
      await page.evaluate(
        async () => (await window.infinitary.settings.getAppearance()).settingsLayout,
      ),
    ).toBe("two");

    await resizeToSettingsAvailableWidth(app.app, page, 1320);
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await expect(section).toHaveAttribute("data-settings-panes", "two");
    await expect(startSwitch).toBeFocused();
    await expectNoSettingsOverflow(page);

    // Find a setting locates Settings layout and right-pane Diagnostics.
    const findField = page.getByRole("searchbox", { name: m.commandSettingsFind(), exact: true });
    const searchDialog = page.getByRole("dialog", {
      name: m.shellSettingSearchLabel(),
      exact: true,
    });
    const searchInput = searchDialog.getByRole("combobox");
    const searchRow = (item: string) =>
      searchDialog.locator(`[role="option"][data-command-setting="${item}"]`);

    await focusOn(findField);
    await typeInto(findField, "Settings layout");
    await expect(searchInput).toHaveValue("Settings layout");
    await expect(searchRow("settings-layout")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(searchDialog).toHaveCount(0);
    await expect(appearanceTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-setting="settings-layout"]')).toHaveAttribute(
      "data-setting-landed",
      "on",
    );

    await focusOn(findField);
    await typeInto(findField, "Diagnostics");
    await expect(searchInput).toHaveValue("Diagnostics");
    await expect(searchRow("diagnostics")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");
    await expect(searchDialog).toHaveCount(0);
    await expect(generalTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-setting="diagnostics"]')).toHaveAttribute(
      "data-setting-landed",
      "on",
    );

    // Dark and light themes render without horizontal overflow.
    await appearanceTab.click();
    await page.getByRole("radio", { name: "Light", exact: true }).check();
    await expect.poll(() => page.evaluate(() => document.body.dataset.theme)).toBe("light");
    await expectNoSettingsOverflow(page);
    await page.getByRole("radio", { name: "Dark", exact: true }).check();
    await expect.poll(() => page.evaluate(() => document.body.dataset.theme)).toBe("dark");
    await expectNoSettingsOverflow(page);

    // Long translation (German) at 1,320 px and RTL (Arabic) at 1,440 px have no overflow
    // in both Appearance and General, and Arabic places primary to the right of secondary.
    await page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...current, language: "de" });
    });
    await expect.poll(() => page.evaluate(() => document.documentElement.lang)).toBe("de");
    await resizeToSettingsAvailableWidth(app.app, page, 1320);
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    await expectNoSettingsOverflow(page);
    await page.locator('[data-settings-tab="general"]').click();
    await expectNoSettingsOverflow(page);

    await page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...current, language: "ar" });
    });
    await expect.poll(() => page.evaluate(() => document.documentElement.dir)).toBe("rtl");
    await resizeWindow(app.app, page, { width: 1440, height: 900 });
    await expect(column).toHaveAttribute("data-settings-layout", "two");
    const rtlPanes = await page.evaluate(() => {
      const primary = document
        .querySelector('[data-settings-pane="primary"]')!
        .getBoundingClientRect();
      const secondary = document
        .querySelector('[data-settings-pane="secondary"]')!
        .getBoundingClientRect();
      return { primaryLeft: primary.left, secondaryRight: secondary.right };
    });
    expect(rtlPanes.primaryLeft).toBeGreaterThan(rtlPanes.secondaryRight);
    await expectNoSettingsOverflow(page);
    await page.locator('[data-settings-tab="appearance"]').click();
    await expectNoSettingsOverflow(page);

    // Restore English.
    await page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      const { language: _lang, ...rest } = current;
      await window.infinitary.settings.setAppearance(rest);
    });
    await expect.poll(() => page.evaluate(() => document.documentElement.dir)).toBe("ltr");

    // Narrow minimum window 960x640 has no horizontal overflow.
    await resizeWindow(app.app, page, await minimumWindowSize(app.app));
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    await expectNoSettingsOverflow(page);

    // Enlarged 125% UI zoom at 1,440x900 reduces CSS width below 1,320 px and falls back cleanly.
    await resizeWindow(app.app, page, { width: 1440, height: 900 });
    await page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...current, size: 125 });
    });
    await expect(column).toHaveAttribute("data-settings-layout", "single");
    await expectNoSettingsOverflow(page);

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
    await tap.close();
  }
});

// Issue #2996: controlling window with update followers and managed policy keeps policy rows in
// the primary pane and follower status legible in General's right pane at 1,320 px and 1,440 px.
test("controlling window with update followers and policy keeps follower status legible in General's right pane", async () => {
  test.setTimeout(180_000);
  const policyDir = scratchDir("infinitary-settings-layout-policy-");
  writeFileSync(
    join(policyDir, "managed-policy.json"),
    JSON.stringify({ disableBrowser: true, disableRemoteAccess: false }),
  );
  const opened: LaunchedApp[] = [];
  try {
    const home = await launchApp({
      withMockProvider: true,
      env: { INFINITARY_DEVICE_NAME: "Home Mac", INFINITARY_MANAGED_POLICY_DIR: policyDir },
    });
    opened.push(home);
    const invite = await home.page.evaluate(() =>
      window.infinitary.devices.invite({ kind: "mac" }),
    );
    const view = await launchApp({ env: { INFINITARY_DEVICE_NAME: "Laptop" } });
    opened.push(view);
    await view.page.evaluate((link) => {
      void window.infinitary.devices.join(link);
    }, invite.link);
    await expect(view.page.locator("[data-remote-control]")).toHaveAttribute(
      "data-remote-control",
      "in-reach",
    );

    await view.page.emulateMedia({ reducedMotion: "reduce" });
    await resizeWindow(view.app, view.page, { width: 1440, height: 900 });
    await view.page.evaluate(async () => {
      const current = await window.infinitary.settings.getAppearance();
      await window.infinitary.settings.setAppearance({ ...current, settingsLayout: "two" });
    });
    await view.page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(view.page.locator("[data-settings-section]")).toHaveAttribute(
      "data-settings-panes",
      "two",
    );

    const policySection = view.page.locator('[data-settings-pane="primary"] [data-policy-section]');
    await expect(policySection).toBeVisible();

    const follower = view.page.locator("[data-home-follower]").first();
    const status = follower.locator("[data-home-follower-status]");
    await expect(status).toBeVisible();

    for (const width of [1320, 1440]) {
      await resizeToSettingsAvailableWidth(view.app, view.page, width);
      await expect(view.page.locator("[data-settings-section]")).toHaveAttribute(
        "data-settings-panes",
        "two",
      );
      await expect(policySection).toBeVisible();
      await expectNoSettingsOverflow(view.page);
      const layout = await follower.evaluate((row) => {
        const statusEl = row.querySelector<HTMLElement>("[data-home-follower-status]")!;
        const rowRect = row.getBoundingClientRect();
        const statusRect = statusEl.getBoundingClientRect();
        return {
          statusWidth: statusRect.width,
          rowWidth: rowRect.width,
        };
      });
      // Status wraps onto the second line spanning from col 2 to end, taking most of the row width.
      expect(layout.statusWidth).toBeGreaterThan(layout.rowWidth * 0.5);
    }
  } finally {
    for (const app of opened) await app.close();
  }
});
