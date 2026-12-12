import { expect, test } from "@playwright/test";
import { captainTurn, renderWake } from "../../src/core/orchestrator/wakes";
import { wakeIdentity } from "../../src/core/storage/inboxStore";
import { forgeSignInTitle } from "../../src/shared/forges";
import { INTEGRATIONS_WORDS } from "../../src/shared/integrations";
import type { ScriptedCall } from "../helpers/scriptedCalls";
import { waitForFirstmateIdle } from "./crew";
import { type GitHubStub, STUB_USER_CODE, startGitHubStub } from "./githubStub";
import { type LaunchedApp, launchApp } from "./launch";
import { promptInput } from "./prompt";
import { latestServedTurn, served } from "./providerRequest";
import { readSavedData } from "./savedData";
import { closeSettingsWindow, settingsWindowOf } from "./settingsWindow";
import { shownCard } from "./stack";

let launched: LaunchedApp | undefined;
let github: GitHubStub | undefined;

test.afterEach(async () => {
  await launched?.close();
  await github?.close();
  launched = undefined;
  github = undefined;
});

// A first mate's card whose button names the GitHub sign-in: pressed on the desktop it opens the
// Settings window on Integrations and starts nothing; only the person's own sign-in there wakes
// the first mate, once, with the card and the host.
test("a first mate's sign-in card pressed on the desktop starts no sign-in; the person's own sign-in wakes the first mate once with the card and host", async () => {
  const stub = await startGitHubStub();
  github = stub;
  const app = await launchApp({ withMockProvider: true, env: stub.env });
  launched = app;
  const { page, mockProvider } = app;
  if (!mockProvider) throw new Error("Asking the first mate needs the mock provider");
  const label = forgeSignInTitle("GitHub", false);
  const title = `${label} to list your repositories`;
  const words = "Find my repositories.";
  await waitForFirstmateIdle(page);
  const answer = mockProvider.scriptFirstmateTurn(
    served({ kind: "user", origin: "captain", body: renderWake(captainTurn(words, false)) }),
    [
      {
        name: "emit_card",
        args: {
          title,
          body: "<p>Sign in so I can list your repositories.</p>",
          actions: [
            { id: "not-now", label: "Not now", declines: true },
            {
              id: "sign-in",
              label,
              default: true,
              effect: { kind: "open", target: "projects", sign_in: "github.com" },
            },
          ],
        },
      } as ScriptedCall,
    ],
  );
  const input = promptInput(page);
  await input.click();
  await input.fill(words);
  await input.press("Enter");
  await expect.poll(answer.outcome, { timeout: 30_000 }).toMatchObject({ state: "closed" });

  const starts = () => stub.requests().filter((entry) => entry === "POST /login/device/code");
  // A wake is a new first-mate turn: the first request of a turn, before any tool result, whose
  // decoded input names the host and the card. Later requests of the same turn repeat its text.
  const wakes = () =>
    mockProvider.requestBodies().filter((raw) => {
      const turn = latestServedTurn(raw);
      return (
        turn !== undefined &&
        turn.toolResults.length === 0 &&
        turn.segments.some(
          (segment) =>
            segment.body.includes("finished signing in to GitHub (github.com)") &&
            segment.body.includes(`card "${title}"`),
        )
      );
    });
  const card = shownCard(page, title);
  await expect(card).toBeVisible({ timeout: 30_000 });
  expect(starts()).toHaveLength(0);
  expect(wakes()).toHaveLength(0);

  await card.getByRole("button", { name: label, exact: true }).click();
  const settings = await settingsWindowOf(app.app);
  await expect(settings.getByRole("tab", { name: INTEGRATIONS_WORDS.title })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(settings.locator("[data-sign-in-step], [data-code-step]")).toHaveCount(0);
  expect(starts()).toHaveLength(0);
  expect(wakes()).toHaveLength(0);

  await settings.getByRole("button", { name: label, exact: true }).click();
  await expect(settings.locator("[data-code-step-code]")).toHaveText(STUB_USER_CODE, {
    timeout: 15_000,
  });
  expect(starts()).toHaveLength(1);
  // While this code is open the window's own sign-in chip is disabled: no second flow can start.
  await expect(settings.getByRole("button", { name: label, exact: true })).toBeDisabled();
  expect(starts()).toHaveLength(1);
  expect(wakes()).toHaveLength(0);
  // The wake the sign-in must send, scripted by its exact card and host: its outcome closes only
  // once the first mate answered it and its tool results came back.
  const cardId = (await page.evaluate(() => window.infinitary.cards.list())).find(
    (entry) => entry.title === title,
  )?.id;
  if (!cardId) throw new Error("the first mate's card is listed");
  const wakeFacts = {
    kind: "forge-sign-in" as const,
    host: "github.com",
    name: "GitHub",
    card: { id: cardId, title },
    actionLabel: label,
  };
  const wake = mockProvider.scriptFirstmateTurn(
    served({
      kind: "wake",
      origin: "agent",
      body: renderWake({ facts: wakeFacts }),
    }),
    [{ name: "crew_status", args: {} } as ScriptedCall],
  );
  // The setup turn that made the card is over before the wake is expected.
  await waitForFirstmateIdle(page);
  // The first mate's saved inbox, read only. Acknowledging a wake deletes its row and records its
  // identity in `inbox_acks`, so this exact wake is acknowledged once its identity is recorded there
  // and no live row carries it.
  const identity = wakeIdentity({ facts: wakeFacts }, "agent");
  const rowsOf = (table: "inbox" | "inbox_acks") =>
    readSavedData(
      app.userDataDir,
      (db) =>
        (
          db
            .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE recipient = ? AND content_hash = ?`)
            .get("firstmate", identity) as { n: number }
        ).n,
    );
  expect([rowsOf("inbox"), rowsOf("inbox_acks")]).toEqual([0, 0]);
  stub.device.approve();
  await expect
    .poll(
      () =>
        page.evaluate(async () =>
          (await window.infinitary.forges.list()).signIns.map((signIn): [string, string] => [
            signIn.host,
            signIn.state,
          ]),
        ),
      { timeout: 15_000 },
    )
    .toEqual([["github.com", "ok"]]);
  await expect.poll(() => wakes().length, { timeout: 30_000 }).toBe(1);
  // Settled: the first mate answered that exact wake, its turn is over, and nothing repeats it.
  await expect.poll(() => wake.outcome().state, { timeout: 30_000 }).toBe("closed");
  // The host acknowledged this exact wake: its identity is recorded and no live row carries it.
  await expect
    .poll(() => [rowsOf("inbox"), rowsOf("inbox_acks")], { timeout: 30_000 })
    .toEqual([0, 1]);
  await waitForFirstmateIdle(page);
  expect([rowsOf("inbox"), rowsOf("inbox_acks")]).toEqual([0, 1]);
  expect(wakes()).toHaveLength(1);
  expect(starts()).toHaveLength(1);
  await closeSettingsWindow(app.app, settings);
});
