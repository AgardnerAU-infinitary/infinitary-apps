import { PROTOCOL_VERSION } from "@shared/ipc";
import { expect, it } from "vitest";
import { refusedForOlderHome } from "./olderHomeRefusal";

/**
 * docs/project-focus.md, "Inactive projects": a home on an older version
 * keeps no inactive projects, so a move asked from another computer says to
 * update that one. A home that has the change is sent the move.
 */
it("says to update a home that keeps no inactive projects, and lets the move go to one that does", () => {
  const ask = (homeChanges: string[] | null) =>
    refusedForOlderHome(
      "inf:projects:inactive",
      ["p-1", true],
      { homeVersion: PROTOCOL_VERSION, homeChanges },
      () => "Studio",
    );
  for (const older of [null, [], ["paired-project-edits"]])
    expect(() => ask(older)).toThrow("before moving a project to Inactive or back");
  expect(ask(["paired-project-edits", "inactive-projects"])).toBeUndefined();
});
