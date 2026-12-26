import { HOME } from "@shared/deviceNames";
import type { WorkInvokeChannel } from "@shared/ipc";
import { workRequests } from "@shared/work";
import { contractChange, listsChange } from "../connection/contractChanges";
import type { DeclaredElsewhere } from "../forge/gitEndpoint/gitEndpoint";

/** The home says which branches a task declared (`task-declared-branches.md`). */
const TASK_DECLARED_BRANCHES = contractChange("task-declared-branches");

/** A crewmate's `git push` waits on this read with nothing on its screen. */
const DECLARED_BRANCHES_MS = 15_000;

/**
 * The branches of one repository a task here declared by opening a change
 * from each, with the working branches the home knows there: the home's
 * record holds them, so its git endpoint here reads them there
 * (docs/forge.md, "Crew git through the app"). Rejects when the home does
 * not answer, which refuses the push without calling the branch undeclared;
 * an older home is never sent a request it does not know.
 */
export async function declaredAtHome(
  asked: { task: string; host: string; repository: string },
  home: {
    tell?: ((channel: WorkInvokeChannel, args: unknown) => Promise<unknown>) | undefined;
    /** Null until the home's first welcome of this run, which is not an older home. */
    changes: readonly string[] | null;
  },
  waitMs = DECLARED_BRANCHES_MS,
): Promise<DeclaredElsewhere> {
  if (!home.tell || (home.changes && !listsChange(home.changes, TASK_DECLARED_BRANCHES)))
    return { branches: [], workingBranches: [] };
  // i18n-exempt: a line in the code-host health log, read in English like its others
  if (!home.changes) throw new Error(`${HOME.the} has not been reached yet`);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      // i18n-exempt: a line in the code-host health log, read in English like its others
      () => reject(new Error(`${HOME.the} did not answer in ${waitMs / 1000} seconds`)),
      waitMs,
    );
  });
  try {
    const said = await Promise.race([home.tell("inf:work:declared-branches", [asked]), late]);
    return workRequests["inf:work:declared-branches"].response.parse(said);
  } finally {
    clearTimeout(timer);
  }
}
