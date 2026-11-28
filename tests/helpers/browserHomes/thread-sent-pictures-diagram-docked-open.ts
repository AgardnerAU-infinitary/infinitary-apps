import type { HomeRead } from "../browserFreshHome";
import { asked as base } from "./thread-sent-pictures-diagram-base";

export { default } from "./thread-sent-pictures-diagram-base";

/** The card's reads, and the record of the task whose browser view docks it (`BROWSER_TASK`). */
export const asked: HomeRead[] = [...base, ["inf:tasks:detail", ["browser-task-1"]]];
