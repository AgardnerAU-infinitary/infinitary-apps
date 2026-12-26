import { forgeOf, hasChangeRequests } from "@shared/forge";
import { type ForgeRepo, requestAtRepo, requestLinkAtRepo } from "../forge";

export { requestAtRepo, requestLinkAtRepo } from "../forge";

import type { TaskRecord } from "../storage/taskRecords";

/** A prepared task keeps its own publication identity; other managed targets keep theirs. */
export function publicationRepo<T extends ForgeRepo>(record: TaskRecord, repo: T): T {
  return "id" in repo && repo.id === record.repoId && record.delivery?.publicationOrigin
    ? {
        ...repo,
        origin: record.delivery.publicationOrigin,
        contribution: record.delivery.contribution,
      }
    : repo;
}

/**
 * Whether the task's own publication address is at another host than its
 * project is at now. A forge takes its host and sign-in from the project and
 * its repository from the address, so one built across the two would ask the
 * present host for a repository of the same name there.
 */
export function publicationHostMoved(record: TaskRecord, repo: ForgeRepo): boolean {
  const destination = publicationRepo(record, repo);
  if (destination === repo) return false;
  const host = destination.host;
  const where = forgeOf(
    destination.origin,
    host?.name ? [{ host: host.name, kind: host.kind }] : [],
  );
  return !host || where.host !== host.name || where.kind !== host.kind;
}

// i18n-exempt: tool words served to the agent, not shown to a person
export const PUBLICATION_HOST_MOVED_WORDS =
  "The task's saved project address no longer matches the project's host.";

/**
 * The managed repository a kept approval pinned its pull request in
 * (INF-5193): the task's own project first, as it publishes, then any other
 * managed one. Its origin must name the pinned repository and its forge the
 * pinned host, so a project repointed to another host since, whose task
 * still publishes under the old origin, never answers for it.
 */
export function pinnedRequestRepo<T extends ForgeRepo & { id: string }>(
  record: TaskRecord,
  repos: { get(id: string): T | undefined; list(): T[] },
  place: { host: string; owner: string; name: string },
): T | undefined {
  const own = record.repoId ? repos.get(record.repoId) : undefined;
  return [...(own ? [own] : []), ...repos.list()]
    .map((item) => publicationRepo(record, item))
    .find((item) => item.host?.name === place.host && requestAtRepo(item, place));
}

/** Verify saved evidence before using the number, independently of whichever request is selected. */
export function savedRequestAtRepo(
  record: TaskRecord,
  repo: ForgeRepo,
  number: number,
  branch: string,
  link?: string | null,
): boolean {
  if (link) return requestLinkAtRepo(repo, link);
  return (
    !hasChangeRequests(repo.host?.kind) ||
    Boolean(
      record.delivery?.mergeReviews?.some(
        (review) =>
          review.number === number &&
          review.branch === branch &&
          (review.repoId ?? record.repoId) === ("id" in repo ? repo.id : record.repoId) &&
          requestAtRepo(repo, review),
      ),
    )
  );
}
