import { userTextOf } from "@shared/servedFrame";
import type { TaskTimeSpan } from "@shared/taskTime";
import { CLIENT_INTERRUPT_NOTICE, timeOf } from "../storage/sessionReader";
import type { TaskRecord } from "../storage/taskRecords";
import type { FollowedSession } from "./crewTranscript";

type JsonRecord = Record<string, unknown>;

/** How many session files' turns are kept at once, the least recently read let go first. */
const SPANS_KEPT_MAX = 64;

/**
 * A crewmate's turns, read from the sessions the app keeps for its task
 * (docs/task-record.md, "Where a task's time went"): each runs from a
 * message the crewmate was sent to the last line of the conversation before
 * the next one. The client's interrupt notice is nobody's message, so it
 * starts no turn. A line with no time of its own takes the newest time read
 * before it.
 */
export function turnSpansOf(entries: readonly JsonRecord[]): TaskTimeSpan[] {
  const spans: TaskTimeSpan[] = [];
  let open: TaskTimeSpan | null = null;
  let clock = 0;
  for (const entry of entries) {
    const at = timeOf(entry) ?? clock;
    clock = Math.max(clock, at);
    if (entry.type === "compaction") {
      if (open) open.to = Math.max(open.to, at);
      continue;
    }
    if (entry.type !== "message") continue;
    const message = entry.message as JsonRecord | undefined;
    if (!message) continue;
    if (message.role === "user") {
      const text = userTextOf(message.content).trim();
      if (CLIENT_INTERRUPT_NOTICE.test(text)) {
        if (open) open.to = Math.max(open.to, at);
        continue;
      }
      if (open) spans.push(open);
      open = { from: at, to: at };
      continue;
    }
    if (open) open.to = Math.max(open.to, at);
  }
  if (open) spans.push(open);
  return spans.filter((span) => span.from > 0);
}

/**
 * Every turn a task's crewmate took, across its kept sessions, oldest first.
 * The sessions come from the transcript reader's followers
 * (`CrewTranscripts.sessions`), so no second copy of their entries is held;
 * only each file's turns are kept, worked out again when its generation moves.
 */
export class CrewTurnSpans {
  private readonly kept = new Map<string, { generation: number; spans: TaskTimeSpan[] }>();

  constructor(private readonly sessions: (task: TaskRecord) => readonly FollowedSession[]) {}

  of(task: TaskRecord): TaskTimeSpan[] {
    return this.sessions(task)
      .flatMap((session) => this.read(session))
      .sort((a, b) => a.from - b.from);
  }

  private read({ path, entries, generation }: FollowedSession): TaskTimeSpan[] {
    let kept = this.kept.get(path);
    if (kept) this.kept.delete(path);
    if (!kept || kept.generation !== generation) kept = { generation, spans: turnSpansOf(entries) };
    this.kept.set(path, kept);
    if (this.kept.size > SPANS_KEPT_MAX) {
      const oldest = this.kept.keys().next().value;
      if (oldest !== undefined) this.kept.delete(oldest);
    }
    return kept.spans;
  }
}
