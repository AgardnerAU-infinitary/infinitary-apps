import { readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AttachmentRef } from "@shared/attachments";
import { replyWithSettings } from "@shared/cardAnswerLines";
import type { Card } from "@shared/cards";
import type { ConversationRound } from "@shared/conversation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { pngImage } from "../../../tests/helpers/images";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { attachmentPath, initAttachmentsDir, keepImages } from "../attachments";
import { CardService } from "../orchestrator/cardService";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { CardStore } from "./cardStore";
import { readConversation } from "./conversationRead";
import { readSentPicture } from "./sentPictureRead";

/**
 * Intent: INF-6337's approved plan, "a thread that has everything the user
 * directly interacted with - their own prompts, first mate's response,
 * cards they interacted". The rounds are written by their real owners -
 * the capture side for messages, the card service for presses and lines -
 * into one migrated database, and read back through the conversation's read.
 */
function fixture() {
  const db = freshDatabase();
  let clock = Date.UTC(2026, 10, 23, 18);
  const tick = () => {
    clock += 1_000;
    vi.setSystemTime(clock);
    return clock;
  };
  const tasks = new TaskService({ db, strict: true, now: () => clock });
  const cards = new CardService({
    now: () => clock,
    tasks,
    cardStore: new CardStore(db),
    syncCaptainGate: () => {},
    closeAnsweredTask: () => false,
    settleFacts: () => undefined,
    followupNotice: () => undefined,
    broadcastCrewCounts: () => {},
    broadcastEvent: () => {},
    broadcastCards: () => {},
    broadcastThread: () => {},
  });
  seedTask(tasks, { id: "panel", title: "Chart the backlog", status: "running" });
  const message = (id: string, text: string, reply?: string) => {
    tasks.capture.openAsk({ id, text, at: tick() });
    if (reply) tasks.capture.setAskReply(id, { text: reply });
  };
  const crewCard = (id: string, title: string): Card => {
    tick();
    const emitted = cards.emitCrewmateCard(
      "panel",
      {
        id,
        title,
        body: "<p>A panel that charts the backlog.</p>",
        actions: [
          { id: "build", label: "Approve and build", default: true },
          { id: "defer", label: "Save and defer" },
        ],
      },
      "model",
    );
    cards.closeOut({ kind: "crewmate", taskId: "panel" }, "report");
    return cards.shown(emitted) as Card;
  };
  return { db, cards, tasks, message, crewCard, tick };
}

const summary = (round: ConversationRound) =>
  round.kind === "message"
    ? `message ${round.you} -> ${round.reply?.text ?? "none"}`
    : round.kind === "choice"
      ? `choice ${round.card.title}: ${round.label}`
      : `reply ${round.card.title}: ${round.you} -> ${round.answer?.text ?? "none"}`;

