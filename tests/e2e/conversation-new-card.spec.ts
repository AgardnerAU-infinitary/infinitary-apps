import { expect, test } from "@playwright/test";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import * as m from "../../src/shared/i18n/messages.generated";
import { scratchDir } from "../helpers/scratchDirs";
import { conversation } from "./lastTurn";
import { launchApp } from "./launch";
import { expectUpdateSeen, shownCard, stageAtRest } from "./stack";
import { focusOn } from "./windowKeys";

const shown = {
  title: "The setup guide outline is ready",
  body: "The outline covers account setup.",
};
const unread = {
  title: "The setup guide now covers Linux",
  body: "The Linux setup steps are published.",
};

// The captain reported that clicking New did nothing while Conversation was open.
// Two saved notes in an isolated desktop profile, with no account or model calls.
for (const input of ["click", "Enter"] as const) {
  // biome-ignore lint/correctness/noEmptyPattern: Playwright requires a destructured fixture signature.
  test(`the New badge opens an unread card from Conversation with ${input}`, async ({}) => {
    const userDataDir = scratchDir("infinitary-conversation-new-card-");
    const db = openDatabase(userDataDir);
    try {
      const cards = new CardStore(db);
      const now = Date.now();
      for (const [index, note] of [shown, unread].entries()) {
        cards.upsert({
          id: `setup-guide-${index}`,
          title: note.title,
          body: `<p>${note.body}</p>`,
          author: "firstmate",
          meta: "firstmate",
          priority: 20,
          status: "ready",
          actions: [],
          createdAt: now - (2 - index) * 60_000,
        });
      }
    } finally {
      db.close();
    }

    const { page, close } = await launchApp({ userDataDir });
    try {
      await shownCard(page, shown.title).locator("[data-card-title]").click();
      await expectUpdateSeen(page, "setup-guide-0");
      const pager = page.locator("[data-card-pager-lane]");
      const views = pager.locator("[data-card-view-switch]");
      const conversationView = views.getByRole("button", {
        name: m.shellConversationHeading(),
        exact: true,
      });
      await views.hover();
      await conversationView.click();
      await expect(conversation(page)).toBeVisible();
      await stageAtRest(page);
      const badge = pager
        .getByRole("status")
        .getByText(m.uiCardStackNew({ count: 1 }), { exact: true });
      if (input === "click") {
        await badge.click();
      } else {
        await expect(badge).toBeVisible();
        await focusOn(conversationView);
        await page.keyboard.press("Tab");
        await expect(
          pager.getByRole("button", { name: m.uiCardStackNew({ count: 1 }) }),
        ).toBeFocused();
        await page.keyboard.press("Enter");
      }
      await expect(shownCard(page, unread.title)).toBeVisible();
      await expect(conversation(page)).toHaveCount(0);
    } finally {
      await close();
    }
  });
}
