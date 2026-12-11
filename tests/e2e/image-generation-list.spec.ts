import { expect, type Locator, test } from "@playwright/test";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import {
  seedAccountAuth,
  seedAccountRegistry,
  seedAccountRoot,
  seedAccountStore,
} from "./accountFixtures";
import { type LaunchedApp, launchApp } from "./launch";
import { readSavedData } from "./savedData";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * INF-11689's approved plan, part 1: the Image generation list in Settings >
 * Intelligence (docs/image-generation.md). Its Codex row shows after Web
 * search while a Codex account is connected, starts on (the captain's
 * `image_default` answer, "On, like the Web search rows"), turns off by
 * keyboard and stays off after a restart; with no Codex account the list is
 * not there.
 */

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

/** A Codex plan account, on, with no allowance reading yet. */
function seedCodex(userDataDir: string): void {
  seedAccountRoot(userDataDir);
  seedAccountStore(userDataDir, "openai-codex", "acct-codex");
  seedAccountAuth(userDataDir, "openai-codex", "acct-codex", {
    "openai-codex": {
      type: "oauth",
      access: "a",
      refresh: "r",
      expires: Date.now() + 30 * 24 * 60 * 60 * 1000,
    },
  });
  seedAccountRegistry(userDataDir, [
    {
      id: "acct-codex",
      providerId: "openai-codex",
      kind: "subscription_oauth",
      label: "Personal",
      enabled: true,
      createdAt: Date.parse("2026-08-01T00:00:00Z"),
    },
  ]);
}

async function openIntelligence(app: LaunchedApp): Promise<void> {
  await pressWindowKey(app.app, ",", ["meta"]);
  const tab = app.page.locator('[role="tab"][id$="-tab-subscriptions"]');
  await focusOn(tab);
  await pressKey(tab, "Enter");
  await expect(app.page.locator("[data-intelligence-block='web-search']")).toBeVisible();
}

const imageList = (app: LaunchedApp) =>
  app.page.locator("[data-intelligence-block='image-generation']");

const codexSwitch = (list: Locator) =>
  list.getByRole("switch", { name: m.settingsImageGenerationAllow({ source: "Codex" }) });

const savedChoice = (userDataDir: string) =>
  readSavedData(userDataDir, (db) => new SettingsStore(db).getImageGeneration());

test("the Image generation list shows a connected Codex plan after Web search, and its switch turned off by keyboard stays off", async () => {
  const userDataDir = scratchDir("infinitary-image-generation-list-");
  seedCodex(userDataDir);
  launched = await launchApp({ userDataDir, withMockProvider: true });
  const { homeDir } = launched;
  await openIntelligence(launched);
  let list = imageList(launched);
  await expect(list).toBeVisible();
  await expect(
    launched.page.locator(
      "[data-intelligence-block='web-search'] + [data-intelligence-block='image-generation']",
    ),
  ).toHaveCount(1);
  await expect(list).toContainText(m.settingsImageGenerationHeading());
  const rows = list.locator("[data-setting-row]");
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toContainText("Codex");
  await expect(rows.nth(0)).toContainText(m.settingsImageGenerationCodexUses());
  await expect(rows.nth(0)).toContainText(m.settingsImageGenerationCodexWhere());
  const codex = codexSwitch(list);
  await expect(codex).toHaveAttribute("aria-checked", "true");

  await focusOn(codex);
  await pressKey(codex, "Space");
  await expect(codex).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => savedChoice(userDataDir)).toEqual({ codex: false });

  await launched.close();
  launched = await launchApp({ userDataDir, homeDir, withMockProvider: true });
  await openIntelligence(launched);
  list = imageList(launched);
  await expect(codexSwitch(list)).toHaveAttribute("aria-checked", "false");
});

test("with no Codex account the Image generation list is not there", async () => {
  launched = await launchApp({ withMockProvider: true });
  await openIntelligence(launched);
  // The list was read, and drew no row and took no room.
  const list = imageList(launched);
  await expect(list).toBeAttached();
  await expect(list).toBeHidden();
  await expect(list.locator("[data-setting-row]")).toHaveCount(0);
});
