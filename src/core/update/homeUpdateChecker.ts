import type { FmEvent } from "@shared/events";
import { saidLine } from "@shared/i18n/said";
import type { HostCapabilities } from "../host";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import type { ManagedPolicyOwner } from "../policy/managedPolicy";
import { channelPolicyOf } from "./channelLock";
import { createInstalledUpdateChecker } from "./updateChecker";
import { crewWorkFor } from "./updateWork";

/**
 * The home's update checker, saving running crew work before an update
 * replaces the copy and following any channel locked by managed policy
 * (docs/alpha.md, docs/managed-policy.md).
 */
export function startHomeUpdateChecker({
  host,
  supervisor,
  broadcastEvent,
  policy,
}: {
  host: Pick<
    HostCapabilities,
    "app" | "macUpdates" | "openExternal" | "relaunch" | "endForInstaller"
  >;
  supervisor: Pick<CrewSupervisor, "updates">;
  broadcastEvent: (event: FmEvent) => void;
  policy: ManagedPolicyOwner;
}) {
  return createInstalledUpdateChecker({
    app: host.app,
    ...(host.macUpdates ? { macDriver: host.macUpdates } : {}),
    openExternal: (url) => host.openExternal(url),
    ...(host.relaunch ? { relaunch: host.relaunch } : {}),
    ...(host.endForInstaller ? { endForInstaller: host.endForInstaller } : {}),
    // This computer's crew saves its running work before an update
    // replaces the copy (docs/alpha.md, "Saving work before an update").
    work: crewWorkFor(supervisor.updates, (fact) =>
      broadcastEvent({ type: "firstmate_note", ...saidLine(fact) }),
    ),
    // An update channel the organization locks is the one read (docs/managed-policy.md).
    policy: channelPolicyOf(policy),
  });
}
