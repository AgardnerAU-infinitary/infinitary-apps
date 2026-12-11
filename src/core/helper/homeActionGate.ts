import { randomUUID } from "node:crypto";
import { type GateAction, gateVerdictSchema } from "@shared/actionGate";
import type { CrewApproval } from "@shared/approvalMode";
import type { WorkInvokeChannel } from "@shared/ipc";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { SessionSpec } from "../session/session";

/** A home that decides crewmate calls through its action gate (`action-gate.md`). */
const ACTION_GATE = contractChange("action-gate");
/** How long a call waits for the home's gate, its reviewer included; past it the call does not run. */
const ACTION_GATE_ASK_MS = 60_000;

/** Whether the home decides this computer's crewmate calls through its action gate. */
export function homeGates(homeChanges: readonly string[] | null | undefined): boolean {
  return listsChange(homeChanges, ACTION_GATE);
}

/**
 * The spec's `actionGate` on a computer that runs work: each call the gate
 * reads is decided by the home (docs/action-gate.md). A home without the gate
 * is never asked, so such a call does not run.
 */
export function homeActionGate(
  homeChanges: readonly string[] | null | undefined,
  call: (channel: WorkInvokeChannel, fields: object, signal: AbortSignal) => Promise<unknown>,
): Pick<SessionSpec, "actionGate"> {
  if (!homeGates(homeChanges)) return {};
  return {
    actionGate: async (action: GateAction, signal?: AbortSignal, approval?: CrewApproval) =>
      gateVerdictSchema.parse(
        await call(
          "inf:work:action-gate",
          { callId: randomUUID(), action, ...(approval ? { approval } : {}) },
          AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(ACTION_GATE_ASK_MS)]),
        ),
      ),
  };
}
