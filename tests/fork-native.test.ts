import { describe, expect, it } from "vitest";
import { RELEASES, snapshotMismatch } from "../scripts/fork/native.ts";
import type { ApprovedPair, SignedRecord } from "../scripts/fork/rehearsal.ts";

// Intent: the native rehearsal reads each staged release from its run's own snapshot, and a snapshot record that is
// not its slot's release (source, base, version or release id) stops the run before any checkout code is loaded.
const slots: ApprovedPair[] = [
  { source: "a".repeat(40), upstream: "1".repeat(40) },
  { source: "b".repeat(40), upstream: "2".repeat(40) },
  { source: "a".repeat(40), upstream: "1".repeat(40) },
];

const recordOf = (n: 1 | 2 | 3, over: Record<string, unknown> = {}): SignedRecord =>
  ({
    record: {
      sourceSha: slots[n - 1]?.source,
      upstreamSha: slots[n - 1]?.upstream,
      version: RELEASES[n - 1]?.version,
      releaseId: RELEASES[n - 1]?.id,
      ...over,
    },
  }) as unknown as SignedRecord;

describe("the native rehearsal's snapshot", () => {
  it("accepts three records that are their slots' releases", () => {
    expect(snapshotMismatch((n) => recordOf(n), slots)).toBeNull();
  });

  it("refuses a release 2 built from the first pair's source", () => {
    const refused = snapshotMismatch(
      (n) => (n === 2 ? recordOf(2, { sourceSha: "a".repeat(40) }) : recordOf(n)),
      slots,
    );
    expect(refused).toContain(
      "staged release 2 is not built from its slot's approved source and base",
    );
  });

  it("refuses a record with another version or release id than its slot", () => {
    expect(
      snapshotMismatch(
        (n) => (n === 3 ? recordOf(3, { version: RELEASES[0].version }) : recordOf(n)),
        slots,
      ),
    ).toContain("not release 3");
    expect(
      snapshotMismatch((n) => (n === 1 ? recordOf(1, { releaseId: 9 }) : recordOf(n)), slots),
    ).toContain("not release 1");
  });

  it("refuses an unreadable record instead of reading it as a match", () => {
    expect(
      snapshotMismatch((n) => (n === 1 ? ({} as SignedRecord) : recordOf(n)), slots),
    ).toContain("staged release 1");
  });
});
