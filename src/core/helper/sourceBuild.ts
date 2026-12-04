import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import type { Writable } from "node:stream";
import { type BuildIdentity, buildIdentitySchema } from "@shared/buildIdentity";
import { FETCH_SOURCE_PATH } from "@shared/connection";
import type { DeviceGrant } from "@shared/devices";
import type { SourceBuildStep } from "@shared/workUpdate";
import { z } from "zod";
import { type DialOptions, fetchFromHome } from "../devices/dial";
import { writePrivate } from "../devices/identity";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { findOnPath } from "../userBin";
import { atUtilityQos } from "../utilityQos";
import {
  type BackgroundContext,
  type Launcher,
  readInstalled,
  reloadInBackground,
  rewriteInBackground,
  systemctlOf,
} from "./background";
import { LINUX_SOURCE_TOOLS, linuxSourceBootstrapReady } from "./linuxSourceBootstrap";
import { homeDialOptions } from "./route";
import {
  beginTrial,
  putBack,
  setAside,
  setAsidePath,
  trialInProgress,
  trialPathOf,
  trialWatchOf,
  watchTrial,
} from "./updateTrial";

/**
 * Building the home's source here (docs/helper.md, "Building the home's
 * source"): a home run from source asks a computer that runs work for it to run
 * the same commit (`inf:source:build`). This computer gets the home's
 * committed tree at that commit with its own key (`FETCH_SOURCE_PATH`),
 * unpacks it in a private folder of its work folder, installs its packages
 * with its own pnpm, builds it, and writes what it built beside it
 * (`SOURCE_BUILD_FILE`). Its background then starts Electron from that
 * folder, on trial as an update's copy is: the agent's file and the record
 * are set aside, and a build that does not reach the home in the update's
 * wait has them put back and goes (docs/helper.md, "A copy that does not
 * start"). A step that fails changes nothing here and says which it was,
 * with the last lines it printed.
 */

/** Where the builds live inside the work folder, one folder per commit. */
export const SOURCE_DIR = "source";
/** What a finished build says of itself, in its own folder: read by the run it starts. */
export const SOURCE_BUILD_FILE = "infinitary-build.json";

const sourceBuildFileSchema = z.strictObject({
  version: z.literal(1),
  commit: z.string().regex(/^[a-f0-9]{40,64}$/),
});

/** How long one step may run before it is stopped: an install on a slow network takes minutes. */
const STEP_MS = 30 * 60_000;
/** How much of what a failed step printed goes back to the home. */
const TAIL_CHARS = 2000;

/** What one step answered: its exit code and the last of what it printed. */
export type StepResult = { code: number | null; tail: string };

/** Runs one program for a step, in `cwd`; stopped by `signal` or after `STEP_MS`. */
export type StepRunner = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal },
) => Promise<StepResult>;

export type SourceBuildOptions = {
  dataDir: string;
  grant: DeviceGrant;
  commit: string;
  /** This user's background and what it carries of the run's environment; none for a run started by hand. */
  background: { context: BackgroundContext; env: Readonly<Record<string, string>> } | null;
  /** Says each step as it starts, for the home's progress order. */
  onStep?: (step: "fetching" | "installing" | "building") => void;
  log?: (line: string) => void;
  signal?: AbortSignal;
  now?: () => number;
  /** How long the build has to reach the home before its watcher goes back. */
  trialSeconds?: number;
  /** The programs each step runs; this computer's own unless a test stands in its own. */
  run?: StepRunner;
  /** Gets the home's source into a sink; `fetchFromHome` unless a test stands in its own. */
  fetch?: typeof fetchFromHome;
  /** A test may name tools; otherwise Linux uses its bootstrap and a Mac uses this user's path. */
  tools?: { node: string; pnpm: string } | null;
  platform?: string;
  /** The folder this run's app was loaded from: a build there stays, since a trial goes back to it. */
  running?: string;
};

export type SourceBuilt =
  | { restarts: boolean; afterRun?: () => Promise<void> }
  | { failed: SourceBuildStep; detail?: string };

