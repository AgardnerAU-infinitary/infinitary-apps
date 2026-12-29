import { providerEntersContainers } from "@shared/providers";
import { servedProviderOf } from "@shared/quota";
import { type ContainerRuntime, RUNTIME_NAMES, type RuntimeFact } from "@shared/runsIn";
import {
  type Questions,
  RUNTIMES,
} from "../../../worker-environments/drivers/container/runtimes.ts";
import { type SaidPart, saidPart } from "../../shared/i18n/said";
import { SaidError } from "../../shared/i18n/saidError";
import { hostEnv } from "../hostEnv";
import { hostPlatform } from "../platform";
import { onSearchPath } from "../userBin";

/** How long a runtime's own program may take to say how it is before it counts as not answering. */
export const FACT_MS = 10_000;

/**
 * What a container runtime of this computer says of itself now. Podman's first
 * answer in a home makes its store there, so a late one is left to finish: ended
 * each time, it would never be ready. Only the end of the `Questions` it is among ends it.
 */
export async function runtimeFact(
  runtime: ContainerRuntime,
  ask: () => Promise<unknown>,
  env: NodeJS.ProcessEnv = hostEnv(),
): Promise<RuntimeFact> {
  if (hostPlatform() === "win32") return { runtime, state: "unsupported" };
  if (!onSearchPath(runtime, env, hostPlatform())) return { runtime, state: "missing" };
  let limit: NodeJS.Timeout | undefined;
  const late = new Promise<"stopped">((resolve) => {
    limit = setTimeout(() => resolve("stopped"), FACT_MS);
  });
  const state = await Promise.race([
    ask().then(
      () => "ready" as const,
      () => "stopped" as const,
    ),
    late,
  ]);
  clearTimeout(limit);
  return { runtime, state };
}

/** How a caller asks a runtime of this computer how it is. */
export type RuntimeAsk = (runtime: ContainerRuntime) => Promise<RuntimeFact>;

/** Asks the runtimes here with no containers at hand, among `questions`. */
export const runtimeFactAmong =
  (questions: Questions): RuntimeAsk =>
  (runtime) =>
    runtimeFact(runtime, () => RUNTIMES[runtime](() => hostEnv(), questions).host());

/**
 * Refuses a task a container cannot hold, before anything of it is made: a
 * provider whose program runs its own commands, or a runtime not ready here.
 * Without `environments`, another computer answers for its own runtime.
 */
export async function refuseUncontained(
  runtime: ContainerRuntime,
  provider: string | undefined,
  environments: { fact: (runtime: ContainerRuntime) => Promise<RuntimeFact> } | undefined,
): Promise<void> {
  if (provider && !providerEntersContainers(servedProviderOf(provider)))
    throw new SaidError(saidPart("crewmateContainerNoAntigravity"));
  const refused = environments && runtimeRefusal(await environments.fact(runtime), null);
  if (refused) throw new SaidError(refused);
}

/**
 * Why a task whose commands run in this runtime cannot start on a computer,
 * and what lets it; undefined where it can. `there` names another computer,
 * null is the one saying it.
 */
export function runtimeRefusal(
  { runtime: name, state }: RuntimeFact,
  there: string | null,
): SaidPart | undefined {
  const runtime = RUNTIME_NAMES[name];
  const computer = there ?? "";
  switch (state) {
    case "ready":
      return undefined;
    case "missing":
      return there === null
        ? saidPart("crewmateContainerMissingHere", { runtime })
        : saidPart("crewmateContainerMissing", { computer, runtime });
    case "stopped":
      return there === null
        ? saidPart("crewmateContainerStoppedHere", { runtime })
        : saidPart("crewmateContainerStopped", { computer, runtime });
    case "unsupported":
      return there === null
        ? saidPart("crewmateContainerWindowsHere")
        : saidPart("crewmateContainerWindows", { computer });
  }
}
