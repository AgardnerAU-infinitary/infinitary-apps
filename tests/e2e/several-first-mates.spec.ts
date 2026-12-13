import { type ElectronApplication, expect, type Page, test } from "@playwright/test";
import { OWN } from "../../src/core/devices/firstMates";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import {
  STOOD_IN_NOTIFICATIONS,
  type StoodInNotification,
} from "../../src/main/host/notificationCenterStandIn";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { say } from "./claudeSeat";
import { openDevices } from "./deviceFixtures";
import { launchApp } from "./launch";
import { ANSWER_PROMPT_MARKER, MOCK_ANSWER_TITLE, startMockProvider } from "./mockProvider";
import {
  afterStandIn,
  type ServiceManagerStandIn,
  serviceManagerStandIn,
} from "./serviceManagerStandIn";
import {
  holdsDocumentStamp,
  selectedTab,
  settingsWindowCount,
  settingsWindowId,
  settingsWindowOf,
  stampSettingsDocument,
} from "./settingsWindow";
import { shownCard } from "./stack";
import { pressWindowKey, untilWindowCommands } from "./windowKeys";

/**
 * The several first mates plan (docs/view.md, "Several first mates"): a
 * desktop whose own first mate was used joins another computer's first mate
 * beside it, switches between the two from the top line by its key, and
 * Leave acts on the shown one alone. The plan's piece 2: the first mate not
 * shown keeps its link, so its cards post here and a click shows it, and its
 * removal there forgets it alone. An installed app usually opens its window
 * beside the first mate a command runs (docs/run.md, "The window starts it"),
 * and that window keeps the others the same way (outside report #886).
 */

let standIn: ServiceManagerStandIn | null = null;
test.afterEach(() => {
  const testInfo = test.info();
  const kept = standIn;
  standIn = null;
  afterStandIn(kept, testInfo.status !== testInfo.expectedStatus, () =>
    testInfo.outputPath("service-manager"),
  );
});

/** A card on a first mate's stage, so its window is told apart and its first mate counts as used. */
function seedCard(dir: string, title: string) {
  const db = openDatabase(dir);
  new CardStore(db).upsert({
    id: `card-${title.replace(/\W+/g, "-").toLowerCase()}`,
    author: "firstmate",
    priority: 50,
    meta: "harbour",
    status: "ready",
    createdAt: Date.now(),
    title,
    body: "<p>Ready when you are.</p>",
    actions: [],
  });
  db.close();
}

/** What the app posted to its stood-in Notification Center (src/main/host/notificationCenterStandIn.ts). */
function posted(app: ElectronApplication) {
  return app.evaluate(
    (_electron, key) =>
      (
        (globalThis as Record<symbol, unknown>)[Symbol.for(key)] as
          | Omit<StoodInNotification, "click">[]
          | undefined
      )?.map(({ title, subtitle, body }) => ({ title, subtitle, body })) ?? [],
    STOOD_IN_NOTIFICATIONS.description ?? "",
  );
}

/**
 * Whether a notification names the first mate it is from: macOS draws it as
 * the subtitle, and elsewhere the host leads the body with it
 * (src/main/host/electronHost.ts).
 */
function isFrom(each: { subtitle?: string; body: string }, name: string): boolean {
  return (
    each.subtitle === name || (each.subtitle === undefined && each.body.split("\n")[0] === name)
  );
}

/** Clicks the newest notification from the first mate named, as a click in Notification Center does. */
function clickFrom(app: ElectronApplication, name: string) {
  return app.evaluate(
    (_electron, [key, from]) => {
      const all = (globalThis as Record<symbol, unknown>)[Symbol.for(key)] as StoodInNotification[];
      // isFrom, inlined: this runs in the main process, where the spec's own functions do not reach.
      all
        .filter(
          (each) =>
            each.subtitle === from ||
            (each.subtitle === undefined && each.body.split("\n")[0] === from),
        )
        .at(-1)
        ?.click();
    },
    [STOOD_IN_NOTIFICATIONS.description ?? "", name] as const,
  );
}

/** Opens the top line's menu by its key and shows the first mate named, from the keyboard alone. */
async function pick(app: ElectronApplication, page: Page, name: string) {
  // A switch starts the window over, so its keys reach the shell again only once it follows them.
  await untilWindowCommands(page, 30_000);
  await pressWindowKey(app, "i", ["meta"]);
  const menu = page.getByRole("menu", { name: m.devicesFirstMatesMenu() });
  await expect(menu).toBeVisible();
  const item = menu.getByRole("menuitemradio", { name: new RegExp(`^${name}`) });
  // Focus starts on the shown first mate; the arrows walk to the one asked for.
  for (
    let step = 0;
    step < 4 && !(await item.evaluate((node) => node === document.activeElement));
    step++
  )
    await page.keyboard.press("ArrowDown");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
}

