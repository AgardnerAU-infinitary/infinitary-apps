import { expect, it, vi } from "vitest";
import { AT, change, host, PARSER, run, write } from "../../../tests/helpers/combineHost";
import { combine, landedCommits, pushBatch } from "./combine";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Intent: the approved receipt repair forbids guessing rewritten member commits
// from a later default-branch tip when the host supplied no delivery endpoint.
it("does not assign a later same-title commit without the host's merge endpoint", async () => {
  const at = host();
  const combined = await combine({
    repoDir: at.home,
    defaultBranch: "main",
    changes: [change(at, PARSER)],
    at: AT,
  });
  await pushBatch({
    repoDir: at.home,
    branch: "infinitary-batch/receipt",
    head: combined.head,
    expected: null,
  });
  run(at.work, "fetch", "--quiet", "origin");
  run(at.work, "checkout", "--quiet", "-B", "main", "origin/main");
  write(at.work, "README.md", "# Meter\n");
  run(at.work, "add", "-A");
  run(at.work, "commit", "-m", "docs: add a readme");
  run(at.work, "checkout", "--quiet", "-B", "rebased", "origin/infinitary-batch/receipt");
  run(at.work, "rebase", "--quiet", "main");
  const delivered = run(at.work, "rev-parse", "HEAD");
  write(at.work, "README.md", "# Meter\n\nDate parsing guide.\n");
  run(at.work, "add", "-A");
  run(at.work, "commit", "-m", PARSER.title);
  const later = run(at.work, "rev-parse", "HEAD");
  run(at.work, "push", "origin", "HEAD:refs/heads/main");

  const bounded = await landedCommits({
    repoDir: at.home,
    defaultBranch: "main",
    members: combined.members,
    merged: delivered,
  });
  expect(bounded.get(PARSER.taskId)).toBe(delivered);
  expect(bounded.get(PARSER.taskId)).not.toBe(later);
  const unknown = await landedCommits({
    repoDir: at.home,
    defaultBranch: "main",
    members: combined.members,
  });
  expect([...unknown]).toEqual([[PARSER.taskId, undefined]]);
});
