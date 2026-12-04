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
/** A second crewmate waiting on a clock, which counts as working. */
export const CLOCK_WAIT_MARKER = "clock wait fixture";
export const CLOCK_WAIT_TITLE = "Renew the certificate";
/** Steering words after which the caterer crewmate asks the captain to pick a quote. */
export const OUTSIDE_WAIT_DECISION = "the caterer sent two quotes";
export const OUTSIDE_WAIT_DECISION_TITLE = "Which quote should we take?";
/** Steering words that end the caterer wait: the crewmate reports the answer and stops waiting. */
export const OUTSIDE_WAIT_ANSWER = "the caterer confirmed the quote";

function outsideWaitMove(
  body: string,
  firstmate: boolean,
): { calls: ScriptedCall[] } | { text: string } | undefined {
  const { user, results } = sinceLastUser(body);
  if (firstmate) {
    if (!user.includes(OUTSIDE_WAIT_PROMPT)) return undefined;
    if (results.length === 0)
      return {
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
      };
    if (results.length === 1)
      return {
        calls: [
          {
            name: "spawn_crewmate",
            args: {
              title: CLOCK_WAIT_TITLE,
              goal: "Renew the certificate when the hour is up.",
              user_words: CLOCK_WAIT_MARKER,
              shape: { rigor_ask: "quick" },
            },
          },
        ],
      };
    return { text: "Started both." };
  }
  if (user.includes(CLOCK_WAIT_MARKER)) {
    return results.length
      ? { text: "Reported." }
      : {
          calls: [
            {
              name: "report",
              args: {
                text: "Checking back in an hour.",
                check_back: { minutes: 60, waiting_for: "the hour to pass" },
              },
            },
          ],
        };
  }
  if (user.includes(OUTSIDE_WAIT_DECISION)) {
    return results.length
      ? { text: "Asked." }
      : {
          calls: [
            {
              name: "emit_card",
              args: {
                title: OUTSIDE_WAIT_DECISION_TITLE,
                body: "<p>The caterer sent two quotes.</p>",
                actions: [
                  { id: "first", label: "First quote", default: true },
                  { id: "second", label: "Second quote" },
                ],
              },
            },
            { name: "report", args: { text: "Two quotes came back; waiting for your pick." } },
          ],
        };
  }
  if (user.includes(OUTSIDE_WAIT_ANSWER)) {
    return results.length
      ? { text: "Answered." }
      : {
          calls: [
            { name: "report", args: { text: "The caterer confirmed the quote.", finished: true } },
          ],
        };
  }
  if (!user.includes(OUTSIDE_WAIT_PROMPT)) return undefined;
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