/** The first-mate row the Devices section marks as shown, with the name it shows: which home the Settings window reads. */
async function shownHome(settings: Page): Promise<{ id: string | null; name: string | null }> {
  const row = settings.locator("[data-first-mate-shown]").first();
  return {
    id: await row.getAttribute("data-first-mate-row"),
    name: await row.textContent(),
  };
}

/** The names each home gives its own computer, so a Devices row says which home it was read from. */
const PRO_CHOSEN = "Harbour desk";
const MINI_CHOSEN = "Boathouse desk";

/**
 * Names the computer of the home that page shows (rename's "this" is the shown home) and reads
 * the name back from that home's own data. The menu lists a home by this name, so the step that
 * set it puts the computer's own name back before another key is pressed.
 */
async function nameShownHome(page: Page, name: string, own = false): Promise<void> {
  await page.evaluate((chosen) => window.infinitary.devices.rename("this", chosen), name);
  const chosen = () =>
    page.evaluate(() => window.infinitary.devices.ownName()).then((read) => read?.chosen);
  // A name that is the computer's own is no chosen name at all.
  if (own) await expect.poll(chosen).toBeFalsy();
  else await expect.poll(chosen).toBe(name);
}

/** The Devices section's row for the computer the shown home lives on: read from that home's own data, not from the first-mate list. */
const thisRowText = (settings: Page) =>
  settings.locator('[data-device-row="this-mac"]').first().innerText();

/** After a start over the window is at its first section (General) and its Devices section reads the home now shown, by id and by name. */
async function expectStartedOver(
  settings: Page,
  before: { id: string | null; name: string | null },
  now: string,
): Promise<void> {
  expect(before.id).not.toBeNull();
  await expect.poll(() => selectedTab(settings)).toBe("general");
  await settings.getByRole("tab", { name: "Devices", exact: true }).click();
  await expect.poll(() => selectedTab(settings)).toBe("devices");
  // The row's text starts with the first mate's own name.
  await expect.poll(async () => (await shownHome(settings)).name?.startsWith(now)).toBe(true);
  expect((await shownHome(settings)).id).not.toBe(before.id);
  // The shown home is this computer's own, by its id and by what its own data says of where it lives.
  expect((await shownHome(settings)).id).toBe(OWN);
  await expect.poll(() => thisRowText(settings)).toContain(m.settingsDevicesLivesHere());
  // The row carries this home's chosen name and none of the other home's.
  await expect
    .poll(() => thisRowText(settings))
    .toContain(m.settingsDevicesShownAsPart({ name: MINI_CHOSEN }));
  expect(await thisRowText(settings)).toContain(m.settingsDevicesOwnNamePart({ name: "Mac mini" }));
  expect(await thisRowText(settings)).not.toContain("MacBook Pro");
  // Every home's name is listed as a row, and only the shown one is marked.
  await expect(settings.locator("[data-first-mate-shown]")).toHaveCount(1);
}

