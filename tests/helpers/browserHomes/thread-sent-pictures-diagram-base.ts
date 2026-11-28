import { rmSync } from "node:fs";
import { join } from "node:path";
import { attachmentPath, initAttachmentsDir, keepImages } from "../../../src/core/attachments";
import { CardStore } from "../../../src/core/storage/cardStore";
import { openDatabase } from "../../../src/core/storage/db";
import { seedTask } from "../../../src/core/tasks/seedTask";
import { TaskService } from "../../../src/core/tasks/taskService";
import type { AttachmentRef } from "../../../src/shared/attachments";
import type { HomeRead } from "../browserFreshHome";
import { pngImage } from "../images";

const CARD_ID = "sent-pictures-diagram-card";
/** The task whose browser view the docked scenario opens beside the card (tests/browser/sentDiagramWindow.ts). */
const BROWSER_TASK = "browser-task-1";

type Input = { title: string; docked?: boolean };

/** The card's thread, and the two pictures its two captain lines name, read when the card shows. */
export const asked: HomeRead[] = [
  ["inf:cards:thread", [CARD_ID]],
  ["inf:conversation:picture", [{ cardId: CARD_ID, line: 1, n: 1 }]],
  ["inf:conversation:picture", [{ cardId: CARD_ID, line: 2, n: 1 }]],
];

/**
 * A crewmate's card with a diagram in its body and two captain lines that each carried a picture, as
 * a reply with pictures leaves them: the first line's copy is kept, the
 * second line's copy is gone from the computer.
 */
export default function seed(userDataDir: string, { title, docked }: Input): void {
  initAttachmentsDir(join(userDataDir, "attachments"));
  const db = openDatabase(userDataDir);
  try {
    if (docked)
      seedTask(new TaskService({ db, strict: true }), {
        id: BROWSER_TASK,
        title: "Check the login page",
        status: "queued",
        startPolicy: "on-request",
      });
    const cards = new CardStore(db);
    cards.upsert({
      id: CARD_ID,
      author: "firstmate",
      meta: "firstmate",
      priority: 30,
      title,
      body: `<p>Which of the two login screens do you mean?</p>
        <figure><svg id="diagram" viewBox="0 0 750 120" width="100%" role="img" aria-label="Two screens"><rect x="25" y="30" width="200" height="60" rx="8" fill="var(--bg-2)" stroke="var(--line-2)"/><text x="125" y="66" text-anchor="middle" fill="var(--fg-1)" font-size="14">Login</text></svg><figcaption>The two screens</figcaption></figure>`,
      status: "ready",
      createdAt: Date.now(),
      ...(docked
        ? {
            attachment: {
              kind: "browser" as const,
              label: "View",
              taskId: BROWSER_TASK,
              session: "session-1",
              generation: 1,
            },
          }
        : {}),
      actions: [
        { id: "first", label: "The first one" },
        { id: "second", label: "The second one", default: true },
      ],
    });
    const line = (text: string, name: string, pictures: AttachmentRef[]) =>
      cards.appendMessage({
        cardId: CARD_ID,
        who: "captain",
        text: `${text}\n[attached 1 picture: ${name}]`,
        pictures,
      });
    const kept = keepImages("sent-line-1", [{ ...pngImage, name: "login.png" }]);
    line("is this the one you mean?", "login.png", kept);
    const gone = keepImages("sent-line-2", [{ ...pngImage, name: "older.png" }]);
    line("or this one?", "older.png", gone);
    rmSync(attachmentPath(gone[0] as AttachmentRef));
  } finally {
    db.close();
  }
}
