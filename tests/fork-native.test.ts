import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  flipLastByte,
  main,
  RELEASES,
  selectReleases,
  snapshotMismatch,
  snapshotRun,
} from "../scripts/fork/native.ts";
import type { ApprovedPair, SignedRecord } from "../scripts/fork/rehearsal.ts";
import { scratchDir } from "./helpers/scratchDirs";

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

describe("the native rehearsal's snapshot setup", () => {
  // Intent: the records are read from the run's own copy, which exists before they are read.
  const stageIn = (root: string, over: Record<string, unknown> = {}) => {
    for (const n of [1, 2, 3] as const) {
      const dir = join(root, "releases", `v${RELEASES[n - 1]?.version}`);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "release.json"), JSON.stringify(recordOf(n, n === 2 ? over : {})));
    }
  };

  it("copies the staged releases, then accepts their records from the copy", () => {
    const root = scratchDir("fork-native-");
    stageIn(join(root, "staged"));
    snapshotRun(join(root, "staged"), join(root, "run", "staged"), slots);
    expect(
      existsSync(
        join(root, "run", "staged", "releases", `v${RELEASES[1].version}`, "release.json"),
      ),
    ).toBe(true);
  });

  it("refuses a copy whose release 2 is another release", () => {
    const root = scratchDir("fork-native-");
    stageIn(join(root, "staged"), { releaseId: 7 });
    expect(() => snapshotRun(join(root, "staged"), join(root, "run", "staged"), slots)).toThrow(
      "not release 2",
    );
  });

  it("refuses a folder that already exists, though every record in it is valid", () => {
    const root = scratchDir("fork-native-");
    stageIn(join(root, "staged"));
    mkdirSync(join(root, "run", "staged"), { recursive: true });
    expect(() => snapshotRun(join(root, "staged"), join(root, "run", "staged"), slots)).toThrow(
      "EEXIST",
    );
  });
});

describe("the native rehearsal's disposable copy and build selection", () => {
  // Intent: the rehearsal's fault injection changes only a plain file of its own run folder, never what a copied link points at.
  it("flips the last byte of a plain file and refuses a link, a hard link and a file outside the run folder", () => {
    const root = scratchDir("fork-native-flip-");
    const run = join(root, "run");
    mkdirSync(run);
    const plain = join(run, "pkg.deb");
    writeFileSync(plain, Buffer.from([1, 2, 3]));
    flipLastByte(plain, run);
    expect([...readFileSync(plain)]).toEqual([1, 2, 0xfc]);
    const outside = join(root, "outside.txt");
    writeFileSync(outside, "keep");
    const link = join(run, "link.deb");
    symlinkSync(outside, link);
    expect(() => flipLastByte(link, run)).toThrow(/not a plain file/);
    const hard = join(run, "hard.deb");
    linkSync(outside, hard);
    expect(() => flipLastByte(hard, run)).toThrow(/not a plain file/);
    const stray = join(root, "stray.deb");
    writeFileSync(stray, Buffer.from([7]));
    expect(() => flipLastByte(stray, run)).toThrow(/not a plain file/);
    expect([...readFileSync(stray)]).toEqual([7]);
    expect(readFileSync(outside, "utf8")).toBe("keep");
  });

  // Intent: a build request that names no release of the chosen mode builds nothing, and the command then fails.
  it("selects no release for an id that belongs to no release of the chosen mode", () => {
    expect(selectReleases(false, "99")).toEqual([]);
    expect(selectReleases(true, "99")).toEqual([]);
    expect(selectReleases(false, undefined)).toHaveLength(RELEASES.length);
    expect(selectReleases(false, String(RELEASES[1].id)).map((r) => r.id)).toEqual([
      RELEASES[1].id,
    ]);
  });

  // Intent: a release flag with no value names no release, so the build command refuses before any build, never builds them all.
  it("refuses a build whose release flag is empty or unknown, before it reaches any build", async () => {
    const work = scratchDir("fork-native-build-");
    writeFileSync(join(work, "approved.json"), "[]");
    for (const extra of [
      ["--release", ""],
      ["--release", "99"],
      ["--release"],
      ["--release", "99", "--official", "true"],
    ]) {
      expect(await main(["build", "--work", work, ...extra]), extra.join(" ")).toBe(2);
    }
    expect(existsSync(join(work, "clean"))).toBe(false);
  });
});