describe("the conversation's read", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("merges messages, the captain's own presses and lines under cards, newest first", () => {
    const { db, cards, message, crewCard, tick } = fixture();
    message("ask-1", "can a panel track my backlog?", "Yes. I started a plan for it.");
    const plan = crewCard("plan", "A panel that charts your backlog");
    tick();
    cards.resolve(plan, "build", "build");
    // A card's own script choosing is not the captain's act.
    const scripted = crewCard("scripted", "A choice the card made itself");
    tick();
    cards.resolve(scripted, "defer", "defer", undefined, "crewmate");
    const asked = crewCard("asked", "Which chart reads best?");
    tick();
    cards.addMessage(asked.id, "captain", "use bars, not lines");
    tick();
    cards.addMessage(asked.id, "crewmate", "Bars it is.");
    // Got it on a note is a press of the note's own button.
    tick();
    const noteId = cards.addFirstmateCard({
      title: "Reminder set",
      body: "<p>Friday.</p>",
      actions: [],
    });
    tick();
    expect(cards.pressNote(cards.shown(noteId) as Card)).toBe("got-it");

    const page = readConversation(db);
    expect(page.more).toBe(false);
    expect(page.rounds.map(summary)).toEqual([
      "choice Reminder set: Got it",
      "reply Which chart reads best?: use bars, not lines -> Bars it is.",
      "choice A panel that charts your backlog: Approve and build",
      "message can a panel track my backlog? -> Yes. I started a plan for it.",
    ]);
    expect(page.rounds[1]).toMatchObject({ card: { id: asked.id, taskKey: expect.any(String) } });
    expect(page.rounds[2]).toMatchObject({ card: { presentation: "decision" } });
    expect(page.rounds[0]).toMatchObject({ card: { presentation: "note" } });
  });

  it("draws a line typed under the first mate's own card once, with its card and answer", () => {
    const { db, cards, tasks, tick } = fixture();
    tick();
    const id = cards.addFirstmateCard({
      title: "Your reminders",
      body: "<p>One reminder on Friday.</p>",
      actions: [],
    });
    tick();
    const line = cards.addMessage(id, "captain", "move it to Monday");
    tasks.capture.openAsk({
      id: "under-card",
      text: "move it to Monday",
      at: line.at,
      typedUnder: { cardId: id, line: line.id },
    });
    tasks.capture.setAskReply("under-card", { text: "Moved to Monday." });
    tick();
    cards.addMessage(id, "firstmate", "Moved to Monday at 9:00 AM.");

    const { rounds } = readConversation(db);
    expect(rounds).toHaveLength(1);
    expect(rounds[0]).toMatchObject({
      kind: "reply",
      card: { id, title: "Your reminders", presentation: "note" },
      you: "move it to Monday",
      answer: { who: "firstmate", text: "Moved to Monday at 9:00 AM." },
      reply: { text: "Moved to Monday." },
    });
  });

  it("gives two lines in a row under one card only the answer that followed each", () => {
    const { db, cards, crewCard, tick } = fixture();
    const asked = crewCard("asked", "Which chart reads best?");
    tick();
    cards.addMessage(asked.id, "captain", "use bars");
    tick();
    cards.addMessage(asked.id, "captain", "and a weekly scale");
    tick();
    cards.addMessage(asked.id, "crewmate", "Bars, weekly.");

    expect(readConversation(db).rounds.map(summary)).toEqual([
      "reply Which chart reads best?: and a weekly scale -> Bars, weekly.",
      "reply Which chart reads best?: use bars -> none",
    ]);
  });

  it("pages back from a cursor with no round twice and none skipped", () => {
    const { db, message } = fixture();
    for (let n = 1; n <= 35; n += 1) message(`ask-${String(n).padStart(2, "0")}`, `message ${n}`);

    const first = readConversation(db);
    expect(first.rounds).toHaveLength(30);
    expect(first.more).toBe(true);
    const last = first.rounds.at(-1) as ConversationRound;
    const second = readConversation(db, { before: { at: last.at, id: last.id } });
    expect(second.more).toBe(false);
    const said = [...first.rounds, ...second.rounds].map((round) =>
      round.kind === "message" ? round.you : "",
    );
    expect(said).toEqual(Array.from({ length: 35 }, (_, i) => `message ${35 - i}`));
  });

  // INF-6763's approved plan, part 2: the conversation shows a taken-back
  // message marked, and a replacement as edited with the earlier words.
  it("marks a taken-back message and gives a replacement the words it replaced", () => {
    const { db, tasks, message, tick } = fixture();
    message("withdrawn", "delete the old logs");
    tasks.capture.takeBack("withdrawn");
    message("first", "rename the release channel");
    tasks.capture.openAsk({
      id: "second",
      text: "rename the beta channel instead",
      correctionOf: "first",
      at: tick(),
    });
    const [second, first, withdrawn] = readConversation(db).rounds;
    expect(second).toMatchObject({ you: "rename the beta channel instead" });
    expect(second).toHaveProperty("replaces", "rename the release channel");
    expect(second).not.toHaveProperty("takenBack");
    expect(first).toMatchObject({ you: "rename the release channel", takenBack: true });
    expect(first).not.toHaveProperty("replaces");
    expect(withdrawn).toMatchObject({ you: "delete the old logs", takenBack: true });
  });

  // Intent: the captain asked to open a picture he sent in the chat again (INA-18 part 1).
  describe("pictures the captain sent", () => {
    beforeEach(() => {
      initAttachmentsDir(scratchDir("sent-pictures"));
    });

    const kept = (id: string, name: string) => keepImages(id, [{ ...pngImage, name }]);

    it("names a message's pictures and a first-mate card line's, and reads their bytes", () => {
      const { db, cards, tasks, tick } = fixture();
      tasks.capture.openAsk({
        id: "with-picture",
        text: "is this the right one?",
        at: tick(),
        attachments: kept("with-picture-copy", "login.png"),
      });
      tasks.capture.openAsk({
        id: "picture-only",
        text: "",
        at: tick(),
        attachments: kept("picture-only-copy", "second.png"),
      });
      const card = cards.addFirstmateCard({
        title: "Your reminders",
        body: "<p>x</p>",
        actions: [],
      });
      tick();
      const line = cards.addMessage(card, "captain", "like this?\n[attached 1 picture: card.png]");
      tasks.capture.openAsk({
        id: "under-card",
        text: "like this?",
        at: line.at,
        typedUnder: { cardId: card, line: line.id },
        attachments: kept("under-card-copy", "card.png"),
      });
      const rounds = readConversation(db).rounds;
      const [reply, pictureOnly, message] = rounds;
      expect(message).toMatchObject({
        kind: "message",
        you: "is this the right one?",
        pictures: [{ n: 1, name: "login.png", mimeType: "image/png" }],
      });
      expect(pictureOnly).toMatchObject({
        you: "",
        pictures: [{ n: 1, name: "second.png" }],
      });
      expect(reply).toMatchObject({ kind: "reply", pictures: [{ n: 1, name: "card.png" }] });
      for (const round of [message, pictureOnly, reply] as ConversationRound[]) {
        expect(readSentPicture(db, { round: round.id, n: 1 })).toEqual({
          mimeType: "image/png",
          data: pngImage.data,
        });
      }
      // The card's own thread names the same copy through the line's link to its message.
      expect(readSentPicture(db, { cardId: card, line: line.id, n: 1 })?.data).toBe(pngImage.data);
      expect(new CardStore(db).messages(card).at(-1)).toMatchObject({
        pictures: [{ n: 1, name: "card.png" }],
        picturesLineAt: "like this?".length,
      });
    });

    it("answers null for an unknown line, a picture number it lacks, a missing copy and a changed copy", () => {
      const { db, tasks, tick } = fixture();
      const refs = kept("copy-folder", "login.png");
      tasks.capture.openAsk({ id: "m1", text: "look", at: tick(), attachments: refs });
      const [round] = readConversation(db).rounds;
      const id = round?.id ?? "";
      expect(readSentPicture(db, { round: id, n: 1 })).not.toBeNull();
      expect(readSentPicture(db, { round: id, n: 2 })).toBeNull();
      expect(readSentPicture(db, { round: "a:0000000000000009999", n: 1 })).toBeNull();
      expect(readSentPicture(db, { round: "../../etc/passwd", n: 1 })).toBeNull();
      expect(readSentPicture(db, { cardId: "nope", line: 1, n: 1 })).toBeNull();
      const file = attachmentPath(refs[0] as AttachmentRef);
      const bytes = readFileSync(file);
      // A copy of the same length with one byte changed: only the digest tells.
      const same = Buffer.from(bytes);
      same[same.length - 1] = (same[same.length - 1] ?? 0) ^ 0xff;
      writeFileSync(file, same);
      expect(same.length).toBe(bytes.length);
      expect(readSentPicture(db, { round: id, n: 1 })).toBeNull();
      writeFileSync(file, Buffer.concat([bytes, Buffer.from([0])]));
      expect(readSentPicture(db, { round: id, n: 1 })).toBeNull();
      rmSync(file);
      expect(readSentPicture(db, { round: id, n: 1 })).toBeNull();
    });

    it("names the pictures a pressed button carried, and reads their bytes", () => {
      const { db, cards, crewCard, tick } = fixture();
      const plan = crewCard("plan-with-picture", "A panel that charts your backlog");
      tick();
      cards.resolve(plan, "build", "build", undefined, "captain", {
        source: "chrome",
        carried: { pictures: kept("press-copy", "mock.png") },
      });
      const [press] = readConversation(db).rounds;
      expect(press).toMatchObject({
        kind: "choice",
        label: "Approve and build",
        pictures: [{ n: 1, name: "mock.png" }],
      });
      expect(readSentPicture(db, { round: press?.id ?? "", n: 1 })?.data).toBe(pngImage.data);
    });

    it("names a picture-only reply under a card with settings, takes the receipt off by its own boundary, and leaves an older glued one whole", () => {
      const { db, cards, crewCard, tick } = fixture();
      const card = crewCard("tone-card", "Pick a tone");
      // A setting whose own words look like a receipt must not be taken for one.
      const answers = [{ name: "[attached 1 picture: x.png]", values: ["calm"], changed: false }];
      const settings = replyWithSettings("", answers);
      const add = (text: string, name: string, withAnswers = true) => {
        tick();
        cards.addMessage(
          card.id,
          "captain",
          text,
          undefined,
          withAnswers ? answers : undefined,
          undefined,
          false,
          { pictures: kept(`copy-${name.replace(/[^a-z]/g, "")}-id`, name) },
        );
      };
      add(`${settings}\n[attached 1 picture: tone.png]`, "tone.png");
      add(`${settings}[attached 1 picture: old.png]`, "old.png");
      const odd = "[attached 1 picture: a.png].png";
      add(`see\n[attached 1 picture: ${odd}]`, odd, false);
      const lines = new CardStore(db).messages(card.id).filter((line) => line.who === "captain");
      const [now, older, named] = lines;
      expect(now).toMatchObject({
        pictures: [{ n: 1, name: "tone.png" }],
        answers: [{ name: "[attached 1 picture: x.png]" }],
        text: "[attached 1 picture: tone.png]",
        picturesLineAt: 0,
      });
      expect(older).toMatchObject({ pictures: [{ n: 1, name: "old.png" }] });
      expect(older).not.toHaveProperty("picturesLineAt");
      expect(older?.text).toBe(`${settings}[attached 1 picture: old.png]`);
      expect(named).toMatchObject({
        picturesLineAt: "see".length,
        pictures: [{ n: 1, name: odd }],
      });
    });

    it("leaves a message from before pictures were named reading as it did", () => {
      const { db, message } = fixture();
      message("old", "an older message");
      const [round] = readConversation(db).rounds;
      expect(round).not.toHaveProperty("pictures");
    });
  });
});
