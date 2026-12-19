import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { TaskStore } from "../../src/core/storage/taskRecords";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { seedGitHubSignIn, startGitHubStub } from "./githubStub";
import { launchApp, SHORT_TICK } from "./launch";
import { SPAWN_PROMPT_MARKER } from "./mockProvider";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { expandDock, nowFrame, nowRow, nowRowGroup } from "./rails";
import { readSavedData } from "./savedData";
import {
  GITHUB_CHANGE_PROMPT_MARKER,
  githubChange,
  MOCK_GITHUB_CHANGE,
} from "./scenarios/githubChange";
import { reviewerReply } from "./scenarios/reviewerReply";
import { expectNoCard, shownCard } from "./stack";
import { pressKey } from "./windowKeys";

/**
 * Where Tasks lists a kept merge the host holds for a review (INA-101's
 * outside-only choice, INA-112's finding). Seeded through the app's real
 * flow, as review-draft.spec.ts does: a draft the host holds for Alice's
 * required approval, sent for review by the captain's click.
 * Completion: with the approval required, the task's row lists in the folded
 * Waiting on others group with Alice's name as its word; once the stand-in
 * reports her changes request and the app starts again, the row lists in
 * Working, still naming her, and no Waiting on others header remains.
 * Data: a bare repository and a GitHub stand-in here. Platforms: any.
 * Shared resources: the app, a local git and the stand-in's port.
 */

const git = (...args: string[]) => execFileSync("git", args, { stdio: "pipe" }).toString().trim();

/** A direct-pr project whose origin, through git's `insteadOf`, is a bare repository here. */
function seedPushedProject(userDataDir: string, name: string, origin: string, autonomy = false) {
  const bare = join(userDataDir, `${name}.git`);
  git("init", "--bare", "--initial-branch=main", bare);
  const dir = join(userDataDir, name);
  git("init", "--initial-branch=main", dir);
  git("-C", dir, "config", "user.name", "Test");
  git("-C", dir, "config", "user.email", "test@localhost");
  git("-C", dir, "commit", "--allow-empty", "-m", "chore: seed the project");
  git("-C", dir, "remote", "add", "origin", origin);
  git("-C", dir, "config", `url.${bare}.insteadOf`, origin);
  git("-C", dir, "push", "origin", "HEAD:refs/heads/main");
  git("-C", dir, "fetch", "origin");
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: `repo-${name}`,
    path: dir,
    name,
    setupKind: "clone",
    origin,
    runsOn: null,
    delivery: "direct-pr",
    rigor: "quick",
    autonomy,
    addedAt: 1,
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  return { bare, head: (branch: string) => git("-C", bare, "rev-parse", `refs/heads/${branch}`) };
}

async function send(page: Page, text: string) {
  const input = promptInput(page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

async function taskOf(page: Page, title: string) {
  const task = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
    (row) => row.title === title,
  );
  if (!task) throw new Error(`No task titled "${title}"`);
  return task;
}

test("a kept merge held by a required approval folds into Waiting on others, and one held by a changes request stays in Working (INA-101, INA-112)", async () => {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-review-hold-placement-");
  const project = seedPushedProject(
    userDataDir,
    "meterlab",
    "https://github.com/octo/meterlab.git",
  );
  seedGitHubSignIn(userDataDir);
  const github = await startGitHubStub();
  github.headOf(project.head);
  github.onPutIn((sha) => git("-C", project.bare, "update-ref", "refs/heads/main", sha));
  github.setRulesets([
    {
      id: 7,
      name: "main",
      bypass: "never",
      rules: [{ type: "pull_request", parameters: { required_approving_review_count: 1 } }],
    },
  ]);
  github.setOpenedReview({ decision: "REVIEW_REQUIRED", requested: [{ login: "alice" }] });
  const scenarios = [reviewerReply, githubChange];
  const launch = () =>
    launchApp({
      withMockProvider: true,
      scenarios,
      userDataDir,
      env: { ...github.env, ...SHORT_TICK },
    });
  let launched = await launch();
  try {
    const title = `meterlab ${GITHUB_CHANGE_PROMPT_MARKER}`;
    await send(launched.page, `${SPAWN_PROMPT_MARKER} ${title}`);
    const card = shownCard(launched.page, MOCK_GITHUB_CHANGE.title);
    await expect(card).toBeVisible({ timeout: 45_000 });
    const task = await taskOf(launched.page, title);
    const button = launched.page.getByRole("button", {
      name: m.mergeButtonSendForReview(),
      exact: true,
    });
    await expect(button).toBeVisible({ timeout: 30_000 });
    // The click readies the draft and keeps the approval waiting on Alice's review.
    await pressKey(button, "Enter");
    await expectNoCard(launched.page, MOCK_GITHUB_CHANGE.title);
    await expect
      .poll(() => readSavedData(userDataDir, (db) => new TaskStore(db).get(task.id)?.delivery), {
        timeout: 30_000,
      })
      .toMatchObject({ mergeAuthorization: { status: "standing", waiting: { on: "review" } } });
    await expandDock(launched.page, "now");
    const reviewer = async (page: Page) => nowRow(page, task.key).locator("[data-now-word]");
    // A required approval waits on its reviewers alone: it rests in the folded group, naming them.
    const header = nowFrame(launched.page).locator('[data-now-group-header="others"]');
    await expect(header).toHaveAttribute("aria-expanded", "false", { timeout: 30_000 });
    await pressKey(header, "ArrowRight");
    await expect
      .poll(() => nowRowGroup(launched.page, task.key), { timeout: 30_000 })
      .toBe("others");
    await expect(await reviewer(launched.page)).toHaveAttribute("data-now-word", /alice/);

    // Alice asks for changes. The kept merge reads the review again at start.
    github.setReview(100, { decision: "CHANGES_REQUESTED", changesBy: ["alice"] });
    await launched.close();
    launched = await launch();
    await expandDock(launched.page, "now");
    // A changes request can need the crew or the captain: it stays in Working, still naming her.
    await expect
      .poll(() => nowRowGroup(launched.page, task.key), { timeout: 60_000 })
      .toBe("working");
    await expect(await reviewer(launched.page)).toHaveAttribute("data-now-word", /alice/);
    await expect(nowFrame(launched.page).locator('[data-now-group-header="others"]')).toHaveCount(
      0,
    );
    expect(github.merges()).toEqual([]);
  } finally {
    await launched.close();
    await github.close();
  }
});
