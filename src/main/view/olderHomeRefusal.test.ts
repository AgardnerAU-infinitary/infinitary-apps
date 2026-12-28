import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it } from "vitest";
import { refusedForOlderHome } from "./olderHomeRefusal";

/**
 * docs/project-marks.md: a home on an older version keeps no mark, so a
 * color or emoji chosen from another computer says to update that one
 * instead of vanishing. A home that has the change is sent it.
 */
it("says to update a home that keeps no project marks, and lets the change go to one that does", () => {
  const ask = (homeChanges: string[] | null) =>
    refusedForOlderHome(
      "inf:projects:mark",
      [{ projectId: "p-1", color: "teal" }],
      { homeVersion: PROTOCOL_VERSION, homeChanges },
      () => "Studio",
    );
  for (const older of [null, [], ["paired-project-edits"]])
    expect(() => ask(older)).toThrow("before changing a project's color or emoji");
  expect(ask(["paired-project-edits", "project-marks"])).toBeUndefined();
});
