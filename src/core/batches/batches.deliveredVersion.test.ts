import { expect, it, vi } from "vitest";
import { passed, REPO, setup } from "../../../tests/helpers/batchesHarness";
import { ForgeError } from "../forge";

const deliveredHead = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
const approvedChange = {
  taskId: "date-parser",
  branch: "inf/date-parser",
  head: "5f0c2a9e41b7d3c8a6e2f9b0d4c1a7e3b8f6d2c0",
  title: "fix(parser): read dates with a time zone",
  body: "Dates with a time zone are read as written.",
  at: 1000,
};

// Intent: the approved receipt repair requires the delivered source version to match
// the approved batch before its tasks receive successful delivery records.
it.each([
  { name: "a different source version in the merge answer", reportHead: true, readableHead: true },
  { name: "a different source version in readback", reportHead: false, readableHead: true },
  { name: "no identifiable delivered source version", reportHead: false, readableHead: false },
])("does not settle approved members after $name", async ({ reportHead, readableHead }) => {
  const home = setup();
  await home.approve(approvedChange);
  await home.pass();
  const approved = home.open();
  const putIn = home.forge.putIn.bind(home.forge);
  vi.spyOn(home.forge, "putIn").mockImplementation(async (change, head, way) => {
    const pull = home.host.pulls.get(change.number as number);
    if (!pull) throw new Error("The batch pull request is missing");
    home.host.carried.set(deliveredHead, [
      { sha: deliveredHead, title: "fix(parser): handle a different date format" },
    ]);
    home.host.branches.set(approved.branch, deliveredHead);
    pull.head = deliveredHead;
    const result = await putIn(change, head, way);
    return reportHead ? { ...result, mergedHead: deliveredHead } : result;
  });
  const readPull = home.forge.pull?.bind(home.forge);
  if (!readPull) throw new Error("The host must support pull-request readback");
  vi.spyOn(home.forge, "pull").mockImplementation(async (number) => {
    const pull = await readPull(number);
    return pull.merged && !readableHead ? { ...pull, headSha: "" } : pull;
  });
  home.host.report([passed("build")]);
  home.host.ready("clean");
  await home.pass();

  expect(home.host.merges).toHaveLength(1);
  expect(home.record().receipts).toEqual([]);
  expect(home.heard.settled).toEqual([]);
  expect(home.heard.landedReads).toBe(0);
  expect(home.host.branches.has(approved.branch)).toBe(true);
  await home.pass();
  await home.restart();
  expect(home.record().receipts).toEqual([]);
  expect(home.heard.settled).toEqual([]);
  expect(home.host.merges).toHaveLength(1);
});

// Intent: the receipt repair's independent review requires a successful write to
// remain read-only until its source version is confirmed, even across a restart.
it.each(["open", "closed", "unreadable"] as const)(
  "keeps a successful write read-only after %s readbacks",
  async (reading) => {
    const home = setup();
    await home.approve(approvedChange);
    await home.pass();
    const approved = home.open();
    const putIn = home.forge.putIn.bind(home.forge);
    const readPull = home.forge.pull?.bind(home.forge);
    if (!readPull) throw new Error("The host must support pull-request readback");
    let sent = false;
    vi.spyOn(home.forge, "putIn").mockImplementation(async (...args) => {
      const result = await putIn(...args);
      sent = true;
      return result;
    });
    vi.spyOn(home.forge, "pull").mockImplementation(async (number) => {
      const pull = await readPull(number);
      if (!sent) return pull;
      if (reading === "unreadable") throw new ForgeError("transient", "Readback is unavailable");
      return { ...pull, state: reading, merged: false };
    });
    home.host.report([passed("build")]);
    home.host.ready("clean");
    await home.pass();
    await home.pass();
    expect(home.open().hold).toBeUndefined();
    await home.restart();
    await home.batches.answer(REPO, { action: "try-again", head: approved.head });
    expect(home.open().branch).toBe(approved.branch);
    expect(home.heard.pushes).toHaveLength(1);
    expect(home.record().receipts).toEqual([]);
    expect(home.heard.settled).toEqual([]);
    expect(home.host.merges).toHaveLength(1);
  },
);

// Intent: the same review requires the already reported endpoint and squash
// choice to survive delayed confirmation, independently of later merge settings.
it("keeps the reported squash receipt and credit endpoint through delayed confirmation", async () => {
  const home = setup({ squash: true, rebase: false, merge: false });
  await home.approve(approvedChange);
  await home.pass();
  const putIn = home.forge.putIn.bind(home.forge);
  const readPull = home.forge.pull?.bind(home.forge);
  if (!readPull) throw new Error("The host must support pull-request readback");
  let sent = false;
  let delayed = true;
  vi.spyOn(home.forge, "putIn").mockImplementation(async (...args) => {
    const result = await putIn(...args);
    sent = true;
    return result;
  });
  vi.spyOn(home.forge, "pull").mockImplementation(async (number) => {
    const pull = await readPull(number);
    if (!sent) return pull;
    return delayed ? { ...pull, state: "open", merged: false } : { ...pull, mergedSha: undefined };
  });
  home.host.report([passed("build")]);
  home.host.ready("clean");
  await home.pass();
  const actualMerge = home.host.main.at(-1)?.sha;
  expect(actualMerge).toBeTypeOf("string");
  home.host.ways = { squash: false, rebase: true, merge: true };
  await home.restart();
  expect(home.record().receipts).toEqual([]);
  delayed = false;
  await home.pass();
  expect(home.record().receipts).toEqual([
    expect.objectContaining({ taskId: approvedChange.taskId, sha: actualMerge }),
  ]);
  expect(home.heard.creditMerged).toEqual([actualMerge]);
  expect(home.heard.landedReads).toBe(0);
  expect(home.heard.settled).toEqual([[approvedChange.taskId]]);
  expect(home.host.merges).toHaveLength(1);
});
