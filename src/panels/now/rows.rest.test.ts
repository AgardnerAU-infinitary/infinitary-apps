import type { PanelTaskRow } from "@infinitary/contracts";
import { describe, expect, it } from "vitest";
import { board, noFilter, project, scratch, task } from "../../../tests/helpers/nowRows";
import { OPEN_BY_DEFAULT, PANEL_GROUPS, rowsOf, summaryOf, tagGroupsOf, wordOf } from "./rows";

// INF-7344's approved plan: a started task only someone outside can move
// lists last in Working under "waiting on others" and leaves its count, and
// the captain's words "waits on a clock should count. my own put off should
// not" put their own put-off under "put off by you" and keep a clock wait.
describe("tasks resting at the end of Working (INF-7344)", () => {
  type Posture = {
    state: "active" | "idle";
    reason: string;
    maintainers?: boolean;
    putOff?: "date" | "event" | "word";
    outside?: string;
    review?: { state: "required" | "changes"; who?: string };
  };
  const resting = (
    id: string,
    key: string,
    workPosture: Posture,
    more: Partial<PanelTaskRow> = {},
  ) => task({ id, key, createdAt: Number(key.slice(4)), ...more, ...({ workPosture } as object) });
  const tasks = [
    resting("maint", "FI3-31", { state: "idle", reason: "checks", maintainers: true }),
    resting("word", "FI3-32", { state: "idle", reason: "captain", putOff: "word" }),
    resting("caterer", "FI3-33", { state: "idle", reason: "inactive", outside: "the caterer" }),
    resting("clock", "FI3-34", { state: "idle", reason: "timed-wait", putOff: "date" }),
    resting("moving", "FI3-35", { state: "active", reason: "checks", maintainers: true }),
  ];
  // INA-101's accepted plan: waiting on others is its own group, folded below Queued.
  it("lists moving work, then put off by you, in Working and the rest in Waiting on others, each with who holds it", () => {
    const grouped = rowsOf(board({ tasks }), noFilter);
    expect(
      (grouped.get("working") ?? []).map((row) => [
        row.task.key,
        row.rest ?? null,
        wordOf(row.task),
      ]),
    ).toEqual([
      ["FI3-34", null, ""],
      ["FI3-35", null, "checks"],
      ["FI3-32", "you", "put off"],
    ]);
    expect(
      (grouped.get("others") ?? []).map((row) => [row.task.key, row.group, wordOf(row.task)]),
    ).toEqual([
      ["FI3-31", "others", "maintainers"],
      ["FI3-33", "others", "the caterer"],
    ]);
  });
  // INA-112's review: a changes request can need the crew or the captain, unlike a required approval.
  it("keeps a requested-changes wait in Working and a required approval in Waiting on others", () => {
    const reviews = [
      resting("req", "FI3-50", {
        state: "idle",
        reason: "checks",
        outside: "Dana",
        review: { state: "required", who: "Dana" },
      }),
      resting("chg", "FI3-51", {
        state: "idle",
        reason: "checks",
        outside: "Dana",
        review: { state: "changes", who: "Dana" },
      }),
    ];
    const grouped = rowsOf(board({ tasks: reviews }), noFilter);
    expect((grouped.get("working") ?? []).map((row) => row.task.key)).toEqual(["FI3-51"]);
    expect((grouped.get("others") ?? []).map((row) => row.task.key)).toEqual(["FI3-50"]);
  });
  it("lists the group between Queued and Backlog and gathers its rows under a tag after Working", () => {
    expect(PANEL_GROUPS.slice(PANEL_GROUPS.indexOf("queued"))).toEqual([
      "queued",
      "others",
      "backlog",
      "landed",
      "earlier",
    ]);
    expect(OPEN_BY_DEFAULT.has("others")).toBe(false);
    const grouped = rowsOf(board({ tasks }), noFilter);
    const project = { tags: [] } as Parameters<typeof tagGroupsOf>[1];
    const none = tagGroupsOf(grouped, project).find((one) => one.group === "tag:none");
    expect(none?.rows.map((row) => row.task.key)).toEqual([
      "FI3-34",
      "FI3-35",
      "FI3-32",
      "FI3-31",
      "FI3-33",
    ]);
  });
  it("keeps a tree with a moving part among moving work, and a resting tree's parts under its rest", () => {
    const parent = resting("parent", "FI3-40", {
      state: "idle",
      reason: "checks",
      maintainers: true,
    });
    const moving = resting(
      "part",
      "FI3-41",
      { state: "active", reason: "turn" },
      { parentId: "parent" },
    );
    const still = resting(
      "still",
      "FI3-42",
      { state: "idle", reason: "inactive", outside: "the printer" },
      { parentId: "parent" },
    );
    const mixed = rowsOf(board({ tasks: [parent, moving] }), noFilter);
    expect((mixed.get("working") ?? []).map((row) => [row.task.key, row.rest ?? null])).toEqual([
      ["FI3-40", null],
      ["FI3-41", null],
    ]);
    expect(mixed.has("others")).toBe(false);
    const whole = rowsOf(board({ tasks: [parent, still] }), noFilter);
    expect(whole.has("working")).toBe(false);
    expect((whole.get("others") ?? []).map((row) => [row.task.key, row.depth])).toEqual([
      ["FI3-40", 0],
      ["FI3-42", 1],
    ]);
  });
  it("moves an unstarted parent with its parts when every live part waits on others", () => {
    const parent = task({ id: "top", key: "FI3-50", status: "open", createdAt: 50 });
    const part = (id: string, key: string, workPosture: Posture) =>
      resting(id, key, workPosture, { parentId: "top" });
    const outside = { state: "idle", reason: "inactive", outside: "the printer" } as const;
    const held = rowsOf(
      board({ tasks: [parent, part("a", "FI3-51", outside), part("b", "FI3-52", outside)] }),
      noFilter,
    );
    expect(held.has("working")).toBe(false);
    expect((held.get("others") ?? []).map((row) => [row.task.key, row.depth])).toEqual([
      ["FI3-50", 0],
      ["FI3-51", 1],
      ["FI3-52", 1],
    ]);
    const active = { state: "active", reason: "turn" } as const;
    const mixed = rowsOf(
      board({ tasks: [parent, part("a", "FI3-51", outside), part("b", "FI3-52", active)] }),
      noFilter,
    );
    expect(mixed.has("others")).toBe(false);
    expect((mixed.get("working") ?? []).map((row) => row.task.key)).toEqual([
      "FI3-50",
      "FI3-51",
      "FI3-52",
    ]);
  });
  describe("a tree's whole live membership decides (INA-101: a mixed tree stays in Working)", () => {
    const outside = { state: "idle", reason: "inactive", outside: "the printer" } as const;
    const active = { state: "active", reason: "turn" } as const;
    const top = task({ id: "top", key: "FI3-60", status: "open", createdAt: 60 });
    const waiting = resting("a", "FI3-61", outside, { parentId: "top" });
    const keys = (rows: ReturnType<typeof rowsOf>, group: "working" | "others" | "waiting") =>
      (rows.get(group) ?? []).map((row) => row.task.key);
    it("keeps the tree in Working when a part is hidden by a search", () => {
      const moving = resting("b", "FI3-62", active, { parentId: "top" });
      const hidden = rowsOf(board({ tasks: [top, waiting, moving] }), {
        ...noFilter,
        query: "FI3-61",
      });
      expect(keys(hidden, "others")).toEqual([]);
      expect(keys(hidden, "working")).toEqual(["FI3-61"]);
    });
    it("keeps the tree in Working when a part is waiting on you in its own group", () => {
      const decision = resting("b", "FI3-62", active, { parentId: "top", waitingCardId: "card-1" });
      const rows = rowsOf(board({ tasks: [top, waiting, decision] }), noFilter);
      expect(keys(rows, "others")).toEqual([]);
      expect(keys(rows, "waiting")).toEqual(["FI3-62"]);
      expect(keys(rows, "working")).toEqual(["FI3-60", "FI3-61"]);
    });
    it("does not move a parent already handed to the first mate", () => {
      const handed = task({ id: "top", key: "FI3-60", status: "open", firstmate: "handed" });
      const rows = rowsOf(board({ tasks: [handed, waiting] }), noFilter);
      expect(keys(rows, "others")).toEqual([]);
      expect(keys(rows, "working")).toEqual(["FI3-60", "FI3-61"]);
    });
    it("does not move a parent whose start is under way or whose own decision waits for you", () => {
      const starting = task({
        id: "top",
        key: "FI3-60",
        status: "open",
        ...({ startAttempt: { phase: "preparing" } } as object),
      });
      const preparing = rowsOf(board({ tasks: [starting, waiting] }), noFilter);
      expect(keys(preparing, "others")).toEqual([]);
      expect(keys(preparing, "working")).toContain("FI3-61");
      const deciding = task({
        id: "top",
        key: "FI3-60",
        status: "open",
        waitingCardId: "card-2",
      });
      const decided = rowsOf(board({ tasks: [deciding, waiting] }), noFilter);
      expect(keys(decided, "others")).toEqual([]);
      expect(keys(decided, "working")).toEqual(["FI3-61"]);
      expect(keys(decided, "waiting")).toEqual(["FI3-60"]);
    });
    it("keeps the tree in Working when a part is waiting on you through a presented card or note", () => {
      const presented = resting("b", "FI3-62", outside, {
        parentId: "top",
        minimizedCardId: "card-3",
      });
      const answered = resting("c", "FI3-64", outside, { parentId: "top", answerNoteId: "note-1" });
      for (const part of [presented, answered]) {
        const rows = rowsOf(board({ tasks: [top, waiting, part] }), noFilter);
        expect(keys(rows, "others")).toEqual([]);
        expect(keys(rows, "waiting")).toEqual([part.key]);
        expect(keys(rows, "working")).toEqual(["FI3-60", "FI3-61"]);
      }
    });
    it("keeps the tree in Working when a part sent back to Backlog still carries its outside report", () => {
      const sentBack = resting("b", "FI3-62", outside, { parentId: "top", backlogSince: 5 });
      const rows = rowsOf(board({ tasks: [top, waiting, sentBack] }), noFilter);
      expect(keys(rows, "others")).toEqual([]);
      expect(keys(rows, "working")).toEqual(["FI3-60", "FI3-61", "FI3-62"]);
    });
    it("moves an all-outside tree even when a search hides one of its parts", () => {
      const second = resting("c", "FI3-64", outside, { parentId: "top" });
      const rows = rowsOf(board({ tasks: [top, waiting, second] }), {
        ...noFilter,
        query: "FI3-64",
      });
      expect(keys(rows, "others")).toEqual(["FI3-64"]);
      expect(keys(rows, "working")).toEqual([]);
    });
    it("keeps a put-off row's sub-line when a search hides its moving part", () => {
      const putOff = resting(
        "off",
        "FI3-63",
        { state: "idle", reason: "captain", putOff: "word" },
        { parentId: "top" },
      );
      const moving = resting("b", "FI3-62", active, { parentId: "off" });
      const rows = rowsOf(board({ tasks: [top, putOff, moving] }), {
        ...noFilter,
        query: "FI3-63",
      });
      expect((rows.get("working") ?? []).map((row) => [row.task.key, row.rest ?? null])).toEqual([
        ["FI3-63", "you"],
      ]);
    });
    it("lists a put-off event's outside owner in Waiting on others with its word", () => {
      const event = resting("ev", "FI3-64", {
        state: "idle",
        reason: "inactive",
        putOff: "event",
        outside: "gmail",
      });
      const rows = rowsOf(board({ tasks: [event] }), noFilter);
      expect((rows.get("others") ?? []).map((row) => [row.task.key, wordOf(row.task)])).toEqual([
        ["FI3-64", "gmail"],
      ]);
    });
  });
  it("lists the board and the phone's way when the panel's own group is off: rests stay in Working, no inheritance", () => {
    const outside = { state: "idle", reason: "inactive", outside: "the printer" } as const;
    const top = task({ id: "top", key: "FI3-70", status: "open", createdAt: 70 });
    const part = resting("a", "FI3-71", outside, { parentId: "top" });
    const grouped = rowsOf(board({ tasks: [top, part, ...tasks] }), noFilter, {
      othersGroup: false,
    });
    expect(grouped.has("others")).toBe(false);
    expect((grouped.get("working") ?? []).map((row) => [row.task.key, row.rest ?? null])).toEqual([
      ["FI3-34", null],
      ["FI3-35", null],
      ["FI3-70", null],
      ["FI3-71", null],
      ["FI3-31", "others"],
      ["FI3-33", "others"],
      ["FI3-32", "you"],
    ]);
  });
  // INF-9261 keeps the clock wait counted, as idle beside a running check (the captain's "cyan the rest").
  it("leaves resting tasks out of the collapsed list's counts, a clock wait counted as idle", () => {
    expect(summaryOf(board({ tasks }))).toEqual([
      { text: "0 waiting" },
      { text: "0 working" },
      { text: "2 idle" },
    ]);
  });
});
