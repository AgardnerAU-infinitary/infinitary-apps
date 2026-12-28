import type { ProjectMark, ProjectMarkChangeResult } from "@shared/projectMarks";
import type { TaskBoard } from "@shared/tasks";
import { useCallback, useSyncExternalStore } from "react";
import { appReadExecutor } from "../plugins/reads/appExecutor";

/**
 * Each project's color and emoji (docs/project-marks.md) as the board last
 * read them, by project id: a task moved to another project keeps its old
 * key, so the letters of a key never say which project's mark it takes.
 */
let marks: ReadonlyMap<string, ProjectMark> = new Map();
let started = false;
const listeners = new Set<() => void>();

const sameMark = (a: ProjectMark, b: ProjectMark) =>
  a.color === b.color && a.emoji === b.emoji && a.side === b.side;

/** The board's marks, each kept as it was while unchanged, so a push redraws only the keys it moved. */
function read(board: TaskBoard): ReadonlyMap<string, ProjectMark> {
  return new Map(
    board.projects.flatMap(({ id, mark }) => {
      if (!mark) return [];
      const was = marks.get(id);
      return [[id, was && sameMark(was, mark) ? was : mark] as const];
    }),
  );
}

function show(next: ReadonlyMap<string, ProjectMark>): void {
  marks = next;
  for (const each of listeners) each();
}

/**
 * The mark a change answered with, drawn at once on every key: the board
 * that carries it arrives later, and a choice let go of in between would
 * flash back to the mark before it.
 */
export function projectMarkAnswered({ projectId, mark }: ProjectMarkChangeResult): void {
  const next = new Map(marks);
  if (mark.color || mark.emoji) next.set(projectId, mark);
  else next.delete(projectId);
  show(next);
}

function subscribe(listener: () => void): () => void {
  if (!started) {
    started = true;
    appReadExecutor().subscribe(
      "tasks.board",
      { closed: false },
      {
        onValue: (value) => {
          show(read(value as TaskBoard));
        },
        onError: () => {},
      },
    );
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A project's mark, or undefined for one with none, for no project and before the board is read. */
export function useProjectMark(projectId: string | null | undefined): ProjectMark | undefined {
  const mark = useCallback(() => (projectId ? marks.get(projectId) : undefined), [projectId]);
  return useSyncExternalStore(subscribe, mark, mark);
}