/** The folder that holds a commit's build. */
export function sourceBuildDir(dataDir: string, commit: string): string {
  return join(dataDir, SOURCE_DIR, commit);
}

/**
 * The build a run from source says it is (docs/devices.md, "Matching the
 * home's build"): one this computer built from its home's source names its
 * commit, from the file it wrote beside it; any other run from
 * source names no commit, so a home run from source reads it as another
 * build. An installed release names the commit its source index names.
 */
export function buildIdentityOf(input: {
  packaged: boolean;
  appDir: string;
  releaseCommit?: string | null;
}): BuildIdentity {
  if (input.packaged) return input.releaseCommit ? { commit: input.releaseCommit } : {};
  const built = readBuildFile(input.appDir);
  if (!built) return { source: true };
  return buildIdentitySchema.parse({ commit: built.commit, source: true });
}

function readBuildFile(dir: string): z.infer<typeof sourceBuildFileSchema> | null {
  try {
    return sourceBuildFileSchema.parse(
      JSON.parse(readFileSync(join(dir, SOURCE_BUILD_FILE), "utf8")),
    );
  } catch {
    return null;
  }
}

/**
 * Whether this run is a build kept in its work folder's `source/`: such a
 * run hands its background back to an installed copy when its home brings
 * it to a release (`keepsFirst`, ./update.ts).
 */
export function runsSourceBuild(dataDir: string, appDir: string, packaged: boolean): boolean {
  if (packaged) return false;
  const builds = resolve(dataDir, SOURCE_DIR);
  const inside = relative(builds, resolve(appDir));
  return (
    inside !== "" && !inside.startsWith(`..${sep}`) && inside !== ".." && !inside.includes(sep)
  );
}

/** The Electron program inside a build, as its package names it in `path.txt`. */
export function electronOf(dir: string): string {
  const named = readFileSync(join(dir, "node_modules", "electron", "path.txt"), "utf8").trim();
  return join(dir, "node_modules", "electron", "dist", named);
}

/** The background's launcher for a build: its Electron, given the build's folder. */
export function sourceLauncher(dir: string): Launcher {
  return { executable: electronOf(dir), args: [dir] };
}