test("keeps its own first mate beside another computer's, switches by the top line's key, and leaves one", async () => {
  test.setTimeout(360_000);
  const homePro = scratchDir("several-first-mates-pro-");
  seedCard(homePro, "Chart the harbour");
  const homeMini = scratchDir("several-first-mates-mini-");
  seedCard(homeMini, "Paint the boathouse");
  const provider = await startMockProvider();
  const pro = await launchApp({
    userDataDir: homePro,
    reuseMockProvider: provider,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro" },
  });
  const mini = await launchApp({
    userDataDir: homeMini,
    reuseMockProvider: provider,
    env: { INFINITARY_DEVICE_NAME: "Mac mini", INFINITARY_NOTIFICATIONS_STAND_IN: "1" },
  });
  try {
    const { page } = mini;
    await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
    // With one first mate kept there is no switcher.
    await expect(page.locator("[data-first-mate-switcher]")).toHaveCount(0);

    await test.step("joins another first mate and keeps its own running", async () => {
      const invite = await pro.page.evaluate(() =>
        window.infinitary.devices.invite({ kind: "mac" }),
      );
      await page.evaluate((link) => {
        void window.infinitary.devices.join(link);
      }, invite.link);
      await expect(page.locator("[data-first-mate-switcher]")).toBeVisible({ timeout: 60_000 });
      await expect(page.locator("[data-remote-control]")).toHaveAttribute(
        "data-remote-control",
        "in-reach",
        { timeout: 60_000 },
      );
      await expect(shownCard(page, "Chart the harbour")).toBeVisible();
      // MacBook Pro lists it as a computer that only controls.
      expect(
        (await pro.page.evaluate(() => window.infinitary.devices.list())).map(({ name, kind }) => ({
          name,
          kind,
        })),
      ).toEqual([{ name: "Mac mini", kind: "view" }]);
    });

    await test.step("switches to its own first mate and back from the keyboard", async () => {
      await pick(mini.app, page, "Mac mini");
      await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
      await expect(page.locator("[data-first-mate-own]")).toBeVisible();
      await pick(mini.app, page, "MacBook Pro");
      await expect(shownCard(page, "Chart the harbour")).toBeVisible({ timeout: 30_000 });
    });

    await test.step("an open Settings window starts over with a switch of the shown first mate and replays no old place", async () => {
      // MacBook Pro names its own computer first: its Devices section reads that name while it is shown.
      await nameShownHome(pro.page, PRO_CHOSEN);
      await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "devices" }),
      );
      const before = await settingsWindowOf(mini.app);
      await expect(before.getByRole("tab", { name: "Devices", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      const windowBefore = await settingsWindowId(mini.app);
      const shownBefore = await shownHome(before);
      // The home shown is another computer's: its row says the first mate lives there.
      await expect.poll(() => thisRowText(before)).toContain(m.settingsDevicesLivesThere());
      await expect
        .poll(() => thisRowText(before))
        .toContain(m.settingsDevicesOwnNamePart({ name: "MacBook Pro" }));
      expect(await thisRowText(before)).not.toContain("Mac mini");
      await stampSettingsDocument(before);
      // The switch is made from the window's own first-mate row, as a person there would.
      await before
        .getByRole("button", { name: m.settingsFirstMatesSwitchNamed({ name: "Mac mini" }) })
        .click();
      await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
      // Mac mini's own home is shown now, and names its own computer the same way.
      await nameShownHome(page, MINI_CHOSEN);
      // The window starts over with the switch: still one window, as a fresh page that does not
      // replay the Devices place it was left at.
      await expect.poll(() => settingsWindowCount(mini.app), { timeout: 30_000 }).toBe(1);
      const after = await settingsWindowOf(mini.app);
      // The same native window holds a new document, and it is at the start section.
      expect(await settingsWindowId(mini.app)).toBe(windowBefore);
      await expect.poll(() => holdsDocumentStamp(after)).toBe(false);
      await expectStartedOver(after, shownBefore, "Mac mini");
      await after.evaluate(() => window.infinitary.settingsWindow.close()).catch(() => undefined);
      await expect.poll(() => settingsWindowCount(mini.app)).toBe(0);
      // Each computer goes back to listing under its own name for the keys that follow.
      await nameShownHome(page, "Mac mini", true);
      await nameShownHome(pro.page, "MacBook Pro", true);
      await pick(mini.app, page, "MacBook Pro");
      await expect(shownCard(page, "Chart the harbour")).toBeVisible({ timeout: 30_000 });
    });

    await test.step("hears the first mate not shown and opens its card from a notification", async () => {
      await pick(mini.app, page, "Mac mini");
      await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
      // Its link stays open in the background: the menu reads that it answers from here.
      await untilWindowCommands(page, 30_000);
      await pressWindowKey(mini.app, "i", ["meta"]);
      const menu = page.getByRole("menu", { name: m.devicesFirstMatesMenu() });
      await expect(menu.getByRole("menuitemradio", { name: /^MacBook Pro/ })).toContainText(
        m.devicesFirstMatesAnswers(),
      );
      await page.keyboard.press("Escape");
      // MacBook Pro's first mate answers with a card while Mac mini's window shows its own.
      await say(pro.page, `${ANSWER_PROMPT_MARKER} is the harbour charted?`);
      await expect
        .poll(async () => (await posted(mini.app)).some((each) => isFrom(each, "MacBook Pro")), {
          timeout: 60_000,
        })
        .toBe(true);
      await expect(shownCard(page, MOCK_ANSWER_TITLE)).toHaveCount(0);
      await clickFrom(mini.app, "MacBook Pro");
      await expect(page.locator("[data-remote-control]")).toHaveAttribute(
        "data-remote-control",
        "in-reach",
        { timeout: 30_000 },
      );
      // MacBook Pro's first mate is the one shown, with the card the notification named in front.
      await expect(page.locator("[data-first-mate-own]")).toHaveCount(0);
      await expect(shownCard(page, MOCK_ANSWER_TITLE)).toBeVisible({ timeout: 30_000 });
    });

    await test.step("Leave acts on the shown first mate and shows its own again", async () => {
      await openDevices(page);
      const rows = page.locator("[data-first-mate-row]");
      await expect(rows).toHaveCount(2);
      await page
        .getByRole("button", { name: m.settingsControllingLeaveNamed({ name: "MacBook Pro" }) })
        .click();
      await page
        .getByRole("button", { name: m.settingsControllingLeaveButton(), exact: true })
        .click();
      await expect(page.locator("[data-first-mate-switcher]")).toHaveCount(0, { timeout: 30_000 });
      await page.keyboard.press("Escape");
      await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(() => pro.page.evaluate(() => window.infinitary.devices.list()))
        .toEqual([]);
    });

    await test.step("forgets the first mate not shown when it removes this computer", async () => {
      const invite = await pro.page.evaluate(() =>
        window.infinitary.devices.invite({ kind: "mac" }),
      );
      await page.evaluate((link) => {
        void window.infinitary.devices.join(link);
      }, invite.link);
      await expect(page.locator("[data-first-mate-switcher]")).toBeVisible({ timeout: 60_000 });
      await pick(mini.app, page, "Mac mini");
      await expect(page.locator("[data-first-mate-own]")).toBeVisible({ timeout: 30_000 });
      const [device] = await pro.page.evaluate(() => window.infinitary.devices.list());
      expect(device?.name).toBe("Mac mini");
      await pro.page.evaluate((id) => window.infinitary.devices.remove(id), device?.id ?? "");
      // Mac mini forgets MacBook Pro alone and keeps showing its own first mate.
      await expect(page.locator("[data-first-mate-switcher]")).toHaveCount(0, { timeout: 30_000 });
      await expect(shownCard(page, "Paint the boathouse")).toBeVisible();
    });

    await test.step("an open Settings window starts over when the shown first mate removes this computer, and keeps no place of the one it left", async () => {
      const invite = await pro.page.evaluate(() =>
        window.infinitary.devices.invite({ kind: "mac" }),
      );
      await page.evaluate((link) => {
        void window.infinitary.devices.join(link);
      }, invite.link);
      await expect(page.locator("[data-first-mate-switcher]")).toBeVisible({ timeout: 60_000 });
      await pick(mini.app, page, "MacBook Pro");
      await expect(shownCard(page, "Chart the harbour")).toBeVisible({ timeout: 30_000 });
      // MacBook Pro names its own computer first: its Devices section reads that name while it is shown.
      await nameShownHome(pro.page, PRO_CHOSEN);
      await page.evaluate(() =>
        window.infinitary.settingsWindow.open({ settingsSection: "devices" }),
      );
      const beforeRemoval = await settingsWindowOf(mini.app);
      await expect.poll(() => selectedTab(beforeRemoval)).toBe("devices");
      const removedWindow = await settingsWindowId(mini.app);
      const shownBeforeRemoval = await shownHome(beforeRemoval);
      await expect.poll(() => thisRowText(beforeRemoval)).toContain(m.settingsDevicesLivesThere());
      await expect
        .poll(() => thisRowText(beforeRemoval))
        .toContain(m.settingsDevicesOwnNamePart({ name: "MacBook Pro" }));
      expect(await thisRowText(beforeRemoval)).not.toContain("Mac mini");
      await stampSettingsDocument(beforeRemoval);
      const [device] = await pro.page.evaluate(() => window.infinitary.devices.list());
      await pro.page.evaluate((id) => window.infinitary.devices.remove(id), device?.id ?? "");
      await expect(page.locator("[data-first-mate-switcher]")).toHaveCount(0, { timeout: 30_000 });
      await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
      await nameShownHome(page, MINI_CHOSEN);
      await expect.poll(() => settingsWindowCount(mini.app), { timeout: 30_000 }).toBe(1);
      const after = await settingsWindowOf(mini.app);
      expect(await settingsWindowId(mini.app)).toBe(removedWindow);
      await expect.poll(() => holdsDocumentStamp(after)).toBe(false);
      await expectStartedOver(after, shownBeforeRemoval, "Mac mini");
      await after.evaluate(() => window.infinitary.settingsWindow.close()).catch(() => undefined);
      await expect.poll(() => settingsWindowCount(mini.app)).toBe(0);
    });
  } finally {
    await mini.close();
    await pro.close();
    await provider.close();
  }
});

