import type { ScriptedCall } from "../../helpers/scriptedCalls";
import type { Scenario } from "../mockProvider";
import { sinceLastUser } from "../providerRequest";

/**
 * INA-101's hermetic replay, not a claim that a live model obeys: the
 * captain's words (`OUTSIDE_WAIT_PROMPT`) have the Firstmate start a crewmate,
 * and the crewmate reports a wait on a person outside the captain and crew
 * (`work_wait` with `outside`), so its task lists as waiting on others.
 */
export const OUTSIDE_WAIT_PROMPT = "exercise an outside wait";
export const OUTSIDE_WAIT_TITLE = "Confirm the caterer's quote";
export const OUTSIDE_WAIT_OWNER = "the caterer";

function outsideWaitMove(
  body: string,
  firstmate: boolean,
): { calls: ScriptedCall[] } | { text: string } | undefined {
  const { user, results } = sinceLastUser(body);
  if (!user.includes(OUTSIDE_WAIT_PROMPT)) return undefined;
  if (firstmate) {
    return results.length === 0
      ? {
          calls: [
            {
              name: "spawn_crewmate",
              args: {
                title: OUTSIDE_WAIT_TITLE,
                goal: "Confirm the quote once the caterer answers.",
                user_words: OUTSIDE_WAIT_PROMPT,
                shape: { rigor_ask: "quick" },
              },
            },
          ],
        }
      : { text: "Started it." };
  }
  return results.length
    ? { text: "Reported." }
    : {
        calls: [
          {
            name: "report",
            args: {
              text: "Waiting for the caterer to confirm the quote.",
              work_wait: {
                owner: OUTSIDE_WAIT_OWNER,
                observation: "The quote went out and no answer has come.",
                cheapestWay: "None: only the caterer can answer.",
                outside: true,
              },
            },
          },
        ],
      };
}

export const outsideWait: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) =>
    wantsStream ? outsideWaitMove(body, isFirstmate) : undefined;
