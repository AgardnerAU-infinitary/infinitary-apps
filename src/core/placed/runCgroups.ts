import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hostPlatform } from "../platform";

/**
 * What a Linux control group (cgroup v2) holds, as the kernel shows it:
 * `populated` while a process lives anywhere in its subtree, `empty` when none
 * does, `gone` when it no longer exists under a parent that can be listed, and
 * `unread` when nothing could be told, which proves nothing about its processes.
 */
export type CgroupState = "populated" | "empty" | "gone" | "unread";

/**
 * The line's reads of control groups, for work a run moved out of its process
 * group's reach (docs/heavy-runs.md, "A control group of the run's own").
 * Linux only: no other system the app runs on has them.
 */
export type RunCgroups = {
  /** The process's cgroup v2 path, such as `/user.slice/run-1.scope`; undefined when it cannot be told. */
  of: (pid: number) => Promise<string | undefined>;
  state: (path: string) => Promise<CgroupState>;
};

/** How many control groups of its own the line follows for one run; later ones are not followed. */
export const RUN_CGROUPS_MAX = 64;

/** How many control-group files the line reads at once, so a table of many processes opens no flood of files. */
export const RUN_CGROUP_READS = 16;

/** Each item's answer, in order, with at most `RUN_CGROUP_READS` reads under way. */
export async function readBounded<T, R>(
  items: readonly T[],
  read: (item: T) => Promise<R>,
): Promise<R[]> {
  const answers: R[] = [];
  for (let at = 0; at < items.length; at += RUN_CGROUP_READS)
    answers.push(...(await Promise.all(items.slice(at, at + RUN_CGROUP_READS).map(read))));
  return answers;
}

/** The cgroup v2 path in a `/proc/<pid>/cgroup` file's text: its `0::` line. A v1 hierarchy names none. */
export function cgroupPath(text: string): string | undefined {
  const line = text.split("\n").find((line) => line.startsWith("0::/"));
  if (!line) return undefined;
  // The kernel marks a removed cgroup a zombie still names.
  const path = line.slice(3).replace(/ \(deleted\)$/, "");
  return path.split("/").includes("..") ? undefined : path;
}

/**
 * Whether `path` is a control group the run moved into: not the one its wrapper
 * asked from (`home`), which its caller shares, nor one above that, which holds
 * the caller too and so would never read empty while the caller lives.
 */
export function ownCgroup(path: string, home: string): boolean {
  if (path === "/" || path === home) return false;
  return !`${home}/`.startsWith(`${path}/`);
}

/** This computer's control groups: Linux's, and none on a Mac or Windows, which have none. */
export function hostCgroups(): RunCgroups | undefined {
  return hostPlatform() === "linux" ? linuxCgroups() : undefined;
}

export function linuxCgroups(root = "/sys/fs/cgroup", proc = "/proc"): RunCgroups {
  return {
    of: async (pid) => {
      try {
        return cgroupPath(await readFile(join(proc, String(pid), "cgroup"), "utf8"));
      } catch {
        return undefined;
      }
    },
    state: async (path) => {
      if (!path.startsWith("/") || path.split("/").includes("..")) return "unread";
      const folder = join(root, path);
      try {
        const events = await readFile(join(folder, "cgroup.events"), "utf8");
        const populated = /^populated ([01])$/m.exec(events)?.[1];
        return populated === "1" ? "populated" : populated === "0" ? "empty" : "unread";
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "unread";
      }
      // Missing is proof only under a parent that lists: an unreadable parent hides a living cgroup too.
      for (let parent = dirname(folder); parent.startsWith(root); parent = dirname(parent)) {
        try {
          await readdir(parent);
          return "gone";
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === root)
            return "unread";
        }
      }
      return "unread";
    },
  };
}