test("beside the first mate its window started, keeps the other first mate, switches to it and back, and leaves it from its row", async () => {
  test.setTimeout(360_000);
  const homePro = scratchDir("several-first-mates-pro-");
  seedCard(homePro, "Chart the harbour");
  const homeMini = scratchDir("several-first-mates-mini-");
  seedCard(homeMini, "Paint the boathouse");
  const homeDir = scratchDir("several-first-mates-mini-home-");
  const provider = await startMockProvider();
  const pro = await launchApp({
    userDataDir: homePro,
    reuseMockProvider: provider,
    env: { INFINITARY_DEVICE_NAME: "MacBook Pro" },
  });
  try {
    await test.step("a window running its own first mate joins another and keeps both", async () => {
      const first = await launchApp({
        userDataDir: homeMini,
        homeDir,
        reuseMockProvider: provider,
        env: { INFINITARY_DEVICE_NAME: "Mac mini" },
      });
      try {
        await expect(shownCard(first.page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
        const invite = await pro.page.evaluate(() =>
          window.infinitary.devices.invite({ kind: "mac" }),
        );
        await first.page.evaluate((link) => {
          void window.infinitary.devices.join(link);
        }, invite.link);
        await expect(first.page.locator("[data-first-mate-switcher]")).toBeVisible({
          timeout: 60_000,
        });
        await pick(first.app, first.page, "Mac mini");
        await expect(first.page.locator("[data-first-mate-own]")).toBeVisible({ timeout: 30_000 });
      } finally {
        await first.close();
      }
    });

    standIn = serviceManagerStandIn(homeDir);
    const mini = await launchApp({
      userDataDir: homeMini,
      homeDir,
      reuseMockProvider: provider,
      env: {
        ...standIn.env,
        INFINITARY_WINDOW_STARTS_RUN: "1",
        INFINITARY_DEVICE_NAME: "Mac mini",
      },
    });
    try {
      const { page } = mini;
      await test.step("opens beside the command and reads the other first mate as answering", async () => {
        expect(await page.evaluate(() => window.infinitary.devices.thisMac())).toMatchObject({
          role: "home",
          byCommand: true,
        });
        await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 60_000 });
        await expect(page.locator("[data-first-mate-switcher]")).toBeVisible({ timeout: 30_000 });
        await untilWindowCommands(page, 30_000);
        await pressWindowKey(mini.app, "i", ["meta"]);
        const menu = page.getByRole("menu", { name: m.devicesFirstMatesMenu() });
        await expect(menu.getByRole("menuitemradio", { name: /^MacBook Pro/ })).toContainText(
          m.devicesFirstMatesAnswers(),
          { timeout: 60_000 },
        );
        await page.keyboard.press("Escape");
      });

      await test.step("switches to the other first mate and back from the keyboard", async () => {
        await pick(mini.app, page, "MacBook Pro");
        await expect(page.locator("[data-remote-control]")).toHaveAttribute(
          "data-remote-control",
          "in-reach",
          { timeout: 30_000 },
        );
        await expect(shownCard(page, "Chart the harbour")).toBeVisible({ timeout: 30_000 });
        await pick(mini.app, page, "Mac mini");
        await expect(page.locator("[data-first-mate-own]")).toBeVisible({ timeout: 30_000 });
        await expect(shownCard(page, "Paint the boathouse")).toBeVisible({ timeout: 30_000 });
      });

      await test.step("leaves the first mate it does not show from that one's row", async () => {
        await openDevices(page);
        await expect(page.locator("[data-first-mate-row]")).toHaveCount(2);
        await page
          .getByRole("button", { name: m.settingsControllingLeaveNamed({ name: "MacBook Pro" }) })
          .click();
        await page
          .getByRole("button", { name: m.settingsControllingLeaveButton(), exact: true })
          .click();
        await expect(page.locator("[data-first-mate-switcher]")).toHaveCount(0, {
          timeout: 30_000,
        });
        await expect
          .poll(() => pro.page.evaluate(() => window.infinitary.devices.list()))
          .toEqual([]);
        // The command's first mate kept running throughout.
        expect(await page.evaluate(() => window.infinitary.devices.thisMac())).toMatchObject({
          byCommand: true,
        });
      });
    } finally {
      await mini.close();
    }
  } finally {
    await pro.close();
    await provider.close();
  }
});
