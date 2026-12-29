import type { BatchChange } from "@shared/batches";
import { expect, it } from "vitest";
import { setup } from "../../../tests/helpers/batchesHarness";
import { countOwn, emptyTally } from "../forge/callOwners";

// Intent: INF-21726's approved plan, part 3, "each hour's line in the app's call log also say how
// many calls ... the batch line ... made", since INF-18531 could not trace 27% of a day's calls.
// The project and its host are `batchesHarness.ts`.

const PARSER: BatchChange = {
  taskId: "t-parser",
  branch: "inf/parser-dates",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "- Dates with a time zone are read as written.",
  at: 1_000,
};

it("counts what a pass asks the host as the batch line's, and nothing after it", async () => {
  const home = setup();
  home.approve(PARSER);
  await home.pass();
  const tally = emptyTally();
  // Work the pass sets off keeps its async context after the pass has settled.
  let settle = () => {};
  const settled = new Promise<void>((done) => {
    settle = done;
  });
  let after = Promise.resolve();
  home.host.duringPull = () => {
    countOwn(tally);
    after = settled.then(() => countOwn(tally));
  };
  await home.pass();
  expect(tally).toMatchObject({ batchLine: 1, app: 0 });
  settle();
  await after;
  expect(tally).toMatchObject({ batchLine: 1, app: 1 });
});
