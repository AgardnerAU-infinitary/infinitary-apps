import { contributesUpstream } from "@shared/contributions";
import { isRepository } from "@shared/forge";
import { serverFactsAt } from "@shared/forgeKinds";
import { isForkReview, type MergeReview } from "@shared/mergeReview";
import type { RepoView } from "@shared/repos";
import { forgeLocationOf, requestAtRepo } from "../forge";
import { openedReviews } from "../storage/changeProjection";
import type { TaskRecord } from "../storage/taskRecords";
import { publicationRepo } from "./publicationRepo";

/** The working branches of the projects at one repository, which only a merge moves. */
export function workingBranchesAt(
  repos: readonly RepoView[],
  host: string,
  repository: string,
): string[] {
  return repos.flatMap((repo) =>
    repo.workingBranch && isRepository(repo.origin ?? undefined, host, repository)
      ? [repo.workingBranch]
      : [],
  );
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
  return openedReviews(record).flatMap((review) => {
    const repo = repos.find((item) => item.id === (review.repoId ?? record.repoId));
    const source = repo && sourceOrigin(publicationRepo(record, repo), review);
    return source && isRepository(source, host, repository) ? [review.branch] : [];
  });
}

/**
 * The address of the repository an opened change's branch is in: the
 * project's, or the fork it contributes from. A review saved as the change
 * opened names no source, because the host's lookup by branch reads only
 * the one repository the project's route names; a later review names it.
 * Undefined for a source that is neither.
 */
function sourceOrigin(repo: RepoView, review: MergeReview): string | undefined {
  if (!requestAtRepo(repo, review)) return undefined;
  const fork = contributesUpstream(repo.contribution) ? repo.contribution?.fork : undefined;
  const own = repo.origin ?? undefined;
  if (!review.headRepo) return fork?.origin ?? own;
  if (!isForkReview(review)) return own;
  // GitLab names a fork by its project id alone.
  if (fork && review.headRepoId === fork.id) return fork.origin;
  const { kind, host } = forgeLocationOf(repo);
  // Bitbucket Data Center's clone path spells a project apart from its name in a review.
  const page = (path: string) => {
    const at = path.lastIndexOf("/");
    const named = serverFactsAt(kind, host)?.projectPage(path.slice(0, at), path.slice(at + 1));
    return (named ?? path).toLowerCase();
  };
  const source = page(review.headRepo);
  if (source === page(`${review.owner}/${review.name}`)) return own;
  return fork && source === page(fork.fullName) ? fork.origin : undefined;
}