const defaultRun: StepRunner = (file, args, options) =>
  new Promise((done) => {
    const { file: program, args: rest } = atUtilityQos(file, [...args]);
    const child = spawn(program, rest, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "";
    const keep = (chunk: Buffer) => {
      tail = (tail + chunk.toString("utf8")).slice(-TAIL_CHARS);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => child.kill("SIGTERM"), STEP_MS);
    const stop = () => child.kill("SIGTERM");
    options.signal?.addEventListener("abort", stop, { once: true });
    child.once("error", (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      done({ code: null, tail: `${tail}\n${String(error)}`.slice(-TAIL_CHARS) });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
      done({ code, tail });
    });
  });

/** This user's own Node and pnpm, on the search path the app reads for its children. */
function ownTools(): { node: string; pnpm: string } | null {
  const env = hostEnv();
  const node = findOnPath("node", env);
  const pnpm = findOnPath("pnpm", env);
  return node && pnpm ? { node, pnpm } : null;
}

async function getSource(
  options: SourceBuildOptions,
  into: string,
  dial: DialOptions,
): Promise<boolean> {
  const { file, args } = atUtilityQos("/usr/bin/tar", ["-xzf", "-", "-C", into]);
  const child = spawn(file, args, { env: hostEnv(), stdio: ["pipe", "ignore", "ignore"] });
  const unpacked = new Promise<number | null>((done) => {
    child.once("error", () => done(null));
    child.once("close", done);
  });
  child.stdin?.on("error", () => {});
  try {
    await (options.fetch ?? fetchFromHome)(options.grant, child.stdin as Writable, dial, {
      path: FETCH_SOURCE_PATH,
      body: { commit: options.commit },
    });
  } catch (error) {
    child.kill();
    await unpacked;
    // i18n-exempt: a log line, never shown
    options.log?.(`could not get the home's source: ${String(error)}`);
    return false;
  }
  return (await unpacked) === 0;
}

/**
 * Builds the home's source at `commit` here and moves the background to it
 * (`SourceBuilt`). A build of that commit kept here already is used again.
 */
export async function buildSourceHere(options: SourceBuildOptions): Promise<SourceBuilt> {
  const { dataDir, commit, log } = options;
  const platform = options.platform ?? hostPlatform();
  if (platform !== "darwin" && platform !== "linux") return { failed: "system" };
  if (trialInProgress(dataDir)) return { failed: "keep" };
  const installed = readInstalled(dataDir);
  const background = options.background;
  if (platform === "linux" && background && !("systemctl" in background.context))
    return { failed: "system" };
  if (
    !background ||
    !installed.service ||
    (platform === "darwin" && !("launchctl" in background.context)) ||
    (platform === "linux" &&
      (!trialWatchOf(background.context, installed.service) ||
        !(await linuxSourceBootstrapReady(dataDir, log))))
  )
    return { failed: "keep" };
  const tools =
    options.tools === undefined
      ? platform === "linux"
        ? LINUX_SOURCE_TOOLS
        : ownTools()
      : options.tools;
  if (!tools) return { failed: "tools" };
  const dir = sourceBuildDir(dataDir, commit);
  if (readBuildFile(dir)?.commit !== commit) {
    const built = await build(options, tools, dir);
    if (built) return built;
  } else {
    // i18n-exempt: a log line, never shown
    log?.(`the build of ${commit} kept here is used again`);
  }
  return keepSource(options, background, installed.service, dir);
}

export function sourceBuildEnvironment(tools: { node: string; pnpm: string }): NodeJS.ProcessEnv {
  const env = hostEnv({ CI: "1" });
  env.PATH = [dirname(tools.node), dirname(tools.pnpm), env.PATH ?? ""].join(delimiter);
  return env;
}

/** Gets, installs and builds into a partial folder, renamed to `dir` once whole; answers a failure, or null. */
async function build(
  options: SourceBuildOptions,
  tools: { node: string; pnpm: string },
  dir: string,
): Promise<SourceBuilt | null> {
  const { dataDir, commit, log, signal } = options;
  const run = options.run ?? defaultRun;
  const builds = join(dataDir, SOURCE_DIR);
  mkdirSync(builds, { recursive: true, mode: 0o700 });
  const partial = join(builds, `.${commit}.partial`);
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { mode: 0o700 });
  const failed = (step: SourceBuildStep, detail?: string): SourceBuilt => {
    rmSync(partial, { recursive: true, force: true });
    // i18n-exempt: a log line, never shown
    log?.(`could not build ${commit} here: ${step}${detail ? `\n${detail}` : ""}`);
    return { failed: step, ...(detail ? { detail: detail.trim().slice(-TAIL_CHARS) } : {}) };
  };
  options.onStep?.("fetching");
  const dial: DialOptions = {
    timeoutMs: 60_000,
    ...homeDialOptions(dataDir, options.grant, options.now),
    ...(signal ? { signal } : {}),
  };
  if (!(await getSource(options, partial, dial))) return failed("fetch");
  if (!existsSync(join(partial, "package.json"))) return failed("fetch");
  const env = sourceBuildEnvironment(tools);
  options.onStep?.("installing");
  const install = await run(tools.pnpm, ["install", "--frozen-lockfile"], {
    cwd: partial,
    env,
    ...(signal ? { signal } : {}),
  });
  if (install.code !== 0) return failed("install", install.tail);
  options.onStep?.("building");
  const steps = [
    ...((options.platform ?? hostPlatform()) === "darwin"
      ? [["scripts/prepare-local-codesign.mjs"]]
      : []),
    ["node_modules/electron-vite/bin/electron-vite.js", "build"],
  ];
  for (const args of steps) {
    const step = await run(tools.node, args, {
      cwd: partial,
      env: { ...env, NODE_ENV: "production" },
      ...(signal ? { signal } : {}),
    });
    if (step.code !== 0) return failed("build", step.tail);
  }
  // The build wrote no app, or its packages hold no Electron to start it with.
  if (!existsSync(join(partial, "out", "main"))) return failed("build");
  try {
    electronOf(partial);
  } catch {
    return failed("install");
  }
  writePrivate(join(partial, SOURCE_BUILD_FILE), `${JSON.stringify({ version: 1, commit })}\n`);
  rmSync(dir, { recursive: true, force: true });
  renameSync(partial, dir);
  return null;
}

