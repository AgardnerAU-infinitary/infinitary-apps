import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { TaskRecord } from "../storage/taskRecords";
import { CrewTranscripts } from "./crewTranscript";
import { CrewTurnSpans, turnSpansOf } from "./crewTurnSpans";

// The plan for outside request #457, part time-on-record: the Working lane
// is the crewmate's turns, read from the sessions the app keeps for its
// task: each from a message the crewmate was sent to the last line before
// the next one.

const T0 = Date.parse("2026-11-02T17:00:00.000Z");
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

const sent = (seconds: number, text: string) => ({
  type: "message",
  timestamp: iso(seconds),
  message: { role: "user", content: [{ type: "text", text }] },
});
const said = (seconds: number | undefined, text: string) => ({
  type: "message",
  ...(seconds === undefined ? {} : { timestamp: iso(seconds) }),
  message: { role: "assistant", content: [{ type: "text", text }] },
});
const toolResult = (seconds: number) => ({
  type: "message",
  timestamp: iso(seconds),
  message: {
    role: "toolResult",
    toolCallId: "c1",
    toolName: "bash",
    content: [{ type: "text", text: "ok" }],
  },
});

const span = (from: number, to: number) => ({ from: T0 + from * 1000, to: T0 + to * 1000 });

describe("a crewmate's turns", () => {
  it("runs each turn from the message sent to the last line before the next one", () => {
    const lines = [
      { type: "session", version: 3, id: "pi-harbour", cwd: "/work/harbour" },
      sent(0, "Chart the harbour's soundings."),
      said(30, "Reading the survey."),
      toolResult(95),
      said(120, "Charted."),
      sent(600, "Use the lowest astronomical tide."),
      said(660, "Switched the datum."),
    ];
    expect(turnSpansOf(lines)).toEqual([span(0, 120), span(600, 660)]);
  });

  it("starts no turn on the client's interrupt notice, and a line with no time takes the time before it", () => {
    const lines = [
      sent(0, "Chart the harbour's soundings."),
      said(40, "Reading the survey."),
      sent(50, "[Request interrupted by user]"),
      said(undefined, "Stopped."),
      { type: "compaction", timestamp: iso(70), summary: "Charting the harbour." },
      said(90, "Carrying on."),
    ];
    expect(turnSpansOf(lines)).toEqual([span(0, 90)]);
  });

  it("reads every kept session of the task, oldest turn first", () => {
    const root = scratchDir("infinitary-crew-turns-");
    const dir = join(root, "harbour", "sessions");
    mkdirSync(dir, { recursive: true });
    const write = (name: string, lines: Record<string, unknown>[]) =>
      writeFileSync(join(dir, name), `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    write("2026-11-02T17-10-00-000Z_pi-later.jsonl", [
      { type: "session", version: 3, id: "pi-later", cwd: "/work/harbour" },
      sent(600, "Use the lowest astronomical tide."),
      said(660, "Switched the datum."),
    ]);
    write("2026-11-02T17-00-00-000Z_pi-first.jsonl", [
      { type: "session", version: 3, id: "pi-first", cwd: "/work/harbour" },
      sent(0, "Chart the harbour's soundings."),
      said(120, "Charted."),
    ]);
    const transcripts = new CrewTranscripts({ recordDirOf: (id) => join(root, id, "sessions") });
    const turns = new CrewTurnSpans((task) => transcripts.sessions(task));
    const task = { id: "harbour" } as TaskRecord;
    expect(turns.of(task)).toEqual([span(0, 120), span(600, 660)]);
    // The session grows; the next read follows it.
    appendFileSync(
      join(dir, "2026-11-02T17-10-00-000Z_pi-later.jsonl"),
      `${JSON.stringify(said(700, "Done."))}\n`,
    );
    expect(turns.of(task)).toEqual([span(0, 120), span(600, 700)]);
  });
});
