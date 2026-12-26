import { isRepository } from "@shared/forge";
import type { RepoView } from "@shared/repos";
import { openedReviews } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { publicationHostMoved, publicationRepo, requestAtRepo } from "./publicationRepo";

/** The working branches of the projects at one repository, which only a merge moves. */
export function workingBranchesAt(
  repos: readonly RepoView[],
  host: string,
  repository: string,
): string[] {
  const names = repos.flatMap((repo) =>
    repo.workingBranch && isRepository(repo.origin ?? undefined, host, repository)
      ? [repo.workingBranch]
      : [],
  );
  return [...new Set(names)];
}

/**
 * The branches of one repository a task opened its change from through the
 * app (docs/forge.md, "Crew git through the app"): never those of a pull
 * request it only reviewed or selected, nor a branch of the same name in
 * another repository.
 */
export function openedBranchesAt(
  record: TaskRecord,
  repos: readonly RepoView[],
  host: string,
  repository: string,
): string[] {
  const names = openedReviews(record).flatMap((review) => {
    const repo = repos.find((item) => item.id === (review.repoId ?? record.repoId));
    // A project that left the address the change is at names none of its working branches there.
    return repo &&
      !publicationHostMoved(record, repo) &&
      requestAtRepo(publicationRepo(record, repo), review) &&
      isRepository(review.openedFrom, host, repository)
      ? [review.branch]
      : [];
  });
  return [...new Set(names)];
}
