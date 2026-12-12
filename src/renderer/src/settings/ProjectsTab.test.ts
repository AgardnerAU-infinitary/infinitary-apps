import { repoViewSchema } from "@shared/repos";
import { projectViewSchema } from "@shared/tasks";
import { describe, expect, it } from "vitest";
import { drainPendingPolicy, pageEntry } from "./ProjectsTab";
import { projectEntries } from "./projectGroups";

describe("drainPendingPolicy", () => {
  it("sends every queued patch and empties the map", async () => {
    const pending = new Map([
      ["r1", { autonomy: true }],
      ["r2", { delivery: "direct-pr" as const }],
    ]);
    const calls: Array<[string, { autonomy?: boolean; delivery?: string }]> = [];
    await drainPendingPolicy(pending, async (id, changes) => {
      calls.push([id, changes]);
    });
    expect(pending.size).toBe(0);
    expect(calls).toEqual([
      ["r1", { autonomy: true }],
      ["r2", { delivery: "direct-pr" }],
    ]);
  });

  it("swallows a configure rejection so unmount cannot throw", async () => {
    const pending = new Map([["r1", { autonomy: true }]]);
    await expect(
      drainPendingPolicy(pending, async () => {
        throw new Error("could not change repository policy");
      }),
    ).resolves.toBeUndefined();
    expect(pending.size).toBe(0);
  });
});

// A repository moved into another project opens that project's page on the moved repository; the
// lists it is laid on may still be the ones read before the move.
describe("pageEntry after a repository move", () => {
  const repo = (id: string, name: string) =>
    repoViewSchema.parse({
      id,
      name,
      path: `/Users/sam/Projects/${name}`,
      setupKind: "clone",
      kind: "project",
      origin: `https://github.com/sam/${name}.git`,
      host: { kind: "github", name: null },
      delivery: "direct-pr",
      autonomy: false,
      rigor: null,
      runsOn: null,
    });
  const shape = (name: string) => ({ name, delivery: "direct-pr", autonomy: false });
  const project = (id: string, key: string, name: string, repos: string[]) =>
    projectViewSchema.parse({
      id,
      key,
      name,
      repo: shape(repos[0] ?? name),
      repos: repos.map(shape),
      archived: false,
      counts: { needsYou: 0, waitingOnYou: 0, open: 0, active: 0, doneRecent: 0 },
    });
  const stale = projectEntries(
    [repo("r-site", "website"), repo("r-app", "harbor-ledger"), repo("r-api", "harbor-ledger-api")],
    [
      project("proj-site", "WEB", "website", ["website"]),
      project("proj-app", "HBL", "Harbor Ledger", ["harbor-ledger", "harbor-ledger-api"]),
    ],
  );

  it("shows the moved repository, not the destination's first, while the projects read are older", () => {
    const shown = pageEntry(stale, { project: "proj-app", repo: "r-site" });
    expect(shown?.chosen.id).toBe("r-site");
  });

  it("shows the destination project's page with the chosen repository once its read has the move", () => {
    const fresh = projectEntries(
      [
        repo("r-site", "website"),
        repo("r-app", "harbor-ledger"),
        repo("r-api", "harbor-ledger-api"),
      ],
      [
        project("proj-app", "HBL", "Harbor Ledger", [
          "harbor-ledger",
          "harbor-ledger-api",
          "website",
        ]),
      ],
    );
    const shown = pageEntry(fresh, { project: "proj-app", repo: "r-site" });
    expect([shown?.entry.project?.id, shown?.chosen.id]).toEqual(["proj-app", "r-site"]);
  });
});
