import type { ActionLine } from "./actions";
import { type ProjectMarkChangeResult, projectMarkChangeSchema } from "./projectMarks";
import type { ProjectView } from "./tasks";

/**
 * The catalog line for a project's mark (docs/project-marks.md): the same
 * request the Color and Emoji rows of its page in Settings send.
 */
export const markLine = {
  area: "projects",
  tier: "asked",
  change: "inf:projects:mark",
  current: "inf:projects:list",
  value: projectMarkChangeSchema,
  line: "Set the color or emoji a project's task keys show on cards when asked: projectId, then color (behind its letters), emoji (one, beside the key) or side (the emoji's: left, right or both). null takes a color or emoji away; what you leave out stays.",
  toRequest: (v) => [v],
  readValue: (c) => ({
    projects: (c as ProjectView[])
      .filter((project) => !project.archived)
      .map(({ id, key, name, mark }) => ({ id, key, name, mark: mark ?? {} })),
  }),
  trailOf: (_args, result) => {
    const { projectId, name, was, mark } = result as ProjectMarkChangeResult;
    return { projectId, name, was, mark };
  },
  settlesAs: (v) => ({ target: v.projectId as string, from: v.was, to: v.mark }),
  // i18n-exempt: an operation's saved title, written in English like every catalog line's done
  done: (v) => `Changed the color or emoji on ${v.name as string}'s task keys`,
} as const satisfies ActionLine;
