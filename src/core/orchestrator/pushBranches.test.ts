import type { ContributionRoute } from "@shared/contributions";
import type { MergeReview } from "@shared/mergeReview";
import type { RepoView } from "@shared/repos";
import { expect, it } from "vitest";
import { KEPT_REVIEW } from "../../../tests/helpers/changeRecordFixtures";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { openInMemoryDatabase } from "../storage/db";
import type { TaskDelivery } from "../storage/taskRecords";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { openedBranchesAt } from "./pushBranches";

// Intent: the goal, a crewmate pushes to "a branch it declared by opening its
// change from it": that branch in the repository it is in, a contribution's
// fork included, and no branch of the same name elsewhere
// (docs/forge.md, "Crew git through the app").

const BRANCH = "inf/adopted";

function openedAt(
  project: { kind: "github" | "gitlab" | "bitbucket"; origin: string; route?: ContributionRoute },
  review: Partial<MergeReview>,
  delivery: Partial<TaskDelivery> = {},
) {
  const tasks = new TaskService({ db: openInMemoryDatabase(), strict: true, now: () => 1 });
  seedTask(tasks, { id: "t-1", title: "Take over the change", status: "running" });
  const opened = { ...KEPT_REVIEW, branch: BRANCH, opened: true as const, ...review };
  seedDelivery(tasks, "t-1", { ...delivery, checkTarget: opened });
  const record = tasks.get("t-1");
  if (!record) throw new Error("no record");
  const host = new URL(project.origin).host;
  const repo = {
    id: "repo-1",
    origin: project.origin,
    path: "/projects/chart",
    host: { kind: project.kind, name: host },
    contribution: project.route,
  } as RepoView;
  return (repository: string) =>
    openedBranchesAt({ ...record, repoId: "repo-1" }, [repo], host, repository);
}

const route = (origin: string, name: string, fork: string): ContributionRoute => ({
  upstream: { id: 101, fullName: name, origin },
  fork: { id: 102, fullName: fork, origin: origin.replace(name, fork) },
  destination: "upstream",
});
const GITHUB = "https://github.com/octo/chart.git";
const GITLAB = "https://gitlab.com/octo/chart.git";
const SERVER = "https://bitbucket.example.com/scm/prj/app.git";

it.each([
  {
    name: "the project's own branch, its change just opened",
    project: { kind: "github" as const, origin: GITHUB },
    review: {},
    moves: "octo/chart.git",
    stays: "contributor/chart.git",
  },
  {
    name: "a contribution's fork, its change just opened",
    project: {
      kind: "github" as const,
      origin: GITHUB,
      route: route(GITHUB, "octo/chart", "contributor/chart"),
    },
    review: {},
    moves: "contributor/chart.git",
    stays: "octo/chart.git",
  },
  {
    name: "a contribution's fork, read again since",
    project: {
      kind: "github" as const,
      origin: GITHUB,
      route: route(GITHUB, "octo/chart", "contributor/chart"),
    },
    review: { headRepo: "Contributor/chart", headRepoId: 102 },
    moves: "contributor/chart.git",
    stays: "octo/chart.git",
  },
  {
    name: "a GitLab contribution's fork, named by its id",
    project: {
      kind: "gitlab" as const,
      origin: GITLAB,
      route: route(GITLAB, "octo/chart", "contributor/chart"),
    },
    review: {
      kind: "gitlab" as const,
      host: "gitlab.com",
      headRepo: "gitlab-project:102",
      headRepoId: 102,
    },
    moves: "contributor/chart.git",
    stays: "octo/chart.git",
  },
  {
    name: "a Bitbucket Data Center branch, whose review names its project without scm/",
    project: { kind: "bitbucket" as const, origin: SERVER },
    review: {
      kind: "bitbucket" as const,
      host: "bitbucket.example.com",
      owner: "scm/prj",
      name: "app",
      headRepo: "PRJ/app",
    },
    moves: "scm/prj/app.git",
    stays: "scm/other/app.git",
  },
])("names a branch only in its own repository: $name", ({ project, review, moves, stays }) => {
  const at = openedAt(project, review);
  expect(at(moves)).toEqual([BRANCH]);
  expect(at(stays)).toEqual([]);
});

it("names no branch in a repository that is neither the project nor its fork", () => {
  const at = openedAt(
    { kind: "github", origin: GITHUB },
    { headRepo: "someone/chart", headRepoId: 7 },
  );
  expect(at("someone/chart.git")).toEqual([]);
  expect(at("octo/chart.git")).toEqual([]);
});