/**
 * Moves the background to a build on trial, and takes away every other build but the one this
 * run started from, which the trial goes back to.
 */
function keepSource(
  options: SourceBuildOptions,
  background: { context: BackgroundContext; env: Readonly<Record<string, string>> },
  service: { label: string; file: string },
  dir: string,
): SourceBuilt {
  const { dataDir, log } = options;
  const { context } = background;
  const installed = readInstalled(dataDir);
  const watch = trialWatchOf(context, service);
  const requiresTrial = (options.platform ?? hostPlatform()) === "linux";
  if (requiresTrial && !watch) return { failed: "keep" };
  const previous = setAsidePath(dataDir);
  const pairs = watch
    ? setAside(previous, [{ path: service.file }, { path: join(dataDir, "installed.json") }])
    : [];
  try {
    rewriteInBackground(context, service, {
      launcher: sourceLauncher(dir),
      env: background.env,
      app: installed.app,
    });
  } catch (error) {
    if (watch) putBack(pairs, previous);
    // i18n-exempt: a log line, never shown
    log?.(`could not move the background to the build: ${String(error)}`);
    return { failed: "keep", detail: String(error) };
  }
  pruneBuilds(dataDir, [dir, ...(options.running ? [options.running] : [])]);
  const reload = async () => {
    if ("systemctl" in context) {
      const result = await systemctlOf(context)(["daemon-reload"]);
      if (!result.ok) throw new Error(`Could not reload the systemd user unit: ${result.output}`);
      return;
    }
    await reloadInBackground(context, service);
  };
  if (!watch) return { restarts: true, afterRun: reload };
  try {
    beginTrial(dataDir, dir, previous);
  } catch (error) {
    // i18n-exempt: a log line, never shown
    log?.(`could not keep the previous copy on trial: ${String(error)}`);
    if (requiresTrial) {
      putBack(pairs, previous);
      return { failed: "keep", detail: String(error) };
    }
    rmSync(previous, { recursive: true, force: true });
    return { restarts: true, afterRun: reload };
  }
  const remove = options.running && resolve(options.running) === resolve(dir) ? [] : [dir];
  const restore = { restore: pairs, remove, commands: watch.reload(service) };
  return {
    restarts: true,
    afterRun: async () => {
      try {
        await watchTrial(dataDir, watch, {
          ...(options.trialSeconds ? { seconds: options.trialSeconds } : {}),
          restore,
          ...(requiresTrial ? { required: true } : {}),
        });
        await reload();
      } catch (error) {
        if (!requiresTrial) throw error;
        rmSync(trialPathOf(dataDir), { force: true });
        putBack(pairs, previous);
        for (const path of remove) rmSync(path, { recursive: true, force: true });
        // i18n-exempt: a log line, never shown
        log?.(`could not start the source trial: ${String(error)}`);
        await reload();
      }
    },
  };
}

/** Takes away every build in the work folder but those named, and any partial one. */
export function pruneBuilds(dataDir: string, keep: readonly string[]): void {
  const builds = join(dataDir, SOURCE_DIR);
  let entries: string[];
  try {
    entries = readdirSync(builds);
  } catch {
    return;
  }
  const kept = new Set(
    keep.flatMap((path) => {
      try {
        return [realpathSync(path)];
      } catch {
        return [];
      }
    }),
  );
  for (const entry of entries) {
    const path = join(builds, entry);
    let real: string;
    try {
      real = realpathSync(path);
    } catch {
      continue;
    }
    if (!kept.has(real)) rmSync(path, { recursive: true, force: true });
  }
}
